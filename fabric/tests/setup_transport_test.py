"""Published session contract and filtered event cursors used by setup."""
import importlib
from pathlib import Path
import sys
import threading
import time
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
sessions=importlib.import_module('fabric_ui.cloud_sessions')
contract=importlib.import_module('fabric_ui.desktop_contract')

class Transport(unittest.TestCase):
    def test_server_hello_uses_contract_values_and_omits_optional_nulls(self):
        value=sessions.hello({'prompt':'diagnostic','referenceApproval':'every','conversationEffort':'low','stepTimeS':90,'codexModel':None,'imageSize':None})
        self.assertEqual(value['backend'],'fabric_cloud');self.assertEqual(value['reference_approval'],'always')
        self.assertEqual(value['conversation_effort'],'low');self.assertEqual(value['step_time_s'],90)
        self.assertNotIn('model',value);self.assertNotIn('image_size',value)
    def test_internal_filtered_positions_advance_without_replaying_visible_events(self):
        job=sessions.Job({'jobId':'sparse','prompt':'diagnostic'})
        paths=[];seen=[]
        def request(route,*a,**kw):
            paths.append(route)
            if route.endswith('/protocol'):return {'version':1,'python_execution':False,'commands':dict.fromkeys(contract.COMMANDS)}
            if route=='/v1/sessions':return {'id':'session-fixture'}
            if route.endswith('?after=0'):return {'after':3,'events':[{'sequence':2,'event':{'type':'progress','message':'Checking'}}],'done':False}
            if route.endswith('?after=3'):return {'after':6,'events':[{'sequence':2,'event':{'type':'progress'}},{'sequence':6,'event':{'type':'completed','summary':'done'}}],'done':True}
            return {}
        job.client=types.SimpleNamespace(request=request,_token=None)
        job.finish=lambda result=None,stopped=False:result
        real_event=job.event
        def event(value):seen.append(value['type']);return real_event(value)
        job.event=event;result={}
        def work():
            try:result['value']=job.run()
            except Exception as error:result['error']=error
        # Development may have a separate, unpublished asset capability probe.
        with patch.object(sessions,'emit'),patch.dict(sys.modules,{'fabric_ui.asset_capabilities':types.SimpleNamespace(glb_extensions=lambda:[])}):
            worker=threading.Thread(target=work);worker.start();end=time.monotonic()+3
            while worker.is_alive() and time.monotonic()<end:sessions.pump();worker.join(.01)
        self.assertFalse(worker.is_alive());self.assertNotIn('error',result,str(result))
        self.assertEqual(result['value']['summary'],'done');self.assertIn('/v1/sessions/session-fixture/events?after=3',paths)
        self.assertEqual(seen,['progress','completed'])

if __name__=='__main__':unittest.main()
