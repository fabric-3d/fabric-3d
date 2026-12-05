"""Real WK/Cocoa regression checks for autosave, gallery dismissal and idle drawing."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import autosave,wk_bridge,cloud_sessions,cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
cloud_connection.find_cli=lambda backend:None
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def surfaces():
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 return window,web
def evaluate(script):
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(surfaces()[1],'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'autosave-ui',ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,statusLayout:window.__testStatusLayout,saved:document.querySelector('[data-autosave-status]')?.textContent,cursor:!!document.querySelector('[data-native-agent-cursor]:not([hidden])'),spread:document.querySelector('[data-review-photos]').dataset.spread??null,dialog:document.querySelector('[data-review-dialog]').open,preview:window.__testPreview?{model:!!window.__testPreview.model,asset:!!window.__testPreview.asset,textures:window.__testPreview.textureCache.size}:null}})")
 log=fabric_ui.STORE/'feedback.jsonl'
 if log.exists():
  for line in reversed(log.read_text().splitlines()):
   entry=json.loads(line)['entry']
   if entry.get('test')=='autosave-ui':return entry
 return {}
phase=0;started=time.monotonic();at=0;checks=[];last={};draws=0;draw_start=0;handle=None;stamp=None

def draw():
 global draws
 draws+=1

def finish(passed,error=None):
 cloud_sessions.JOBS.pop('cursor-fixture',None)
 if handle:bpy.types.SpaceView3D.draw_handler_remove(handle,'WINDOW')
 server.close();result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'viewport_draws':draws-draw_start},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.3)

def tick():
 global phase,at,last,handle,draw_start,stamp
 try:
  if time.monotonic()-started>70:raise TimeoutError('phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .15
  last=stats()
  if phase==0:
   if not last.get('ready'):return .15
   if last.get('view')!='blender':
    evaluate("document.querySelector('[data-workspace-view=blender]').click()");return .15
   view=next(a for a in bpy.context.screen.areas if a.type=='VIEW_3D')
   assert not view.spaces.active.overlay.show_floor and not view.spaces.active.overlay.show_ortho_grid
   view.spaces.active.overlay.show_floor=True;fabric_ui.ensure_chat_workspace(force=True)
   assert view.spaces.active.overlay.show_floor
   view.spaces.active.overlay.show_floor=False
   checks.append('Native grid starts hidden and preserves an explicit user toggle')
   evaluate("(()=>{const group=document.querySelector('.workspace-status'),cloud=group.querySelector('[data-cloud-connection]'),save=group.querySelector('[data-autosave-status]');const current=cloud.getBoundingClientRect(),auto=save.getBoundingClientRect();group.replaceWith(cloud);const original=cloud.getBoundingClientRect();cloud.replaceWith(group);group.append(cloud);window.__testStatusLayout={dx:current.right-original.right,dy:current.top-original.top,gap:current.left-auto.right,aligned:Math.abs((auto.top+auto.bottom-current.top-current.bottom)/2)<1}})()")
   bpy.context.scene.objects['Cube'].location.x=1.25;bpy.context.view_layer.update();at=time.monotonic();phase=1
  elif phase==1:
   if autosave.status()['state']!='saved' or not last.get('saved','').startswith('Saved '):return .15
   assert autosave.read_manifest()['scenes']
   position=last['statusLayout'];assert abs(position['dx'])<1 and abs(position['dy'])<1 and position['gap']==12 and position['aligned'],position
   checks.append('Cloud status keeps its original position with autosave immediately beside it')
   stamp=autosave.read_manifest()['saved_at'];at=time.monotonic();phase=2
  elif phase==2:
   if time.monotonic()-at<3:return .15
   assert autosave.read_manifest()['saved_at']==stamp,'Idle UI is continually rewriting recovery checkpoints'
   checks.append('A native transform autosaves, displays Saved status and stays idle without repeated writes')
   evaluate("(()=>{const p=window.FabricRigEditor.prototype;const show=p.show;p.show=function(...args){window.__testPreview=this;return show.apply(this,args)};document.querySelector('[data-workspace-view=simple]').click()})()");phase=3
  elif phase==3:
   if last.get('view')!='simple' or not (last.get('preview') or {}).get('model'):return .15
   evaluate("document.querySelector('[data-workspace-view=blender]').click()");phase=4
  elif phase==4:
   if last.get('view')!='blender' or (last.get('preview') or {}).get('model') or (last.get('preview') or {}).get('asset'):return .15
   assert last['preview']['textures']==0
   checks.append('Simple preview loads and releases its model and textures on returning to Blender')
   evaluate("(()=>{const stack=document.querySelector('[data-review-photos]');stack.hidden=false;stack.parentElement.hidden=false;stack.innerHTML='<button>One</button><button>Two</button>';stack.dispatchEvent(new Event('pointerenter'));stack.firstElementChild.focus();document.querySelector('[data-review-dialog]').showModal();document.querySelector('[data-review-dialog]').close()})()");phase=5
  elif phase==5:
   if last.get('dialog') or last.get('spread') is not None:return .15
   checks.append('Closing the image viewer collapses the thumbnail group after focus restoration')
   evaluate("document.querySelector('[data-review-photos]').dispatchEvent(new Event('pointerenter'))");phase=6
  elif phase==6:
   if last.get('spread')!='true':return .15
   native=wk_bridge.library().GHOST_FabricNativeInteraction;native.argtypes=[ctypes.c_void_p];native.restype=None;native(surfaces()[0]);phase=7
  elif phase==7:
   if last.get('spread') is not None:return .15
   checks.append('A native Cocoa interaction collapses the expanded image group')
   job=cloud_sessions.Job({'jobId':'cursor-fixture','sceneId':bpy.context.scene.get('fabric_simple_id'),'agentBackend':'fabric_cloud'},bpy.context.scene)
   job.visual.update(object='Cube',point=[1.25,0,0]);cloud_sessions.JOBS['cursor-fixture']=job
   handle=bpy.types.SpaceView3D.draw_handler_add(draw,(),'WINDOW','POST_PIXEL');at=time.monotonic();phase=8
  elif phase==8:
   if not last.get('cursor'):return .15
   if time.monotonic()-at<1:return .15
   draw_start=draws;at=time.monotonic();phase=9
  elif phase==9:
   if time.monotonic()-at<2:return .15
   assert last.get('cursor') and draws-draw_start<5,(draws-draw_start,last)
   checks.append('The agent cursor remains visible without forcing native viewport renders at 8 FPS')
   finish(True);return None
  return .15
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
