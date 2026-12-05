"""First-frame loading cover, one-click colors and adjacent appearance controls."""
import ctypes,json,os,subprocess,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import wk_bridge,cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=FakeCloud();server.deny_agents=True;wk_bridge.PORT=0
cloud_connection.find_cli=lambda name:None
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'dark':True,'paper_palette':'Paper','view_mode':'SIMPLE'}))
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def window():
 values=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 return next(send(values,'objectAtIndex:',i) for i in range(send(values,'count',returns=ctypes.c_ulong)) if send(send(values,'objectAtIndex:',i),'isKindOfClass:',klass('BlenderWindow'),returns=ctypes.c_bool))
def views():
 values=send(send(window(),'contentView'),'subviews')
 return [send(values,'objectAtIndex:',i) for i in range(send(values,'count',returns=ctypes.c_ulong))]
def covered():return any(send(view,'isKindOfClass:',klass('FabricStartupCover'),returns=ctypes.c_bool) for view in views())
early_cover=covered()
def capture(path):
 subprocess.run(['/usr/sbin/screencapture','-x','-l',str(send(window(),'windowNumber',returns=ctypes.c_long)),str(path)],capture_output=True,check=True)
send(window(),'displayIfNeeded',returns=None);capture(result.with_name(result.stem+'-loading.png'))
def evaluate(script):
 web=next(view for view in views() if send(view,'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(web,'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("(()=>{const root=document.getElementById('fabric-review'),box=s=>{const r=root.querySelector(s).getBoundingClientRect();return [r.left,r.right,r.width]};window.__TAURI__.core.invoke('feedback_append',{entry:{test:'theme-startup',ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),paper:root.querySelector('[name=fabric-paper]:checked')?.value,background:getComputedStyle(root).backgroundColor,scheme:getComputedStyle(root).colorScheme,accountSize:getComputedStyle(root.querySelector('[data-account-open]')).fontSize,icons:[box('[data-settings]'),box('[data-theme-toggle]'),box('[data-paper-menu]')],visibleGlyphs:root.querySelectorAll('[data-theme-glyph]:not([hidden])').length}})})()")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.exists():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='theme-startup':return value
 return {}
phase=0;started=time.monotonic();changed=started;last={};checks=[]
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'early_cover':early_cover,'checks':checks,'error':error,'stats':last},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.5)
def matches(paper,dark,color):
 expected='rgb('+', '.join(str(int(color[index:index+2],16)) for index in (0,2,4))+')'
 return fabric_ui.settings().paper_palette==paper and fabric_ui.settings().dark==dark and last.get('paper')==paper and last.get('background')==expected
def tick():
 global phase,last,changed
 try:
  if time.monotonic()-started>45:raise TimeoutError('Phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .1
  last=stats()
  if phase and time.monotonic()-changed>5:raise TimeoutError('A single click did not apply: '+str(last))
  if phase==0:
   if not last.get('ready') or covered():return .1
   assert early_cover,'Native UI was exposed before the loading screen'
   assert last['visibleGlyphs']==1 and last['accountSize']=='11px'
   gear,toggle,palette=last['icons'];assert 0<=toggle[0]-gear[1]<=12 and 0<=palette[0]-toggle[1]<=12,last
   checks.append('Startup is covered from window creation until the web loading screen paints')
   checks.append('Compact Account label and both appearance icons sit beside Settings')
   evaluate("document.querySelector('[data-paper-menu]').click();document.querySelector('[name=fabric-paper][value=Sky]').click()")
   phase=1;changed=time.monotonic()
  elif phase==1:
   if not matches('Sky',True,'24323d'):return .1
   checks.append('One color click applies Sky to native and web UI')
   evaluate("document.querySelector('[data-paper-menu]').click();document.querySelector('[data-theme-toggle]').click()")
   phase=2;changed=time.monotonic()
  elif phase==2:
   if not matches('Sky',False,'d9ecff'):return .1
   assert last['visibleGlyphs']==1
   checks.append('One light/dark icon click applies the complete light theme')
   fabric_ui.settings().paper_palette='Mint';phase=3;changed=time.monotonic()
  elif phase==3:
   if not matches('Mint',False,'ddf4e5'):return .1
   checks.append('Native settings color selection updates the web UI without a second click')
   fabric_ui.settings().dark=True;phase=4;changed=time.monotonic()
  elif phase==4:
   if not matches('Mint',True,'25372c'):return .1
   checks.append('Native dark checkbox repaints immediately')
   evaluate("document.querySelector('[name=fabric-paper][value=Rose]').click();document.querySelector('[name=fabric-paper][value=Stone]').click()")
   phase=5;changed=time.monotonic()
  elif phase==5:
   if not matches('Stone',True,'2c2c2c'):return .1
   checks.append('Fast palette changes keep the newest choice')
   capture(result.with_suffix('.png'));finish(True);return None
  return .1
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.05)
