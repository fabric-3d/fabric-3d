"""Real isolated Cocoa/WebKit check of the sole native 3D workspace."""
import ctypes,json,os,sys,time,traceback,shutil,subprocess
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
source=Path(__file__).resolve().parents[1]/'ui';page=fabric_ui.STORE/'test-ui';shutil.copytree(source,page,dirs_exist_ok=True)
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

from fabric_ui import examples,example_downloads
import io,zipfile,hashlib,urllib.request
original=None;original_objects=None;calls=[];first_id=None
entries=examples.catalog();fixture=Path(fabric_ui.STORE/'example-fixture');fixture.mkdir(exist_ok=True)
source=bpy.data.scenes.new('Download source');mesh=bpy.data.meshes.new('Example mesh');obj=bpy.data.objects.new('Example object',mesh);source.collection.objects.link(obj)
bpy.data.libraries.write(str(fixture/'fixture.blend'),{source},compress=True);bpy.data.scenes.remove(source)
raw_files={'fixture.blend':(fixture/'fixture.blend').read_bytes(),'chat.json':json.dumps({'messages':[['You','Example download test',1000]],'library':[]}).encode()}
stream=io.BytesIO()
with zipfile.ZipFile(stream,'w') as archive:
 for name,raw in raw_files.items():archive.writestr(name,raw)
raw=stream.getvalue();entry={**entries[0],'file':'fixture.blend','scene':'Download source','conversation':'chat.json','url':'https://cloud.fabric3d.ai/examples/v1/fixture.zip','bytes':len(raw),'unpacked_bytes':sum(map(len,raw_files.values())),'sha256':hashlib.sha256(raw).hexdigest(),'files':{name:{'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()} for name,data in raw_files.items()}}
examples.catalog=lambda:[entry,*entries[1:]]
real_open=urllib.request.urlopen

def routed(request,*args,**kwargs):
 if getattr(request,'full_url',request)==entry['url']:calls.append(1);return io.BytesIO(raw)
 return real_open(request,*args,**kwargs)
example_downloads.urllib.request.urlopen=routed


def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'examples',ready:document.getElementById('fabric-splash')?.hasAttribute('data-done')??true,errors:window.__testErrors,modals:document.querySelectorAll('dialog[data-cloud-question],.example-confirm[open]').length,tab:!!document.querySelector('[data-examples-tab],.examples-page'),cards:[...document.querySelectorAll('[data-cloud-question]')].filter(e=>!e.hidden).map(e=>({text:e.innerText,actions:[...e.querySelectorAll('.chat-request-actions button')].filter(b=>!b.hidden).map(b=>({height:b.getBoundingClientRect().height,top:b.getBoundingClientRect().top,font:getComputedStyle(b).fontSize,border:getComputedStyle(b).borderTopStyle})),progressRadius:getComputedStyle(e.querySelector('progress')).borderRadius})),transcript:document.querySelector('.transcript')?.innerText}})")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.is_file():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='examples':return value
 return {}
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'stats':last,'error':error},indent=2));server.close()
 ready=wk_bridge.library().WM_fabric_checkpoint_ready;ready.argtypes=[ctypes.c_bool];ready.restype=None;ready(True)
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
placeholder=None;original_name=None;loaded=None

def tick():
 global phase,last,original,original_objects,first_id,placeholder,original_name,loaded
 try:
  if time.monotonic()-started>100:raise TimeoutError('Examples UI phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  last=stats()
  if not last.get('ready'):return .2
  assert not last.get('errors'),last
  assert not last.get('modals') and not last.get('tab'),last
  if phase==0:
   original=bpy.context.scene;original_name=original['fabric_chat'];original_objects=[(o.name,tuple(o.location)) for o in original.objects]
   stubs=[s for s in bpy.data.scenes if s.get('fabric_example_pending')];assert len(stubs)==6 and all(not s.objects for s in stubs)
   assert not calls and not examples.cache().exists()
   placeholder=next(s for s in stubs if s.get('fabric_example_key')=='cat')
   bpy.ops.fabric.conversation_open(conversation=placeholder['fabric_chat']);phase=1
  elif phase==1:
   if not last.get('cards'):return .2
   text=last['cards'][0]['text'];assert 'Download Example - Scene?' in text and 'MiB' in text and entry['description'] in text,text
   assert not calls and examples.thread_states()[placeholder['fabric_simple_id']]['state']==2
   actions=last['cards'][0]['actions'];assert len(actions)==2 and all(a['height']==24 and a['font']=='11px' and a['border']=='solid' for a in actions),actions
   assert actions[0]['top']==actions[1]['top'] and last['cards'][0]['progressRadius']=='0px',last['cards'][0]
   checks.append('Compact bordered buttons share one row below the question; progress has square corners')
   subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_suffix('.png'))],capture_output=True)
   checks.append('Six lightweight example conversations in tree; selecting one shows description, size and Download inline with waiting badge')
   evaluate("document.querySelector('[data-cloud-question] .chat-request-actions button:last-of-type').click()");phase=2
  elif phase==2:
   if last.get('cards'):return .2
   assert not calls and not examples.AWAITING
   checks.append('Cancel closes only the inline prompt; no network request or modal')
   bpy.ops.fabric.conversation_open(conversation=placeholder['fabric_chat']);phase=3
  elif phase==3:
   if not last.get('cards'):return .2
   evaluate("document.querySelector('[data-cloud-question] .cloud-question-options button').click()");phase=4
  elif phase==4:
   if bpy.context.scene.get('fabric_example_pending') or 'Example download test' not in last.get('transcript',''):return .2
   loaded=bpy.context.scene;first_id=loaded['fabric_simple_id']
   assert len(calls)==1 and (original.get('fabric_scene_archive') or [(o.name,tuple(o.location)) for o in original.objects]==original_objects) and example_downloads.cached(examples.cache(),entry)
   assert len([s for s in bpy.data.scenes if s.get('fabric_example_key')=='cat'])==1
   assert not examples.AWAITING
   checks.append('Confirmed download verifies, caches and replaces its tree placeholder with a normal chat and preserved history')
   bpy.ops.fabric.conversation_open(conversation=original_name);phase=5
  elif phase==5:
   if bpy.context.scene.get('fabric_chat')!=original_name:return .2
   original=bpy.context.scene
   assert [(o.name,tuple(o.location)) for o in original.objects]==original_objects
   bpy.ops.fabric.conversation_open(conversation=loaded['fabric_chat']);phase=6
  elif phase==6:
   if bpy.context.scene.get('fabric_simple_id')!=first_id:return .2
   loaded=bpy.context.scene
   assert len(calls)==1 and not last.get('cards')
   checks.append('Loaded example opens as an ordinary conversation without downloading again')
   evaluate("window.__answerCount=0;FabricCloudQuestions.show('fixture-job',{id:'agent-input',question:'Choose how to continue',options:['Continue']},{answer:async()=>{window.__answerCount++},stop:async()=>{}},window.__fabricSceneId)");phase=7
  elif phase==7:
   if not last.get('cards'):return .2
   assert 'Choose how to continue' in last['cards'][0]['text']
   bpy.ops.fabric.conversation_open(conversation=original_name);phase=8
  elif phase==8:
   if last.get('cards'):return .2
   bpy.ops.fabric.conversation_open(conversation=loaded['fabric_chat']);phase=9
  elif phase==9:
   if not last.get('cards'):return .2
   evaluate("document.querySelector('[data-cloud-question] .cloud-question-options button').click()");phase=10
  elif phase==10:
   if last.get('cards'):return .2
   checks.append('Agent input stays inline, follows its conversation across switches, and resolves without a modal')
   finish(True);return None
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5,persistent=True)
