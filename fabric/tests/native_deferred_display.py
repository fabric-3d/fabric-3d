"""Native-only handoffs keep exact undo without web display exports or baking."""
import json,os
from unittest.mock import patch
import bpy
import fabric_ui
from fabric_ui import native_tools,native_snapshots,scene_transfer,view_host,cloud_sessions
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
scene=bpy.context.scene;text=fabric_ui.new_conversation(scene);identity=text['fabric_id']
obj=scene.objects['Cube'];original=tuple(obj.location)
fabric_ui.settings().view_mode='BLENDER'
with patch.object(scene_transfer,'export_gltf',side_effect=AssertionError('Native handoff exported a GLB')):
 deferred=native_tools.snapshot(scene)
assert deferred['deferredDisplay'] and deferred['glb'] is None
assert all(len(mesh['vertices'])==8 and not mesh['faces'] for mesh in deferred['meshes'])
assert native_snapshots.path_of(deferred['native'],fabric_ui.STORE).is_file()
assert not cloud_sessions.wk_preview_needed(scene)
obj.location.x=4;bpy.context.view_layer.update()
view_host.restore_scene({'scene_id':identity,'native':deferred['native']})
scene=bpy.context.scene
assert tuple(scene.objects['Cube'].location)==original
with patch.object(scene_transfer,'export_gltf',side_effect=AssertionError('Web export requested')):
 preview=view_host.snapshot(preview=True)
 assert preview['nativeViewport'] and preview['meshes']==[] and preview['bones']==[]
 assert view_host.native_scene_state({'sceneId':identity})=={'sceneId':identity,'nativeViewport':True}
 again=native_tools.snapshot(scene)
 assert again['glb'] is None and again['native']
assert [item.identifier for item in fabric_ui.FabricSettings.bl_rna.properties['view_mode'].enum_items]==['BLENDER']
assert not hasattr(bpy.types,'FABRIC_PT_viewer')
scene_id=scene.as_pointer();objects=[obj.as_pointer() for obj in scene.objects]
screen=bpy.context.window.screen;name=screen.name
screen.name='.Fabric Simple legacy'
fabric_ui.ensure_native_workspace()
assert not screen.name.startswith('.Fabric Simple')
assert any(area.type=='VIEW_3D' for area in bpy.context.window.screen.areas)
assert bpy.context.scene.as_pointer()==scene_id and [obj.as_pointer() for obj in scene.objects]==objects
screen.name=name
print('NATIVE_DEFERRED_DISPLAY_PASS: sole native viewport, exact undo, no web exports, legacy layout migration',flush=True)
