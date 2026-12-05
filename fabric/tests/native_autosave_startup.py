"""Start the actual app from an existing isolated recovery profile."""
import json,os,sys,time,traceback
from pathlib import Path
import bpy
import fabric_ui
from fabric_ui import autosave,wk_bridge,cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
expected=autosave.read_manifest();assert expected['scenes']
assert autosave.startup_base() is None,'Complete checkpoints should not load another copy of the original document'
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
cloud_connection.find_cli=lambda backend:None
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT']);started=time.monotonic()
def finish(passed,error=None):
 server.close();result.write_text(json.dumps({'passed':passed,'error':error},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.3)
def tick():
 try:
  if time.monotonic()-started>35:raise TimeoutError('Automatic startup recovery')
  if not wk_bridge.READY:return .2
  assert bpy.context.scene.get('fabric_simple_id')==expected['active']
  assert bpy.context.scene.objects['Cube'].location.x==1.25
  assert fabric_ui.active_text() is not None
  assert fabric_ui.active_text()['fabric_scene']==bpy.context.scene
  finish(True);return None
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
