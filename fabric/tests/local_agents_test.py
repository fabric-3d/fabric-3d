"""Real CLI process/stdio MCP round trips with protocol fixtures for local agents."""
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
        from cloud_fake_server import FakeCloud
        self.cloud_fixture = FakeCloud();self.cloud_fixture.auto_complete = True
        self.fixture = self.root / 'agent';self.fixture.write_bytes(FIXTURE.read_bytes());self.fixture.chmod(0o755)
    def tearDown(self):self.cloud_fixture.close();cloud.configure();self.temp.cleanup()
    def run_job(self, backend, stop=False, **extra):
        ready=patch.object(sessions,'native_ready',return_value=True)
        ready.start();self.addCleanup(ready.stop)
        events, calls, result = [], [], {}
        main = threading.get_ident()
        native = types.ModuleType('fabric_ui.native_tools')
        def execute(tool, args, scene):
            self.assertEqual(threading.get_ident(), main);calls.append(tool)
            return {'objects': [], 'output': 'fixture'}, False
        native.execute_cloud = lambda tool,args,scene,revision: execute(tool,args,scene)
        native.execute_local = execute;native.snapshot = lambda scene: {'meshes': []}
        args = {'jobId': 'job', 'sceneId': 'same-scene', 'agentBackend': backend, 'agent': 'all', 'prompt': 'Make a cube', 'progress': {'__fabric_channel__': 'events'}}
        args.update(extra)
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
        self.events = events
        self.assertEqual(calls, ['get_scene_info', 'execute_blender_code'])
        self.assertFalse(self.cloud_fixture.sessions, 'Ordinary local edits must not create cloud agent sessions')
        self.assertEqual(result['value']['stopped'], stop)
        self.assertIsNotNone(job.session)
        if not stop:
            self.assertTrue(any(e['kind'] == 'text-delta' and 'Connected' in e['text'] for e in events))
            self.assertTrue(any(e['kind'] == 'notes_taken' and e['ids'] == [1] for e in events))
            self.assertEqual(result['value']['summary'], 'Local CLI completed its native scene request.')
        return job
    def test_local_scene_edit_works_when_cloud_requests_are_rejected(self):
        self.cloud_fixture.deny = True
        self.run_job('codex')
        self.assertFalse(self.cloud_fixture.requests)

    def test_codex_stdio_tools_question_reply_and_resume(self):
        log = self.root / 'args.jsonl'
        with patch.dict(os.environ, {'FABRIC_FIXTURE_ARGS': str(log)}):
            self.run_job('codex');self.run_job('codex')
        records = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertNotIn('resume', records[0]['args'])
        self.assertIn('resume', records[1]['args'])
        self.assertIn('fixture-thread', records[1]['args'])

    def test_codex_reconnect_keeps_process_and_native_calls_running_until_completion(self):
        with patch.dict(os.environ, {'FABRIC_CODEX_RECONNECT':'1'}):
            job=self.run_job('codex')
        self.assertTrue(job.codex_complete)
        self.assertIsNone(job.codex_error)
        self.assertEqual(job.usage, {'total_tokens':15,'cached_input_tokens':0})
        self.assertTrue(any(e['kind']=='activity' and 'Reconnecting... 2/5' in e['message'] for e in self.events))

    def test_codex_terminal_failure_and_unconfirmed_exits_never_report_success(self):
        for flags,expected in [({'FABRIC_CODEX_FAILED':'1'},'reconnect attempts exhausted'),
                               ({'FABRIC_CODEX_NO_COMPLETION':'1'},'before confirming completion'),
                               ({'FABRIC_CODEX_NO_COMPLETION':'1','FABRIC_CODEX_EXIT_ERROR':'1'},'exited unsuccessfully'),
                               ({'FABRIC_CODEX_EXIT_ERROR':'1'},'exited unsuccessfully'),
                               ({'FABRIC_CODEX_RECONNECT':'1','FABRIC_CODEX_NO_COMPLETION':'1'},'Reconnecting')]:
            with self.subTest(flags=flags),patch.dict(os.environ,flags),self.assertRaisesRegex(RuntimeError,expected):
                self.run_job('codex')
        saved=next(self.root.glob('local-agents/*/codex/session-*.json'))
        self.assertEqual(json.loads(saved.read_text())['id'],'fixture-thread')

    def test_codex_retry_resumes_session_from_a_failed_first_turn(self):
        log=self.root/'retry.jsonl'
        with patch.dict(os.environ,{'FABRIC_FIXTURE_ARGS':str(log)}):
            with patch.dict(os.environ,{'FABRIC_CODEX_FAILED':'1'}),self.assertRaisesRegex(RuntimeError,'exhausted'):
                self.run_job('codex')
            self.run_job('codex')
        records=[json.loads(line) for line in log.read_text().splitlines()]
        self.assertNotIn('resume',records[0]['args'])
        self.assertIn('fixture-thread',records[1]['args'])

    def test_oversized_codex_history_starts_fresh_without_changing_saved_scene_or_history(self):
        from fabric_ui.local_context import HISTORY_LIMIT
        import hashlib
        home=self.root/'codex-home';history=home/'sessions/2026/12/09/rollout-test-fixture-thread.jsonl'
        log=self.root/'recovery.jsonl'
        with patch.dict(os.environ,{'CODEX_HOME':str(home),'FABRIC_FIXTURE_ARGS':str(log)}):
            job=self.run_job('codex')
            history.parent.mkdir(parents=True)
            history.write_text(json.dumps({'timestamp':'2026-12-09T00:00:00Z','type':'response_item',
                'payload':{'type':'message','content':'x'*(HISTORY_LIMIT+1000)}})+'\n')
            digest=hashlib.sha256(history.read_bytes()).hexdigest()
            original=json.loads(job.session_file.read_text())
            conversation=[['You','Build an apartment from these references'],['Fabric','Prepared ten reference views.']]
            conversation += [['You','Continue'],['Fabric',"This didn't finish: Reconnecting..."]]*20
            job=self.run_job('codex',conversation=conversation)
            self.assertEqual(hashlib.sha256(history.read_bytes()).hexdigest(),digest)
            archived=job.session_file.with_suffix('.previous')/'fixture-thread.json'
            self.assertEqual(json.loads(archived.read_text()),original)
            self.assertIn('fixture-thread',json.loads(job.session_file.read_text())['previous_sessions'])
            records=[json.loads(line) for line in log.read_text().splitlines()]
            self.assertNotIn('resume',records[1]['args'])
            self.assertIn('session_recovery',records[1]['prompt'])
            self.assertIn('Prepared ten reference views.',records[1]['prompt'])
            self.assertTrue(any(e['kind']=='activity' and 'Restoring agent context' in e['message'] for e in self.events))

    def acp_profile(self,protocol='antigravity'):
        from fabric_ui import local_profiles
        self.fixture.write_bytes(Path(__file__).with_name('local_acp_fixture.py').read_bytes());self.fixture.chmod(0o755)
        return local_profiles.save(self.root,{'name':'Antigravity','protocol':protocol,'executable':str(self.fixture),'args':[],'model':''})

    def test_antigravity_acp_tools_images_resume_and_bundled_bridge_arguments(self):
        from cloud_fake_server import IMAGE
        import base64
        profile=self.acp_profile();log=self.root/'acp.jsonl'
        with patch.dict(os.environ,{'FABRIC_FIXTURE_ARGS':str(log),'FABRIC_ATTACHMENT_FIXTURE':'1'}):
            for _ in range(2):
                job=self.run_job('custom_local',localAgent=profile['id'],localModel='fixture-model',attachments=[{'name':'reference.png','data':base64.b64encode(IMAGE).decode()}])
                self.assertNotIn('REPLAYED HISTORY',job.summary)
        requests=[json.loads(line) for line in log.read_text().splitlines()]
        self.assertTrue(all(r['args']==['acp'] for r in requests))
        self.assertEqual(sum(r['request']['method']=='session/new' for r in requests),1)
        self.assertEqual(sum(r['request']['method']=='session/load' for r in requests),1)
        self.assertTrue(any(r['request']['method']=='session/set_config_option' for r in requests))
        self.assertFalse(list(self.root.glob('local-agents/*/*/bridge-*.json')))

    def test_antigravity_stop_and_failures_do_not_report_success(self):
        profile=self.acp_profile();self.run_job('custom_local',stop=True,localAgent=profile['id'])
        for flag,expected in [('FABRIC_ACP_BAD_VERSION','Unsupported ACP'),('FABRIC_ACP_NO_COMPLETION','disconnected'),('FABRIC_ACP_FAILURE','did not complete')]:
            with self.subTest(flag=flag),patch.dict(os.environ,{flag:'1'}),self.assertRaisesRegex(RuntimeError,expected):
                self.run_job('custom_local',localAgent=profile['id'])

    def test_acp_profile_probe_never_starts_a_session(self):
        from fabric_ui import local_profiles
        for protocol in ['antigravity','acp']:
            profile=self.acp_profile(protocol);log=self.root/(protocol+'.jsonl')
            with patch.dict(os.environ,{'FABRIC_FIXTURE_ARGS':str(log)}):
                self.assertTrue(local_profiles.probe({k:v for k,v in profile.items() if k!='available'})['ok'])
            requests=[json.loads(line)['request']['method'] for line in log.read_text().splitlines()]
            self.assertEqual(requests,['initialize'])

    def test_acp_permission_requires_user_choice_and_does_not_grant_always(self):
        from fabric_ui.local_acp import Client
        for answer,selected in [('Allow once','allow'),('Reject','deny'),('unexpected',None)]:
            job=types.SimpleNamespace(session='session',call=lambda name,args,answer=answer:{'answer':answer})
            client=types.SimpleNamespace(live=True,job=job)
            params={'sessionId':'session','toolCall':{'title':'Run tool','rawInput':{'command':'echo test'}},
                'options':[{'kind':'allow_once','name':'Allow once','optionId':'allow'},{'kind':'reject_once','name':'Reject','optionId':'deny'},{'kind':'allow_always','name':'Always allow','optionId':'always'}]}
            value=Client.permission(client,params)['outcome']
            self.assertEqual(value,{'outcome':'selected','optionId':selected} if selected else {'outcome':'cancelled'})
    def test_claude_stdio_tools_question_reply_and_resume(self):
        log = self.root / 'args.jsonl'
        with patch.dict(os.environ, {'FABRIC_FIXTURE_ARGS': str(log)}):
            self.run_job('claude');self.run_job('claude')
        records = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertIn('--resume', records[1]['args'])
    def test_gemini_stdio_tools_images_question_reply_and_resume(self):
        from cloud_fake_server import IMAGE
        import base64
        log = self.root / 'args.jsonl'
        with patch.dict(os.environ, {'FABRIC_FIXTURE_ARGS': str(log), 'FABRIC_ATTACHMENT_FIXTURE': '1'}):
            for _ in range(2):
                job = self.run_job('gemini', geminiModel='gemini-test-model',
                    attachments=[{'name': 'reference.png', 'data': base64.b64encode(IMAGE).decode()}])
                self.assertEqual(job.usage, {'total_tokens': 15, 'cached_input_tokens': 2})
                self.assertFalse((job.folder/'.gemini/settings.json').exists())
                self.assertFalse(list(job.folder.glob('bridge-*.json')))
        records = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertNotIn('--resume', records[0]['args'])
        self.assertIn('--resume', records[1]['args'])
        self.assertIn('fixture-thread', records[1]['args'])
        self.assertEqual(records[1]['args'][records[1]['args'].index('--model')+1], 'gemini-test-model')
        self.assertIn('reference.png', records[0]['prompt'])
        self.assertEqual(records[0]['settings']['tools']['core'], [])

    def test_gemini_failed_result_is_not_a_successful_chat(self):
        with patch.dict(os.environ, {'FABRIC_GEMINI_ERROR': '1'}):
            with self.assertRaisesRegex(RuntimeError, 'Fixture account rejected'):self.run_job('gemini')
        self.assertFalse(list(self.root.glob('local-agents/*/gemini/.gemini/settings.json')))
        self.assertFalse(list(self.root.glob('local-agents/*/gemini/bridge-*.json')))

    def test_gemini_streams_turns_and_ignores_user_messages(self):
        with patch.object(cloud, 'find_cli', return_value=str(self.fixture)), patch.object(sessions, 'emit') as emit:
            job = local.LocalJob({'jobId': 'parser', 'agentBackend': 'gemini', 'sceneId': 'parser'}, None, self.root)
            job.parse({'type': 'init', 'session_id': 'gemini-session'})
            job.parse({'type': 'message', 'role': 'user', 'content': 'Do not echo me'})
            self.assertEqual(job.summary, '')
            for text in ['One ', 'reply']:
                job.parse({'type': 'message', 'role': 'assistant', 'content': text, 'delta': True})
            self.assertEqual(job.summary, 'One reply')
            job.parse({'type': 'tool_use'})
            job.parse({'type': 'tool_result'})
            job.parse({'type': 'message', 'role': 'assistant', 'content': 'Final reply', 'delta': True})
            self.assertEqual(job.summary, 'Final reply');self.assertEqual(job.stream_turn, 1)
            job.parse({'type': 'error', 'severity': 'warning', 'message': 'Retrying'})
            self.assertFalse(job.gemini_complete)
            with self.assertRaisesRegex(RuntimeError, 'Account rejected'):
                job.parse({'type': 'error', 'severity': 'error', 'message': 'Account rejected'})
            self.assertEqual(job.session, 'gemini-session')

    def test_gemini_default_model_and_no_unsupported_effort_flag(self):
        args = local.launch_args('gemini', '/bin/gemini', self.root, self.root/'bridge.json', effort='high')
        self.assertNotIn('--model', args);self.assertNotIn('--effort', args)
        self.assertNotIn('--yolo', args)
        self.assertEqual(args[args.index('--approval-mode')+1], 'default')
        with self.assertRaisesRegex(ValueError, 'Unsupported'):
            local.launch_args('unknown', '/bin/unknown', self.root, self.root/'bridge.json')

    def test_only_gemini_installed_still_has_local_registry_and_service_status(self):
        from fabric_ui.ui_commands import dispatch
        with patch.object(cloud, 'find_cli', side_effect=lambda name: str(self.fixture) if name=='gemini' else None), patch.object(cloud, 'status', return_value={}):
            self.assertEqual(local.registry_fallback({'agents': [], 'error': 'Cloud unavailable'})['source'], 'local')
            status = dispatch({'command': 'service_status'}, self.root)
        self.assertTrue(status['gemini']);self.assertFalse(status['claude']);self.assertFalse(status['codex'])

    def test_custom_adapter_tools_images_resume_and_separate_sessions(self):
        from fabric_ui import local_profiles
        from cloud_fake_server import IMAGE
        import base64
        profile=local_profiles.save(self.root,{'name':'My agent','protocol':'fabric','executable':str(self.fixture),'args':[]})
        log=self.root/'custom.jsonl'
        with patch.dict(os.environ,{'FABRIC_FIXTURE_ARGS':str(log),'FABRIC_ATTACHMENT_FIXTURE':'1'}):
            first=self.run_job('custom_local',localAgent=profile['id'],localModel='custom-model',attachments=[{'name':'reference.png','data':base64.b64encode(IMAGE).decode()}])
            second=self.run_job('custom_local',localAgent=profile['id'],localModel='custom-model',attachments=[{'name':'reference.png','data':base64.b64encode(IMAGE).decode()}])
        records=[json.loads(line) for line in log.read_text().splitlines()]
        self.assertIsNone(records[0]['request']['resume']);self.assertEqual(records[1]['request']['resume'],'fixture-thread')
        self.assertEqual(records[0]['request']['model'],'custom-model')
        self.assertEqual(first.display_name,'My agent');self.assertTrue(first.adapter_complete)
        changed=local_profiles.save(self.root,{**{k:v for k,v in profile.items() if k!='available'},'args':['--wrapper-setting']})
        with patch.object(cloud,'find_cli',return_value=str(self.fixture)):
            different=local.LocalJob({'jobId':'changed','sceneId':'same-scene','agentBackend':'custom_local','localAgent':changed['id']},None,self.root)
        self.assertNotEqual(second.folder,different.folder)
        stopped=self.run_job('custom_local',stop=True,localAgent=profile['id'])
        self.assertIsNotNone(stopped.process.poll())

    def test_custom_compatible_profiles_reuse_each_builtin_protocol(self):
        from fabric_ui import local_profiles
        for protocol in ['codex','claude','gemini']:
            profile=local_profiles.save(self.root,{'name':'Custom '+protocol,'protocol':protocol,'executable':str(self.fixture),'args':[]})
            with self.subTest(protocol=protocol):self.run_job('custom_local',localAgent=profile['id'])

    def test_custom_adapter_requires_matching_protocol_and_success(self):
        from fabric_ui import local_profiles
        profile=local_profiles.save(self.root,{'name':'Custom','protocol':'fabric','executable':str(self.fixture)})
        job=local.LocalJob({'jobId':'custom','sceneId':'same-scene','agentBackend':'custom_local','localAgent':profile['id']},None,self.root)
        with self.assertRaisesRegex(RuntimeError,'confirm'):job.parse({'type':'text','text':'premature'})
        with self.assertRaisesRegex(RuntimeError,'protocol'):job.parse({'type':'ready','protocol':'other'})
        job.parse({'type':'ready','protocol':local_profiles.PROTOCOL})
        with self.assertRaisesRegex(RuntimeError,'failed'):job.parse({'type':'result','status':'failed'})
        with self.assertRaisesRegex(ValueError,'session'):job.parse({'type':'session','id':'../../outside'})
        with self.assertRaisesRegex(RuntimeError,'Unknown'):job.parse({'type':'execute_python','code':'bad'})
        self.assertFalse(job.adapter_complete)

    def test_stop_terminates_all_local_agents(self):
        for backend in ['codex', 'claude', 'gemini']:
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
        image=self.root/'to-upload.png';image.write_bytes(IMAGE)
        with patch.dict(os.environ,{'FABRIC_UPLOAD_FIXTURE':str(image)}):self.run_job('codex')
        self.assertEqual(self.cloud_fixture.uploads,[{'name':'reference.png','data':IMAGE,'mime':'image/png'}])
    def test_local_registry_works_when_cloud_rejects_agents(self):
        with patch.object(cloud, 'find_cli', return_value=str(self.fixture)):
            view = local.registry_fallback({'agents': [], 'error': 'Cloud rejected public agents'})
        self.assertTrue(view['agents'][0]['enabled'])
        self.assertEqual(view['source'], 'local')
        self.assertNotIn('error', view)

    def test_large_local_model_import_and_upload_use_paths_not_inline_bytes(self):
        from fabric_ui import local_files
        entry=local_files.command(self.root,'local_attachment_begin',{'sceneId':'large-scene','name':'large.glb','size':50_000_001})
        part=local_files.folder(self.root,'large-scene',entry['local_file'])/'upload.part'
        with part.open('r+b') as stream:stream.truncate(50_000_001)
        entry=local_files.command(self.root,'local_attachment_finish',{'sceneId':'large-scene','local_file':entry['local_file']})
        with patch.object(cloud,'find_cli',return_value=str(self.fixture)),patch.object(sessions,'emit'):
            job=local.LocalJob({'jobId':'large','sceneId':'large-scene','agentBackend':'codex','attachments':[entry]},None,self.root)
            path=local_files.resolve(self.root,'large-scene',entry)
            with patch.object(job,'native',return_value={'objects':['Imported mesh']}) as native:
                job.call('import_attachment',{'name':'large.glb'})
                native.assert_called_once_with('import_asset',{'local_path':str(path)})
            with patch.object(job.client,'upload_file',return_value={'id':'uploaded-model'}) as upload:
                self.assertEqual(job.call('upload_artifact',{'name':'large.glb'})['id'],'uploaded-model')
                self.assertEqual(upload.call_args.args[1],path)

    def test_native_render_waits_and_only_its_verified_export_can_be_displayed(self):
        from concurrent.futures import Future
        from cloud_fake_server import IMAGE
        output=self.root/'rendered-export.png';output.write_bytes(IMAGE)
        neighbor=self.root/'unrelated.png';neighbor.write_bytes(IMAGE)
        fake_render=types.ModuleType('fabric_ui.native_render')
        fake_native=types.ModuleType('fabric_ui.native_tools');fake_native.execute_local=lambda *args:None
        fake_render.command=lambda *args:{'id':'render-fixture','state':'complete','path':str(output),'progress':1}
        def on_main(callback):
            future=Future();future.set_result(callback());return future
        with patch.object(cloud,'find_cli',return_value=str(self.fixture)),\
             patch.dict(sys.modules,{'fabric_ui.native_render':fake_render,'fabric_ui.native_tools':fake_native}),\
             patch.object(pkg,'native_render',fake_render,create=True),\
             patch.object(pkg,'native_tools',fake_native,create=True),\
             patch.object(sessions,'on_main',side_effect=on_main),patch.object(sessions,'emit'):
            job=local.LocalJob({'jobId':'render','sceneId':'same-scene','agentBackend':'codex','agent':'all'},None,self.root)
            job.execute_native=lambda *args:{'result':{'id':'render-fixture','state':'running'}}
            value=job.native('render_scene',{})
            self.assertEqual(value['result']['state'],'complete')
            self.assertEqual(job.render_outputs,{output.resolve()})
            self.assertTrue(job.call('show_image',{'path':str(output)})['displayed'])
            with self.assertRaises(ValueError):job.call('show_image',{'path':str(neighbor)})

    def test_main_queue_defers_scene_work_without_blocking_status_or_cancel(self):
        calls=[];allowed=False
        delayed=sessions.on_main(lambda:calls.append('scene'),ready=lambda:allowed)
        cancelled=sessions.on_main(lambda:calls.append('must not run'),ready=lambda:allowed)
        cancelled.cancel()
        immediate=sessions.on_main(lambda:calls.append('status'))
        sessions.pump()
        self.assertEqual(calls,['status']);self.assertTrue(immediate.done());self.assertFalse(delayed.done())
        allowed=True;sessions.pump()
        self.assertEqual(calls,['status','scene']);self.assertTrue(delayed.done())

    def test_cancelled_native_render_never_becomes_a_displayable_success(self):
        from concurrent.futures import Future
        fake_render=types.ModuleType('fabric_ui.native_render')
        fake_native=types.ModuleType('fabric_ui.native_tools');fake_native.execute_local=lambda *args:None
        calls=[]
        def cancel(name,*args):
            calls.append(name);return {'id':'render-fixture','state':'cancelled','message':'Render cancelled'}
        fake_render.command=cancel
        def on_main(callback):
            future=Future();future.set_result(callback());return future
        with patch.object(cloud,'find_cli',return_value=str(self.fixture)),\
             patch.dict(sys.modules,{'fabric_ui.native_render':fake_render,'fabric_ui.native_tools':fake_native}),\
             patch.object(pkg,'native_render',fake_render,create=True),\
             patch.object(pkg,'native_tools',fake_native,create=True),\
             patch.object(sessions,'on_main',side_effect=on_main),patch.object(sessions,'emit'):
            job=local.LocalJob({'jobId':'render','sceneId':'same-scene','agentBackend':'codex'},None,self.root)
            job.stopped.set();job.execute_native=lambda *args:{'result':{'id':'render-fixture','state':'running'}}
            self.assertIn('error',job.native('render_scene',{}))
            self.assertEqual(calls,['cancel_render']);self.assertEqual(job.render_outputs,set())


if __name__ == '__main__':unittest.main()
