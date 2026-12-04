"""Exercise the real embedded command dispatch against live Blender scenes."""
import math
import bpy
import fabric_ui
from fabric_ui import view_host
from fabric_ui.ui_commands import dispatch
from mathutils import Matrix, Quaternion, Vector

assert bpy.app.background
scene = bpy.context.scene
text = fabric_ui.new_conversation(scene)
identity = text['fabric_id']
obj = scene.objects['Cube']
start = obj.matrix_world.copy()
request = {'command':'scene_user_ops', 'args':{'conversation':identity, 'edits':[
    {'name':'Cube','action':'transform','delta':[2,-3,4], 'axis':[0,0,1], 'angle':math.pi/2, 'factor':[2,3,4]}]}}
result = dispatch(request)
expected = Quaternion(Vector((0,0,1)), math.pi/2).to_matrix() @ start.to_3x3() @ Matrix.Diagonal((2,3,4))
assert (obj.matrix_world.translation - Vector((2,-3,4))).length < 1e-5
assert max(abs(obj.matrix_world[i][j]-expected[i][j]) for i in range(3) for j in range(3)) < 1e-5
assert result['applied']==['Cube'] and result['glb'] and result['native']
# A native change is observed from Simple without switching scenes or modes.
first = view_host.native_scene_state({'sceneId':identity})
obj.location.x += 7
bpy.context.view_layer.update()
second = view_host.native_scene_state({'sceneId':identity, 'revision':first['revision']})
assert second['revision'] != first['revision'] and second['asset']['meshes']
assert 'asset' not in view_host.native_scene_state({'sceneId':identity, 'revision':second['revision']})
obj.data.vertices[0].co.x += .25
obj.data.update()
bpy.context.view_layer.update()
geometry = view_host.native_scene_state({'sceneId':identity, 'revision':second['revision']})
assert geometry['revision'] != second['revision'] and 'asset' in geometry
# Both rename directions resolve the same native Text, including after its name changes.
renamed = view_host.rename_conversation({'sceneId':identity, 'title':'Simple title'})
assert text.name == '.fabric:Simple title' and scene['fabric_chat']==text.name
text.name = '.fabric:Native title'
assert {'sceneId':identity,'title':'Native title'} in view_host.sync_conversations()['titles']
assert scene['fabric_chat']==text.name
# A Simple-created conversation uses its renderer ID in the native tree too.
other = view_host.prepare_scene({'sceneId':'simple-test-conversation','title':'Other'})
assert fabric_ui.active_text()['fabric_id']=='simple-test-conversation'
view_host.rename_conversation({'sceneId':'simple-test-conversation','title':'Other renamed'})
assert fabric_ui.active_text().name=='.fabric:Other renamed'
# Deletion targets the named conversation, even when another one is active.
result = dispatch({'command':'scene_user_ops','args':{'sceneId':identity,'edits':[{'name':'Cube','action':'delete'}]}})
assert bpy.context.scene == scene and 'Cube' not in scene.objects
assert other in bpy.data.scenes.values()
assert result['glb'] and result['native'] and result['meshes']==[]
# A stale Simple deletion against an already empty native scene is idempotent.
again=dispatch({'command':'scene_user_ops','args':{'sceneId':identity,'data':first['asset']['glb'],
    'edits':[{'name':'Cube','action':'delete'}]}})
assert again['meshes']==[] and 'Cube' not in scene.objects
print('NATIVE_VIEW_SYNC_PASS: transforms, native revisions, both rename directions, targeted deletion and empty scene')
