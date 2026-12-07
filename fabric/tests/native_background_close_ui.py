"""Real hidden-window close: WebKit flush, failed-save restore and saved restart."""
import json,os,sys,threading,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import autosave,cloud_auth,cloud_connection,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();auth=cloud_auth.Session(server.url,server.store)
cloud_auth._SESSIONS[server.url]=auth;auth.token();auth.welcomed()
cloud_connection.configure(server.url);wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url}))
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic();phase=0
gate=threading.Event();original_finish=autosave._finish_files;original_persist=fabric_ui.persist
checks=[];before=None;at=0;fail=True;identity=None;hidden_seconds=None
def persist_after_hide():
 assert wk_bridge.window_state()['visible_windows']==0,'The window remained visible during persistence'
 original_persist()
def delayed_finish(*args):
 if not gate.wait(10):raise TimeoutError('Fixture save was not released')
 if fail:raise OSError('fixture disk full')
 return original_finish(*args)
def finish(passed,error=None):
 gate.set();autosave._finish_files=original_finish;fabric_ui.persist=original_persist
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'save_state':autosave.status(),'hidden_seconds':hidden_seconds,'scene_id':identity},indent=2))
 if not passed:
  wk_bridge.close_visibility(False)
  ready=wk_bridge.library().WM_fabric_checkpoint_ready;ready(True)
  bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.2)
def tick():
 global phase,before,at,fail,identity,hidden_seconds
 try:
  if time.monotonic()-started>60:raise TimeoutError('Close phase '+str(phase))
  if not wk_bridge.READY:return .05
  if phase==0:
   if not fabric_ui.active_text():return .05
   autosave.tick(force=True);phase=1
  elif phase==1:
   if autosave.FUTURE is not None or autosave.DIRTY:return .05
   before=(autosave.root()/'manifest.json').read_bytes()
   cube=bpy.context.scene.objects.get('Cube')
   if cube is None:
    bpy.ops.mesh.primitive_cube_add();cube=bpy.context.object
   cube.location.x=17;bpy.context.view_layer.update();autosave.mark_scene(bpy.context.scene)
   identity=autosave.identity(bpy.context.scene)
   bpy.ops.screen.userpref_show('INVOKE_DEFAULT')
   assert wk_bridge.window_state()['visible_windows']>=2
   autosave._finish_files=delayed_finish;fabric_ui.persist=persist_after_hide
   at=time.monotonic();autosave.begin_close();hidden_seconds=time.monotonic()-at
   assert wk_bridge.window_state()['visible_windows']==0 and hidden_seconds<.5,hidden_seconds
   checks.append('All windows hide before persistence and in under 500 ms')
   phase=2
  elif phase==2:
   assert wk_bridge.window_state()['visible_windows']==0
   if not autosave.CLOSE_READY or autosave.FUTURE is None:return .05
   checks.append('Hidden WebKit acknowledges the final conversation save while checkpoint writing is pending')
   gate.set();phase=3
  elif phase==3:
   if autosave.CLOSING:return .05
   assert autosave.STATE['state']=='error' and wk_bridge.window_state()['visible_windows']>=2
   assert (autosave.root()/'manifest.json').read_bytes()==before
   checks.append('Disk failure restores the windows and keeps the previous committed checkpoint')
   gate.clear();fail=False
   autosave.begin_close();phase=4
  elif phase==4:
   assert wk_bridge.window_state()['visible_windows']==0
   if autosave.FUTURE is None or not autosave.CLOSE_READY:return .05
   gate.set();phase=5
  elif phase==5:
   if autosave.CLOSING:return .025
   assert autosave.STATE['state']=='saved' and not autosave.DIRTY
   assert autosave.read_manifest()['active']==identity
   checks.append('Retry commits the changed scene before the process exits normally')
   finish(True);return None
  return .025
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
