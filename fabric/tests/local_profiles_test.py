"""Exercise native profile persistence, bounded non-generating probes and validation."""
import importlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
profiles=importlib.import_module('fabric_ui.local_profiles')
ui=importlib.import_module('fabric_ui.ui_commands')

class Profiles(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        self.fixture=self.root/'agent';self.fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());self.fixture.chmod(0o755)
        self.value={'name':'Local test','executable':str(self.fixture),'protocol':'fabric','args':[]}
    def test_add_edit_disable_delete_persist_and_keep_private_file(self):
        saved=ui.dispatch({'command':'local_agent_save','args':{'profile':self.value}},self.root)
        self.assertTrue(saved['available']);identity=saved['id'];saved.pop('available')
        self.assertEqual(profiles.get(self.root,identity)['name'],'Local test')
        saved['name']='Renamed';profiles.save(self.root,saved)
        self.assertEqual(profiles.listing(self.root)[0]['name'],'Renamed')
        saved['enabled']=False;profiles.save(self.root,saved)
        with self.assertRaisesRegex(ValueError,'disabled'):profiles.get(self.root,identity)
        self.assertEqual(stat.S_IMODE((self.root/'local-agent-profiles.json').stat().st_mode),0o600)
        self.assertEqual(profiles.remove(self.root,identity),[])
        with self.assertRaisesRegex(ValueError,'removed'):profiles.get(self.root,identity)
    def test_unknown_fields_bad_ids_and_arguments_do_not_overwrite_profiles(self):
        profiles.save(self.root,self.value);path=self.root/'local-agent-profiles.json';before=path.read_bytes()
        for extra in [{'id':'../outside'},{'protocol':'other'},{'args':'--shell'},{'args':[{}]},{'args':['\0']},{'enabled':'yes'},{'command':'sh'},{'name':None},{'executable':'a\0b'}]:
            with self.subTest(extra=extra),self.assertRaises(ValueError):profiles.save(self.root,{**self.value,**extra})
            self.assertEqual(path.read_bytes(),before)
    def test_missing_program_saved_but_unavailable(self):
        value=profiles.save(self.root,{**self.value,'executable':str(self.root/'missing')})
        self.assertFalse(value['available'])
        with self.assertRaisesRegex(ValueError,'not found'):profiles.probe({k:v for k,v in value.items() if k!='available'})
    def test_protocol_probe_does_not_supply_scene_mcp_or_save_draft(self):
        log=self.root/'probe-input.json';program=self.root/'probe'
        program.write_text('#!/usr/bin/python3\nimport json,sys\nfrom pathlib import Path\nv=json.loads(sys.stdin.read());Path('+repr(str(log))+').write_text(json.dumps(v));print(json.dumps({"type":"ready","protocol":"fabric-local-agent-v1","capabilities":{"images":True,"resume":True}}))\n');program.chmod(0o755)
        result=profiles.probe({**self.value,'executable':str(program)})
        self.assertTrue(result['ok']);self.assertTrue(result['capabilities']['images'])
        self.assertEqual(json.loads(log.read_text()),{'type':'initialize','protocol':profiles.PROTOCOL})
        self.assertFalse((self.root/'local-agent-profiles.json').exists())
    def test_compatible_protocol_probe_and_literal_arguments_no_shell(self):
        for protocol in ['codex','claude','gemini']:
            with self.subTest(protocol=protocol):self.assertTrue(profiles.probe({**self.value,'protocol':protocol})['ok'])
        marker=self.root/'not-created'
        result=profiles.probe({**self.value,'protocol':'codex','args':['$(touch '+str(marker)+')',';touch '+str(marker)]})
        self.assertTrue(result['ok']);self.assertFalse(marker.exists())
    def test_mismatched_protocol_and_output_flood_are_rejected(self):
        for script,message in [('import json;print(json.dumps({"type":"ready","protocol":"wrong"}))','compatibility'),('print("x"*100000)','too much')]:
            self.fixture.write_text('#!/usr/bin/python3\n'+script+'\n');self.fixture.chmod(0o755)
            with self.subTest(message=message),self.assertRaisesRegex(RuntimeError,message):profiles.probe(self.value)
    def test_shutdown_terminates_an_active_probe_without_blocking_ui(self):
        import threading
        self.fixture.write_text('#!/usr/bin/python3\nimport time\ntime.sleep(30)\n');self.fixture.chmod(0o755)
        errors=[]
        def run():
            try:profiles.probe(self.value)
            except RuntimeError as error:errors.append(str(error))
        thread=threading.Thread(target=run);thread.start();start=time.monotonic()
        while profiles.ACTIVE_PROBE is None and time.monotonic()-start<2:time.sleep(.01)
        process=profiles.ACTIVE_PROBE;self.assertIsNotNone(process)
        profiles.shutdown();thread.join(3)
        self.assertFalse(thread.is_alive());self.assertIsNotNone(process.poll());self.assertTrue(errors)
        self.assertIsNone(profiles.ACTIVE_PROBE)

    def test_hung_probe_times_out_and_reaps_its_process(self):
        self.fixture.write_text('#!/usr/bin/python3\nimport time\ntime.sleep(30)\n');self.fixture.chmod(0o755)
        with patch.object(profiles,'PROBE_TIMEOUT',.2),self.assertRaisesRegex(RuntimeError,'timed out'):profiles.probe(self.value)
        self.assertIsNone(profiles.ACTIVE_PROBE)

    def test_profile_changes_separate_command_sessions_but_rename_does_not(self):
        first=profiles.normalize(self.value)
        self.assertEqual(profiles.fingerprint(first),profiles.fingerprint({**first,'name':'Another name'}))
        self.assertNotEqual(profiles.fingerprint(first),profiles.fingerprint({**first,'args':['different']}))
        self.assertNotEqual(profiles.fingerprint(first),profiles.fingerprint({**first,'protocol':'gemini'}))

if __name__=='__main__':unittest.main()
