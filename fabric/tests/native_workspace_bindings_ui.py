"""Real workspace transitions and cancellable render jobs, using an isolated scene."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,cloud_sessions,wk_bridge,native_tools,native_render,workspace_state as state
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG')
server=Accounts();auth=cloud_auth.Session(server.url,server.store)
cloud_auth._SESSIONS[server.url]=auth;auth.token();auth.welcomed();cloud_connection.configure(server.url)
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);phase=0;started=time.monotonic();checks=[]
scene=None;old=None;material=None;render=None;other=None;other_path=None;beats=0;before_beats=0
deferred=None;cancel_at=0
def ready(name):
 return bpy.context.workspace.name==name and fabric_ui.WORKSPACE==bpy.context.workspace.as_pointer() and fabric_ui.WORKSPACE_PENDING is None
def switch(name):bpy.context.window.workspace=bpy.data.workspaces[name]
def editors(kind):return [a.spaces.active for a in bpy.context.screen.areas if a.type==kind]
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'phase':phase,'heartbeats_during_render':beats-before_beats,'metrics':state.METRICS},indent=2))
 ready_fn=wk_bridge.library().WM_fabric_checkpoint_ready;ready_fn.argtypes=[ctypes.c_bool];ready_fn(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.2)
def tick():
 global phase,scene,old,material,render,other,other_path,beats,before_beats,deferred,cancel_at
 beats+=1
 try:
  if time.monotonic()-started>120:raise TimeoutError('Workspace phase '+str(phase))
  if not wk_bridge.READY:return .03
  if phase==0:
   if not ready('Layout'):return .03
   scene=bpy.context.scene;scene.name='Workspace UI A';obj=scene.objects['Cube']
   bpy.context.view_layer.objects.active=obj
   material=bpy.data.materials.new('Workspace UI coat');material.use_nodes=True
   obj.data.materials.clear();obj.data.materials.append(material)
   old=bpy.data.images.new('Workspace UI old',width=4,height=4);old.pack()
   node=material.node_tree.nodes.new('ShaderNodeTexImage');node.image=old;material.node_tree.nodes.active=node
   native_tools.execute_local('execute_blender_code',{'code':"""import bpy
m=bpy.context.object.active_material
i=bpy.data.images.new('Workspace UI applied',width=4,height=4);i.pack()
n=m.node_tree.nodes.new('ShaderNodeTexImage');n.image=i
p=next(n for n in m.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
m.node_tree.links.new(n.outputs['Color'],p.inputs['Base Color'])
"""},scene)
   switch('Texture Paint');phase=1
  elif phase==1:
   if not ready('Texture Paint'):return .03
   assert editors('IMAGE_EDITOR')[0].image.name=='Workspace UI applied'
   assert material.node_tree.nodes.active.image.name=='Workspace UI applied'
   assert bpy.context.object.mode=='TEXTURE_PAINT',bpy.context.object.mode
   assert editors('VIEW_3D')[0].shading.type=='SOLID'
   props=editors('PROPERTIES')[0];props.context='MATERIAL'
   editors('VIEW_3D')[0].overlay.show_overlays=False
   image=editors('IMAGE_EDITOR')[0];image.use_image_pin=True;image.image=old
   state.PENDING.add(scene.as_pointer());state.tick();assert image.image==old
   image.use_image_pin=False
   material.node_tree.nodes.active=next(n for n in material.node_tree.nodes if getattr(n,'image',None)==old)
   switch('Shading');phase=2
  elif phase==2:
   if not ready('Shading'):return .03
   assert bpy.context.object.active_material==material
   assert any(s.tree_type=='ShaderNodeTree' and s.shader_type=='OBJECT' for s in editors('NODE_EDITOR'))
   switch('Texture Paint');phase=3
  elif phase==3:
   if not ready('Texture Paint'):return .03
   assert editors('IMAGE_EDITOR')[0].image==old and material.node_tree.nodes.active.image==old
   assert editors('PROPERTIES')[0].context=='MATERIAL','Workspace entry reset native Properties to Chat'
   assert not editors('VIEW_3D')[0].overlay.show_overlays,'Workspace entry reset a manual viewport choice'
   checks.append('Texture Paint and Shading follow applied materials; pins, manual canvas and native Properties survive workspace changes')
   native_tools.execute_local('execute_blender_code',{'code':"import bpy\nbpy.context.object.keyframe_insert(data_path='location',frame=12)"},scene)
   switch('Animation');phase=4
  elif phase==4:
   if not ready('Animation'):return .03
   assert bpy.context.object.animation_data.action
   checks.append('Animation follows the edited object/action')
   switch('Rendering');phase=5
  elif phase==5:
   if not ready('Rendering'):return .03
   assert editors('IMAGE_EDITOR') and editors('VIEW_3D') and editors('OUTLINER')
   assert editors('PROPERTIES')[0].context=='RENDER'
   checks.append('Rendering exposes the result, camera/light setup, Outliner and native render controls')
   scene.render.engine='CYCLES';scene.cycles.device='CPU';scene.render.threads_mode='FIXED';scene.render.threads=2
   before_beats=beats
   render=native_render.command('render_scene',{'width':96,'height':64,'samples':2},scene)
   phase=6
  elif phase==6:
   value=native_render.command('get_render_status',{'id':render['id']},scene)
   if value['state'] in native_render.ACTIVE:return .03
   assert value['state']=='complete',value
   assert beats-before_beats>2
   assert editors('IMAGE_EDITOR')[0].image and Path(bpy.path.abspath(editors('IMAGE_EDITOR')[0].image.filepath))==Path(value['path'])
   checks.append('A real background render completes with a verified output and responsive UI timer')
   other=bpy.data.scenes.new('Workspace UI B')
   mesh=scene.objects['Cube'].data.copy();mesh.materials.clear()
   paint_object=bpy.data.objects.new('Other paint object',mesh);other.collection.objects.link(paint_object)
   other_material=bpy.data.materials.new('Other paint material');other_material.use_nodes=True;mesh.materials.append(other_material)
   canvas=bpy.data.images.new('Other paint canvas',width=4,height=4);canvas.pack()
   tex=other_material.node_tree.nodes.new('ShaderNodeTexImage');tex.image=canvas
   shader=next(n for n in other_material.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
   other_material.node_tree.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
   state.set_targets(other,{'object':paint_object.name,'material':other_material.name,'image':canvas.name})
   other_path=fabric_ui.STORE/'other-render.png'
   image=bpy.data.images.new('Other conversation output',width=4,height=4)
   image.filepath_raw=str(other_path);image.file_format='PNG';image.save()
   state.record_render(other,other_path)
   scene.cycles.use_adaptive_sampling=False
   render=native_render.command('render_scene',{'width':512,'height':512,'samples':2048},scene)
   def select_other():
    bpy.context.window.scene=other;switch('Texture Paint')
   deferred=cloud_sessions.on_main(select_other,ready=cloud_sessions.native_ready)
   cancel_at=beats+8;phase=7
  elif phase==7:
   assert bpy.app.is_job_running('RENDER')
   assert bpy.context.window_manager.is_interface_locked
   assert bpy.context.scene==scene and not deferred.done()
   try:native_tools.execute_local('execute_blender_code',{'code':'raise AssertionError("must not execute")'},scene)
   except RuntimeError as error:assert 'native render' in str(error)
   else:raise AssertionError('Scene mutation was allowed while rendering')
   if beats<cancel_at:return .03
   checks.append('Native scene mutations wait while the render worker owns the data; UI timers and Stop remain responsive')
   native_render.command('cancel_render',{'id':render['id']},scene);phase=8
  elif phase==8:
   value=native_render.command('get_render_status',{'id':render['id']},scene)
   if value['state'] in native_render.ACTIVE:return .03
   assert value['state']=='cancelled' and not bpy.app.is_job_running('RENDER'),value
   if not deferred.done() or not ready('Texture Paint'):return .03
   assert bpy.context.scene==other and editors('IMAGE_EDITOR')[0].image.name=='Other paint canvas'
   checks.append('Cancel stops the native job without reporting a completed render')
   checks.append('Queued conversation/workspace changes resume after rendering with the correct paint canvas')
   bpy.context.window.workspace=bpy.data.workspaces['Rendering'];phase=9
  elif phase==9:
   if not ready('Rendering'):return .03
   image=editors('IMAGE_EDITOR')[0].image
   assert image and Path(bpy.path.abspath(image.filepath))==other_path
   checks.append('Render files remain isolated to their owning conversation')
   state.capture_visible()
   path=Path(os.environ['BLENDER_USER_CONFIG'])/'workspace-ui.blend'
   bpy.data.libraries.write(str(path),{scene,other},compress=True)
   finish(True);return None
  return .03
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
