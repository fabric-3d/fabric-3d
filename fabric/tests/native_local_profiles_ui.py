"""Real native Settings/profile actions, embedded picker and a local MCP scene edit."""
import ctypes,json,os,shutil,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,cloud_sessions,local_profiles,local_agent_setup,local_agents,local_agent_preferences as preferences,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
from cloud_fake_server import FakeCloud, TOKEN
# Account/settings fixtures remain separate from the cloud edit transport.
edit_server=FakeCloud()
local_init=local_agents.LocalJob.__init__
def local_with_cloud(self,*args,**kwargs):
 local_init(self,*args,**kwargs)
 self.client=cloud_sessions.Client((edit_server.url,TOKEN));self.images.client=self.client
local_agents.LocalJob.__init__=local_with_cloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store);cloud_auth._SESSIONS[server.url]=auth
cloud_connection.configure(server.url);cloud_connection.find_cli=lambda _:None;auth.token();auth.welcomed()
fabric_ui.STORE.mkdir(parents=True,exist_ok=True);(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
fixture=fabric_ui.STORE/'fixture-agent';fixture.write_bytes(Path(__file__).with_name('local_acp_fixture.py').read_bytes());fixture.chmod(0o755)
os.environ['FABRIC_FIXTURE_ARGS']=str(fabric_ui.STORE/'acp-traffic.jsonl')
cfg=bpy.context.window_manager.fabric;cfg.local_agent_setup_name='Custom test';cfg.local_agent_setup_protocol='antigravity'
assert 'FINISHED' in bpy.ops.fabric.local_agent_setup(action='begin')
assert 'FINISHED' in bpy.ops.fabric.local_agent_setup(action='copy')
invitation=preferences.INVITATION;identity=invitation['id']
assert str(Path(invitation['folder'])/'instructions.md') in bpy.context.window_manager.clipboard
assert not local_profiles.profiles(fabric_ui.STORE)
profile={'name':'Custom test','protocol':'antigravity','executable':str(fixture),'args':[],'model':'','enabled':True}
(Path(invitation['folder'])/'response.json').write_text(json.dumps({'setup':identity,'token':invitation['token'],'profile':profile}))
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
def screenshot(name):
 if not os.environ.get('FABRIC_UI_SCREENSHOT'):return
 import subprocess
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 for j in range(send(windows,'count',returns=ctypes.c_ulong)):
  window=send(windows,'objectAtIndex:',j);title=send(send(window,'title'),'UTF8String',returns=ctypes.c_char_p)
  if title and any(word in title.decode() for word in ['Preferences','Settings']):
   number=send(window,'windowNumber',returns=ctypes.c_long)
   subprocess.run(['/usr/sbin/screencapture','-x','-l',str(number),os.environ['FABRIC_UI_SCREENSHOT']+'-'+name+'.png'],timeout=10,check=False);return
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
   checks.append('Plus creates a setup prompt without registering or executing an agent')
   from fabric_ui.ui_commands import dispatch
   dispatch({'command':'open_preferences','args':{'section':'LOCAL_AGENTS'}},fabric_ui.STORE);phase=1;return .6
  elif phase==1:
   if not preferences.PREVIEW:return .2
   screenshot('setup')
   checks.append('Dedicated Local Agents tab draws the list, plus button and setup preview')
   assert not local_profiles.profiles(fabric_ui.STORE)
   bpy.ops.fabric.local_agent_setup(action='connect');phase=2
  elif phase==2:
   if preferences.BUSY:return .2
   assert preferences.MESSAGE=='Agent connected.',preferences.MESSAGE
   assert local_profiles.get(fabric_ui.STORE,identity)['protocol']=='antigravity'
   screenshot('list')
   checks.append('Connect verifies ACP and registers only the reviewed agent')
   windows=[w for w in bpy.context.window_manager.windows if any(a.type=='PREFERENCES' for a in w.screen.areas)]
   assert windows,'Preferences window missing'
   for window in windows:
    with bpy.context.temp_override(window=window):bpy.ops.wm.window_close()
   checks.append('MCP Python is bundled: '+local_agents.python_executable())
   assert '/python/bin/' in local_agents.python_executable()
   phase=3
  elif phase==3:
   if last.get('agent')!='Custom test':return .2
   checks.append('Connection selects the agent in the real prompt picker')
   evaluate("(()=>{const f=document.querySelector('.composer'),t=f.querySelector('textarea');t.value='Make a cube';t.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit()})()")
   phase=4
  elif phase==4:
   for job in list(cloud_sessions.JOBS.values()):
    for question in list(job.pending_questions):job.message({'type':'answer','id':question,'result':{'answer':'Keep cube'}})
   if cloud_sessions.JOBS or 'Local CLI completed its native scene request.' not in last.get('text',''):return .2
   obj=bpy.context.scene.objects.get('Local Fixture Cube');assert obj and tuple(obj.location)==(4.,3.,2.),last
   records=[json.loads(line) for line in (fabric_ui.STORE/'acp-traffic.jsonl').read_text().splitlines()]
   launch=next(r['request']['params']['mcpServers'][0] for r in records if r['request']['method']=='session/new')
   assert launch['command']==local_agents.python_executable() and launch['args'][:2]==['-I','-u']
   checks.append('Antigravity ACP edits the scene using bundled isolated Python MCP and displays its reply')
   bpy.ops.fabric.local_agent_edit(identity=identity,agent_name='Renamed agent',executable=str(fixture),protocol='antigravity',arguments='[]');phase=5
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
