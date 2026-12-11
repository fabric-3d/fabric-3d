"""Verify fail-closed signing setup and main-thread installer handoff without Windows."""
import importlib.util
import json
from pathlib import Path
import queue
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('windows_updater', ROOT/'scripts/startup/fabric_ui/windows_updater.py')
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)

class Function:
    def __init__(self, result=None):
        self.result = result
        self.calls = []
    def __call__(self, *args):
        self.calls.append(args)
        return self.result

class WindowsUpdaterTests(unittest.TestCase):
    def setUp(self):
        updater.INSTALLERS = queue.Queue()
        updater.INSTALLING = False
        updater.ERROR = None

    def test_configuration_rejects_untrusted_host_key_and_version(self):
        good = dict(feed=updater.FEED,public_key=updater.PUBLIC_KEY,build='2026120905',version='5.4.0 Preview 3')
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            for key,value in [('feed','https://attacker.example/appcast.xml'),('public_key','AAAA'),('build','../1')]:
                (folder/'fabric-updater.json').write_text(json.dumps({**good,key:value}))
                with self.assertRaises(ValueError):updater.configuration(folder)
            (folder/'fabric-updater.json').write_text(json.dumps(good))
            self.assertEqual(updater.configuration(folder),good)

    def test_invalid_signing_key_never_initializes_updater(self):
        names=['set_app_details','set_app_build_version','set_appcast_url','set_eddsa_public_key','init']
        dll=types.SimpleNamespace(**{'win_sparkle_'+n:Function(0 if n=='set_eddsa_public_key' else None) for n in names})
        config=dict(feed=updater.FEED,public_key=updater.PUBLIC_KEY,build='2026120905',version='5.4.0 Preview 3')
        with self.assertRaises(RuntimeError):updater.configure(dll,config,lambda path:1)
        self.assertEqual(dll.win_sparkle_init.calls,[])

    def test_signed_callback_preserves_file_without_launching_or_touching_blender(self):
        with tempfile.TemporaryDirectory() as name, patch.object(updater.subprocess,'Popen') as launch:
            source=Path(name)/'verified.exe';source.write_bytes(b'MZverified update')
            self.assertEqual(updater.received_installer(str(source)),1)
            saved=Path(updater.INSTALLERS.get_nowait())
            source.unlink()
            try:self.assertEqual(saved.read_bytes(),b'MZverified update')
            finally:saved.unlink();saved.parent.rmdir()
            launch.assert_not_called()
            self.assertEqual(updater.received_installer(str(source)),-1)

    def test_non_executable_payload_never_enters_install_queue(self):
        with tempfile.TemporaryDirectory() as name:
            source=Path(name)/'bad.exe';source.write_bytes(b'<html>error</html>')
            self.assertEqual(updater.received_installer(str(source)),-1)
            self.assertTrue(updater.INSTALLERS.empty())

    def test_installer_waits_for_parent_before_normal_checkpointed_shutdown(self):
        autosave=types.SimpleNamespace(CLOSING=False,begin_close=Function())
        parent=types.ModuleType('fabric_ui');parent.autosave=autosave
        old=updater.__package__;updater.__package__='fabric_ui'
        try:
            updater.INSTALLERS.put('C:/verified/Fabric3D-Setup.exe')
            with patch.dict('sys.modules',{'fabric_ui':parent}),patch.object(updater.subprocess,'Popen') as launch:
                updater.poll()
            args=launch.call_args.args[0]
            self.assertEqual(args[1],'/FABRICPID='+str(updater.os.getpid()))
            self.assertEqual(autosave.begin_close.calls,[()])
            self.assertTrue(updater.INSTALLING)
        finally:updater.__package__=old

if __name__=='__main__':unittest.main()
