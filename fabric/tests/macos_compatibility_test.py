import importlib.util
from io import BytesIO
from pathlib import Path
import plistlib
import struct
from tempfile import TemporaryDirectory
import unittest

spec = importlib.util.spec_from_file_location('compatibility', Path(__file__).parents[1] / 'tools/check_macos_compatibility.py')
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def binary(major, cpu=0x0100000c):
    header = b'\xcf\xfa\xed\xfe' + struct.pack('<7I', cpu, 0, 6, 1, 24, 0, 0)
    return header + struct.pack('<6I', 0x32, 24, 1, major << 16, 27 << 16, 0)


class Compatibility(unittest.TestCase):
    def test_numpy_extension_cannot_exceed_app_minimum(self):
        with TemporaryDirectory() as folder:
            app = Path(folder) / 'Fabric3D.app'
            contents = app / 'Contents'
            contents.mkdir(parents=True)
            (contents / 'Info.plist').write_bytes(plistlib.dumps({'LSMinimumSystemVersion':'13.0'}))
            (contents / 'engine').write_bytes(binary(13))
            (contents / 'numpy.so').write_bytes(binary(26))
            result = check.audit(app, '13.0')
            self.assertFalse(result['passed'])
            self.assertEqual(len(result['errors']), 1)
            self.assertIn('numpy.so', result['errors'][0])
            (contents / 'numpy.so').write_bytes(binary(11))
            self.assertTrue(check.audit(app, '13.0')['passed'])
            self.assertFalse(check.audit(app, '13.0', ('arm64','x86_64'))['passed'])

    def test_universal_binary_checks_every_cpu_slice(self):
        arm, intel = binary(13), binary(14, 0x01000007)
        header = b'\xca\xfe\xba\xbe' + struct.pack('>I', 2)
        header += struct.pack('>5I', 0x0100000c, 0, 48, len(arm), 0)
        header += struct.pack('>5I', 0x01000007, 0, 48 + len(arm), len(intel), 0)
        entries = check.slices(BytesIO(header + arm + intel))
        self.assertEqual([item['architecture'] for item in entries], ['arm64','x86_64'])
        self.assertEqual([item['minimum_macos'][0] for item in entries], [13,14])


if __name__ == '__main__':
    unittest.main()
