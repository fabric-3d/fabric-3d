"""Real Blender cleanup: retain surface attributes, linked users and other scenes."""
import bpy,importlib,json,os
from pathlib import Path
import fabric_ui
# Use this checkout in an isolated background process; never install it locally.
if not os.environ.get('FABRIC_TEST_PACKAGED'):fabric_ui.__path__.insert(0,str(Path(__file__).parents[2]/'scripts/startup/fabric_ui'))
from fabric_ui import desktop_contract,native_tools
importlib.reload(desktop_contract);importlib.reload(native_tools)
from fabric_ui.native_mesh_cleanup import cleanup,stats
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
scene=bpy.context.scene
bpy.ops.mesh.primitive_cube_add();template=bpy.context.object
points=[];faces=[]
for poly in template.data.polygons:
 face=[]
 for index in poly.vertices:face.append(len(points));points.append(tuple(template.data.vertices[index].co))
 faces.append(face)
faces.append(list(faces[0]))
start=len(points);points.extend([(3,0,0),(3.2,0,0),(3.4,0,0),(6,6,6)])
faces.append([start,start+1,start+2])
mesh=bpy.data.meshes.new('Seamed mesh');mesh.from_pydata(points,[],faces);mesh.update()
obj=bpy.data.objects.new('Pilot cleanup fixture',mesh);scene.collection.objects.link(obj)
for index in range(2):mesh.materials.append(bpy.data.materials.new('Cleanup material '+str(index)))
uv=mesh.uv_layers.new(name='UVMap')
for face in mesh.polygons:
 face.material_index=face.index%2 if face.index<6 else 0;face.use_smooth=True
 for loop in face.loop_indices:uv.data[loop].uv=(float(loop%2),float((loop//2)%2))
mesh.normals_split_custom_set([(0,0,1)]*len(mesh.loops))
other=bpy.data.scenes.new('Protected conversation');linked=bpy.data.objects.new('Shared original',mesh);other.collection.objects.link(linked)
linked.location=(2,4,6)
bpy.context.window.scene=other
source=obj.data;source_slots=list(mesh.materials);before_other=tuple(linked.location)
args={'object':obj.name,'mode':'preview','merge_distance':1e-6}
revision=native_tools.scene_revision(scene)
result,changed=native_tools.execute_cloud('mesh_cleanup',args,scene,revision)
assert not changed and obj.data==source and linked.data==source
assert result['after']['vertices']==8,result
assert result['after']['faces']==6 and result['after']['boundary_edges']==0,result
assert result['after']['degenerate_faces']==0 and result['watertight'],result
assert bpy.context.scene==other
result,changed=native_tools.execute_cloud('mesh_cleanup',{**args,'mode':'apply'},scene,revision)
assert changed and obj.data!=source and linked.data==source
assert list(obj.data.materials)==source_slots and obj.data.uv_layers['UVMap']
assert not obj.data.has_custom_normals and source.has_custom_normals
assert bpy.context.scene==other and tuple(linked.location)==before_other
assert len(source.polygons)==8
try:native_tools.execute_cloud('mesh_cleanup',{**args,'mode':'apply'},scene,revision)
except desktop_contract.ContractError as error:assert error.code=='revision_conflict'
else:raise AssertionError('Stale revision allowed')
original=linked.data
for changes in [{'merge_distance':.02},{'clear_custom_normals':False,'recalculate_normals':True}]:
 try:cleanup(other,{'object':linked.name,'mode':'apply',**changes})
 except ValueError:pass
 else:raise AssertionError('Unsafe cleanup should fail')
 assert linked.data==original
print('NATIVE_MESH_CLEANUP_PASS',json.dumps(result),flush=True)
