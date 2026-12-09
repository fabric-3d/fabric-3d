"""Setup invitations cannot register/launch commands without native confirmation."""
import importlib,json,os,stat,sys,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch
pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
setup=importlib.import_module('fabric_ui.local_agent_setup')
profiles=importlib.import_module('fabric_ui.local_profiles')
runtime=importlib.import_module('fabric_ui.local_runtime')

class Setup(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        self.invite=setup.create(self.root,'Antigravity','antigravity');self.folder=Path(self.invite['folder'])
        self.profile={'name':'Antigravity','protocol':'antigravity','executable':'/bin/true','args':[],'model':'','enabled':True}
    def reply(self,**extra):
        value={'setup':self.invite['id'],'token':self.invite['token'],'profile':self.profile};value.update(extra)
        (self.folder/'response.json').write_text(json.dumps(value))
    def test_copy_prompt_and_response_never_register_or_launch(self):
        self.assertIn(str(self.folder/'instructions.md'),setup.prompt(self.invite))
        self.assertIsNone(setup.candidate(self.invite));self.reply()
        value=setup.candidate(self.invite);self.assertEqual(value['id'],self.invite['id'])
        self.assertEqual(profiles.listing(self.root),[])
        self.assertEqual(stat.S_IMODE((self.folder/'instructions.md').stat().st_mode),0o600)
        self.assertIn('bundled Python',(self.folder/'instructions.md').read_text())
    def test_expired_wrong_token_protocol_and_overwrite_are_rejected(self):
        for extra in [{'token':'wrong'},{'setup':'other'},{'profile':{**self.profile,'protocol':'codex'}},{'profile':{**self.profile,'id':'a'*32}},{'profile':{**self.profile,'name':'Other'}}]:
            with self.subTest(extra=extra):
                self.reply(**extra)
                with self.assertRaises(ValueError):setup.candidate(self.invite)
        self.reply()
        with patch.object(setup.time,'time',return_value=self.invite['expires']+1):
            with self.assertRaisesRegex(ValueError,'expired'):setup.candidate(self.invite)
    def test_symlink_and_large_reply_rejected_and_cancel_removes_token(self):
        other=self.root/'outside';other.write_text('{}');(self.folder/'response.json').symlink_to(other)
        with self.assertRaisesRegex(ValueError,'regular file'):setup.candidate(self.invite)
        (self.folder/'response.json').unlink();(self.folder/'response.json').write_text('x'*24001)
        with self.assertRaisesRegex(ValueError,'too large'):setup.candidate(self.invite)
        setup.discard(self.invite);self.assertFalse(self.folder.exists());self.assertTrue(other.exists())
    @unittest.skipUnless(hasattr(os,'mkfifo'),'POSIX special-file check')
    def test_special_file_cannot_block_preferences(self):
        os.mkfifo(self.folder/'response.json')
        with self.assertRaisesRegex(ValueError,'regular file'):setup.candidate(self.invite)
    def test_missing_packaged_python_never_uses_system_python(self):
        with self.assertRaisesRegex(RuntimeError,'bundled Python'):runtime.python_executable(self.root)
        binary=self.root/'python/bin'/('python.exe' if os.name=='nt' else f'python{sys.version_info.major}.{sys.version_info.minor}')
        binary.parent.mkdir(parents=True);binary.write_text('fixture');binary.chmod(0o755)
        with patch.dict(os.environ,{'PATH':'/nonexistent'}):self.assertEqual(runtime.python_executable(self.root),str(binary))

if __name__=='__main__':unittest.main()
