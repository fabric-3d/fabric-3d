"""Isolated native runtime smoke test for the cross-platform task transport."""
import importlib
import os
from pathlib import Path
import sys
import tempfile
import threading
import time

import bpy

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
source=Path(__file__).resolve().parents[2]/'scripts/startup'
import fabric_ui
fabric_ui.__path__.insert(0,str(source/'fabric_ui'))
for name in list(sys.modules):
    if name.startswith('fabric_ui.cloud_') or name=='fabric_ui.native_tools':
        del sys.modules[name];fabric_ui.__dict__.pop(name.split('.')[-1],None)
from fabric_ui import cloud_connection,cloud_sessions,native_tools
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud,TOKEN

server=FakeCloud();server.task_protocol=True;server.auto_complete=True
cloud_connection.configure(server.url,TOKEN)
cloud_sessions.emit=lambda *args:None
root=Path(tempfile.mkdtemp(prefix='fabric-native-task-'))
scene=bpy.context.scene;before=set(scene.objects)

def run(resume=False):
    job=cloud_sessions.Job({'jobId':'native-task','sceneId':'native-task-scene','prompt':'Make a cube','agent':'all','resumeCloudTask':resume},scene)
    job.task_root=root;job.finish=lambda result=None,stopped=False:result
    result={}
    def work():
        try:result['value']=job.run()
        except Exception as error:result['error']=str(error)
    thread=threading.Thread(target=work);thread.start();deadline=time.monotonic()+30
    while thread.is_alive() and time.monotonic()<deadline:
        cloud_sessions.pump();time.sleep(.005)
    if thread.is_alive():job.stopped.set()
    thread.join(3)
    assert not thread.is_alive() and 'error' not in result,result
    assert result['value'].get('task_status')=='complete',result
    return job,result['value']

try:
    first,result=run();created=set(scene.objects)-before
    assert len(created)==1,[(obj.name,obj.type) for obj in created]
    from fabric_ui.cloud_task_journal import Journal
    journal=Journal(root,server.url,'fixture-owner');journal.claim('native-task-scene')
    journal.save('native-task-scene',cursor=0,state='interrupted');journal.release('native-task-scene')
    second,replayed=run(True)
    assert set(scene.objects)-before==created,'A replay imported the mesh twice.'
    assert result['task_id']==replayed['task_id'] and len(server.sessions)==1
    print('FABRIC_NATIVE_CLOUD_TASK_PASS',sys.platform,'one import; durable replay; same task',flush=True)
finally:
    server.close()
    import shutil
    shutil.rmtree(root,ignore_errors=True)
