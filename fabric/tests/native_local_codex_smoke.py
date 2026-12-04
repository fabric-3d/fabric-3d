"""Opt-in actual signed-in Codex CLI: inspect an isolated native scene, no edits."""
import os
from pathlib import Path
import threading
import time
import bpy
import fabric_ui
from fabric_ui import local_agents, cloud_sessions

assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
assert os.environ.get('FABRIC_REAL_CODEX_TEST') == '1', 'This check uses the signed-in Codex account.'
scene = bpy.context.scene
scene['fabric_simple_id'] = 'real-codex-smoke'
before = {obj.name: tuple(obj.location) for obj in scene.objects}
events = []
cloud_sessions.emit = lambda channel, event: events.append(event)
job = local_agents.LocalJob({'jobId': 'real-codex-smoke', 'sceneId': 'real-codex-smoke', 'agentBackend': 'codex',
    'agent': 'all', 'turnTimeS': 100, 'progress': {'__fabric_channel__': 'smoke'},
    'prompt': 'READ_ONLY_SMOKE: Call the fabric MCP get_scene_info tool once to inspect the open scene. Do not edit anything or call paid cloud services. Reply exactly FABRIC_LOCAL_CODEX_CONNECTED followed by the object count returned by that tool.'}, scene, fabric_ui.STORE)
result = {}
def work():
    try:result['value'] = job.run()
    except Exception as error:result['error'] = str(error)
thread = threading.Thread(target=work);thread.start()
start = time.monotonic()
while thread.is_alive() and time.monotonic()-start < 110:
    cloud_sessions.pump();time.sleep(.02)
if thread.is_alive():job.message({'type': 'stop'})
thread.join(5)
assert not thread.is_alive(), 'Codex test did not stop.'
assert 'error' not in result, result
assert job.executed, 'Codex did not call the actual native MCP bridge.'
assert 'FABRIC_LOCAL_CODEX_CONNECTED' in result['value']['summary'], result
assert before == {obj.name: tuple(obj.location) for obj in scene.objects}
print('NATIVE_LOCAL_CODEX_SMOKE_PASS: actual CLI, actual sign-in, real MCP/native inspection, no scene edits')
print(result['value']['summary'])
