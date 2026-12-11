"""Cloud requests cannot reach local scripting or expand native capabilities."""
import base64
import importlib
import json
from pathlib import Path
import struct
import sys
import types
import unittest
from unittest.mock import patch
from cloud_fake_server import fixture_glb

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
contract=importlib.import_module('fabric_ui.desktop_contract')
sessions=importlib.import_module('fabric_ui.cloud_sessions')


class DesktopContract(unittest.TestCase):
    def request(self,tool='get_scene_info',arguments=None,**changes):
        return {'type':'execute','id':'request-a','desktop_protocol':1,'agent':'generalist',
                'tool':tool,'arguments':arguments or {},**changes}

    def test_rejects_python_operator_bypasses_unknown_fields_and_bad_versions(self):
        requests=[self.request('execute_blender_code',{'code':'print(1)'}),
                  self.request('stage_asset',{'format':'blend','base64':'abc'}),
                  self.request('blender_operator',{'operator':'script.python_file_run','properties':{'filepath':'/tmp/a.py'}}),
                  self.request('blender_ui',{'editor_type':'CONSOLE'}),
                  self.request('blender_ui',{'ui_type':'Text'}),
                  self.request('blender_operator',{'operator':'transform.translate','properties':{'value':[1,2,3],'code':'bad'}}),
                  self.request('blender_operator',{'operator':'transform.translate','properties':{'value':[True,2,3]}}),
                  self.request('blender_operator',{'operator':'transform.translate','properties':{'value':[float('nan'),2,3]}}),
                  self.request('blender_operator',{'operator':'transform.rotate','properties':{'value':1}}),
                  self.request('import_asset',{'base64':'abc','format':'blend'}),
                  self.request(arguments={'object':'../../outside'}),self.request(local=True),
                  self.request(desktop_protocol=2),self.request(desktop_protocol=True)]
        missing=self.request();missing.pop('desktop_protocol');requests.append(missing)
        for value in requests:
            with self.subTest(value=value),self.assertRaises(contract.ContractError):contract.validate_event(value)

    def test_cloud_cannot_register_probe_or_launch_local_agent_profiles(self):
        for name in ['local_agent_save','local_agent_test','local_agent_remove','local_agent_setup','custom_local','antigravity','acp']:
            with self.subTest(name=name),self.assertRaises(contract.ContractError):
                contract.validate_event(self.request(name,{'executable':'/bin/sh'}))
        with self.assertRaises(contract.ContractError):
            contract.validate_event(self.request('blender_operator',{'operator':'fabric.local_agent_edit','properties':{'executable':'/bin/sh'}}))
        with self.assertRaises(contract.ContractError):
            contract.validate_event(self.request('blender_operator',{'operator':'fabric.local_agent_setup','properties':{'action':'connect'}}))

    def test_supports_reviewed_transforms_capture_and_selection(self):
        for name,args in [('blender_operator',{'operator':'transform.translate','properties':{'value':[1,2,3]}}),
                          ('blender_ui',{'editor':'VIEW_3D','object':'Cube','mode':'OBJECT'}),
                          ('capture_viewport',{'width':2048,'height':768}),
                          ('export_asset',{'objects':['Cube'],'selection_only':True})]:
            contract.validate_event(self.request(name,args))

    def test_mesh_cleanup_is_typed_and_scoped(self):
        args={'object':'Pilot','mode':'apply','merge_distance':0.000001,'clear_custom_normals':True}
        contract.validate_event(self.request('mesh_cleanup',args))
        for changes in [{'merge_distance':-1},{'merge_distance':0.1},{'merge_distance':True},
                        {'merge_distance':float('nan')},{'mode':'script'},{'object':'../Pilot'},{'code':'bad'}]:
            with self.subTest(changes=changes),self.assertRaises(contract.ContractError):
                contract.validate_event(self.request('mesh_cleanup',{**args,**changes}))
        with self.assertRaises(contract.ContractError):
            contract.validate_event(self.request('mesh_cleanup',{'object':'Pilot'}))

    def test_asset_data_is_embedded_and_extra_metadata_is_removed(self):
        raw=fixture_glb()
        length=struct.unpack_from('<I',raw,12)[0];doc=json.loads(raw[20:20+length])
        doc['nodes'][0]['extras']={'code':'untrusted metadata'}
        def glb(doc):
            document=json.dumps(doc).encode();document+=b' '*(-len(document)%4)
            payload=struct.pack('<II',len(document),0x4e4f534a)+document+raw[20+length:]
            return b'glTF'+struct.pack('<II',2,12+len(payload))+payload
        def prepare(data,format='glb'):return contract.prepare_asset({'base64':base64.b64encode(data).decode(),'format':format})
        clean=prepare(glb(doc));self.assertNotIn(b'untrusted metadata',clean)
        doc['buffers'][0]['uri']='file:///tmp/private.bin'
        for data,format in [(glb(doc),'glb'),(b"print('python')",'glb'),(b'BLENDER-file','fbx'),(raw[:-1],'glb')]:
            with self.subTest(format=format),self.assertRaises(contract.ContractError):prepare(data,format)

    def test_cloud_capabilities_never_advertise_local_python(self):
        capabilities=sessions.hello({'prompt':'hello'})['client_capabilities']
        self.assertEqual(capabilities['desktop_protocol'],1)
        self.assertEqual(set(capabilities['native_tools']),set(contract.COMMANDS))
        self.assertNotIn('execute_blender_code',str(capabilities))
        self.assertNotIn('python_helpers',capabilities)

    def test_invalid_requests_are_rejected_before_main_queue_and_replay_is_exact(self):
        job=sessions.Job({'jobId':'contract-test','agent':'all'})
        replies=[];executed=[]
        def execute(name,args,scene,revision):executed.append((name,args));return {'revision':'r1'},False
        native=types.SimpleNamespace(execute_cloud=execute)
        # Resolve queue callbacks synchronously in this unit fixture; production
        # schedules them in Blender's main-thread pump.
        from concurrent.futures import Future
        def on_main(callback,ready=None):
            future=Future();future.set_result(callback());return future
        with patch.object(job,'message',side_effect=replies.append),patch.object(sessions,'on_main',side_effect=on_main) as schedule,patch.object(pkg,'native_tools',native,create=True),patch.dict(sys.modules,{'fabric_ui.native_tools':native}):
            job.event(self.request('execute_blender_code',{'code':'bad'}))
            self.assertEqual(schedule.call_count,0)
            self.assertEqual(replies[-1]['result']['error']['code'],'unsupported_operation')
            value=self.request()
            job.event(value);job.event(value)
            self.assertEqual(len(executed),1)
            self.assertEqual(replies[-1]['result'],replies[-2]['result'])
            job.event({**value,'arguments':{'object':'Cube'}})
            self.assertEqual(len(executed),1)
            self.assertEqual(replies[-1]['result']['error']['code'],'replay_conflict')


if __name__=='__main__':unittest.main()
