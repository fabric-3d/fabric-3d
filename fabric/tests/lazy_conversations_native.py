"""Import only metadata; select one scene; save a complete multi-conversation workspace."""
import json,os,sys,tempfile,hashlib
from pathlib import Path
import bpy,fabric_ui
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
repo=Path(__file__).parents[2];fabric_ui.unregister()
for key in list(sys.modules):
 if key=='fabric_ui' or key.startswith('fabric_ui.'):del sys.modules[key]
sys.path.insert(0,str(repo/'scripts/startup'))
import fabric_ui as ui
ui.register()
from fabric_ui import conversation_files as files,scene_cache,autosave
ui.new_conversation(bpy.context.scene,title='Original workspace');original=bpy.context.scene
bpy.ops.mesh.primitive_cube_add();original_objects=tuple(original.objects)
with tempfile.TemporaryDirectory() as directory:
 root=Path(directory);blobs=root/'blobs';blobs.mkdir();raw=b'attachment';sha=hashlib.sha256(raw).hexdigest();(blobs/sha).write_bytes(raw)
 detail={'messages':[['You','Scene A history',1000]],'library':[{'file':{'$f':'Blob','h':sha,'t':'image/png'}}]}
 sources=[]
 for name in ['Source A','Source B']:
  scene=bpy.data.scenes.new(name);mesh=bpy.data.meshes.new(name+' mesh');mesh.from_pydata([(0,0,0),(1,0,0),(0,1,0)],[],[(0,1,2)])
  obj=bpy.data.objects.new(name+' object',mesh);scene.collection.objects.link(obj);sources.append(scene)
 files.embed(sources[0],detail,'Scene A',blobs)
 source=root/'two-scenes.blend';bpy.data.libraries.write(str(source),set(sources),compress=True)
 for scene in sources:bpy.data.scenes.remove(scene)
 before=set(bpy.data.objects);source_hash=hashlib.sha256(source.read_bytes()).hexdigest()
 stubs=files.register_file(source)
 assert len(stubs)==2 and all(not s.objects and s.get('fabric_file_pending') for s in stubs)
 assert set(bpy.data.objects)==before and bpy.context.scene==original
 a=next(s for s in stubs if s['fabric_source_scene']=='Source A');b=next(s for s in stubs if s['fabric_source_scene']=='Source B');identity=a['fabric_simple_id'];chat=a['fabric_chat']
 assert 'FINISHED' in ui.open_conversation(bpy.context,chat)
 a=bpy.context.scene
 assert a['fabric_simple_id']==identity and len(a.objects)==1 and not b.objects and b.get('fabric_file_pending')
 assert ui.MESSAGES[0]['text']=='Scene A history'
 assert json.loads((ui.STORE/'ui-workspace/scenes'/identity/'conversation.json').read_text())==detail
 assert tuple(original.objects)==original_objects and hashlib.sha256(source.read_bytes()).hexdigest()==source_hash
 a_name=a.name;b_name=b.name;workspace=root/'workspace.blend'
 bpy.ops.wm.save_as_mainfile(filepath=str(workspace),copy=True,check_existing=False)
 with bpy.data.libraries.load(str(workspace),link=False) as (data,_):names=list(data.scenes)
 assert a_name in names and b_name in names and original.name in names
 assert bpy.context.scene==a and tuple(original.objects)==original_objects
 reopened=files.register_file(workspace)
 saved_a=next(s for s in reopened if s['fabric_source_scene']==a_name)
 assert not saved_a.objects
 assert 'FINISHED' in ui.open_conversation(bpy.context,saved_a['fabric_chat'])
 assert ui.MESSAGES[0]['text']=='Scene A history'
 restored_id=bpy.context.scene['fabric_simple_id']
 assert json.loads((ui.STORE/'ui-workspace/scenes'/restored_id/'conversation.json').read_text())==detail
 print('LAZY_CONVERSATIONS_NATIVE_OK: no geometry on import; selected scene/history only; source preserved; all conversations saved in one workspace',flush=True)
