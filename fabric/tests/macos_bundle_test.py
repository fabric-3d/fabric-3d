"""A valid signature cannot compensate for non-executable updater helpers."""
import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('signer',Path(__file__).parents[1]/'tools/sign_macos_app.py')
signer=importlib.util.module_from_spec(spec);spec.loader.exec_module(signer)

class BundlePermissions(unittest.TestCase):
    def test_thin_and_universal_executables_require_execute_permission(self):
        thin=b'\xcf\xfa\xed\xfe'+bytes(8)+struct.pack('<I',2)+bytes(16)
        fat=b'\xca\xfe\xba\xbe'+struct.pack('>I',1)+bytes(8)+struct.pack('>I',48)+bytes(28)+thin
        with tempfile.TemporaryDirectory() as folder:
            for index,data in enumerate([thin,fat]):
                path=Path(folder)/str(index);path.write_bytes(data);path.chmod(0o644)
                self.assertTrue(signer.executable_header(path))
                with self.assertRaises(PermissionError):signer.check_executable_permissions([path])
                path.chmod(0o755);signer.check_executable_permissions([path])
    def test_dynamic_libraries_and_data_do_not_need_execute_permission(self):
        with tempfile.TemporaryDirectory() as folder:
            for index,data in enumerate([b'not code',b'\xcf\xfa\xed\xfe'+bytes(8)+struct.pack('<I',6)+bytes(16)]):
                path=Path(folder)/str(index);path.write_bytes(data);path.chmod(0o644)
                self.assertFalse(signer.executable_header(path))
                signer.check_executable_permissions([path])

if __name__=='__main__':unittest.main()
