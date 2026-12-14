"""Setup diagnostics: real tool contract, no duplicate submission, bounded wait."""
import base64
import importlib
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
setup=importlib.import_module('fabric_ui.setup_checks')
agents=importlib.import_module('fabric_ui.local_agents')
CloudError=importlib.import_module('fabric_ui.cloud_auth').CloudError
from cloud_fake_server import IMAGE


class FakeJob:
    instances=[]
    mode='image'
    def __init__(self,args,*a,**kw):
        self.args=args;self.stopped=threading.Event();self.images=types.SimpleNamespace(items={});self.calls=[]
        self.instances.append(self)
    def message(self,value):self.stopped.set()
    def call(self,name,args):self.calls.append((name,args));return {'ok':True}
    def run(self):
        if self.mode=='hang':self.stopped.wait(2);return {'stopped':True}
        if self.mode=='claim':return {'summary':'Image generated!'}
        if self.mode=='awaiting_budget':return {'summary':'Cloud usage exhausted.','task_status':'awaiting_budget'}
        if self.mode in {'text','cloud'}:
            if self.mode=='cloud':self.call('fabric_cloud_request',{'route':'/v1/tools'})
            return {'summary':'test-nonce'}
        if self.mode=='tool_error':
            try:self.call('fabric_cloud_request',{'method':'POST','route':'/v1/jobs','payload':{'tool':setup.IMAGE_TOOL,'arguments':{'prompt':'circle'}}})
            except RuntimeError:pass
            return {'summary':'The cloud rejected this request.'}
        self.call('fabric_cloud_request',{'method':'POST','route':'/v1/jobs','payload':{'tool':setup.IMAGE_TOOL,'arguments':{'prompt':'circle','size':'512x512'}}})
        self.images.items={'test':{'base64':base64.b64encode(IMAGE).decode(),'mime':'image/png','role':'image'}}
        return {'summary':'done'}


class SetupChecks(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.manager=setup.Manager(self.temp.name);self.manager.run_id='setup-test';self.manager.agent='generalist'
        self.manager.still_owned=lambda:None
        self.manager.choices={'codex':{'choice':{'backend':'codex'}}}
        self.schema_requests=[]
        def public_schema(route):
            self.schema_requests.append(route)
            if route!='/v1/tools/image.generate':raise RuntimeError('HTTP 404: Tool not found.')
            return {'name':'image.generate','input_schema':{'properties':{'prompt':{'type':'string'}}}}
        self.manager.client=types.SimpleNamespace(request=public_schema)
        FakeJob.instances=[];FakeJob.mode='image'
    def test_current_server_tool_is_allowed_once_and_other_writes_are_rejected(self):
        self.assertTrue(setup.approve_image_request('image',False,'/v1/jobs','POST',{'tool':'image.generate','arguments':{'prompt':'circle'}}))
        for phase,submitted,route,payload in [('text',False,'/v1/jobs',{'tool':setup.IMAGE_TOOL}),('image',True,'/v1/jobs',{'tool':setup.IMAGE_TOOL}),('image',False,'/v1/jobs',{'tool':'execute_blender_code'}),('image',False,'/v1/jobs',{'tool':'model.modal.generate_image','arguments':{'prompt':'circle'}}),('image',False,'/v1/jobs',{'tool':setup.IMAGE_TOOL,'input':{'prompt':'circle'}}),('image',False,'/v1/images',{}),('image',False,'/v1/jobs?retry=true',{'tool':setup.IMAGE_TOOL})]:
            with self.subTest(route=route,phase=phase,submitted=submitted),self.assertRaises(ValueError):setup.approve_image_request(phase,submitted,route,'POST',payload)
    def test_welcomed_guest_cannot_complete_required_account_setup(self):
        auth=types.SimpleNamespace(me=lambda:{'id':'guest','guest':True},url='https://example.test')
        with patch.object(setup.account_services,'session',return_value=auth):state=self.manager.discover()
        self.assertFalse(state['complete']);self.assertEqual(state['checks']['account']['state'],'failed')
        self.assertIn('Sign in with Google',state['error']);self.assertEqual(state['choices'],[])
        self.manager.auth=auth
        with self.assertRaisesRegex(RuntimeError,'Sign in with Google'):setup.Manager.still_owned(self.manager)
    def test_finish_revalidates_signed_in_account_even_with_saved_complete_checks(self):
        me={'id':'member','guest':False};url='https://example.test'
        self.manager.auth=types.SimpleNamespace(me=lambda:me,url=url)
        self.manager.owner=self.manager.identity(me,url)
        del self.manager.still_owned
        self.manager.update(selected='codex',complete=True)
        for key in setup.KEYS:self.manager.check(key,'passed')
        with patch.object(setup.cloud_connection,'connection',return_value=(url,None)):
            self.assertEqual(self.manager.finish(),{'backend':'codex'})
            me['id']='another-account'
            with self.assertRaisesRegex(RuntimeError,'account or server changed'):self.manager.finish()
            me.update(id='member',guest=True)
            with self.assertRaisesRegex(RuntimeError,'Sign in with Google'):self.manager.finish()
    def test_codex_image_probe_accepts_actual_artifact_and_supplies_schema(self):
        with patch.object(agents,'LocalJob',FakeJob):self.manager.probe('codex','image','test-nonce',Path(self.temp.name))
        job=FakeJob.instances[-1]
        self.assertEqual(self.schema_requests,['/v1/tools/image.generate'])
        self.assertEqual(len(job.calls),1);self.assertEqual(job.calls[0][1]['payload']['tool'],'image.generate')
        self.assertIn('\"arguments\":',job.args['prompt']);self.assertNotIn('and input containing',job.args['prompt']);self.assertIn('Tool schema:',job.args['prompt']);self.assertEqual(job.args['turnTimeS'],180)
        self.assertIn('\"route\": \"/v1/jobs\"',job.args['prompt'])
        self.assertIn('\"payload\":',job.args['prompt'])
    def test_local_text_probe_never_depends_on_a_cloud_tool_or_schema(self):
        FakeJob.mode='text'
        with patch.object(agents,'LocalJob',FakeJob):self.manager.probe('codex','text','test-nonce',Path(self.temp.name))
        self.assertEqual(FakeJob.instances[-1].calls,[]);self.assertEqual(self.schema_requests,[])
    def test_cloud_access_probe_verifies_the_actual_mcp_read_without_generation(self):
        FakeJob.mode='cloud'
        with patch.object(agents,'LocalJob',FakeJob):result=self.manager.probe('codex','cloud','test-nonce',Path(self.temp.name))
        self.assertTrue(result['cloud_called']);self.assertEqual(FakeJob.instances[-1].calls,[('fabric_cloud_request',{'route':'/v1/tools'})])
        self.assertEqual(self.schema_requests,[])
    def test_cloud_image_probe_uses_the_same_public_capability(self):
        self.manager.choices['fabric_cloud']={'choice':{'backend':'fabric_cloud'}}
        with patch.object(setup.cloud_sessions,'Job',FakeJob):self.manager.probe('fabric_cloud','image','nonce',Path(self.temp.name))
        self.assertEqual(self.schema_requests,['/v1/tools/image.generate'])
        self.assertIn('Invoke image.generate exactly once',FakeJob.instances[-1].args['prompt'])
        self.assertNotIn('model.modal.',FakeJob.instances[-1].args['prompt'])
    def test_rejected_cloud_request_keeps_its_real_error(self):
        FakeJob.mode='tool_error'
        with patch.object(agents,'LocalJob',FakeJob),patch.object(FakeJob,'call',side_effect=RuntimeError('Cloud rejected arguments: HTTP 422')):
            with self.assertRaisesRegex(RuntimeError,'Cloud rejected arguments: HTTP 422'):self.manager.probe('codex','image','nonce',Path(self.temp.name))
    def test_mcp_allowance_error_retains_status_when_agent_returns_without_an_image(self):
        FakeJob.mode='tool_error'
        error=CloudError(402,'payment_required','Usage allowance exhausted.')
        with patch.object(agents,'LocalJob',FakeJob),patch.object(FakeJob,'call',side_effect=error):
            with self.assertRaises(CloudError) as raised:self.manager.probe('codex','image','nonce',Path(self.temp.name))
        self.assertIs(raised.exception,error)
    def test_paused_cloud_budget_is_not_misreported_as_invalid_image_bytes(self):
        FakeJob.mode='awaiting_budget';self.manager.choices['fabric_cloud']={'choice':{'backend':'fabric_cloud'}}
        with patch.object(setup.cloud_sessions,'Job',FakeJob),self.assertRaises(CloudError) as raised:
            self.manager.probe('fabric_cloud','image','nonce',Path(self.temp.name))
        self.assertEqual(raised.exception.status,402)
    def prepare_run(self,key='codex'):
        self.manager.check('account','passed');self.manager.check('cloud_connection','passed')
        self.manager.signature=lambda key:'fixture'
        self.manager.choices[key]={'choice':{'backend':key}}
        self.manager.update(connection={'agents':True})
        self.enterContext(patch.object(self.manager,'profile',return_value={}))
        self.enterContext(patch.object(setup.local_profiles,'probe'))
    def test_exhausted_image_usage_warns_but_finishes_local_setup_without_retry(self):
        self.prepare_run();phases=[]
        def probe(key,phase,*args):
            phases.append(phase)
            if phase=='image':raise CloudError(402,'payment_required','Usage allowance exhausted.')
            return {'cloud_called':phase=='cloud'}
        with patch.object(self.manager,'probe',side_effect=probe):state=self.manager.run('codex',True)
        self.assertEqual(phases,['text','cloud','image'])
        self.assertTrue(state['complete']);self.assertFalse(state['busy']);self.assertIsNone(state['error'])
        self.assertEqual(state['checks']['image']['state'],'warning');self.assertEqual(state['checks']['image']['status'],402)
        self.assertEqual(self.manager.finish(),{'backend':'codex'})
    def test_blocked_cloud_call_never_blocks_verified_local_text_or_submits_an_image(self):
        self.prepare_run();phases=[]
        self.manager.check('cloud_connection','failed','Orchestration blocked',status=402)
        def probe(key,phase,*args):
            phases.append(phase)
            if phase=='cloud':raise CloudError(402,'payment_required','Usage allowance exhausted.')
            return {}
        with patch.object(self.manager,'probe',side_effect=probe):state=self.manager.run('codex',True)
        self.assertEqual(phases,['text','cloud']);self.assertTrue(state['complete']);self.assertFalse(state['busy'])
        self.assertEqual(state['checks']['text']['state'],'passed')
        self.assertTrue(all(state['checks'][key]['state']=='warning' for key in ['cloud_connection','cloud_call','image']))
        self.assertEqual(self.manager.finish(),{'backend':'codex'})
    def test_cloud_orchestration_can_finish_setup_when_only_model_usage_is_exhausted(self):
        self.prepare_run('fabric_cloud')
        def probe(key,phase,*args):
            if phase=='image':raise CloudError(402,'payment_required','Usage allowance exhausted.')
            return {}
        with patch.object(self.manager,'probe',side_effect=probe):state=self.manager.run('fabric_cloud',True)
        self.assertTrue(state['complete']);self.assertEqual(self.manager.finish(),{'backend':'fabric_cloud'})
        self.assertEqual(state['checks']['image']['state'],'warning')

    def test_server_zero_balance_skips_paid_probe_without_blocking_cloud_or_local(self):
        for key in ['codex','fabric_cloud']:
            with self.subTest(agent=key):
                self.prepare_run(key);phases=[]
                self.manager.still_owned=lambda:{'usage':{'included_hours':0,'purchased_credits':0}}
                def probe(key,phase,*args):
                    phases.append(phase)
                    if phase=='image':raise RuntimeError('Legacy session discarded the payment-required code')
                    return {}
                with patch.object(self.manager,'probe',side_effect=probe):state=self.manager.run(key,True)
                self.assertTrue(state['complete']);self.assertNotIn('image',phases)
                self.assertEqual(state['checks']['image']['status'],402)
                self.assertEqual(self.manager.finish(),{'backend':key})

    def test_allowance_display_handles_weekly_limits_credits_and_unknown_balances(self):
        cases=[({'included_hours':0,'purchased_credits':0},True),
               ({'included_hours':10,'free_weekly_hours_remaining':0,'purchased_credits':0},True),
               ({'included_hours':0,'purchased_credits':1},False),
               ({'included_hours':10,'free_weekly_hours_remaining':2,'purchased_credits':0},False),
               ({'included_hours':0},False),({'included_hours':False,'purchased_credits':0},False),
               ({'included_hours':-1,'purchased_credits':0},False)]
        for usage,expected in cases:self.assertEqual(setup.model_allowance_exhausted({'usage':usage}),expected)
        self.assertFalse(setup.model_allowance_exhausted(None))
    def test_local_agent_failure_still_blocks_setup_and_does_not_check_cloud(self):
        self.prepare_run()
        with patch.object(self.manager,'probe',side_effect=RuntimeError('CLI sign-in failed')) as probe:
            state=self.manager.run('codex',True)
        self.assertEqual(probe.call_count,1);self.assertFalse(state['complete'])
        self.assertEqual(state['checks']['text']['state'],'failed')
        with self.assertRaises(ValueError):self.manager.finish()
    def test_cloud_text_quota_failure_is_not_a_verified_cloud_agent(self):
        self.prepare_run('fabric_cloud')
        with patch.object(self.manager,'probe',side_effect=CloudError(402,'payment_required','Usage exhausted.')):
            state=self.manager.run('fabric_cloud',True)
        self.assertFalse(state['complete']);self.assertEqual(state['checks']['text']['state'],'failed')
    def test_unavailable_image_service_warns_for_local_but_does_not_verify_a_cloud_agent(self):
        self.prepare_run()
        def probe(key,phase,*args):
            if phase=='image':raise CloudError(503,'unavailable','Image service unavailable.')
            return {}
        with patch.object(self.manager,'probe',side_effect=probe):
            self.assertTrue(self.manager.run('codex',True)['complete'])
            self.prepare_run('fabric_cloud')
            state=self.manager.run('fabric_cloud',True)
        self.assertFalse(state['complete']);self.assertEqual(state['checks']['image']['state'],'failed')
    def test_local_agent_discovery_and_saved_setup_survive_orchestration_rejection(self):
        auth=types.SimpleNamespace(me=lambda:{'id':'member','guest':False},url='https://example.test',token=lambda:'fixture')
        client=types.SimpleNamespace(request=lambda route:(_ for _ in ()).throw(CloudError(402,'payment_required','Usage exhausted.')))
        del self.manager.still_owned
        with patch.object(setup.account_services,'session',return_value=auth),patch.object(setup.cloud_sessions,'Client',return_value=client), \
             patch.object(setup.cloud_connection,'find_cli',side_effect=lambda name:'/fixture/codex' if name=='codex' else None), \
             patch.object(setup.local_profiles,'listing',return_value=[]),patch.object(setup.cloud_connection,'connection',return_value=(auth.url,None)):
            state=self.manager.discover()
            self.assertEqual([choice['key'] for choice in state['choices']],['codex'])
            self.assertEqual(state['checks']['cloud_connection']['status'],402)
            self.manager.signature=lambda key:'fixture'
            for key in setup.KEYS:self.manager.check(key,'passed')
            self.manager.update(selected='codex');self.manager.save_complete()
            with patch.object(self.manager,'probe',side_effect=AssertionError('Saved setup must not repeat generation')):
                state=self.manager.discover()
            self.assertTrue(state['complete']);self.assertEqual(state['checks']['cloud_connection']['state'],'warning')
            self.assertEqual(self.manager.finish(),{'backend':'codex'})
    def test_text_claim_cannot_pass_as_generated_image(self):
        FakeJob.mode='claim'
        with patch.object(agents,'LocalJob',FakeJob),self.assertRaisesRegex(ValueError,'no image bytes'):self.manager.probe('codex','image','nonce',Path(self.temp.name))
    def test_watchdog_stops_hung_image_check_without_resubmitting(self):
        FakeJob.mode='hang';start=time.monotonic()
        with patch.object(agents,'LocalJob',FakeJob),patch.object(setup,'IMAGE_TIMEOUT',.03),self.assertRaisesRegex(TimeoutError,'three minutes'):self.manager.probe('codex','image','nonce',Path(self.temp.name))
        self.assertLess(time.monotonic()-start,1);self.assertTrue(FakeJob.instances[-1].stopped.is_set());self.assertEqual(FakeJob.instances[-1].calls,[])
    def test_skip_cannot_hide_failed_connection_and_is_not_marked_passed(self):
        with self.assertRaisesRegex(ValueError,'connection'):self.manager.skip()
        for key in setup.KEYS:self.manager.check(key,'passed')
        self.manager.check('image','failed');self.manager.update(selected='codex');self.manager.signature=lambda key:'fixture'
        state=self.manager.skip();self.assertTrue(state['complete']);self.assertEqual(state['checks']['image']['state'],'skipped')
        self.assertEqual(self.manager.finish(),{'backend':'codex'})
        self.manager.check('text','failed');self.assertFalse(setup.ready(self.manager.snapshot()['checks']))
    def test_skipping_active_image_stops_it_and_does_not_finish_early(self):
        for key in setup.KEYS:self.manager.check(key,'passed')
        self.manager.check('image','running');self.manager.update(busy=True,selected='codex')
        self.manager.job=FakeJob({});state=self.manager.skip()
        self.assertFalse(state['complete']);self.assertEqual(state['checks']['image']['state'],'skipped');self.assertTrue(self.manager.job.stopped.is_set())
    def test_diagnostic_http_timeout_is_bounded(self):
        calls=[];client=setup.CheckClient(types.SimpleNamespace(open=lambda *a:calls.append(a)),time.monotonic()+30)
        client.open('/v1/jobs',timeout=1800);self.assertEqual(calls[0][-1],28)
        client.deadline=time.monotonic()-1
        with self.assertRaises(TimeoutError):client.open('/v1/jobs')


if __name__=='__main__':unittest.main()
