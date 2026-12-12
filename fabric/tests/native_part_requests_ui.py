"""Submit multipart requests through the actual composer without paid generation."""
import base64,ctypes,json,os,shutil,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import cloud_auth,cloud_connection,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
from cloud_fake_server import IMAGE

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store)
cloud_auth._SESSIONS[server.url]=auth;auth.token();auth.welcomed()
cloud_connection.configure(server.url);cloud_connection.find_cli=lambda _:None
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
source=Path(os.environ.get('FABRIC_TEST_UI_SOURCE',Path(__file__).resolve().parents[1]/'ui'))
page=fabric_ui.STORE/'test-ui';shutil.copytree(source,page,dirs_exist_ok=True)
(page/'part-request-probe.js').write_text('''
window.__partRequests=[];window.__partErrors=[];
const originalInvoke=window.__TAURI__.core.invoke;
window.__TAURI__.core.invoke=async(command,args,...rest)=>{
 if(command==='generate_scene'){
  window.__partRequests.push({prompt:args.prompt,agent:args.agent,backend:args.agentBackend,
   attachments:args.attachments.map(a=>({name:a.name,data:a.data,origin:a.origin}))});
  return {messageOnly:true,summary:'Fixture accepted the complete request.',answer:{text:'Fixture accepted the complete request.'}};
 }
 return originalInvoke(command,args,...rest);
};
window.addEventListener('error',e=>window.__partErrors.push(e.message));
window.addEventListener('unhandledrejection',e=>window.__partErrors.push(String(e.reason)));
''')
html=(page/'index.html').read_text();assert html.count('<script src="app.js">')==1
(page/'index.html').write_text(html.replace('<script src="app.js">','<script src="part-request-probe.js"></script><script src="app.js">'))
wk_bridge.ui_root=lambda:page;wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic();phase=0;last={};checks=[]
prompts=[
 'Generate each asset in the park individually, then assemble the scene like the image.',
 'Generate a separate image for each part; do not build a 3D scene yet.',
 'Generate each component separately from the reference and arrange the objects into the scene.'
]
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def evaluate(script):
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 webview=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(webview,'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'part-requests',ready:document.getElementById('fabric-splash')?.hasAttribute('data-done'),requests:window.__partRequests,errors:window.__partErrors,text:document.querySelector('.chat')?.innerText,agent:document.querySelector('[data-conversation-agent]')?.innerText}})")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.exists():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='part-requests':return value
 return {}
def submit(index):
 evaluate("(()=>{const input=document.querySelector('.composer textarea');input.value="+json.dumps(prompts[index])+";input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()})()")
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'stats':last,'error':error},indent=2));server.close()
 ready=wk_bridge.library().WM_fabric_checkpoint_ready;ready.argtypes=[ctypes.c_bool];ready.restype=None;ready(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 global phase,last
 try:
  if time.monotonic()-started>70:raise TimeoutError('Composer regression phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  last=stats()
  assert not last.get('errors'),last
  assert 'Enable a design agent' not in last.get('text',''),last
  if phase==0:
   if not last.get('ready') or 'Fabric Cloud' not in last.get('agent',''):return .2
   # A real input attachment, not a mocked library entry.
   evaluate("(()=>{const data=Uint8Array.from(atob('"+base64.b64encode(IMAGE).decode()+"'),c=>c.charCodeAt(0));const transfer=new DataTransfer();transfer.items.add(new File([data],'park-reference.png',{type:'image/png'}));const input=document.querySelector('[data-attach-input]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}))})()")
   phase=1
  elif phase==1:
   if 'park-reference.png' not in last.get('text',''):return .2
   submit(0);phase=2
  elif phase in [2,3,4]:
   index=phase-2;requests=last.get('requests',[])
   if len(requests)<=index or last.get('text','').count('Fixture accepted the complete request.')<index+1:return .2
   request=requests[index]
   assert request['agent']=='all',request
   assert request['prompt']==prompts[index],request
   assert len(request['attachments'])==1 and request['attachments'][0]['name']=='park-reference.png',request
   assert request['attachments'][0]['data']==base64.b64encode(IMAGE).decode(),request
   checks.append('Complete prompt and reference reach the enabled agent without requiring a design role: '+prompts[index])
   if phase==4:finish(True);return None
   submit(index+1);phase+=1
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5,persistent=True)
