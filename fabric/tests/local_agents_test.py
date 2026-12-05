"""Real CLI process/stdio MCP round trips with protocol fixtures for both agents."""
from pathlib import Path
import importlib
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

pkg = types.ModuleType('fabric_ui');pkg.__path__ = [str(Path(__file__).parents[2] / 'scripts/startup/fabric_ui')]
sys.modules['fabric_ui'] = pkg
cloud = importlib.import_module('fabric_ui.cloud_connection')
sessions = importlib.import_module('fabric_ui.cloud_sessions')
local = importlib.import_module('fabric_ui.local_agents')
FIXTURE = Path(__file__).with_name('local_cli_fixture.py')


class LocalAgents(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory();self.root = Path(self.temp.name)
        self.fixture = self.root / 'agent';self.fixture.write_bytes(FIXTURE.read_bytes());self.fixture.chmod(0o755)
    def tearDown(self):self.temp.cleanup()
    def run_job(self, backend, stop=False):
        events, calls, result = [], [], {}
        main = threading.get_ident()
        native = types.ModuleType('fabric_ui.native_tools')
        def execute(tool, args, scene):
            self.assertEqual(threading.get_ident(), main);calls.append(tool)
            return {'objects': [], 'output': 'fixture'}, False
        native.execute_local = execute;native.snapshot = lambda scene: {'meshes': []}
        args = {'jobId': 'job', 'sceneId': 'same-scene', 'agentBackend': backend, 'agent': 'all', 'prompt': 'Make a cube', 'progress': {'__fabric_channel__': 'events'}}
        with patch.object(cloud, 'find_cli', return_value=str(self.fixture)), patch.dict(sys.modules, {'fabric_ui.native_tools': native}), patch.object(pkg, 'native_tools', native, create=True), patch.object(sessions, 'emit', side_effect=lambda channel, event: events.append(event)):
            job = local.LocalJob(args, None, self.root)
            def work():
                try:result['value'] = job.run()
                except Exception as error:result['error'] = error
            thread = threading.Thread(target=work);thread.start()
            answered = False;start = time.monotonic()
            while thread.is_alive() and time.monotonic() - start < 12:
                sessions.pump()
                if not answered and any(e['kind'] == 'cloud_question' for e in events):
                    event = next(e for e in events if e['kind'] == 'cloud_question');answered = True
                    job.message({'type': 'note', 'id': 1, 'message': 'Preserve other objects.'})
                    if stop:job.message({'type': 'stop'})
                    else:job.message({'type': 'answer', 'id': event['id'], 'result': {'answer': 'Keep cube'}})
                time.sleep(.005)
            if thread.is_alive():job.message({'type': 'stop'})
            thread.join(3)
            self.assertFalse(thread.is_alive())
        if 'error' in result:raise result['error']
        self.assertEqual(calls, ['get_scene_info', 'execute_blender_code'])
        self.assertEqual(result['value']['stopped'], stop)
        self.assertIsNotNone(job.session)
        if not stop:
            self.assertTrue(any(e['kind'] == 'text-delta' and 'Connected' in e['text'] for e in events))
            self.assertTrue(any(e['kind'] == 'notes_taken' and e['ids'] == [1] for e in events))
            self.assertEqual(result['value']['summary'], 'Local CLI completed its native scene request.')
        return job
    def test_codex_stdio_tools_question_reply_and_resume(self):
        log = self.root / 'args.jsonl'
        with patch.dict(os.environ, {'FABRIC_FIXTURE_ARGS': str(log)}):
            self.run_job('codex');self.run_job('codex')
        records = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertNotIn('resume', records[0]['args'])
        self.assertIn('resume', records[1]['args'])
        self.assertIn('fixture-thread', records[1]['args'])
    def test_claude_stdio_tools_question_reply_and_resume(self):
        log = self.root / 'args.jsonl'
        with patch.dict(os.environ, {'FABRIC_FIXTURE_ARGS': str(log)}):
            self.run_job('claude');self.run_job('claude')
        records = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertIn('--resume', records[1]['args'])
    def test_stop_terminates_local_codex_and_claude(self):
        for backend in ['codex', 'claude']:
            with self.subTest(backend=backend):
                job = self.run_job(backend, stop=True)
                self.assertIsNotNone(job.process.poll())
    def test_builtin_codex_generation_is_collected_without_a_cloud_artifact(self):
        from cloud_fake_server import IMAGE
        image=self.root/'produced.png';image.write_bytes(IMAGE)
        events=[]
        from fabric_ui.image_artifacts import Images
        register=Images.register
        def capture(owner,*args,**kwargs):
            value=register(owner,*args,**kwargs)
            if value and value.get('role')=='generated':events.append(value)
            return value
        with patch.dict(os.environ,{'CODEX_HOME':str(self.root/'codex-home'),'FABRIC_RUNTIME_IMAGE':str(image)}),patch.object(Images,'register',capture):
            self.run_job('codex')
        self.assertEqual(len(events),1)
        import base64
        self.assertEqual(base64.b64decode(events[0]['base64']),IMAGE)
    def test_cli_mcp_upload_sends_reference_bytes_with_name_query(self):
        from cloud_fake_server import FakeCloud,IMAGE,TOKEN
        server=FakeCloud();image=self.root/'to-upload.png';image.write_bytes(IMAGE)
        cloud.configure(server.url,TOKEN)
        try:
            with patch.dict(os.environ,{'FABRIC_UPLOAD_FIXTURE':str(image)}):self.run_job('codex')
            self.assertEqual(server.uploads,[{'name':'reference.png','data':IMAGE,'mime':'image/png'}])
        finally:server.close();cloud.configure()
    def test_local_registry_works_when_cloud_rejects_agents(self):
        with patch.object(cloud, 'find_cli', return_value=str(self.fixture)):
            view = local.registry_fallback({'agents': [], 'error': 'Cloud rejected public agents'})
        self.assertTrue(view['agents'][0]['enabled'])
        self.assertEqual(view['source'], 'local')
        self.assertNotIn('error', view)


if __name__ == '__main__':unittest.main()
