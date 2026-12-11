"""Exercise Windows startup from installed paths, without macOS WebKit globals."""
import ctypes
import importlib.util
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]


class WindowsRenderer(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.runtime = self.root / 'app'
        assets = self.runtime / 'fabric-simple-ui'
        assets.mkdir(parents=True)
        (assets / 'index.html').write_text('packaged Windows chat')
        bpy = SimpleNamespace(app=SimpleNamespace(binary_path=str(self.runtime / 'blender.exe'), background=False),
                              context=SimpleNamespace(window=object()))
        spec = importlib.util.spec_from_file_location('windows_renderer_fixture', ROOT / 'scripts/startup/fabric_ui/wk_bridge.py')
        self.bridge = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {'bpy': bpy}):
            spec.loader.exec_module(self.bridge)
        self.bridge.sys = SimpleNamespace(platform='win32')
        self.bridge.PORT = 0

    def test_packaged_windows_chat_can_start(self):
        with patch.dict('os.environ', {}, clear=True):
            self.assertEqual(self.bridge.ui_root(), self.runtime / 'fabric-simple-ui')
            self.assertTrue(self.bridge.available(), 'Windows chat must not be disabled by a macOS-only platform check')
            native = SimpleNamespace(GHOST_FabricEmbeddedView=Mock(return_value=True))
            module = SimpleNamespace(settings=lambda: SimpleNamespace(view_mode='blender'), ensure_native_workspace=Mock())
            with patch.object(self.bridge, 'ui', return_value=module), patch.object(self.bridge, 'library', return_value=native), patch.object(self.bridge, 'startup_log'), patch.object(self.bridge, 'update_layout'):
                try:
                    self.bridge.ensure_started()
                    self.assertTrue(self.bridge.STARTED)
                    module.ensure_native_workspace.assert_called_once()
                    native.GHOST_FabricEmbeddedView.assert_called_once()
                    self.assertTrue(native.GHOST_FabricEmbeddedView.call_args.args[0].startswith(b'http://127.0.0.1:'))
                finally:
                    self.bridge.sys = SimpleNamespace(platform='darwin')
                    self.bridge.shutdown_renderer()

    def test_windows_loads_exports_from_executable_not_python_dll(self):
        get_module = Mock(return_value=0x1234567890)
        dll = SimpleNamespace(kernel32=SimpleNamespace(GetModuleHandleW=get_module))
        with patch.object(ctypes, 'windll', dll, create=True), patch.object(ctypes, 'CDLL') as load:
            self.bridge.executable_library()
            self.assertIs(get_module.restype, ctypes.c_void_p)
            load.assert_called_once_with(None, handle=0x1234567890)

    def test_windows_hit_regions_are_forwarded_to_native_host(self):
        native = SimpleNamespace(GHOST_FabricWebRegions=Mock())
        with patch.object(self.bridge, 'ui'), patch.object(self.bridge, 'library', return_value=native):
            self.assertTrue(self.bridge.meta({'command':'fabric_ui_regions', 'args':{'regions':[[20,30,400,600]],'modal':False}}))
        coordinates, count, modal = native.GHOST_FabricWebRegions.call_args.args
        self.assertEqual(list(coordinates), [20,30,400,600])
        self.assertEqual(count, 1)
        self.assertFalse(modal)

    def test_updater_is_packaged_and_registered(self):
        source = (ROOT / 'scripts/startup/fabric_ui/__init__.py').read_text()
        self.assertIn('bpy.app.timers.register(windows_updater.start', source)
        self.assertTrue((ROOT / 'scripts/startup/fabric_ui/windows_updater.py').is_file())


if __name__ == '__main__':
    unittest.main()
