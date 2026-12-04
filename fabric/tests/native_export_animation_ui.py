"""Visible File → Export save/cancel and skinned animation in Simple view."""
import ctypes,json,os
from pathlib import Path
import subprocess,tempfile,time,traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge,view_host,file_export,material_bake
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT'])
folder=Path(tempfile.mkdtemp(prefix='fabric-export-ui-'));output=folder/'animated.glb'
scenes=[s for s in bpy.data.scenes if any(o.animation_data and o.animation_data.action for o in s.objects) and any(o.type=='MESH' and not o.hide_get() for o in s.objects)]
if not scenes:
 scene=bpy.context.scene
 bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
 bpy.ops.object.armature_add();rig=bpy.context.object;rig.name='Hidden Playback Rig'
 bpy.ops.mesh.primitive_cube_add();mesh=bpy.context.object;mesh.name='Animated Mesh'
 vg=mesh.vertex_groups.new(name=rig.data.bones[0].name);vg.add(range(len(mesh.data.vertices)),1,'REPLACE')
 modifier=mesh.modifiers.new('Skin','ARMATURE');modifier.object=rig;mesh.parent=rig
 rig.pose.bones[0].location.x=0;rig.pose.bones[0].keyframe_insert(data_path='location',frame=1)
 rig.pose.bones[0].location.x=2;rig.pose.bones[0].keyframe_insert(data_path='location',frame=12)
 scene.frame_start=1;scene.frame_end=12;scene.frame_set(1);rig.hide_set(True);scenes=[scene]
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def evaluate(script):
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(web,'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'export-animation',ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,clips:window.__animationStage?.clips?.map(c=>({name:c.name,duration:c.duration})),skinCount:window.__skinCount,movement:window.__animationMovement,exportDisabled:document.querySelector('[data-export]').disabled,text:document.querySelector('.chat')?.innerText,playDisabled:document.querySelector('[data-animation-play]')?.disabled}})")
 log=fabric_ui.STORE/'feedback.jsonl'
 if log.exists():
  for line in reversed(log.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='export-animation':return value
 return {}
def browser():
 return next(((w,a) for w in bpy.context.window_manager.windows for a in w.screen.areas if a.type=='FILE_BROWSER'),None)
file_choice=None
def choose_file(cancel=False):
 global file_choice
 pair=browser()
 if not pair:return False
 w,a=pair;r=next(r for r in a.regions if r.type=='WINDOW')
 if file_choice is None or file_choice[0]!=w.as_pointer():
  if not cancel:
   a.spaces.active.params.directory=(str(folder)+os.sep).encode();a.spaces.active.params.filename=output.name
  file_choice=(w.as_pointer(),time.monotonic())
  return False
 if time.monotonic()-file_choice[1]<1:return False
 with bpy.context.temp_override(window=w,area=a,region=r):
  result=bpy.ops.file.cancel() if cancel else bpy.ops.file.execute()
 file_choice=None
 return True
phase=0;index=0;started=time.monotonic();last={};checks=[];original_file=bpy.data.filepath;probe_scene=None

def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'output':str(output)},indent=2))
 material_bake.shutdown()
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.5)
def tick():
 global phase,index,last,probe_scene
 try:
  if time.monotonic()-started>100:raise TimeoutError('Phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  if browser() and phase not in {5,8}:return .2
  if phase not in {5,8}:last=stats()
  if phase==0:
   if not last.get('ready'):return .2
   evaluate("const p=FabricRigEditor.prototype;const original=p.load;p.load=async function(...args){const r=await original.apply(this,args);window.__animationStage=this;window.__skinCount=0;this.model?.traverse(n=>{if(n.isSkinnedMesh)window.__skinCount++});return r}")
   probe_scene=scenes[index];bpy.context.window.scene=probe_scene;fabric_ui.new_conversation(probe_scene);view_host.publish_conversation()
   evaluate("window.__animationStage=null;window.__animationMovement=null;document.querySelector('[data-workspace-view=simple]').click()")
   phase=1
  elif phase==1:
   if last.get('view')!='simple' or not last.get('clips') or not last.get('skinCount'):return .2
   evaluate("document.querySelector('[data-view=animation]').click()");phase=2
  elif phase==2:
   if last.get('playDisabled'):return .2
   evaluate("(()=>{const s=window.__animationStage;window.__animationMovement=false;for(const c of s.clips){const bones=()=>{const out=[];s.model.updateMatrixWorld(true);s.model.traverse(n=>{if(n.isBone)out.push(...n.matrixWorld.elements)});return JSON.stringify(out)};s.seekAnimation(c.name,0);const first=bones();s.seekAnimation(c.name,c.duration*.37);if(first!==bones())window.__animationMovement=true}s.seekAnimation(s.clips[0].name,0)})()")
   phase=3
  elif phase==3:
   if last.get('movement') is None:return .2
   assert last['movement'],last
   checks.append('Simple renders skin and changing animated bones: '+probe_scene.name)
   evaluate("document.querySelector('[data-workspace-view=blender]').click()");phase=4
  elif phase==4:
   if last.get('view')!='blender':return .2
   index+=1
   if index<len(scenes):phase=0;return .2
   evaluate("document.querySelector('[data-export]').click();document.querySelector('.export-dialog input[value=glb]').checked=true;document.querySelector('.export-dialog form').requestSubmit()")
   phase=5
  elif phase==5:
   if choose_file():phase=6
  elif phase==6:
   if not output.exists() or file_export.PENDING:return .2
   if 'Export saved.' not in last.get('text',''):return .2
   assert output.read_bytes()[:4]==b'glTF'
   assert bpy.data.filepath==original_file
   checks.append('The actual File → Export form opens the native file selector and saves an animated GLB locally')
   evaluate("document.querySelector('[data-export]').click();document.querySelector('.export-dialog form').requestSubmit()")
   phase=8
  elif phase==8:
   if choose_file(cancel=True):phase=9
  elif phase==9:
   if file_export.PENDING or last.get('exportDisabled'):return .2
   checks.append('Cancelling the native file selector settles the request and re-enables Export')
   finish(True);return None
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
