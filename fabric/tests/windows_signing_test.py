"""Reject changed PE payloads and unsafe signing inputs before publication."""
import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('windows_signing',ROOT/'fabric/tools/windows_signing.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


def image(size=512,magic=0x20b):
    data=bytearray(size);data[:2]=b'MZ';struct.pack_into('<I',data,0x3c,128)
    data[128:132]=b'PE\0\0';struct.pack_into('<H',data,152,magic);data[-1]=42
    return data


def signed(data,magic=0x20b):
    result=bytearray(data);result.extend(b'\0'*(-len(result)%8))
    security=152+(112 if magic==0x20b else 96)+32
    struct.pack_into('<II',result,security,len(result),32)
    struct.pack_into('<I',result,152+64,12345)
    result.extend(b'signature bytes'.ljust(32,b'\0'))
    return result


class SigningChecks(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory();self.addCleanup(temporary.cleanup);self.root=Path(temporary.name)

    def test_signature_only_changes_preserve_both_pe_formats(self):
        for magic in [0x10b,0x20b]:
            original=image(513,magic);a=self.root/'original';b=self.root/'signed'
            a.write_bytes(original);b.write_bytes(signed(original,magic))
            module.check_signed_payload(a,b)

    def test_changed_executable_bytes_are_rejected(self):
        original=image();modified=signed(original);modified[450]=99
        a=self.root/'original';b=self.root/'signed';a.write_bytes(original);b.write_bytes(modified)
        with self.assertRaisesRegex(ValueError,'changed executable'):module.check_signed_payload(a,b)

    def test_trailing_unsigned_data_is_rejected(self):
        path=self.root/'bad';path.write_bytes(signed(image())+b'payload')
        with self.assertRaisesRegex(ValueError,'signature bounds'):module.pe_payload(path)

    def test_invalid_certificate_offset_is_rejected(self):
        data=signed(image());struct.pack_into('<I',data,296,1)
        path=self.root/'bad';path.write_bytes(data)
        with self.assertRaisesRegex(ValueError,'signature bounds'):module.pe_payload(path)

    def test_non_pe_file_is_rejected(self):
        path=self.root/'bad';path.write_bytes(b'not a Windows executable')
        with self.assertRaisesRegex(ValueError,'PE image'):module.pe_payload(path)

    def test_archive_traversal_is_rejected(self):
        path=self.root/'archive.zip'
        with zipfile.ZipFile(path,'w') as package:package.writestr('../escaped.exe',b'bad')
        with zipfile.ZipFile(path) as package:
            with self.assertRaisesRegex(ValueError,'Unsafe runtime'):module.safe_extract(package,self.root/'runtime')
        self.assertFalse((self.root/'escaped.exe').exists())

    def test_build_version_validates_date_and_sequence(self):
        self.assertEqual(module.version('2026121102'),'2026.12.11.2')
        for build in ['2026023001','2026121100','../bad','2026121102;echo bad']:
            with self.assertRaises(ValueError):module.version(build)


if __name__=='__main__':unittest.main()
