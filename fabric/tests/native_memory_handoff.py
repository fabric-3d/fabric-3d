"""File-backed undo/clipboard and a real large scene through the local MCP runtime."""
import base64,json,os
from pathlib import Path
import sys,threading,time
import bpy
import fabric_ui
from fabric_ui import view_host,native_snapshots,cloud_connection,cloud_sessions,local_agents

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
scene=bpy.context.scene;text=fabric_ui.new_conversation(scene);identity=text['fabric_id']
cube=scene.objects['Cube'];initial=tuple(cube.location)
snapshot=view_host.snapshot(bake=False)
assert isinstance(snapshot['native'],dict) and len(json.dumps(snapshot['native']))<150
cube.location.x=23;bpy.context.view_layer.update()
view_host.restore_scene({'scene_id':identity,'native':snapshot['native']})
scene=bpy.context.scene
assert tuple(scene.objects['Cube'].location)==initial,'File-backed undo did not restore the transform'
clipboard=view_host.copy_objects({'scene_id':identity,'names':['Cube']})
pasted=view_host.paste_objects({'scene_id':identity,'clipboard':clipboard})
assert len(pasted['pasted'])==1 and len([o for o in scene.objects if o.type=='MESH'])==2
print('NATIVE_SNAPSHOT_HISTORY_PASS: exact transform restore and native copy/paste',flush=True)

record=os.environ.get('FABRIC_MEMORY_ASSET')
if record:
 # The original record/blob store are read only; conversion writes into this isolated profile.
 record=Path(record);blobs=fabric_ui.STORE/'ui-workspace/blobs';blobs.parent.mkdir(parents=True,exist_ok=True)
 if not blobs.exists():blobs.symlink_to(record.parents[2]/'blobs',target_is_directory=True)
 original=record.read_bytes();tree=json.loads(original)
 started=time.monotonic();migrated=native_snapshots.migrate_tree(tree,fabric_ui.STORE)
 asset=migrated['asset'];assert len(json.dumps(asset['native']))<150
 assert record.read_bytes()==original
 source=native_snapshots.path_of(asset['native'],fabric_ui.STORE)
 with bpy.data.libraries.load(str(source),link=False) as (available,loaded):loaded.scenes=[available.scenes[0]]
 scene=loaded.scenes[0];bpy.context.window.scene=scene
 if not scene.get('fabric_simple_id'):fabric_ui.new_conversation(scene)
 before={o.name:(len(o.data.vertices),len(o.data.polygons)) for o in scene.objects if o.type=='MESH'}
 state=view_host.snapshot(bake=False)
 assert max(v[0] for v in before.values())>500000,before
 assert all(len(mesh['vertices'])<=42008 for mesh in state['meshes'])
 assert all(max((max(face) for face in mesh['faces']),default=0)<len(mesh['vertices']) for mesh in state['meshes'])
 assert before=={o.name:(len(o.data.vertices),len(o.data.polygons)) for o in scene.objects if o.type=='MESH'}
 assert len(json.dumps(state['native']))<150
 print('REAL_LARGE_SCENE_PASS',json.dumps({'native_reference':state['native'],'preview_vertices':[len(m['vertices']) for m in state['meshes']],'source_meshes':before,'elapsed_s':round(time.monotonic()-started,2)}),flush=True)

fixture=fabric_ui.STORE/'fixture-codex';fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
cloud_connection.find_cli=lambda backend:str(fixture) if backend=='codex' else None
os.environ['CODEX_HOME']=str(fabric_ui.STORE/'codex-fixture')
events=[];cloud_sessions.emit=lambda channel,event:events.append(event)
job=local_agents.LocalJob({'sceneId':scene['fabric_simple_id'],'jobId':'memory-test','agentBackend':'codex','prompt':'READ_ONLY_SMOKE: inspect the native scene. Do not edit.'},scene,fabric_ui.STORE)
result={}
def run():
 try:result['value']=job.run()
 except Exception as error:result['error']=str(error)
thread=threading.Thread(target=run);thread.start();started=time.monotonic()
while thread.is_alive() and time.monotonic()-started<45:cloud_sessions.pump();time.sleep(.02)
if thread.is_alive():job.message({'type':'stop'})
thread.join(3)
assert not thread.is_alive() and 'error' not in result,result
assert job.executed,'The local CLI never reached native MCP'
assert result['value']['messageOnly'],result
if record:assert before=={o.name:(len(o.data.vertices),len(o.data.polygons)) for o in scene.objects if o.type=='MESH'}
print('NATIVE_LARGE_AGENT_PASS: local CLI inspected the native scene without a scene blob',flush=True)
