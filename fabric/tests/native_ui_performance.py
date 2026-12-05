"""Compare dense-mesh counting with the previous timer path; verify invalidation."""
import ast,json,os,subprocess,time
from pathlib import Path
from unittest.mock import patch
import bpy
import fabric_ui

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
bpy.ops.mesh.primitive_grid_add(x_subdivisions=450,y_subdivisions=450,size=2)
obj=bpy.context.object;scene=bpy.context.scene
native=fabric_ui.native_mesh_face_counts(obj.data)
assert native==(len(obj.data.polygons),0,len(obj.data.polygons)),native

# Execute the previous counter unchanged as the comparison, with independent cache.
root=Path(__file__).parents[2]
old=subprocess.check_output(['git','show','HEAD:scripts/startup/fabric_ui/__init__.py'],cwd=root,text=True)
function=next(node for node in ast.parse(old).body if isinstance(node,ast.FunctionDef) and node.name=='viewport_face_count')
namespace={'bpy':bpy,'time':time,'FACE_STATS_CACHE':{}}
exec(compile(ast.Module(body=[function],type_ignores=[]),'<previous-counter>','exec'),namespace)
before=namespace['viewport_face_count'](bpy.context)
started=time.perf_counter()
for _ in range(3):
 namespace['FACE_STATS_CACHE'].clear();assert namespace['viewport_face_count'](bpy.context)==before
previous_ms=(time.perf_counter()-started)*1000/3
fabric_ui.FACE_STATS_CACHE.clear();started=time.perf_counter();after=fabric_ui.viewport_face_count(bpy.context);new_ms=(time.perf_counter()-started)*1000
assert before==after,(before,after)
with patch.object(fabric_ui,'native_mesh_face_counts',wraps=fabric_ui.native_mesh_face_counts) as count:
 started=time.perf_counter()
 for _ in range(100):assert fabric_ui.viewport_face_count(bpy.context)==after
 cached_ms=(time.perf_counter()-started)*1000/100
 assert count.call_count==0,'Idle polls rescanned unchanged polygons'
 modifier=obj.modifiers.new('Topology changes','DECIMATE');modifier.ratio=.5;bpy.context.view_layer.update()
 changed=fabric_ui.viewport_face_count(bpy.context)
 assert count.call_count and changed[1]!=after[1],(changed,after)
 obj.modifiers.remove(modifier);bpy.context.view_layer.update()
 assert fabric_ui.viewport_face_count(bpy.context)==after
 bpy.ops.object.select_all(action='DESELECT')
 assert fabric_ui.viewport_face_count(bpy.context)[0]=='Scene'
 obj.select_set(True)
 bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.delete(type='FACE');bpy.ops.object.mode_set(mode='OBJECT')
 bpy.context.view_layer.update();assert fabric_ui.viewport_face_count(bpy.context)[1]==0
print('NATIVE_COUNTER_PERFORMANCE_PASS',json.dumps({'faces':native[0],'previous_scan_ms':round(previous_ms,3),'new_scan_ms':round(new_ms,3),'cached_poll_ms':round(cached_ms,4),'geometry_modifier_selection_edit_mode_invalidation':True}),flush=True)
