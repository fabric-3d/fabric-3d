"""Exercise real HTTP, replay, auth, cancellation and main-thread dispatch."""
import importlib
from pathlib import Path
import sys
import threading
import time
import types
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from cloud_fake_server import FakeCloud, TOKEN

pkg = types.ModuleType('fabric_ui')
pkg.__path__ = [str(Path(__file__).parents[2] / 'scripts/startup/fabric_ui')]
sys.modules['fabric_ui'] = pkg
cloud = importlib.import_module('fabric_ui.cloud_connection')
sessions = importlib.import_module('fabric_ui.cloud_sessions')


class CloudSessions(unittest.TestCase):
    def test_thread_states_follow_job_identity_across_work_wait_stop_and_finish(self):
        a=SimpleNamespace(args={'sceneId':'monkey','agentBackend':'codex'},visual={'question':False},stopped=threading.Event())
        b=SimpleNamespace(args={'sceneId':'robot','agentBackend':'claude'},visual={'question':True},stopped=threading.Event())
        with patch.object(sessions,'JOBS',{'run-a':a,'run-b':b}):
            values=sessions.thread_states()
            self.assertEqual(values['monkey'],{'state':1,'detail':'Codex is working'})
            self.assertEqual(values['robot'],{'state':2,'detail':'Claude is waiting for your reply'})
            a.stopped.set();self.assertEqual(sessions.thread_states()['monkey']['state'],3)
            del sessions.JOBS['run-a'];self.assertNotIn('monkey',sessions.thread_states())
            sessions.JOBS.clear();self.assertEqual(sessions.thread_states(),{})

    def setUp(self):
        self.server = FakeCloud()
        cloud.configure(self.server.url, TOKEN)
    def tearDown(self):
        self.server.close()
        cloud.configure()

    def test_tool_catalog_accepts_list_without_relaxing_session_responses(self):
        import io
        catalog=b'[{"name":"image.generate"}]'
        client=sessions.Client()
        with patch.object(client,'open',side_effect=lambda *a,**kw:io.BytesIO(catalog)):
            self.assertEqual(client.request('/v1/tools'),[{'name':'image.generate'}])
            with self.assertRaisesRegex(ValueError,'Invalid cloud API response'):
                client.request('/v1/sessions')

    def test_discovery_tracks_agents_and_filters_private_resources(self):
        self.assertTrue(cloud.probe()['agents'])
        view = sessions.registry()
        self.assertTrue(view['agents'][0]['enabled'])
        self.assertNotIn('instructions', str(view))
        self.assertNotIn('private', str(view))
        self.assertNotIn(TOKEN, str(view))

    def test_rejection_missing_routes_and_redirects_do_not_look_connected(self):
        for field, text in [('deny', 'not authorized'), ('missing', 'not available'), ('redirect', 'HTTP 302')]:
            setattr(self.server, field, True)
            with self.assertRaisesRegex(RuntimeError, text):sessions.Client().request('/v1/desktop/agents')
            setattr(self.server, field, False)
        self.assertFalse(any(path == '/leaked' for _, path, _ in self.server.requests))

    def test_hello_maps_ui_fields_without_forwarding_credentials_or_native_blend(self):
        result = sessions.hello({'prompt': 'test', 'sceneId': 'scene', 'referenceApproved': True,
                                  'native': 'large blend', 'scene': 'large glb', 'fabricServer': {'token': TOKEN},
                                  'agent': 'all', 'agentEfforts': {'all': 'high'}})
        self.assertEqual(result['scene_id'], 'scene')
        self.assertTrue(result['reference_approved'])
        self.assertEqual(result['effort'], 'high')
        for secret in ['large blend', 'large glb', TOKEN]:self.assertNotIn(secret, str(result))

    def test_hello_advertises_only_native_probed_compression_support(self):
        args={'prompt':'test','glb_extensions':['untrusted'],'client_capabilities':{'glb_extensions':['untrusted']}}
        self.assertEqual(sessions.hello(args)['client_capabilities']['glb_extensions'],[])
        self.assertEqual(sessions.hello(args,('EXT_meshopt_compression',))['client_capabilities']['glb_extensions'],['EXT_meshopt_compression'])

    def run_job(self, stop=False, reconnect=False):
        seen, calls, result = [], [], {}
        thread = threading.get_ident()
        def execute(tool, args, scene, expected_revision=None):
            self.assertEqual(threading.get_ident(), thread)
            calls.append(tool)
            return {'output': 'fixture'}, False
        fake = types.ModuleType('fabric_ui.native_tools');fake.execute_cloud = execute
        fake.snapshot = lambda scene: {'meshes': [{'name': 'fixture'}]}
        job = sessions.Job({'jobId': 'fixture', 'prompt': 'Create a cube', 'progress': {'__fabric_channel__': 'fixture'}})
        def worker():
            try:result['value'] = job.run()
            except Exception as error:result['error'] = error
        self.server.drop_poll = reconnect
        with patch.dict(sys.modules, {'fabric_ui.native_tools': fake}), patch.object(pkg, 'native_tools', fake, create=True), patch.object(sessions, 'native_ready', return_value=True), patch.object(sessions, 'emit', side_effect=lambda channel, event: seen.append(event)):
            worker = threading.Thread(target=worker);worker.start()
            answered = False
            start = time.monotonic()
            while worker.is_alive() and time.monotonic() - start < 8:
                sessions.pump()
                if any(e['kind'] == 'cloud_question' for e in seen) and not answered:
                    answered = True
                    if stop:job.stopped.set()
                    else:job.message({'type': 'answer', 'id': 'question-1', 'result': {'answer': 'Keep cube'}})
                time.sleep(.005)
            worker.join(1)
        self.assertFalse(worker.is_alive())
        if 'error' in result:raise result['error']
        self.assertEqual(calls, ['import_asset'])
        self.assertEqual(len([e for e in seen if e['kind'] == 'cloud_question']), 1)
        return result['value']

    def test_real_session_round_trip_replays_without_executing_twice(self):
        self.assertEqual(self.run_job()['summary'], 'Created the native test cube.')
    def test_transient_poll_disconnect_resumes_same_session(self):
        self.assertEqual(self.run_job(reconnect=True)['summary'], 'Created the native test cube.')
        self.assertEqual(len(self.server.sessions), 1)
    def test_stop_preserves_result_and_cancels_remote_session(self):
        self.assertTrue(self.run_job(stop=True)['stopped'])
        self.assertTrue(next(iter(self.server.sessions.values()))['done'])
    def test_native_cursor_state_is_scoped_and_clears_on_stop(self):
        job=sessions.Job({'jobId':'cursor','agent':'all'},'scene-a')
        sessions.JOBS['cursor']=job
        try:
            job.update_visual(object='Cube',point=[1,2,3]);sessions.pump()
            self.assertEqual(sessions.visual_state('scene-a')['point'],[1,2,3])
            self.assertIsNone(sessions.visual_state('scene-b'))
            job.stopped.set();self.assertIsNone(sessions.visual_state('scene-a'))
        finally:sessions.JOBS.pop('cursor',None)


if __name__ == '__main__':unittest.main()
