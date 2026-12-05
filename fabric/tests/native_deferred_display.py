"""Native handoffs keep undo files and defer display exports until Simple needs them."""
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
fabric_ui.settings().view_mode='SIMPLE'
assert cloud_sessions.wk_preview_needed(scene)
with patch.object(scene_transfer,'export_gltf',wraps=scene_transfer.export_gltf) as exported:
 full=native_tools.snapshot(scene)
 assert exported.call_count==1 and full['glb'] and not full.get('deferredDisplay')
assert full['meshes'][0]['faces'] and full['native']
print('NATIVE_DEFERRED_DISPLAY_PASS: native metadata/bounds and exact undo; Simple material/display handoff remains complete',flush=True)
