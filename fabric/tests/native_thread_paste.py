"""Actual macOS pasteboard/keyboard, composer attachments, and native thread badges."""
import ctypes,json,os,subprocess,sys,time,traceback
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import wk_bridge,view_host,cloud_sessions,cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud,fixture_png

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
fixture=fabric_ui.STORE/'fixture-codex';fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
cloud_connection.find_cli=lambda backend:str(fixture) if backend=='codex' else None
os.environ['CODEX_HOME']=str(fabric_ui.STORE/'codex-fixture')
os.environ['FABRIC_FIXTURE_ARGS']=str(fabric_ui.STORE/'cli-args.jsonl')
os.environ['FABRIC_FIXTURE_DELAY']='3'
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def string(value):return send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(value.encode()),ctypes.c_void_p))
def text(value):return ctypes.string_at(send(value,'UTF8String')).decode()
def data(value):return send(klass('NSData'),'dataWithBytes:length:',ctypes.cast(ctypes.c_char_p(value),ctypes.c_void_p),len(value))
def bytes_of(value):return ctypes.string_at(send(value,'bytes'),send(value,'length',returns=ctypes.c_ulong))
pasteboard=send(klass('NSPasteboard'),'generalPasteboard')
saved_clipboard=[]
items=send(pasteboard,'pasteboardItems')
for i in range(send(items,'count',returns=ctypes.c_ulong)):
 item=send(items,'objectAtIndex:',i);types=send(item,'types');saved=[]
 for j in range(send(types,'count',returns=ctypes.c_ulong)):
  kind=send(types,'objectAtIndex:',j);value=send(item,'dataForType:',kind)
  if value:saved.append((text(kind),bytes_of(value)))
 saved_clipboard.append(saved)
def clipboard(kind,value):
 send(pasteboard,'clearContents',returns=ctypes.c_long)
 send(pasteboard,'setData:forType:',data(value),string(kind),returns=ctypes.c_bool)
def restore_clipboard():
 send(pasteboard,'clearContents',returns=ctypes.c_long)
 array=send(klass('NSMutableArray'),'array')
 for saved in saved_clipboard:
  item=send(send(klass('NSPasteboardItem'),'alloc'),'init')
  for kind,value in saved:send(item,'setData:forType:',data(value),string(kind),returns=ctypes.c_bool)
  send(array,'addObject:',item,returns=None);send(item,'release',returns=None)
 send(pasteboard,'writeObjects:',array,returns=ctypes.c_bool)
def surfaces():
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 return window,web
def evaluate(script):send(surfaces()[1],'evaluateJavaScript:completionHandler:',string(script),None,returns=None)
class Point(ctypes.Structure):_fields_=[('x',ctypes.c_double),('y',ctypes.c_double)]
def paste_key():
 window,web=surfaces();send(window,'makeKeyAndOrderFront:',None,returns=None)
 signature=ctypes.CFUNCTYPE(ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_ulong,Point,ctypes.c_ulong,ctypes.c_double,ctypes.c_long,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_bool,ctypes.c_ushort)
 event=signature(('objc_msgSend',objc))(klass('NSEvent'),objc.sel_registerName(b'keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:'),10,Point(0,0),1<<20,time.monotonic(),send(window,'windowNumber',returns=ctypes.c_long),None,string('v'),string('v'),False,9)
 send(send(klass('NSApplication'),'sharedApplication'),'sendEvent:',event,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'thread-paste',ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,draft:document.querySelector('.composer textarea')?.value,focused:document.activeElement===document.querySelector('.composer textarea'),attached:[...document.querySelectorAll('.attachments img')].map(i=>i.naturalWidth),exportDisabled:document.querySelector('[data-export]')?.disabled,question:!!document.querySelector('dialog[data-cloud-question][open]'),text:document.querySelector('.chat')?.innerText}})")
 log=fabric_ui.STORE/'feedback.jsonl'
 if log.exists():
  for line in reversed(log.read_text().splitlines()):
   entry=json.loads(line)['entry']
   if entry.get('test')=='thread-paste':return entry
 return {}
def focus():evaluate("document.querySelector('.composer textarea').focus()")
def screenshot(name):
 path=result.with_name(result.stem+'-'+name+'.png')
 subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(path)],capture_output=True)
def finish(passed,error=None):
 restore_clipboard();server.close()
 cloud_sessions.JOBS.pop('other-thread-fixture',None)
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'states':wk_bridge.LAST_THREAD_STATES},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.5)
phase=0;started=time.monotonic();last={};checks=[];a=b=None;aid=bid=None;opened=0;working_at=0
def tick():
 global phase,last,a,b,aid,bid,opened,working_at
 try:
  if time.monotonic()-started>90:raise TimeoutError('phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .15
  last=stats()
  if phase==0:
   if not last.get('ready'):return .15
   a=bpy.context.scene;ta=fabric_ui.active_text() or fabric_ui.new_conversation(a);aid=ta['fabric_id'];view_host.rename_conversation({'sceneId':aid,'title':'Monkey'})
   tb=fabric_ui.new_conversation();b=bpy.context.scene;bid=tb['fabric_id'];view_host.rename_conversation({'sceneId':bid,'title':'Robot'})
   bpy.ops.fabric.conversation_open(conversation=ta.name);view_host.publish_conversation()
   opened=time.monotonic();phase=.5
  elif phase==.5:
   if time.monotonic()-opened<2:return .15
   if last.get('view')!='blender' or 'Robot' not in json.dumps(view_host.sync_conversations()):return .15
   clipboard('public.png',fixture_png())
   evaluate("(()=>{const input=document.querySelector('.composer textarea');input.value='Draft stays';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(6,6)})()")
   phase=1
  elif phase==1:
   if not last.get('focused'):return .15
   paste_key();phase=2
  elif phase==2:
   if len(last.get('attached',[]))!=1 or last['attached'][0]!=64:return .15
   assert last['draft']=='Draft stays',last
   checks.append('Real Cmd+V pastes PNG into Blender composer, creates a decoded thumbnail and preserves draft')
   clipboard('public.utf8-plain-text',b'middle ');paste_key();phase=3
  elif phase==3:
   if last.get('draft')!='Draft middle stays':return .15
   checks.append('Plain text paste inserts at the caret without losing draft or image')
   bitmap=send(send(klass('NSBitmapImageRep'),'alloc'),'initWithData:',data(fixture_png((210,60,90),(40,120,230))))
   tiff=send(bitmap,'TIFFRepresentation');clipboard('public.tiff',bytes_of(tiff));send(bitmap,'release',returns=None)
   paste_key();phase=4
  elif phase==4:
   if len(last.get('attached',[]))!=2 or not all(v==64 for v in last['attached']):return .15
   checks.append('macOS TIFF clipboard converts to PNG and appears as a second attachment')
   evaluate("document.querySelector('[data-workspace-view=simple]').click()");phase=5
  elif phase==5:
   if last.get('view')!='simple':return .15
   file=fabric_ui.STORE/'Finder reference.png';file.write_bytes(fixture_png((30,160,80),(200,70,40)))
   clipboard('public.file-url',file.as_uri().encode());focus();phase=5.5
  elif phase==5.5:
   if not last.get('focused'):return .15
   paste_key();phase=6
  elif phase==6:
   if len(last.get('attached',[]))!=3 or not all(v==64 for v in last['attached']):return .15
   checks.append('Copied Finder image file pastes in Simple view through the same attachment pipeline')
   evaluate("(()=>{document.querySelector('[data-workspace-view=blender]').click();const input=document.querySelector('.composer textarea');input.value='@all Inspect these references and create a cube';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()})()");phase=7
  elif phase==7:
   states=cloud_sessions.thread_states()
   if states.get(aid,{}).get('state')!=1:return .1
   other=cloud_sessions.Job({'jobId':'other-thread-fixture','sceneId':bid,'agentBackend':'fabric_cloud'},b);other.visual['question']=True
   cloud_sessions.JOBS['other-thread-fixture']=other;wk_bridge.update_thread_states()
   assert wk_bridge.LAST_THREAD_STATES[aid]['state']==1 and wk_bridge.LAST_THREAD_STATES[bid]['state']==2
   working_at=time.monotonic();phase=7.5
  elif phase==7.5:
   if time.monotonic()-working_at<.5:return .1
   screenshot('working')
   bpy.ops.fabric.conversation_open(conversation=b.get('fabric_chat'));phase=8
  elif phase==8:
   assert bpy.context.scene==b
   assert aid in wk_bridge.LAST_THREAD_STATES and bid in wk_bridge.LAST_THREAD_STATES
   view_host.rename_conversation({'sceneId':aid,'title':'Monkey renamed'})
   assert cloud_sessions.thread_states()[aid]['state'] in {1,2}
   checks.append('Two native thread badges follow job identity across scene switch and rename')
   bpy.ops.fabric.conversation_open(conversation=a.get('fabric_chat'))
   cloud_sessions.JOBS.pop('other-thread-fixture');phase=9
  elif phase==9:
   if cloud_sessions.thread_states().get(aid,{}).get('state')!=2 or not last.get('question'):return .15
   screenshot('waiting')
   checks.append('Native working indicator changes to Needs reply for an actual local-agent question')
   launches=[json.loads(line) for line in (fabric_ui.STORE/'cli-args.jsonl').read_text().splitlines()]
   args=launches[0]['args'];images=[Path(args[i+1]) for i,value in enumerate(args[:-1]) if value=='--image']
   assert len(images)==3 and all(path.read_bytes().startswith(b'\x89PNG\r\n\x1a\n') for path in images),args
   checks.append('Local Codex receives all three pasted image files as actual image bytes')
   evaluate("[...document.querySelectorAll('dialog[data-cloud-question] button')].find(b=>b.textContent==='Keep cube').click()");phase=10
  elif phase==10:
   if cloud_sessions.JOBS or wk_bridge.LAST_THREAD_STATES or last.get('question'):return .15
   if 'Undo this run' not in last.get('text',''):return .15
   assert last.get('exportDisabled') is False,'Deferred native scene cannot be exported'
   checks.append('Completed native result remains exportable without building a display GLB')
   checks.append('Completed request removes its native thread indicator')
   screenshot('finished')
   evaluate("(()=>{const input=document.querySelector('.composer textarea');input.value='@all Create another test cube';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()})()");phase=11
  elif phase==11:
   if cloud_sessions.thread_states().get(aid,{}).get('state')!=2 or not last.get('question'):return .15
   evaluate("[...document.querySelectorAll('dialog[data-cloud-question] button')].find(b=>b.textContent==='Stop request').click()");phase=12
  elif phase==12:
   if cloud_sessions.JOBS or wk_bridge.LAST_THREAD_STATES or last.get('question'):return .15
   checks.append('Stopping the actual local agent clears the native thread state')
   finish(True);return None
  return .15
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
