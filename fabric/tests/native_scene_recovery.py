"""Missing archives, duplicate conversation IDs and retained workspace dependencies."""
import json,os,time
from pathlib import Path
from unittest.mock import patch
import bpy,fabric_ui
from fabric_ui import autosave,scene_cache,view_host,wk_bridge

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'

def save(scene):
    autosave.mark_scene(scene);autosave.tick(force=True)
    while autosave.FUTURE:
        time.sleep(.01);autosave.tick()
    assert autosave.STATE['state']=='saved',autosave.status()

a=bpy.context.scene;a.name='Recovery A';text=fabric_ui.new_conversation(a);key=text['fabric_id']
cube=a.objects['Cube'];cube.location.x=17;cube.keyframe_insert(data_path='location',frame=1)
btext=fabric_ui.new_conversation();b=bpy.context.scene;b.name='Recovery B'
save(a);save(b)
record=autosave.read_manifest()['scenes'][key];archive=autosave.root()/record['file']
assert scene_cache.unload(a,force=True)
# A shared workspace includes A's stub. Its archive remains a dependency after A reopens.
c=bpy.data.scenes.new('Shared recovery scene');c.collection.objects.link(b.objects[0]) if len(b.objects) else None
if not len(b.objects):
    obj=bpy.data.objects.new('Shared pin',None);b.collection.objects.link(obj);c.collection.objects.link(obj)
save(b)
project=autosave.read_manifest()['project']
assert archive.name in autosave.read_manifest()['project_archives'][project]
a=scene_cache.ensure(a)
assert a.objects['Cube'].location.x==17 and a.objects['Cube'].animation_data.action
for i in range(5):
    a.objects['Cube'].location.x=20+i;save(a)
assert archive.is_file(),'A workspace dependency was deleted by checkpoint rotation'
# A missing current archive falls back to retained history, matched by identity.
assert scene_cache.unload(a,force=True)
missing=autosave.root()/a[scene_cache.ARCHIVE];missing.unlink()
a=scene_cache.ensure(a)
assert a.get('fabric_simple_id')==key and len(a.objects)>0
save(a)
assert scene_cache.unload(a,force=True)
stub=a;path=autosave.root()/stub[scene_cache.ARCHIVE];path.unlink()
# Exact regression: a scene copied for animation kept the same conversation ID.
resident=bpy.data.scenes.new('Recovered animated A');resident['fabric_simple_id']=key
rig=bpy.data.objects.new('Recovered rig',None);resident.collection.objects.link(rig)
rig.location.x=99;rig.keyframe_insert(data_path='location',frame=1)
assert not scene_cache.unload(resident,force=True)
old_active=bpy.context.scene
restored=scene_cache.ensure(stub)
assert restored==resident and restored.objects['Recovered rig'].location.x==99
assert restored.objects['Recovered rig'].animation_data.action
assert text['fabric_scene']==restored and bpy.context.scene==old_active
assert not restored.get(scene_cache.ARCHIVE)
save(restored)
# Copied scenes with the same ID must be serialized together, never collapsed.
duplicate=bpy.data.scenes.new('Same ID source version');duplicate['fabric_simple_id']=key
extra=bpy.data.objects.new('Source version object',None);duplicate.collection.objects.link(extra)
save(restored)
with bpy.data.libraries.load(str(autosave.root()/autosave.read_manifest()['project'])) as (source,_):
    assert restored.name in source.scenes and duplicate.name in source.scenes
bpy.data.scenes.remove(duplicate);bpy.data.objects.remove(extra)
# Failed recovery leaves the active conversation intact and uses no Blender report popup.
bad=bpy.data.scenes.new('Unavailable');bad['fabric_simple_id']='missing-conversation';bad[scene_cache.ARCHIVE]='scene-missing.blend'
badtext=bpy.data.texts.new('.fabric:Unavailable');badtext['fabric_id']='missing-conversation';badtext['fabric_scene']=bad
badtext.write(json.dumps({'id':'missing-conversation','messages':[]}));bad['fabric_chat']=badtext.name
# A same-named scene belonging to another conversation must be rejected and cleaned up.
foreign=bpy.data.scenes.new('Wrong checkpoint identity');foreign['fabric_simple_id']='another-conversation'
foreign_obj=bpy.data.objects.new('Foreign object',None);foreign.collection.objects.link(foreign_obj)
foreign_path=autosave.root()/'scene-foreign.blend';bpy.data.libraries.write(str(foreign_path),{foreign})
bpy.data.scenes.remove(foreign);bpy.data.objects.remove(foreign_obj)
bad.name='Wrong checkpoint identity';bad[scene_cache.ARCHIVE]=foreign_path.name
old_messages=list(fabric_ui.MESSAGES);old_scene=bpy.context.scene;counts=(len(bpy.data.scenes),len(bpy.data.objects))
with patch.object(wk_bridge,'scene_error') as notice:
    assert bpy.ops.fabric.conversation_open(conversation=badtext.name)=={'CANCELLED'}
    notice.assert_called_once()
assert bpy.context.scene==old_scene and fabric_ui.MESSAGES==old_messages
assert (len(bpy.data.scenes),len(bpy.data.objects))==counts
assert bad.get(scene_cache.ARCHIVE)==foreign_path.name
print('NATIVE_SCENE_RECOVERY_PASS: retained archive dependencies, history fallback, duplicate-ID resident recovery, animation, chat binding and transactional errors',flush=True)
autosave.shutdown()
