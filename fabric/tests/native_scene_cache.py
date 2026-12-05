"""Durable inactive scenes release their data and restore exactly; shared data stays live."""
import json,os,time
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import autosave,scene_cache,cloud_sessions,view_host,material_bake
from unittest.mock import patch
assert os.environ.get('BLENDER_USER_CONFIG')
a=bpy.context.scene;ta=fabric_ui.new_conversation(a);aid=ta['fabric_id'];a.name='Cached A'
cube=a.objects['Cube'];cube.location.x=7
cube.keyframe_insert(data_path='location',frame=1);cube.location.x=9;cube.keyframe_insert(data_path='location',frame=12)
a.frame_set(12)
mat=bpy.data.materials.new('Cache material');mat.use_nodes=True;cube.data.materials.clear();cube.data.materials.append(mat)
image=bpy.data.images.new('Cache pixels',width=4,height=4);image.pixels[:]=[.2,.4,.6,1]*16
node=mat.node_tree.nodes.new('ShaderNodeTexImage');node.image=image
empty_image=bpy.data.images.new('Cache empty image',width=32,height=32)
empty=bpy.data.objects.new('Image reference',None);a.collection.objects.link(empty);empty.empty_display_type='IMAGE';empty.data=empty_image
btext=fabric_ui.new_conversation();b=bpy.context.scene;bid=btext['fabric_id'];b.name='Resident B'
autosave.mark_scene(a);autosave.mark_scene(b);autosave.tick(force=True)
while autosave.FUTURE:
 time.sleep(.01);autosave.tick()
with patch.object(scene_cache,'MIN_BYTES',10000):
 assert scene_cache.unload(a),('Exclusive inactive scene did not unload',scene_cache.LAST_REFUSAL,autosave.DIRTY,autosave.status())
assert not a.objects and a.get(scene_cache.ARCHIVE)
assert bpy.data.images.get('Cache pixels') is None,'Texture memory was retained'
assert bpy.data.objects.get('Cube') is None,'Geometry remained resident'
assert aid not in autosave.DIRTY
bpy.ops.mesh.primitive_cube_add();new_cube=bpy.context.object;bpy.context.view_layer.update()
assert new_cube.name!='Cube','A new object stole an unloaded object name'
restored=scene_cache.ensure(a)
assert bpy.context.scene==b
assert restored.objects['Cube'].location.x==9
assert restored.objects['Cube'].animation_data.action
pixel=next(n.image for n in restored.objects['Cube'].active_material.node_tree.nodes if n.type=='TEX_IMAGE')
assert pixel.packed_file and abs(pixel.pixels[0]-.2)<.01
assert ta['fabric_scene']==restored
# A linked object across conversations must not be evicted.
b.collection.objects.link(restored.objects['Cube'])
assert not scene_cache.unload(restored,force=True)
b.collection.objects.unlink(restored.objects['Cube'])
job=cloud_sessions.Job({'jobId':'cache-pin','sceneId':aid,'agentBackend':'fabric_cloud'},restored)
with patch.object(cloud_sessions,'JOBS',{'cache-pin':job}):assert not scene_cache.unload(restored,force=True)
autosave.tick(force=True)
while autosave.FUTURE:
 time.sleep(.01);autosave.tick()
assert scene_cache.unload(restored,force=True)
path=fabric_ui.STORE/'self-contained.blend'
bpy.ops.wm.save_as_mainfile(filepath=str(path),check_existing=False)
assert all(not s.get(scene_cache.ARCHIVE) for s in bpy.data.scenes)
assert bpy.data.scenes['Cached A'].objects['Cube'].location.x==9
# Idle native checks never traverse unchanged material/image data again.
bpy.context.window.scene=bpy.data.scenes['Cached A'];bpy.context.view_layer.update();view_host.SURFACE_CACHE.clear()
with patch.object(material_bake,'surface_signature',wraps=material_bake.surface_signature) as surface:
 first=view_host.scene_signature(bpy.context.scene)
 for _ in range(5):assert view_host.scene_signature(bpy.context.scene)==first
 assert surface.call_count==1,surface.call_count
 mat=bpy.context.scene.objects['Cube'].active_material
 mat.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value=.13;bpy.context.view_layer.update()
 assert view_host.scene_signature(bpy.context.scene)!=first
 assert surface.call_count==2,surface.call_count
print('NATIVE_SCENE_CACHE_PASS: release/reload geometry, textures, animation, pinned/shared scenes, self-contained save and idle shader caching',flush=True)
autosave.shutdown()
