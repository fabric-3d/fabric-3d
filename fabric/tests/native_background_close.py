"""Close checkpoints only dirty scenes; a failed save returns control safely."""
import json,os,time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock,patch
import bpy,fabric_ui
from fabric_ui import autosave,wk_bridge

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
a=bpy.context.scene;fabric_ui.new_conversation(a)
cube=a.objects['Cube'];cube.location.x=1
fabric_ui.new_conversation();b=bpy.context.scene
bpy.context.window.scene=a
fabric_ui.persist();autosave.mark_scene(a);autosave.mark_scene(b)
autosave.tick(force=True)
while autosave.FUTURE:
 time.sleep(.01);autosave.tick()
before=autosave.read_manifest();other=before['scenes'][autosave.identity(b)]['file']
previous=(autosave.root()/'manifest.json').read_bytes()
visibility=[];scheduled=[];ready=Mock()
native=SimpleNamespace(WM_fabric_checkpoint_ready=ready,GHOST_FabricWebDeliver=Mock())
persist=fabric_ui.persist
def save_after_hiding():
 assert visibility[-1] is True,'Persistence blocked window hiding'
 persist()
def drain_close():
 start=time.monotonic()
 while autosave.CLOSING:
  assert time.monotonic()-start<15
  autosave.close_tick();time.sleep(.01)
with patch.object(wk_bridge,'READY',False),patch.object(wk_bridge,'close_visibility',side_effect=visibility.append),\
     patch.object(wk_bridge,'library',return_value=native),patch.object(fabric_ui,'persist',side_effect=save_after_hiding),\
     patch.object(bpy.app.timers,'register',side_effect=lambda fn,**kw:scheduled.append(fn)):
 autosave.begin_close();assert not autosave.DIRTY
 drain_close()
 assert (autosave.root()/'manifest.json').read_bytes()==previous,'Clean close rewrote the checkpoint'
 assert scheduled and ready.call_args.args==(True,)
 cube.location.x=17;autosave.mark_scene(a)
 with patch.object(autosave,'_finish_files',side_effect=OSError('fixture disk full')):
  autosave.begin_close();drain_close()
 assert visibility[-1] is False and autosave.STATE['state']=='error'
 assert (autosave.root()/'manifest.json').read_bytes()==previous
 assert set(autosave.DIRTY)=={autosave.identity(a)}
 autosave.begin_close();drain_close()
 after=autosave.read_manifest()
 assert after['scenes'][autosave.identity(b)]['file']==other,'Close rewrote an unchanged conversation'
 assert after['scenes'][autosave.identity(a)]['file']!=before['scenes'][autosave.identity(a)]['file']
 with patch.object(wk_bridge,'READY',True):
  autosave.begin_close();autosave.CLOSE_STARTED-=31;autosave.close_tick()
  assert visibility[-1] is False and not autosave.CLOSING
  assert 'interface did not finish saving' in autosave.STATE['error']
  assert b'closeFailed' in native.GHOST_FabricWebDeliver.call_args.args[0]
autosave.shutdown()
print('BACKGROUND_CLOSE_PASS: hide before persistence, clean close avoids writes, dirty-only saves, disk-failure recovery and renderer timeout',flush=True)
