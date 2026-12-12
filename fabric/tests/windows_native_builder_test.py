"""Guard native overlays before CI compiles or packages a release."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('windows_builder', ROOT / 'fabric/tools/build_windows_native.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class NativeOverlayTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.source = Path(self.temp.name) / 'source'
        self.overlay = Path(self.temp.name) / 'overlay'
        for root in [self.source, self.overlay]:
            (root / builder.OUTLINER).parent.mkdir(parents=True)
        (self.source / builder.OUTLINER).write_text('reviewed original', encoding='utf-8')
        (self.overlay / builder.OUTLINER).write_text('fabric_thread_status_color Needs input', encoding='utf-8')

    def test_unknown_base_is_rejected_without_overwriting(self):
        with self.assertRaisesRegex(ValueError, 'reviewed base'):
            builder.checked_overlay(self.source, self.overlay)
        self.assertEqual((self.source / builder.OUTLINER).read_text(), 'reviewed original')

    def test_missing_status_patch_is_rejected(self):
        with patch.object(builder, 'BASE_OUTLINER_SHA256', builder.digest(self.source / builder.OUTLINER)):
            (self.overlay / builder.OUTLINER).write_text('outdated implementation')
            with self.assertRaisesRegex(ValueError, 'status-color'):
                builder.checked_overlay(self.source, self.overlay)

    def test_verified_overlay_records_actual_native_source(self):
        with patch.object(builder, 'BASE_OUTLINER_SHA256', builder.digest(self.source / builder.OUTLINER)):
            result = builder.checked_overlay(self.source, self.overlay)
        self.assertEqual(result, builder.digest(self.overlay / builder.OUTLINER))
        self.assertEqual((self.source / builder.OUTLINER).read_bytes(), (self.overlay / builder.OUTLINER).read_bytes())

    def test_windows_checkout_line_endings_preserve_reviewed_content(self):
        original = b'reviewed original\n'
        (self.source / builder.OUTLINER).write_bytes(original.replace(b'\n', b'\r\n'))
        (self.overlay / builder.OUTLINER).write_bytes(b'fabric_thread_status_color\r\nNeeds input\r\n')
        with patch.object(builder, 'BASE_OUTLINER_SHA256', builder.hashlib.sha256(original).hexdigest()):
            result = builder.checked_overlay(self.source, self.overlay)
        self.assertEqual((self.source / builder.OUTLINER).read_bytes(), b'fabric_thread_status_color\nNeeds input\n')
        self.assertEqual(result, builder.digest(self.source / builder.OUTLINER))

    def test_tampered_sdk_is_rejected_before_extracting(self):
        def fake_download(url, destination):
            Path(destination).write_bytes(b'not the reviewed SDK')
        with patch.object(builder.urllib.request, 'urlretrieve', fake_download):
            with self.assertRaisesRegex(ValueError, 'checksum'):
                builder.install_sdk(Path(self.temp.name))
        self.assertFalse((Path(self.temp.name) / 'webview2-sdk').exists())


if __name__ == '__main__':
    unittest.main()
