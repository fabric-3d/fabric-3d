"""Bundled local MCP bridge delegates to Cloud and edits the owning native scene."""
import json,os,sys,threading,time
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import cloud_connection,cloud_sessions,local_agents,local_profiles
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=FakeCloud()
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
visible=bpy.context.scene
before={obj.name:tuple(obj.location) for obj in visible.objects}
events=[];cloud_sessions.emit=lambda _,event:events.append(event)
for protocol in ('codex','antigravity'):
 scene=bpy.data.scenes.new('Delegated '+protocol);fabric_ui.new_conversation(scene)
 fixture=fabric_ui.STORE/('fixture-'+protocol)
 fixture.write_bytes(Path(__file__).with_name('local_acp_fixture.py' if protocol=='antigravity' else 'local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
 cloud_connection.find_cli=lambda _,path=fixture:str(path)
 args={'jobId':'delegate-'+protocol,'sceneId':scene['fabric_simple_id'],'agentBackend':protocol,
       'agent':'all','prompt':'Make a cube','progress':{'__fabric_channel__':'test'}}
 if protocol=='antigravity':
  profile=local_profiles.save(fabric_ui.STORE,{'name':'Fixture','protocol':protocol,'executable':str(fixture),'args':[]})
  args.update(agentBackend='custom_local',localAgent=profile['id'])
 bpy.context.window.scene=visible
 job=local_agents.LocalJob(args,scene,fabric_ui.STORE);result={}
 def work():
  try:result['value']=job.run()
  except Exception as error:result['error']=str(error)
 thread=threading.Thread(target=work);thread.start();deadline=time.monotonic()+50;answered=set()
 while thread.is_alive() and time.monotonic()<deadline:
  cloud_sessions.pump()
  for event in list(events):
   if event['kind']=='cloud_question' and event['id'] not in answered:
    answered.add(event['id']);job.message({'type':'answer','id':event['id'],'result':{'answer':'Keep cube'}})
  time.sleep(.01)
 if thread.is_alive():job.message({'type':'stop'})
 thread.join(3)
 assert not thread.is_alive() and 'error' not in result,result
 assert not result['value']['messageOnly'],result
 obj=next((o for o in scene.objects if o.name.startswith('Local Fixture Cube')),None);assert obj and tuple(obj.location)==(4.,3.,2.), [(o.name,tuple(o.location)) for o in scene.objects]
 assert bpy.context.scene==visible and before=={o.name:tuple(o.location) for o in visible.objects}, (bpy.context.scene.name, visible.name, before, {o.name:tuple(o.location) for o in visible.objects})
 assert 'Local Fixture Cube' not in visible.objects
 assert len(server.sessions)==(1 if protocol=='codex' else 2)
 assert all(session['hello']['scene_id']==scene['fabric_simple_id'] for session in list(server.sessions.values())[-1:])
 print('NATIVE_CLOUD_EDIT_PASS',protocol,'owning scene imported; other scene unchanged; bundled MCP; native snapshot retained',flush=True)
server.close()
import numpy as np
assert np.allclose(np.linalg.solve(np.eye(3),np.ones(3)),np.ones(3))
print('FABRIC_NUMPY_COMPAT_TEST_PASSED',np.__version__,flush=True)
