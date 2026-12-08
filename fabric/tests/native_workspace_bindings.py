"""Real native editor targets, manual choices, isolation and scene-only recovery."""
import json,os,time
from pathlib import Path
import bpy,fabric_ui
from types import SimpleNamespace
from fabric_ui import native_tools,workspace_state as state
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
native_window=bpy.context.window
window=SimpleNamespace(scene=native_window.scene,workspace=native_window.workspace,screen=native_window.screen,view_layer=native_window.view_layer)
def switch(name):
 state.capture(window,window.scene,window.screen,window.workspace.name)
 workspace=bpy.data.workspaces[name]
 window.workspace=workspace;window.screen=workspace.screens[0];window.view_layer=window.scene.view_layers[0]
 state.apply(window)
def image_editors():return [a.spaces.active for a in window.screen.areas if a.type=='IMAGE_EDITOR']
path=Path(os.environ['BLENDER_USER_CONFIG'])/'bindings.blend'
if os.environ.get('FABRIC_BINDINGS_VERIFY'):
 bpy.ops.wm.open_mainfile(filepath=str(path),load_ui=False)
 state.reset();scene=bpy.data.scenes['Binding A'];native_window=bpy.context.window;native_window.scene=scene
 window=SimpleNamespace(scene=scene,workspace=native_window.workspace,screen=native_window.screen,view_layer=native_window.view_layer)
 switch('Texture Paint')
 assert image_editors()[0].image.name=='Old canvas'
 assert image_editors()[0].use_image_pin
 assert window.view_layer.objects.active.active_material.node_tree.nodes.active.image.name=='Old canvas'
 switch('Animation')
 assert window.view_layer.objects.active.animation_data.action
 switch('Rendering')
 assert image_editors()[0].image and Path(bpy.path.abspath(image_editors()[0].image.filepath)).is_file()
 print('WORKSPACE_BINDINGS_RESTART_PASS: scene-only checkpoints restore manual paint canvas and animation target',flush=True)
else:
 scene=window.scene;scene.name='Binding A';fabric_ui.new_conversation(scene)
 obj=scene.objects['Cube'];window.view_layer.objects.active=obj
 material=bpy.data.materials.new('Binding material');material.use_nodes=True
 obj.data.materials.clear();obj.data.materials.append(material)
 old=bpy.data.images.new('Old canvas',width=4,height=4);old.pack()
 node=material.node_tree.nodes.new('ShaderNodeTexImage');node.image=old;material.node_tree.nodes.active=node
 paint=bpy.data.workspaces['Texture Paint']
 for screen in paint.screens:
  for area in screen.areas:
   if area.type=='IMAGE_EDITOR':area.spaces.active.image=old
 native_tools.execute_local('execute_blender_code',{'code':"""import bpy
mat=bpy.context.object.active_material
image=bpy.data.images.new('Applied canvas',width=4,height=4);image.pack()
node=mat.node_tree.nodes.new('ShaderNodeTexImage');node.image=image
shader=next(n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
mat.node_tree.links.new(node.outputs['Color'],shader.inputs['Base Color'])
"""},scene)
 assert state.resolve(bpy.data.images,state.read(scene)['targets']['image']).name=='Applied canvas'
 switch('Texture Paint')
 assert image_editors()[0].image.name=='Applied canvas'
 assert material.node_tree.nodes.active.image.name=='Applied canvas'
 # Explicit pins and manual canvas choices survive unrelated animation edits.
 image_editors()[0].use_image_pin=True;image_editors()[0].image=old
 state.apply(window,restore_editor_choices=False);assert image_editors()[0].image==old
 image_editors()[0].use_image_pin=False
 material.node_tree.nodes.active=next(n for n in material.node_tree.nodes if getattr(n,'image',None)==old)
 switch('Shading');assert window.view_layer.objects.active==obj
 native_tools.execute_local('execute_blender_code',{'code':"import bpy\nbpy.context.object.keyframe_insert(data_path='location',frame=12)"},scene)
 switch('Texture Paint')
 assert image_editors()[0].image==old and material.node_tree.nodes.active.image==old
 switch('Animation');assert window.view_layer.objects.active.animation_data.action
 switch('Texture Paint')
 # Changing conversations reuses the native workspace but never its old image.
 state.capture(window,scene,window.screen,window.workspace.name)
 other=bpy.data.scenes.new('Binding B');window.scene=other;native_window.scene=other;window.view_layer=other.view_layers[0]
 bpy.ops.mesh.primitive_cube_add();other_obj=window.view_layer.objects.active
 other_mat=bpy.data.materials.new('Other material');other_mat.use_nodes=True;other_obj.data.materials.append(other_mat)
 other_image=bpy.data.images.new('Other conversation canvas',width=4,height=4);other_image.pack()
 other_node=other_mat.node_tree.nodes.new('ShaderNodeTexImage');other_node.image=other_image
 state.set_targets(other,{'object':other_obj.name,'material':other_mat.name,'image':other_image.name});state.apply(window)
 assert image_editors()[0].image==other_image and window.scene==other
 state.capture(window,other,window.screen,window.workspace.name)
 window.scene=scene;native_window.scene=scene;window.view_layer=scene.view_layers[0];state.apply(window);assert image_editors()[0].image==old
 try:state.set_targets(scene,{'object':obj.name,'material':material.name,'image':other_image.name})
 except ValueError:pass
 else:raise AssertionError('A texture from another conversation was accepted')
 image_editors()[0].use_image_pin=True
 state.capture(window,scene,window.screen,window.workspace.name)
 switch('Rendering')
 for i in range(5):
  rendered=Path(os.environ['BLENDER_USER_CONFIG'])/('render-cache-'+str(i)+'.png')
  old.save_render(str(rendered));state.record_render(scene,rendered);state.apply(window)
 assert sum(bool(image.get('fabric_render_preview')) for image in bpy.data.images)<=3,[(i.name,i.users,i.use_fake_user,getattr(i,'use_extra_user',None)) for i in bpy.data.images if i.get('fabric_render_preview')]
 state.PENDING.clear();state.tick()
 before=state.METRICS.copy();start=time.perf_counter()
 for _ in range(10000):state.tick()
 elapsed=time.perf_counter()-start
 assert state.METRICS['applications']==before['applications'],'Idle polling reapplied editor state'
 bpy.data.libraries.write(str(path),set(bpy.data.scenes),compress=True)
 print('WORKSPACE_BINDINGS_PASS',json.dumps({'idle_tick_microseconds':elapsed/10000*1e6,'metrics':state.METRICS,'checks':['new texture paints the applied material image','manual choice and pin preserved','shading and animation targets','cross-conversation isolation','unrelated edits preserve paint choices','bounded render image buffers']}),flush=True)
