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


from unittest.mock import patch
phase=0;started=time.monotonic();at=0;checks=[];last={};a=b=c=None;aid=bid=cid=None;failure=None

def record(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last},indent=2))

def click(identity):evaluate("document.querySelector('[data-conversation-scene=\""+identity+"\"]').click()")

def tick():
 global phase,at,last,a,b,c,aid,bid,cid,failure
 try:
  if time.monotonic()-started>90:raise TimeoutError('phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .15
  last=stats()
  if last.get('hidden'):
   send(surfaces()[0],'makeKeyAndOrderFront:',None,returns=None)
   send(send(klass('NSApplication'),'sharedApplication'),'activateIgnoringOtherApps:',1,returns=None)
  if phase==0:
   if not last.get('ready'):return .15
   evaluate("(()=>{const save=FabricWorkspace.save;FabricWorkspace.save=function(chats,selected,...rest){window.__testChats=chats;window.__testSelected=chats[selected]?.sceneId;return save.call(this,chats,selected,...rest)};const show=FabricRigEditor.prototype.show;FabricRigEditor.prototype.show=function(...args){window.__testPreview=this;return show.apply(this,args)};const popups=window.__fabricSetNativePopups;window.__fabricSetNativePopups=rects=>{window.__testPopupRects=rects;popups(rects)}})()")
   a=bpy.context.scene;ta=fabric_ui.active_text();aid=ta['fabric_id'];view_host.rename_conversation({'sceneId':aid,'title':'Nav A'});fabric_ui.append_message('You','Transcript A marker')
   tb=fabric_ui.new_conversation();b=bpy.context.scene;bid=tb['fabric_id'];bpy.ops.mesh.primitive_cube_add();bpy.context.object.name='B mesh';view_host.rename_conversation({'sceneId':bid,'title':'Nav B'});fabric_ui.append_message('You','Transcript B marker')
   tc=fabric_ui.new_conversation();c=bpy.context.scene;cid=tc['fabric_id'];bpy.ops.mesh.primitive_cube_add();bpy.context.object.name='C mesh';view_host.rename_conversation({'sceneId':cid,'title':'Nav C'});fabric_ui.append_message('You','Transcript C marker')
   bpy.ops.fabric.conversation_open(conversation=ta.name);at=time.monotonic();phase=1
  elif phase==1:
   if time.monotonic()-at<2 or 'Transcript A marker' not in last.get('text','') or bid not in last.get('rows',[]) or cid not in last.get('rows',[]):return .15
   assert abs(last['width']-400)<2,last
   evaluate("window.__testChats.find(c=>c.sceneId==='"+aid+"').busy=true")
   click(bid);phase=2
  elif phase==2:
   if last.get('selected')!=bid or last.get('native')!=bid or 'Transcript B marker' not in last.get('text','') or 'B mesh' not in (last.get('mesh') or []):return .15
   checks.append('Simple changes native scene, transcript and preview while the previous chat is busy')
   click(cid);click(aid);click(cid);at=time.monotonic();phase=3
  elif phase==3:
   if time.monotonic()-at<2 or last.get('selected')!=cid or last.get('native')!=cid or 'Transcript C marker' not in last.get('text','') or 'C mesh' not in (last.get('mesh') or []):return .15
   checks.append('Rapid B → C → A → C selections keep the latest conversation')
   native_tools.execute('execute_blender_code',{'code':"bpy.data.objects['Cube'].location.x=4"},a)
   assert bpy.context.scene==c and a.objects['Cube'].location.x==4
   checks.append('A background native tool edits its owning scene without moving the selected conversation')
   evaluate("document.querySelector('[data-workspace-view=blender]').click()");at=time.monotonic();phase=4
  elif phase==4:
   if last.get('view')!='blender' or time.monotonic()-at<1:return .15
   props=next(area for area in bpy.context.screen.areas if area.type=='PROPERTIES')
   region=next(r for r in props.regions if r.type=='WINDOW');width=region.width/wk_bridge.window_state()['pixel_scale']
   assert 430<=width<=450,width
   checks.append('Blender chat defaults to 440 logical pixels of usable space; Simple defaults to 400')
   evaluate("document.querySelector('[data-workspace-view=simple]').click()");at=time.monotonic();phase=5
  elif phase==5:
   if last.get('view')!='simple' or autosave.status()['state']!='saved' or time.monotonic()-at<2:return .15
   assert not bpy.context.preferences.filepaths.use_auto_save_temporary_files
   checks.append('A successful Fabric checkpoint disables the duplicate Blender autosave timer')
   failure=patch.object(autosave,'_finish_files',side_effect=OSError('fixture close disk full'));failure.start()
   bpy.ops.wm.quit_blender('INVOKE_DEFAULT');phase=6
  elif phase==6:
   if autosave.CLOSING or autosave.status()['state']!='error':return .15
   assert bpy.context.window is not None
   checks.append('Quit saves without a discard dialog; a failed checkpoint leaves the app open')
   failure.stop();failure=None
   a.objects['Cube'].location.x=6;bpy.context.view_layer.update()
   record(True)
   # The standard macOS red close button goes through the same save-before-exit path.
   send(surfaces()[0],'performClose:',None,returns=None)
   phase=7
  elif phase==7:
   if autosave.STATE.get('state')=='error':raise AssertionError(autosave.STATE)
  return .15
 except Exception:
  traceback.print_exc()
  if failure:failure.stop();failure=None
  record(False,traceback.format_exc());server.close()
  bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
  return None
bpy.app.timers.register(tick,first_interval=.5)
