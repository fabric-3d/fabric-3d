"""Restart the app after close: inactive geometry stays on disk and reloads exactly."""
import json,os,sys,time,traceback
from pathlib import Path
import bpy,fabric_ui
from fabric_ui import autosave,scene_cache,wk_bridge,cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG')
expected=autosave.read_manifest();assert len(expected['scenes'])==3
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
cloud_connection.find_cli=lambda backend:None
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic()
def finish(passed,error=None):
 server.close();result.write_text(json.dumps({'passed':passed,'error':error,'texts':[(t.name,t.get('fabric_id'),str(t.get('fabric_scene'))) for t in bpy.data.texts if t.name.startswith('.fabric:')]},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.3)
def tick():
 try:
  if time.monotonic()-started>35:raise TimeoutError('Startup recovery')
  if not wk_bridge.READY:return .2
  active=bpy.context.scene
  assert active.get('fabric_simple_id')==expected['active']
  inactive=[s for s in bpy.data.scenes if s!=active]
  assert len(inactive)==2 and all(s.get(scene_cache.ARCHIVE) and not s.objects for s in inactive)
  archived=next(s for s in inactive if s.name=='Scene')
  loaded=scene_cache.ensure(archived)
  assert loaded.objects['Cube'].location.x==6
  assert bpy.context.scene==active
  assert all(t.get('fabric_scene') for t in bpy.data.texts if t.name.startswith('.fabric:'))
  finish(True);return None
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
