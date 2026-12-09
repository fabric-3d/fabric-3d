"""Real native Settings/profile actions, embedded picker and a local MCP scene edit."""
import ctypes,json,os,shutil,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,cloud_sessions,local_profiles,local_agent_preferences as preferences,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store);cloud_auth._SESSIONS[server.url]=auth
cloud_connection.configure(server.url);cloud_connection.find_cli=lambda _:None;auth.token();auth.welcomed()
fabric_ui.STORE.mkdir(parents=True,exist_ok=True);(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
fixture=fabric_ui.STORE/'fixture-agent';fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
assert 'FINISHED' in bpy.ops.fabric.local_agent_edit(agent_name='Custom test',executable=str(fixture),protocol='fabric',arguments='[]')
profile=local_profiles.profiles(fabric_ui.STORE)[0];identity=profile['id']
page=fabric_ui.STORE/'test-ui';shutil.copytree(wk_bridge.ui_root(),page,dirs_exist_ok=True)
(page/'local-agent-probe.js').write_text("window.__profileErrors=[];window.addEventListener('error',e=>window.__profileErrors.push(e.message));window.addEventListener('unhandledrejection',e=>window.__profileErrors.push(String(e.reason)));")
p=page/'index.html';p.write_text(p.read_text().replace('<script src="splash.js">','<script src="local-agent-probe.js"></script><script src="splash.js">',1))
wk_bridge.ui_root=lambda:page;wk_bridge.PORT=0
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
started=time.monotonic();phase=0;checks=[];last={}
result=Path(os.environ['FABRIC_UI_RESULT'])
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'local-profiles',ready:document.getElementById('fabric-splash')?.hasAttribute('data-done')??true,errors:window.__profileErrors,agent:document.querySelector('[data-conversation-agent] span')?.textContent,unavailable:document.querySelector('[data-conversation-agent]')?.classList.contains('unavailable'),text:document.querySelector('.transcript')?.innerText}})")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.exists():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='local-profiles':return value
 return {}
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'phase':phase,'checks':checks,'stats':last,'error':error},indent=2));server.close()
 fn=wk_bridge.library().WM_fabric_checkpoint_ready;fn.argtypes=[ctypes.c_bool];fn(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 global phase,last
 try:
  if time.monotonic()-started>90:raise TimeoutError('Local profiles phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  last=stats()
  if not last.get('ready'):return .2
  assert not last.get('errors'),last
  if phase==0:
   checks.append('Native Add operator saves a private available profile')
   bpy.ops.fabric.local_agent_action(identity=identity,action='use');phase=1
  elif phase==1:
   if last.get('agent')!='Custom test':return .2
   checks.append('Native Use selects the profile in the real prompt picker')
   bpy.context.preferences.active_section='SYSTEM';bpy.ops.screen.userpref_show('INVOKE_DEFAULT');phase=2;return .5
  elif phase==2:
   windows=[w for w in bpy.context.window_manager.windows if any(a.type=='PREFERENCES' for a in w.screen.areas)]
   assert windows,'Preferences window missing'
   for window in windows:
    with bpy.context.temp_override(window=window):bpy.ops.wm.window_close()
   checks.append('System preferences and local-agent controls draw without errors')
   bpy.ops.fabric.local_agent_test(payload=json.dumps(profile));phase=3
  elif phase==3:
   if preferences.BUSY:return .2
   assert preferences.MESSAGE=='Adapter connected.',preferences.MESSAGE
   checks.append('Native Test performs a non-generating adapter handshake in the background')
   evaluate("(()=>{const f=document.querySelector('.composer'),t=f.querySelector('textarea');t.value='Make a cube';t.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit()})()")
   phase=4
  elif phase==4:
   for job in list(cloud_sessions.JOBS.values()):
    for question in list(job.pending_questions):job.message({'type':'answer','id':question,'result':{'answer':'Keep cube'}})
   if cloud_sessions.JOBS or 'Local CLI completed its native scene request.' not in last.get('text',''):return .2
   obj=bpy.context.scene.objects.get('Local Fixture Cube');assert obj and tuple(obj.location)==(4.,3.,2.),last
   checks.append('Prompt runs the custom adapter through actual MCP/native tools and displays its reply')
   bpy.ops.fabric.local_agent_edit(identity=identity,agent_name='Renamed agent',executable=str(fixture),protocol='fabric',arguments='[]');phase=5
  elif phase==5:
   if last.get('agent')!='Renamed agent':return .2
   checks.append('Renaming keeps the selected profile identity and history')
   bpy.ops.fabric.local_agent_action(identity=identity,action='remove');phase=6
  elif phase==6:
   if not last.get('unavailable'):return .2
   assert 'Local CLI completed its native scene request.' in last.get('text','')
   assert not local_profiles.profiles(fabric_ui.STORE)
   checks.append('Removal marks the old choice unavailable while keeping its chat and scene')
   finish(True);return
  return .2
 except Exception:finish(False,traceback.format_exc())
bpy.app.timers.register(tick,first_interval=.3)
