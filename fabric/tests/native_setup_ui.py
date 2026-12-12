"""Native setup controls against a local account fixture; no provider jobs."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,setup_checks,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG')
server=Accounts();auth=cloud_auth.Session(server.url,server.store);cloud_auth._SESSIONS[server.url]=auth
cloud_connection.configure(server.url);auth.token();server.guest=False;auth.welcomed()
fabric_ui.STORE.mkdir(parents=True,exist_ok=True);(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
manager=setup_checks.manager(fabric_ui.STORE)
choices=[{'key':k,'name':k.title(),'choice':{'backend':k}} for k in ['codex','claude']]
manager.choices={c['key']:c for c in choices};manager.still_owned=lambda:None;manager.signature=lambda key:'fixture'
for key in ['account','cloud_connection']:manager.check(key,'passed')
manager.update(choices=choices,selected=None,busy=False,complete=False)
manager.discover=manager.snapshot
runs=[];active=0;peak=0;gate=None
import threading
outcome='pass'
def run_fixture(key,allow_generation=False):
 global active,peak,gate
 assert allow_generation is True
 with manager.lock:
  active+=1;peak=max(peak,active);runs.append(key);gate=threading.Event();current=gate
  manager.cancelled.clear();manager.update(selected=key,busy=True,complete=False,error=None)
  for item in ['agent_connection','text','cloud_call','image']:manager.check(item,'pending')
  manager.check('agent_connection','passed');manager.check('text','running')
 current.wait(25)
 if manager.cancelled.is_set():manager.update(busy=False,complete=False)
 else:
  for item in setup_checks.KEYS:manager.check(item,'passed')
  manager.update(busy=False,complete=True)
 active-=1
 return manager.snapshot()
def cancel_fixture():
 manager.cancelled.set()
 if gate:gate.set()
 return manager.snapshot()
manager.run=run_fixture;manager.cancel=cancel_fixture
wk_bridge.PORT=0
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p];objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def webview():
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 for j in range(send(windows,'count',returns=ctypes.c_ulong)):
  window=send(windows,'objectAtIndex:',j);views=send(send(window,'contentView'),'subviews')
  for i in range(send(views,'count',returns=ctypes.c_ulong)):
   view=send(views,'objectAtIndex:',i)
   if send(view,'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool):return view
 raise RuntimeError('Native WebView not found')
def evaluate(code):
 string=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(code.encode()),ctypes.c_void_p));send(webview(),'evaluateJavaScript:completionHandler:',string,None,returns=None)

result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic();phase=0;checked=[];next_at=0

def stats():
 evaluate("""(()=>{const d=document.querySelector('.fabric-setup'),s=d?.querySelector('[data-setup-agent]'),line=d?.querySelector('[data-setup-status]'),b=d?.querySelector('[data-setup-agent-button]'),menu=d?.querySelector('.context-menu');window.__TAURI__.core.invoke('feedback_append',{entry:{test:'setup-native',open:!!d?.open,selected:s?.value,label:b?.querySelector('span')?.textContent,visible:b&&!b.hidden&&getComputedStyle(b).display!=='none',themed:b?.classList.contains('paper-select'),menuOpen:!!menu&&!menu.hidden&&menu.matches(':popover-open'),menuParent:menu?.parentElement===d,menuColor:menu&&getComputedStyle(menu).backgroundColor,buttonColor:b&&getComputedStyle(b).backgroundColor,state:line?.dataset.state,text:line?.textContent,animation:line?.firstElementChild&&getComputedStyle(line.firstElementChild).animationName,oldControls:!!d?.querySelector('[data-setup-run],[data-setup-stop],[data-setup-skip],[data-setup-checks]'),finish:d?.querySelector('[data-setup-finish]')?.disabled,finishText:d?.querySelector('[data-setup-finish]')?.textContent}})})()""")
 p=fabric_ui.STORE/'feedback.jsonl'
 if p.exists():
  for line in reversed(p.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='setup-native':return value
 return {}

def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checked,'error':error},indent=2));server.close()
 fn=wk_bridge.library().WM_fabric_checkpoint_ready;fn.argtypes=[ctypes.c_bool];fn(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)

def tick():
 global phase,next_at
 try:
  if time.monotonic()-started>65:raise TimeoutError('Setup UI phase '+str(phase))
  if not wk_bridge.READY or time.monotonic()<next_at:return .2
  value=stats()
  if not value.get('open'):evaluate('window.FabricSetup?.open()');return .5
  if phase==0:
   if not runs:
    evaluate("(()=>{const s=document.querySelector('[data-setup-agent]');s.value='codex';s.dispatchEvent(new Event('change',{bubbles:true}))})()");return .4
   assert runs==['codex'],runs
   if value.get('state')!='running':return .2
   assert value['label']=='Codex' and value['visible'] and value['themed'],value
   assert value['animation']=='fabric-setup-spin' and not value['oldControls'],value
   assert value['finishText'].startswith('Continue') and value['finish'] is True,value
   checked.append('Required modal checks selected Codex; one animated agent status and a disabled Continue action')
   manager.check('text','passed');manager.check('cloud_call','passed');manager.check('image','running');phase=1;next_at=time.monotonic()+1.2
  elif phase==1:
   if 'image generation' not in value.get('text',''):return .2
   checked.append('Status line follows the active image check')
   evaluate("document.querySelector('[data-setup-agent-button]').click()");phase=2;next_at=time.monotonic()+.4
  elif phase==2:
   if not value.get('menuOpen'):return .2
   assert value['menuParent'] and value['menuColor']==value['buttonColor'],value
   evaluate("[...document.querySelectorAll('.fabric-setup .context-menu button')].find(b=>b.textContent==='Claude').click()");phase=3;next_at=time.monotonic()+.5
  elif phase==3:
   if runs!=['codex','claude'] or value.get('label')!='Claude':return .2
   assert peak==1,(peak,runs)
   checked.append('Themed agent selection cancels the prior check and starts Claude without overlapping runs')
   gate.set();phase=4;next_at=time.monotonic()+1.2
  elif phase==4:
   if value.get('state')!='passed' or value.get('finish') is not False:return .2
   assert 'Agent ready' in value['text'],value
   checked.append('Verified completion turns green and enables Continue; polling does not repeat checks')
   assert runs==['codex','claude'],runs
   evaluate('window.FabricSetup.close()')
   from fabric_ui.ui_commands import dispatch
   dispatch({'command':'open_preferences'},fabric_ui.STORE)
   assert bpy.context.preferences.active_section=='FABRIC'
   assert fabric_ui.FABRIC_PT_preferences.bl_context=='fabric'
   checked.append('Setup checks remains in the Fabric3D settings tab')
   finish(True);return None
 except Exception:finish(False,traceback.format_exc());return None
 return .3
bpy.app.timers.register(tick,first_interval=1)
