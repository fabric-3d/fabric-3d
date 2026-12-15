"""Exercise automatic installer shutdown with real Windows windows and file locks."""
import ctypes
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
NSIS = os.environ.get('FABRIC_NSIS_EXE')
WINDOW = r'''
#include <windows.h>
#include <wchar.h>
static bool refuse_close;
static void mark(const wchar_t *suffix) {
    wchar_t path[80];
    wsprintfW(path, L"%lu.%s", GetCurrentProcessId(), suffix);
    HANDLE file = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, 0, NULL);
    if (file != INVALID_HANDLE_VALUE) {
        DWORD written;
        WriteFile(file, "saved", 5, &written, NULL);
        CloseHandle(file);
    }
}
static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    if (message == WM_CLOSE) {
        mark(L"close-requested");
        if (!refuse_close) {
            mark(L"saved");
            DestroyWindow(window);
            PostQuitMessage(0);
        }
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}
int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR args, int) {
    refuse_close = wcsstr(args, L"--refuse") != NULL;
    WNDCLASSW type = {};
    type.lpfnWndProc = window_proc;
    type.hInstance = instance;
    type.lpszClassName = L"FabricInstallerTest";
    if (!RegisterClassW(&type)) return 1;
    if (!CreateWindowW(type.lpszClassName, L"Fabric installer test", WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                       0, 0, 400, 200, NULL, NULL, instance, NULL)) return 2;
    mark(L"ready");
    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return 0;
}
'''

@unittest.skipUnless(sys.platform == 'win32' and NSIS, 'requires Windows, MSVC and FABRIC_NSIS_EXE')
class WindowsInstaller(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='fabric-installer-tests-')
        cls.addClassCleanup(cls.temporary.cleanup)
        cls.root = Path(cls.temporary.name)
        source = cls.root / 'window.cc'
        source.write_text(WINDOW, encoding='utf-8')
        cls.window = cls.root / 'window.exe'
        subprocess.run(['cl.exe', '/nologo', '/MT', '/EHsc', str(source), '/Fe:' + str(cls.window),
                        '/Fo:' + str(cls.root / 'window.obj'), '/link', '/SUBSYSTEM:WINDOWS', 'User32.lib'], check=True)
        payload = cls.root / 'payload'
        payload.mkdir()
        cls.payload = {'blender.exe': b'new engine', 'blender-launcher.exe': b'new launcher', 'WinSparkle.dll': b'new updater'}
        for name, data in cls.payload.items():
            (payload / name).write_bytes(data)
        cls.installer = cls.root / 'setup.exe'
        script = cls.root / 'fixture.nsi'
        script.write_text(f'''Unicode true
Name "Fabric installer test"
OutFile "{cls.installer}"
InstallDir "$TEMP\\fabric-unused-installer-fixture"
RequestExecutionLevel user
!define FABRIC_CLOSE_WAIT_MS 2000
!include "{ROOT / 'release/windows/installer_nsis/FileAccess.nsh'}"
Section
  Call FabricPrepareUpdate
  SetOutPath "$INSTDIR\\app"
  SetOverwrite on
  File /r "{payload}\\*.*"
SectionEnd
''', encoding='utf-8')
        subprocess.run([NSIS, '/V2', str(script)], check=True)

    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='fabric install ')))
        self.install = self.directory / 'Fabric 雪'
        self.app = self.install / 'app'
        self.app.mkdir(parents=True)
        shutil.copy2(self.window, self.app / 'blender.exe')
        (self.app / 'blender-launcher.exe').write_bytes(b'old launcher')
        (self.app / 'WinSparkle.dll').write_bytes(b'old updater')

    def start(self, install=None, refuse=False):
        install = install or self.install
        process = subprocess.Popen([str(install / 'app/blender.exe'), *(['--refuse'] if refuse else [])], cwd=install)
        def cleanup():
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=5)
        self.addCleanup(cleanup)
        ready = install / f'{process.pid}.ready'
        deadline = time.monotonic() + 10
        while not ready.is_file() and process.poll() is None and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(ready.is_file(), 'fixture window did not start')
        return process

    def run_installer(self):
        # nsis requires /d to be last and unquoted, including paths with spaces.
        return subprocess.run(f'"{self.installer}" /S /D={self.install}', executable=str(self.installer), timeout=15)

    def test_running_instances_save_and_close_without_user_action(self):
        processes = [self.start(), self.start()]
        result = self.run_installer()
        self.assertEqual(result.returncode, 0)
        for process in processes:
            self.assertEqual(process.wait(timeout=5), 0)
            self.assertTrue((self.install / f'{process.pid}.saved').is_file())
        for name, data in self.payload.items():
            self.assertEqual((self.app / name).read_bytes(), data)

    def test_launcher_lock_is_waited_out_automatically(self):
        process = self.start()
        api = ctypes.WinDLL('kernel32', use_last_error=True)
        api.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p,
                                   ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
        api.CreateFileW.restype = ctypes.c_void_p
        api.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = api.CreateFileW(str(self.app / 'blender-launcher.exe'), 0x80000000, 1, None, 3, 0, None)
        self.assertNotEqual(handle, ctypes.c_void_p(-1).value)
        release = threading.Timer(.6, lambda: api.CloseHandle(handle))
        release.start()
        try:
            result = self.run_installer()
        finally:
            release.join()
        self.assertEqual(result.returncode, 0)
        self.assertEqual(process.wait(timeout=5), 0)
        self.assertTrue((self.install / f'{process.pid}.saved').is_file())
        self.assertEqual((self.app / 'blender-launcher.exe').read_bytes(), b'new launcher')

    def test_failed_save_keeps_process_and_installed_files_untouched(self):
        process = self.start(refuse=True)
        before = {path.name: path.read_bytes() for path in self.app.iterdir()}
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertIsNone(process.poll(), 'installer must not force-terminate an unsaved application')
        self.assertTrue((self.install / f'{process.pid}.close-requested').is_file())
        self.assertFalse((self.install / f'{process.pid}.saved').exists())
        self.assertEqual({path.name: path.read_bytes() for path in self.app.iterdir()}, before)

    def test_other_installations_are_not_closed(self):
        other = self.directory / 'Other Fabric'
        (other / 'app').mkdir(parents=True)
        shutil.copy2(self.window, other / 'app/blender.exe')
        process = self.start(other)
        self.assertEqual(self.run_installer().returncode, 0)
        self.assertIsNone(process.poll())
        self.assertFalse((other / f'{process.pid}.close-requested').exists())

if __name__ == '__main__':
    unittest.main()
