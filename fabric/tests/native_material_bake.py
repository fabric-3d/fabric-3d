"""Actual Cycles baking, async handoff, embedded textures and source isolation."""
import base64
import json
import os
from pathlib import Path
import struct
import sys
import time
import bpy
import fabric_ui
from fabric_ui import material_bake, view_host

assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
material_bake.RESOLUTION = 64
scene = bpy.context.scene
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
bpy.ops.mesh.primitive_plane_add()
obj = bpy.context.object
obj.name = 'Procedural masks'
material = bpy.data.materials.new('Corrected skin')
material.use_nodes = True
tree = material.node_tree
shader = tree.nodes.get('Principled BSDF')
coordinate = tree.nodes.new('ShaderNodeTexCoord')
separate = tree.nodes.new('ShaderNodeSeparateXYZ')
mask = tree.nodes.new('ShaderNodeMath');mask.operation = 'GREATER_THAN';mask.inputs[1].default_value = .5
mix = tree.nodes.new('ShaderNodeMixRGB')
mix.inputs[1].default_value = (.8,.1,.05,1)
mix.inputs[2].default_value = (.05,.6,.1,1)
tree.links.new(coordinate.outputs['UV'],separate.inputs['Vector'])
tree.links.new(separate.outputs['X'],mask.inputs[0])
tree.links.new(mask.outputs[0],mix.inputs[0])
group=bpy.data.node_groups.new('Skin color correction','ShaderNodeTree')
group.interface.new_socket(name='Color',in_out='INPUT',socket_type='NodeSocketColor')
group.interface.new_socket(name='Color',in_out='OUTPUT',socket_type='NodeSocketColor')
gin=group.nodes.new('NodeGroupInput');gout=group.nodes.new('NodeGroupOutput')
correct=group.nodes.new('ShaderNodeHueSaturation');correct.inputs['Saturation'].default_value=.75
group.links.new(gin.outputs[0],correct.inputs['Color']);group.links.new(correct.outputs[0],gout.inputs[0])
instance=tree.nodes.new('ShaderNodeGroup');instance.node_tree=group
tree.links.new(mix.outputs[0],instance.inputs[0]);tree.links.new(instance.outputs[0],shader.inputs['Base Color'])
# Bump, opacity and emission need PBR maps as well as base color.
noise=tree.nodes.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=3
bump=tree.nodes.new('ShaderNodeBump');bump.inputs['Distance'].default_value=.08
tree.links.new(noise.outputs['Fac'],bump.inputs['Height']);tree.links.new(bump.outputs['Normal'],shader.inputs['Normal'])
shader.inputs['Alpha'].default_value=.7
shader.inputs['Emission Color'].default_value=(.05,.02,.01,1)
shader.inputs['Emission Strength'].default_value=3
# Unsaved generated/painted buffers must travel to the worker without packing
# or saving the image in the live document.
paint=bpy.data.images.new('Unsaved roughness painting',width=4,height=4,float_buffer=True)
paint.colorspace_settings.name='Non-Color'
paint.pixels.foreach_set([.37,.37,.37,1]*16)
texture=tree.nodes.new('ShaderNodeTexImage');texture.image=paint
tree.links.new(texture.outputs['Color'],shader.inputs['Roughness'])
# Share one procedural group across two materials: both must bake identically.
obj.data.materials.append(material)
other = material.copy();other.name='Shared correction group'
obj.data.materials.append(other)
obj.data.polygons[0].material_index=1
shader.inputs['Metallic'].default_value=.3
shader.inputs['Roughness'].default_value=.65
other.node_tree.nodes.get('Principled BSDF').inputs['Metallic'].default_value=.3
other.node_tree.nodes.get('Principled BSDF').inputs['Roughness'].default_value=.65
fabric_ui.new_conversation(scene)
if os.environ.get('FABRIC_MULTI_UV'):
    for name in ['UV secondary','UV third']:obj.data.uv_layers.new(name=name)
    obj.data.attributes.new('custom_normal','FLOAT_VECTOR','CORNER')
original_uv_count=len(obj.data.uv_layers)
original_uv=[tuple(loop.uv) for loop in obj.data.uv_layers.active.data]
engine=scene.render.engine
selection=list(bpy.context.selected_objects)
counts=[len(bpy.data.materials),len(bpy.data.images),len(bpy.data.node_groups)]
fingerprint=view_host.scene_signature(scene)
assert material_bake.needs_bake(material)
started=time.monotonic()
asset=view_host.snapshot(bake=True)
assert time.monotonic()-started<15, 'View switch waited for Cycles baking'
key=asset['materialBakeKey'];assert key and asset['materialBake']['state']=='baking',asset['materialBake']
process=material_bake.JOBS[key]['process']
print('ASYNC_MATERIAL_BAKE_STARTED',flush=True)
while True:
    status=material_bake.state(key,fabric_ui.STORE)
    if status['state']!='baking':break
    if time.monotonic()-started>100:raise TimeoutError(status)
    time.sleep(.15)
assert status['state']=='ready' and not status.get('warnings'),status
assert process.wait(timeout=5)==0
assert engine==scene.render.engine and selection==list(bpy.context.selected_objects)
assert obj.active_material==material and len(obj.data.uv_layers)==original_uv_count
assert original_uv==[tuple(loop.uv) for loop in obj.data.uv_layers.active.data]
assert counts==[len(bpy.data.materials),len(bpy.data.images),len(bpy.data.node_groups)]
assert fingerprint==view_host.scene_signature(scene)
# The display pipeline stages once and performs export, snapshot compression
# and baking in a worker. Polling never waits for those expensive operations.
identity=scene['fabric_simple_id']
started=time.monotonic()
result=view_host.native_scene_state({'sceneId':identity,'revision':fingerprint})
assert time.monotonic()-started<3, 'Polling waited for scene export or baking'
assert result['materialBake']['state']=='baking',result
while result['materialBake']['state']=='baking':
    if time.monotonic()-started>100:raise TimeoutError(result)
    time.sleep(.15)
    result=view_host.native_scene_state({'sceneId':identity,'revision':fingerprint})
assert result['materialBake']['state']=='ready' and result['asset']['glb']
assert result['revision']!=fingerprint
assert 'asset' not in view_host.native_scene_state({'sceneId':identity,'revision':result['revision']})
cached=view_host.snapshot(bake=True)
assert cached['materialBakeKey']==key and cached['materialBake']['state']=='ready'
assert material_bake.JOBS[key]['process'] is None
raw=base64.b64decode(cached['glb'])
assert raw[:4]==b'glTF'
length=struct.unpack_from('<I',raw,12)[0]
doc=json.loads(raw[20:20+length]);binary=raw[28+length:]
assert doc['images'] and doc['textures']
exported=next(m for m in doc['materials'] if 'Simple baked' in m['name'])
pbr=exported['pbrMetallicRoughness']
assert 'baseColorTexture' in pbr and 'metallicRoughnessTexture' in pbr
assert 'normalTexture' in exported and 'emissiveTexture' in exported
assert exported.get('alphaMode')=='BLEND'
packed_index=doc['textures'][pbr['metallicRoughnessTexture']['index']]['source']
packed_view=doc['bufferViews'][doc['images'][packed_index]['bufferView']]
packed_path=fabric_ui.STORE/'baked-roughness.png'
packed_path.write_bytes(binary[packed_view.get('byteOffset',0):packed_view.get('byteOffset',0)+packed_view['byteLength']])
packed=bpy.data.images.load(str(packed_path));packed.colorspace_settings.name='Non-Color'
packed_values=list(packed.pixels)
assert any(abs(packed_values[i+1]-.37)<.01 and abs(packed_values[i+2]-.3)<.01 for i in range(0,len(packed_values),4)), 'Unsaved painted pixels were lost'
assert paint.packed_file is None, 'Live source painting was packed/modified'
index=doc['textures'][pbr['baseColorTexture']['index']]['source']
image=doc['images'][index];view=doc['bufferViews'][image['bufferView']]
path=fabric_ui.STORE/'baked-test.png';path.write_bytes(binary[view.get('byteOffset',0):view.get('byteOffset',0)+view['byteLength']])
loaded=bpy.data.images.load(str(path));pixels=list(loaded.pixels)
# The masks and correction remain two distinct colored regions, not flat gray.
red=sum(1 for i in range(0,len(pixels),4) if pixels[i]>.25 and pixels[i]>pixels[i+1]*2)
green=sum(1 for i in range(0,len(pixels),4) if pixels[i+1]>.25 and pixels[i+1]>pixels[i]*2)
assert red>100 and green>100,(red,green)
assert any(.65<a<.75 for a in pixels[3::4]), 'Baked opacity was lost'
# Shader/group changes and assignment changes invalidate the surface cache.
correct.inputs['Saturation'].default_value=.2
assert fingerprint!=view_host.scene_signature(scene)
correct.inputs['Saturation'].default_value=.75
assert fingerprint==view_host.scene_signature(scene)
obj.data.polygons[0].material_index=0;obj.data.update();bpy.context.view_layer.update()
assert fingerprint!=view_host.scene_signature(scene)
# An interrupted job is retryable; an explicit failure is visible, not requeued forever.
failed='f'*64;folder=fabric_ui.STORE/'material-bakes'/failed;folder.mkdir(parents=True,exist_ok=True)
(folder/'status.json').write_text(json.dumps({'state':'baking'}))
assert material_bake.state(failed,fabric_ui.STORE)['state']=='idle'
(folder/'status.json').write_text(json.dumps({'state':'failed','message':'Example failure'}))
assert material_bake.state(failed,fabric_ui.STORE)['state']=='failed'
print('NATIVE_MATERIAL_BAKE_PASS',json.dumps({'async':True,'cache':True,'embedded_images':len(doc['images']),
    'red_pixels':red,'green_pixels':green,'source_unchanged':True,'shader_invalidation':True}),flush=True)
