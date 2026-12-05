"""Keep a real Outliner thread collapsed through animation, state changes and rebuilds."""
import ctypes,json,os,sys,time,traceback
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import wk_bridge,cloud_connection,cloud_sessions,view_host
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
result=Path(os.environ['FABRIC_UI_RESULT']);phase=0;started=time.monotonic();changed_at=0;checks=[];identity=None;area=None;thread=None;original=None
library=wk_bridge.library();library.ED_fabric_thread_is_open.argtypes=[ctypes.c_void_p,ctypes.c_char_p];library.ED_fabric_thread_is_open.restype=ctypes.c_int
def opened():return library.ED_fabric_thread_is_open(area.as_pointer(),identity.encode())
def finish(passed,error=None):
 cloud_sessions.JOBS.pop('collapse-fixture',None);server.close()
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.4)
def tick():
 global phase,changed_at,identity,area,thread,original
 try:
  if time.monotonic()-started>35:raise TimeoutError('phase '+str(phase))
  if not wk_bridge.READY:return .15
  if phase==0:
   area=next((a for a in bpy.context.screen.areas if a.type=='OUTLINER'),None)
   text=fabric_ui.active_text()
   if not area or not text:return .15
   identity=text['fabric_id']
   if opened()!=1:return .15
   region=next(r for r in area.regions if r.type=='WINDOW')
   with bpy.context.temp_override(area=area,region=region):
    bpy.ops.outliner.expanded_toggle()
    if opened()==1:bpy.ops.outliner.expanded_toggle()
   assert opened()==0
   thread=cloud_sessions.Job({'jobId':'collapse-fixture','sceneId':identity,'agentBackend':'codex'},bpy.context.scene)
   cloud_sessions.JOBS['collapse-fixture']=thread
   changed_at=time.monotonic();phase=1
  elif phase==1:
   assert opened()==0,'Working animation reopened the thread'
   if time.monotonic()-changed_at<1.2:return .12
   checks.append('Collapsed thread stays closed through repeated active status redraws')
   thread.visual['question']=True;area.tag_redraw();changed_at=time.monotonic();phase=2
  elif phase==2:
   assert opened()==0,'Status change/full tree rebuild reopened the thread'
   if time.monotonic()-changed_at<.5:return .12
   checks.append('Needs reply and a full tree rebuild preserve collapse state')
   cloud_sessions.JOBS.pop('collapse-fixture');original=fabric_ui.active_text().name
   fabric_ui.new_conversation();changed_at=time.monotonic();phase=3
  elif phase==3:
   if time.monotonic()-changed_at<.5:return .12
   bpy.ops.fabric.conversation_open(conversation=original);changed_at=time.monotonic();phase=4
  elif phase==4:
   if time.monotonic()-changed_at<.5:return .12
   assert opened()==1,'Explicit thread switch did not open its hierarchy'
   checks.append('Explicitly selecting another thread and returning opens its hierarchy')
   finish(True);return None
  return .15
 except Exception:traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
