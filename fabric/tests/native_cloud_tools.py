"""Public native primitives target the owning scene and transfer actual assets."""
import base64
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import native_tools
from fabric_ui.desktop_contract import ContractError

scene = bpy.context.scene
other = bpy.data.scenes.new('Other conversation')
bpy.context.window.scene = other
result, changed = native_tools.execute('execute_blender_code', {
    'mode': 'edit', 'code': "bpy.ops.mesh.primitive_uv_sphere_add(location=(2,3,4))\nbpy.context.object.name='Cloud Sphere'\nprint('native sphere')"}, scene)
assert changed and 'native sphere' in result['output']
assert bpy.context.scene == other and 'Cloud Sphere' not in other.objects
assert 'Cloud Sphere' in scene.objects
info, changed = native_tools.execute('get_scene_info', {'object': 'Cloud Sphere'}, scene)
assert not changed and info['objects'][0]['location'] == [2,3,4]
before = len(scene.objects)
try:native_tools.execute('execute_blender_code', {'mode': 'inspect', 'code': 'bpy.ops.object.delete()'}, scene)
except ValueError:pass
else:raise AssertionError('Discard-only inspection must not mutate the live scene.')
assert len(scene.objects) == before
asset, changed = native_tools.execute('export_asset', {'objects': ['Cloud Sphere']}, scene)
assert not changed and base64.b64decode(asset['base64'])[:4] == b'glTF'
staged, changed = native_tools.execute('stage_asset', {'base64': asset['base64'], 'format': 'glb'}, scene)
assert Path(staged['path']).is_file() and not changed
try:native_tools.execute('stage_asset', {'base64': asset['base64'], 'format': '../../outside'}, scene)
except ValueError:pass
else:raise AssertionError('Asset format cannot escape the staging directory.')
imported, changed = native_tools.execute('import_asset', {'base64': asset['base64'], 'format': 'glb'}, scene)
assert changed and imported['objects']
assert bpy.context.scene == other and len(other.objects) == 0
# Cloud dispatch has no route to local Python, even through native operators.
for name,args in [('execute_blender_code',{'code':'bpy.ops.object.delete()'}),
                  ('blender_operator',{'operator':'script.python_file_run','properties':{'filepath':'x.py'}}),
                  ('import_asset',{'base64':asset['base64'],'format':'blend'})]:
    try:native_tools.execute_cloud(name,args,scene)
    except ContractError:pass
    else:raise AssertionError('Cloud scripting bypass accepted: '+name)
revision=native_tools.scene_revision(scene)
with native_tools.context(scene):
    selected=list(bpy.context.selected_objects);active=bpy.context.view_layer.objects.active
before=set(scene.objects)
cloud_import,changed=native_tools.execute_cloud('import_asset',{'base64':asset['base64'],'format':'glb'},scene,revision)
assert changed and cloud_import['objects'] and before<set(scene.objects)
with native_tools.context(scene):
    assert selected==list(bpy.context.selected_objects) and active==bpy.context.view_layer.objects.active
assert bpy.context.scene==other and len(other.objects)==0
try:native_tools.execute_cloud('import_asset',{'base64':asset['base64'],'format':'glb'},scene,revision)
except ContractError as error:assert error.code=='revision_conflict'
else:raise AssertionError('A stale scene revision was accepted.')
exported,changed=native_tools.execute_cloud('export_asset',{'objects':['Cloud Sphere']},scene)
assert not changed and exported['revision']==cloud_import['revision']
assert not hasattr(fabric_ui.settings(), 'cloud_token')
print('NATIVE_CLOUD_TOOLS_PASS: scene isolation, real bpy, inspect rejection, GLB export/stage/import, no personal token field')
