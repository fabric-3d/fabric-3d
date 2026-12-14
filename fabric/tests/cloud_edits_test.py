"""Local coordinator → actual HTTP desktop session → native main-thread edit."""
import base64
import importlib
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from concurrent.futures import Future
from unittest.mock import patch
from cloud_fake_server import FakeCloud, IMAGE

pkg = types.ModuleType('fabric_ui')
pkg.__path__ = [str(Path(__file__).parents[2] / 'scripts/startup/fabric_ui')]
sys.modules['fabric_ui'] = pkg
cloud = importlib.import_module('fabric_ui.cloud_connection')
sessions = importlib.import_module('fabric_ui.cloud_sessions')
local = importlib.import_module('fabric_ui.local_agents')
edits = importlib.import_module('fabric_ui.cloud_edits')


class CloudEdits(unittest.TestCase):
    def setUp(self):
        self.server = FakeCloud()
        self.temp = tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.addCleanup(cloud.configure);self.addCleanup(self.server.close)
        self.events = [];self.calls = [];self.main = threading.get_ident()
        self.enterContext(patch.object(cloud, 'find_cli', return_value='/bin/false'))
        self.enterContext(patch.object(sessions, 'emit', side_effect=lambda _, event: self.events.append(event)))
        self.enterContext(patch.object(sessions, 'native_ready', return_value=True))
        self.enterContext(patch.object(sessions, 'wk_preview_needed', return_value=False))
        native = types.ModuleType('fabric_ui.native_tools')
        def execute(name, args, scene, revision=None):
            self.assertEqual(threading.get_ident(), self.main)
            self.calls.append((name, scene))
            if getattr(self, 'native_error', False):raise RuntimeError('Fixture native edit failed after changing the scene')
            return {'objects':['Cloud Fixture Cube']}, True
        native.execute_cloud = execute
        native.snapshot = lambda scene: {'native': {'saved': True}}
        modules = {'native_tools': native,
                   'autosave': types.SimpleNamespace(mark_scene=lambda _: None),
                   'workspace_state': types.SimpleNamespace(tick=lambda: None, describe=lambda _: {}),
                   'account_services': types.SimpleNamespace(event=lambda *_: None)}
        for name, value in modules.items():
            self.enterContext(patch.dict(sys.modules, {'fabric_ui.'+name:value}))
            self.enterContext(patch.object(pkg, name, value, create=True))
        self.job = local.LocalJob({'jobId':'parent','sceneId':'original-scene','agentBackend':'codex',
            'agent':'all','prompt':'Make the original asset','codexModel':'local-only-model',
            'conversation':[('You','Earlier request')], 'referenceApproved':True,
            'progress':{'__fabric_channel__':'original-chat'}}, None, Path(self.temp.name))

    def delegate(self, stop=False):
        result = {}
        def run():
            try:result['value'] = self.job.call('fabric_cloud_edit', {'prompt':'Edit this asset'})
            except Exception as error:result['error'] = error
        thread = threading.Thread(target=run);thread.start()
        answered = False;deadline = time.monotonic()+8
        while thread.is_alive() and time.monotonic()<deadline:
            sessions.pump()
            if not answered and any(event['kind']=='cloud_question' for event in self.events):
                answered = True
                self.assertIn('question-1', self.job.pending_questions)
                self.job.message({'type':'note','id':7,'message':'Preserve the original materials'})
                self.job.message({'type':'control','action':'cancel','id':'unused-job'})
                if stop:self.job.message({'type':'stop'})
                else:self.job.message({'type':'answer','id':'question-1','result':{'answer':'Keep cube'}})
            time.sleep(.005)
        if thread.is_alive():self.job.message({'type':'stop'})
        thread.join(2);self.assertFalse(thread.is_alive())
        sessions.pump()
        self.assertEqual(self.calls,[('import_asset',None)])
        return result

    def test_cloud_uses_same_context_questions_notes_and_actual_scene(self):
        self.job.message({'type':'note','id':3,'message':'Keep existing geometry'})
        result = self.delegate();self.assertNotIn('error',result,str(result.get('error')))
        value = result['value']
        self.assertTrue(value['scene_changed']);self.assertTrue(self.job.changed)
        self.assertNotIn('native',value)
        self.assertEqual(value['summary'],'Created the native test cube.')
        remote = next(iter(self.server.sessions.values()));hello = remote['hello']
        self.assertEqual(hello['scene_id'],'original-scene')
        self.assertEqual(hello['prompt'],'Edit this asset')
        self.assertEqual(hello['conversation'][-1],['You','Make the original asset'])
        self.assertTrue(hello['reference_approved'])
        self.assertNotIn('model',hello);self.assertNotIn('turn_time_s',hello)
        self.assertEqual([v['id'] for v in remote['messages'] if v['type']=='note'],[3,7])
        self.assertTrue(any(v['type']=='control' for v in remote['messages']))
        self.assertTrue(any(v['type']=='answer' for v in remote['messages']))
        for kind in ['stage','activity','cloud_question','briefing','notes_taken']:
            self.assertTrue(any(e['kind']==kind for e in self.events),kind)
        replay = self.job.call('fabric_cloud_edit', {'prompt':'Edit this asset'})
        self.assertTrue(replay['replayed']);self.assertEqual(len(self.server.sessions),1)

    def test_stop_cancels_cloud_and_retains_partial_native_changes(self):
        result = self.delegate(stop=True);self.assertNotIn('error',result,str(result.get('error')))
        value = result['value']
        self.assertTrue(value['stopped']);self.assertTrue(self.job.changed)
        self.assertTrue(next(iter(self.server.sessions.values()))['done'])
        saved = {}
        thread=threading.Thread(target=lambda:saved.update(self.job.finish(stopped=True)));thread.start()
        while thread.is_alive():sessions.pump();time.sleep(.005)
        self.assertEqual(saved['native'],{'saved':True});self.assertTrue(saved['stopped'])

    def test_cloud_failure_is_reported_without_local_fallback_or_duplicate_edit(self):
        self.native_error = True
        result = self.delegate()
        self.assertIn('native edit failed',str(result['error']))
        self.assertTrue(self.job.changed)
        with self.assertRaisesRegex(RuntimeError,'already failed'):
            self.job.call('fabric_cloud_edit',{'prompt':'Edit this asset'})
        self.assertEqual(len(self.server.sessions),1)

    def test_local_edit_tools_dispatch_without_cloud_delegation(self):
        names = ['execute_blender_code','blender_operator','blender_ui']
        self.assertTrue(set(names) <= {tool['name'] for tool in local.TOOLS})
        with patch.object(self.job,'native',return_value={'result':{'status':'local'}}) as native, \
                patch.object(edits,'run',side_effect=AssertionError('Unexpected cloud delegation')):
            for name in names:
                args = {'code':'result = 1'} if name=='execute_blender_code' else {}
                self.assertEqual(self.job.call(name,args),{'result':{'status':'local'}})
                native.assert_called_with(name,args)
        self.assertFalse(self.server.requests)

    def test_orchestration_rejection_does_not_disable_direct_models_or_local_tools(self):
        self.server.deny_agents=True;self.server.session_status=402
        def immediate(callback,ready=None):
            future=Future()
            try:future.set_result(callback())
            except Exception as error:future.set_exception(error)
            return future
        with patch.object(sessions,'on_main',side_effect=immediate),self.assertRaisesRegex(RuntimeError,'orchestration unavailable'):
            self.job.call('fabric_cloud_edit',{'prompt':'Specialized workflow'})
        schema=self.job.call('fabric_cloud_request',{'route':'/v1/tools/image.generate'})
        self.assertEqual(schema['name'],'image.generate')
        result=self.job.call('fabric_cloud_request',{'route':'/v1/jobs','method':'POST','payload':{'tool':'image.generate','arguments':{'prompt':'Fixture'}}})
        self.assertEqual(result['id'],'image-fixture')
        with patch.object(self.job,'native',return_value={'edited':True}):
            self.assertEqual(self.job.call('execute_blender_code',{'code':'result=1'}),{'edited':True})
        self.assertFalse(self.job.stopped.is_set());self.assertFalse(self.server.sessions)
        self.assertEqual(sum(path=='/v1/sessions' for _,path,_ in self.server.requests),1)

    def test_model_quota_is_still_enforced_once_and_local_edits_remain_available(self):
        from fabric_ui.cloud_auth import CloudError
        self.server.model_status=402
        with self.assertRaises(CloudError) as raised:
            self.job.call('fabric_cloud_request',{'route':'/v1/jobs','method':'POST','payload':{'tool':'image.generate','arguments':{'prompt':'Fixture'}}})
        self.assertEqual(raised.exception.status,402)
        self.assertEqual(sum(path=='/v1/jobs' for _,path,_ in self.server.requests),1)
        with patch.object(self.job,'native',return_value={'edited':True}):
            self.assertEqual(self.job.call('execute_blender_code',{'code':'result=1'}),{'edited':True})
        self.assertFalse(self.job.stopped.is_set())

    def test_large_original_request_and_references_are_preserved(self):
        self.job.args['prompt']='x'*16000
        encoded=base64.b64encode(IMAGE).decode()
        self.job.args['imageLibrary']=[{'id':'library-image','name':'reference.png','base64':encoded}]
        handle=self.job.images.register(IMAGE,'image/png','Generated.png')['id']
        self.job.args['attachments']=[{'name':'unrelated.png','data':encoded}]
        child=edits.Edit(self.job,'y'*12000,['library-image',handle,'reference.png'])
        self.assertEqual(len(child.args['prompt']),12000)
        self.assertEqual(child.args['conversation'][-1][1],'x'*16000)
        self.assertEqual(len(child.args['attachments']),2)
        self.assertEqual(child.args['attachments'][0]['data'],encoded)
        self.assertIs(child.images,self.job.images)
        self.assertEqual(child.args['imageLibrary'],[])
        self.assertNotIn('unrelated.png',[item['name'] for item in child.args['attachments']])

    def test_delegation_does_not_implicitly_send_images_or_geometry(self):
        encoded=base64.b64encode(IMAGE).decode()
        self.job.args.update(attachments=[{'name':'attached.png','data':encoded}],
            imageLibrary=[{'id':'old-image','name':'history.png','base64':encoded}])
        child=edits.Edit(self.job,'Run a specialized workflow',[])
        self.assertEqual(child.args['attachments'],[])
        self.assertEqual(child.args['imageLibrary'],[])
        hello=sessions.hello(child.args)
        self.assertNotIn('native',hello)
        self.assertNotIn('scene',hello)
        self.assertFalse(self.server.uploads)
        with self.assertRaises(ValueError):edits.Edit(self.job,'Use reference',['unknown-file'])

    def test_selected_disk_backed_attachment_is_retained_without_reading_others(self):
        item={'id':'mesh-input','name':'target.glb','local_file':'opaque-local-handle','sceneId':'original-scene'}
        self.job.args['attachments']=[item,{'name':'other.glb','data':'unused'}]
        child=edits.Edit(self.job,'Process only target.glb',['mesh-input'])
        self.assertEqual(child.args['attachments'],[item])
        self.assertIsNot(child.args['attachments'][0],item)

    def test_connecting_messages_are_queued_and_invalid_inputs_never_start_cloud(self):
        child=edits.Edit(self.job,'Edit',[])
        child.message({'type':'note','id':9,'message':'Queued while connecting'})
        child.session='fixture'
        with patch.object(sessions.Job,'message',return_value={'accepted':True}) as send:
            child.event({'type':'started'})
        send.assert_called_once_with({'type':'note','id':9,'message':'Queued while connecting'})
        for args in [{'prompt':''},{'prompt':'x'*12001},{'prompt':'Edit','artifacts':'bad'}]:
            with self.assertRaises(ValueError):self.job.call('fabric_cloud_edit',args)
        self.assertFalse(self.server.sessions)


if __name__=='__main__':unittest.main()
