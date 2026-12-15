import hashlib
import importlib.util
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'fabric/tools'))
spec = importlib.util.spec_from_file_location('store_packager', ROOT / 'fabric/tools/package_windows_store.py')
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)


class StorePackageTests(unittest.TestCase):
    def base_fixture(self, root, *, wrong_identity=False, wrong_engine=False):
        product = json.loads((store.STORE / 'product.json').read_text())
        product['base_package'] = {**product['base_package'], 'version': '5.4.3.0'}
        engine = b'verified native engine'
        product['engine_sha256'] = hashlib.sha256(engine).hexdigest()
        identity_product = {**product, 'name': 'Other.Product'} if wrong_identity else product
        base = root / 'base.msix'
        with zipfile.ZipFile(base, 'w') as package:
            package.writestr('AppxManifest.xml', store.manifest(identity_product, '5.4.3.0'))
            package.writestr('App/blender.exe', b'wrong engine' if wrong_engine else engine)
            package.writestr('App/native.dll', b'verified native dependency')
        product['base_package']['sha256'] = store.digest(base)
        return base, product

    def test_retained_store_base_preserves_verified_native_files(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            base, product = self.base_fixture(root)
            app = store.store_runtime(base, root / 'expanded', product)
            self.assertEqual(store.digest(app / 'blender.exe'), product['engine_sha256'])
            self.assertEqual((app / 'native.dll').read_bytes(), b'verified native dependency')

    def test_tampered_store_base_is_rejected_before_extraction(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            base, product = self.base_fixture(root)
            base.write_bytes(base.read_bytes() + b'tampered')
            with self.assertRaisesRegex(ValueError, 'differs from the verified release'):
                store.store_runtime(base, root / 'expanded', product)
            self.assertFalse((root / 'expanded').exists())

    def test_wrong_store_identity_and_engine_are_rejected_before_extraction(self):
        for changes in [{'wrong_identity': True}, {'wrong_engine': True}]:
            with self.subTest(changes=changes), TemporaryDirectory() as temp:
                root = Path(temp)
                base, product = self.base_fixture(root, **changes)
                with self.assertRaises(ValueError):
                    store.store_runtime(base, root / 'expanded', product)
                self.assertFalse((root / 'expanded').exists())

    def test_store_version_limits_and_reserved_revision(self):
        self.assertEqual(store.checked_version('5.4.1.0'), '5.4.1.0')
        for value in ['0.1.0.0', '1.0.0.1', '1.2.3', '1.2.65536.0', '65536.1.0.0', '../5.4.1.0']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                store.checked_version(value)

    def test_actual_store_identity_and_fixed_local_entrypoint(self):
        product = json.loads((store.STORE / 'product.json').read_text())
        root = ET.fromstring(store.manifest(product, '5.4.1.0'))
        identity = root.find('{' + store.F + '}Identity')
        self.assertEqual(identity.get('Name'), 'Fabric3D.Fabric3D')
        self.assertEqual(identity.get('Publisher'), 'CN=02EB7841-1529-4C39-8003-886155789F2B')
        self.assertEqual(identity.get('Version'), '5.4.1.0')
        app = root.find('{' + store.F + '}Applications/{' + store.F + '}Application')
        self.assertEqual(app.get('Executable'), 'Fabric3DStore.exe')
        self.assertEqual(app.get('EntryPoint'), 'Windows.FullTrustApplication')
        self.assertEqual([node.get('Name') for node in root.findall('{' + store.F + '}Capabilities/*')], ['runFullTrust'])

    def test_tampered_cache_never_becomes_a_package_input(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / 'input.exe'
            path.write_bytes(b'changed input')
            with patch.object(store.urllib.request, 'urlopen') as network:
                with self.assertRaises(ValueError):
                    store.download('https://example.test/input.exe', hashlib.sha256(b'original').hexdigest(), path)
                network.assert_not_called()
            self.assertEqual(path.read_bytes(), b'changed input')

    def test_store_build_cannot_start_the_direct_exe_updater(self):
        with TemporaryDirectory() as temp:
            app = Path(temp)
            module = app / '5.4/scripts/startup/fabric_ui/windows_updater.py'
            module.parent.mkdir(parents=True)
            module.write_text('old updater')
            (app / 'WinSparkle.dll').write_bytes(b'dll')
            (app / 'fabric-updater.json').write_text('{}')
            unrelated = app / 'user-resource.dat'
            unrelated.write_bytes(b'preserved')
            store.store_updater(app)
            self.assertEqual(module.read_bytes(), (store.STORE / 'windows_updater.py').read_bytes())
            self.assertNotIn('WinSparkle', module.read_text())
            self.assertFalse((app / 'WinSparkle.dll').exists())
            self.assertFalse((app / 'fabric-updater.json').exists())
            self.assertEqual(unrelated.read_bytes(), b'preserved')

    def test_unexpected_runtime_is_rejected_before_changing_it(self):
        with TemporaryDirectory() as temp:
            app = Path(temp)
            (app / 'fabric-updater.json').write_text('preserved')
            with self.assertRaises(ValueError):
                store.store_updater(app)
            self.assertEqual((app / 'fabric-updater.json').read_text(), 'preserved')


if __name__ == '__main__':
    unittest.main()
