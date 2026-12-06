"""Interactive isolated check: dismiss recovery notice, then Escape a native popup."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import autosave,cloud_auth,cloud_connection,scene_cache,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store);cloud_auth._SESSIONS[server.url]=auth
auth.token();auth.welcomed();cloud_connection.configure(server.url);cloud_connection.find_cli=lambda _:None
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'SIMPLE'}))
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic();phase=0;native_focus=False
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
def web_focused():
 window,web=surfaces();responder=send(window,'firstResponder')
 return send(responder,'isKindOfClass:',klass('NSView'),returns=ctypes.c_bool) and send(responder,'isDescendantOf:',web,returns=ctypes.c_bool)
def finish(passed,error=None):
 server.close();result.write_text(json.dumps({'passed':passed,'error':error,'native_focus':native_focus}))
 ready=wk_bridge.library().WM_fabric_checkpoint_ready;ready.argtypes=[ctypes.c_bool];ready.restype=None;ready(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 global phase,native_focus
 try:
  if time.monotonic()-started>180:raise TimeoutError('Recovery notice/popup test')
  if not wk_bridge.READY:return .2
  if phase==0:
   wk_bridge.scene_error(bpy.context.scene.get('fabric_simple_id'),scene_cache.SceneUnavailable('Recovery test: your saved work is safe.'))
   result.write_text(json.dumps({'phase':'notice'}));phase=1
  elif phase==1:
   evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'scene-recovery-notice',hidden:document.querySelector('[data-scene-error]').hidden,details:document.querySelector('[data-scene-error] details').open}})")
   path=fabric_ui.STORE/'feedback.jsonl'
   rows=[json.loads(line)['entry'] for line in path.read_text().splitlines()] if path.is_file() else []
   states=[row for row in rows if row.get('test')=='scene-recovery-notice']
   if not states:return .2
   assert not states[0]['details'],'Technical details expanded automatically'
   if os.environ.get('FABRIC_TEST_AUTO') and not states[-1]['hidden']:
    evaluate("document.querySelector('[data-scene-error-dismiss]').click()")
   if states[-1]['hidden'] and any(not row['hidden'] for row in states):
    bpy.context.window_manager.popup_menu(lambda self,ctx:self.layout.label(text='Press Escape to dismiss this test popup.'),title='Recovery popup test',icon='INFO')
    phase=2
  elif phase==2:
   if not web_focused():
    native_focus=True;result.write_text(json.dumps({'phase':'popup','native_focus':True}));phase=3
    if os.environ.get('FABRIC_TEST_AUTO'):
     bpy.context.window.event_simulate(type='ESC',value='PRESS')
     bpy.context.window.event_simulate(type='ESC',value='RELEASE')
  elif phase==3 and web_focused():finish(True);return None
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5,persistent=True)
