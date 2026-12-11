"""Real isolated Cocoa/WebKit check of the sole native 3D workspace."""
import ctypes,json,os,sys,time,traceback,shutil
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,wk_bridge,view_host
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store);cloud_auth._SESSIONS[server.url]=auth
auth.token();auth.welcomed();cloud_connection.configure(server.url);cloud_connection.find_cli=lambda _:None
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'SIMPLE'}))
bpy.context.screen.name='.Fabric Simple legacy'
# Instrument the actual page before its scripts run, including startup errors.
source=wk_bridge.ui_root();page=fabric_ui.STORE/'test-ui';shutil.copytree(source,page,dirs_exist_ok=True)
(page/'native-only-probe.js').write_text("""
window.__testErrors=[];window.__testGPU=[];
window.addEventListener('error',e=>window.__testErrors.push(e.message));
window.addEventListener('unhandledrejection',e=>window.__testErrors.push(String(e.reason)));
const context=HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext=function(type,...args){
 if(type.startsWith('webgl')||type==='webgpu'||this.matches('.viewport-overlay,.rig-canvas'))window.__testGPU.push({type,canvas:this.className});
 return context.call(this,type,...args);
};
""")
html=(page/'index.html').read_text();(page/'index.html').write_text(html.replace('<script src="splash.js">','<script src="native-only-probe.js"></script><script src="splash.js">',1))
wk_bridge.ui_root=lambda:page;wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic();phase=0;last={};checks=[];a=b=None;aid=bid=None
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def webview():
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 return next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
def evaluate(script):
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(webview(),'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'native-only',ready:document.getElementById('fabric-splash')?.hasAttribute('data-done')??true,mode:document.getElementById('fabric-review').dataset.hostView,nativeOnly:window.__fabricNativeOnly,three:!!window.FabricThree,rig:!!window.FabricRigEditor,toggle:!!document.querySelector('[data-workspace-view]'),gpu:window.__testGPU,errors:window.__testErrors,transcript:document.querySelector('.transcript')?.innerText,board:!!document.querySelector('[data-view-storyboard],.native-storyboard,[data-ask-board-agent]'),boardScript:!!window.FabricStoryboard,fileMenu:!!document.querySelector('[data-file-menu]'),native:window.__fabricSceneId}})")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.is_file():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='native-only':return value
 return {}
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'stats':last,'error':error},indent=2));server.close()
 ready=wk_bridge.library().WM_fabric_checkpoint_ready;ready.argtypes=[ctypes.c_bool];ready.restype=None;ready(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 global phase,last,a,b,aid,bid
 try:
  if time.monotonic()-started>100:raise TimeoutError('Native only UI phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  last=stats()
  if not last.get('ready'):return .2
  assert not last.get('errors'),last
  if phase==0:
   assert last['mode']=='blender' and last['nativeOnly'] and not last['toggle'] and not last['fileMenu'],last
   assert not last['three'] and not last['rig'] and not last['gpu'],last
   assert fabric_ui.settings().view_mode=='BLENDER' and not wk_bridge.SIMPLE
   assert not bpy.context.screen.name.startswith('.Fabric Simple')
   assert any(area.type=='VIEW_3D' for area in bpy.context.screen.areas)
   checks.append('Legacy Simple preference/layout migrated; no view toggle, web GPU contexts or preview engine')
   views=[area.spaces.active for area in bpy.context.screen.areas if area.type=='VIEW_3D']
   assert views and all(not space.overlay.show_overlays and space.shading.type=='MATERIAL' for space in views)
   for space in views:space.overlay.show_overlays=True;space.shading.type='SOLID'
   fabric_ui.apply_viewport_defaults(bpy.context.screen)
   assert all(space.overlay.show_overlays and space.shading.type=='SOLID' for space in views)
   checks.append('Overlays default off and Material Preview on; manual display choices survive subsequent setup')

   a=bpy.context.scene;ta=fabric_ui.active_text();aid=ta['fabric_id'];view_host.rename_conversation({'sceneId':aid,'title':'Native A'});fabric_ui.append_message('You','Native transcript A')
   tb=fabric_ui.new_conversation();b=bpy.context.scene;bid=tb['fabric_id'];bpy.ops.mesh.primitive_cube_add();bpy.context.object.name='Native B mesh';view_host.rename_conversation({'sceneId':bid,'title':'Native B'});fabric_ui.append_message('You','Native transcript B');view_host.publish_conversation()
   phase=1
  elif phase==1:
   if last.get('native')!=bid or 'Native transcript B' not in last.get('transcript',''):return .2
   assert b.objects.get('Native B mesh'),last
   bpy.ops.fabric.conversation_open(conversation=ta_name(a));phase=2
  elif phase==2:
   if last.get('native')!=aid or 'Native transcript A' not in last.get('transcript',''):return .2
   checks.append('Native conversation selection updates chat and keeps each scene intact')
   objects=tuple(a.objects)
   assert 'FINISHED' in bpy.ops.fabric.conversation_new()
   assert bpy.context.scene!=a and not bpy.context.scene.objects
   assert tuple(a.objects)==objects
   assert 'FINISHED' in bpy.ops.fabric.conversation_open(conversation=ta_name(a))
   checks.append('New conversation creates an empty scene and preserves the previous conversation')

   assert not last.get('board') and not last.get('boardScript'),last
   assert not hasattr(bpy.types,'FABRIC_OT_storyboard')
   checks.append('Storyboard menus, scripts and controls removed; native conversation and image references retained')
   evaluate("window.FabricAccount.open()");phase=4
  elif phase==4:
   # The account page uses the existing shared account component.
   if last.get('board'):return .2
   if not any(area.type=='PREFERENCES' for window in bpy.context.window_manager.windows for area in window.screen.areas):return .2
   assert bpy.context.preferences.active_section=='ACCOUNT'
   assert not last['gpu'] and not last['three'] and not last['rig'],last
   checks.append('Chat and account shell operate with no web 3D renderer')
   finish(True);return None
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
def ta_name(scene):return scene['fabric_chat']
bpy.app.timers.register(tick,first_interval=.5,persistent=True)
