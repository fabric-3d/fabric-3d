"""Actual file exporters and animated handoff, without touching the live profile."""
import base64,json,os
from pathlib import Path
import struct,tempfile
import bpy
import fabric_ui
from fabric_ui import file_export,view_host
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
scene=bpy.context.scene
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
bpy.ops.object.armature_add();rig=bpy.context.object;rig.name='Hidden Walk Rig'
bpy.ops.mesh.primitive_cube_add();mesh=bpy.context.object;mesh.name='Animated Mesh'
group=mesh.vertex_groups.new(name=rig.data.bones[0].name);group.add(range(len(mesh.data.vertices)),1,'REPLACE')
modifier=mesh.modifiers.new('Skin','ARMATURE');modifier.object=rig;mesh.parent=rig
rig.pose.bones[0].location.x=0;rig.pose.bones[0].keyframe_insert(data_path='location',frame=1)
rig.pose.bones[0].location.x=2;rig.pose.bones[0].keyframe_insert(data_path='location',frame=12)
scene.frame_start=1;scene.frame_end=12;scene.frame_set(1)
rig.hide_set(True)
fabric_ui.new_conversation(scene)
selection=[o.select_get() for o in scene.objects];active=bpy.context.view_layer.objects.active
signature=view_host.scene_signature(scene)
asset=view_host.snapshot(bake=True)
assert view_host.scene_signature(scene)==signature,'Snapshot changed the source scene'
assert rig.hide_get() and selection==[o.select_get() for o in scene.objects] and active==bpy.context.view_layer.objects.active
raw=base64.b64decode(asset['glb']);doc=json.loads(raw[20:20+struct.unpack_from('<I',raw,12)[0]])
assert doc.get('skins') and doc.get('animations') and asset['animation'],doc.keys()
assert any(channel['target']['path']=='translation' for clip in doc['animations'] for channel in clip['channels'])
folder=Path(tempfile.mkdtemp(prefix='fabric-export-test-'))
source=folder/'source.blend';bpy.data.libraries.write(str(source),{scene},compress=True,path_remap='ABSOLUTE')
checks=['Armature fingerprint succeeds; hidden rig, skin, playback metadata and source state survive Simple handoff']
for format in ['glb','gltf','blend','fbx','obj','stl','ply']:
 path=folder/('mesh.'+format)
 file_export.export_to_path(folder,{'source':'blend','format':format,'path':str(path)})
 assert path.exists() and path.stat().st_size>0,format
 if format=='glb':
  encoded=path.read_bytes();document=json.loads(encoded[20:20+struct.unpack_from('<I',encoded,12)[0]])
  assert document.get('skins') and document.get('animations'),document.keys()
 if format=='gltf':
  document=json.loads(path.read_text());assert (folder/document['buffers'][0]['uri']).exists()
 checks.append(format+' file created')
# Display GLBs are written byte-for-byte, preserving baked textures/poses.
(folder/'source.glb').write_bytes(raw)
file_export.export_to_path(folder,{'source':'glb','format':'glb','path':str(folder/'display.glb')})
assert (folder/'display.glb').read_bytes()==raw
print('NATIVE_FILE_EXPORT_PASS',json.dumps(checks),flush=True)
