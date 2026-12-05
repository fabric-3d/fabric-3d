"""Real WK/Cocoa regression checks for autosave, gallery dismissal and idle drawing."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import autosave,wk_bridge,cloud_sessions,cloud_connection,view_host,native_tools
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
cloud_connection.find_cli=lambda backend:None
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'SIMPLE'}))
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
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'navigation',hidden:document.hidden,ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,chats:window.__testChats?.map(c=>({id:c.sceneId,busy:c.busy,loaded:c.sceneLoaded,detail:c.detailLoaded,revision:c.nativeRevision,deleted:c.deletedObjects})),selected:window.__testSelected,native:window.__fabricSceneId,text:document.querySelector('.transcript')?.innerText,rows:[...document.querySelectorAll('[data-conversation-scene]')].map(r=>r.dataset.conversationScene),width:document.querySelector('.chat').getBoundingClientRect().width,mesh:window.__testPreview?.asset?.meshes?.map(m=>m.name),popup:window.__testPopupRects??[],inert:document.querySelector('.shell').inert}})")
 log=fabric_ui.STORE/'feedback.jsonl'
 if log.exists():
  for line in reversed(log.read_text().splitlines()):
   entry=json.loads(line)['entry']
   if entry.get('test')=='navigation':return entry
 return {}



class Point(ctypes.Structure):_fields_=[('x',ctypes.c_double),('y',ctypes.c_double)]
def native_hover():
 window,_=surfaces();view=next(a for a in bpy.context.screen.areas if a.type=='VIEW_3D')
 header=next(r for r in view.regions if r.type=='HEADER');scale=wk_bridge.window_state()['pixel_scale']
 point=Point((header.x+100)/scale,(header.y+header.height/2)/scale)
 signature=ctypes.CFUNCTYPE(ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_ulong,Point,ctypes.c_ulong,ctypes.c_double,ctypes.c_long,ctypes.c_void_p,ctypes.c_long,ctypes.c_long,ctypes.c_float)
 event=signature(('objc_msgSend',objc))(klass('NSEvent'),objc.sel_registerName(b'mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:'),5,point,0,time.monotonic(),wk_bridge.window_state()['window'],None,0,0,0)
 send(send(window,'contentView'),'mouseMoved:',event,returns=None)

phase=0;started=time.monotonic();at=0;last={};checks=[]
def finish(passed,error=None):
 server.close();result.write_text(json.dumps({'passed':passed,'error':error,'checks':checks},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 global phase,at,last
 try:
  if time.monotonic()-started>35:raise TimeoutError('phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .15
  last=stats()
  if phase==0:
   if not last.get('ready') or last.get('view')!='simple':return .15
   evaluate("(()=>{const before=window.__fabricSetNativePopups;window.__fabricSetNativePopups=rects=>{window.__testPopupRects=rects;before(rects)};document.querySelector('[data-toggle-sidebar]').dispatchEvent(new Event('pointerenter'))})()")
   native_hover();at=time.monotonic();phase=1
  elif phase==1:
   if time.monotonic()-at<1.5:return .15
   visible=wk_bridge.library().WM_fabric_tooltip_visible;visible.argtypes=[ctypes.c_void_p];visible.restype=ctypes.c_bool
   assert not visible(bpy.context.window.as_pointer())
   assert not last.get('popup')
   checks.append('Leaked native hover input creates no Blender tooltip or cutout over Simple view')
   view=next(a for a in bpy.context.screen.areas if a.type=='VIEW_3D');region=next(r for r in view.regions if r.type=='WINDOW')
   with bpy.context.temp_override(area=view,region=region):bpy.ops.wm.call_panel('INVOKE_DEFAULT',name='VIEW3D_PT_view3d_properties',keep_open=True)
   phase=2
  elif phase==2:
   if not last.get('popup'):return .15
   checks.append('Genuine native popovers still appear and receive a web cutout')
   finish(True);return None
  return .15
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
