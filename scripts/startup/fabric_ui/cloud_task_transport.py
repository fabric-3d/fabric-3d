# SPDX-License-Identifier: GPL-2.0-or-later
"""User-facing recovery transport only; all task decisions remain on Cloud."""
import json
from pathlib import Path
import threading
import time


def dispatch(command,args,root):
    if not (Path(root)/'cloud-tasks/transport.sqlite3').is_file():return None
    from .cloud_sessions import Client
    from .cloud_task_journal import Journal,lease_active
    client=Client();owner=client.task_owner(allow_cached=True)
    journal=Journal(root,client.url,owner);scene=args.get('sceneId')
    if not isinstance(scene,str) or not scene:raise ValueError('A conversation is required.')
    record=journal.current(scene)
    if not record:return None
    if command=='cloud_task_ack':
        journal.acknowledge(scene,args.get('id'))
        if record['id']==args.get('id') and record['state'] in {'complete','cancelled'}:journal.discard_receipt_bodies(record['id'])
        return None
    if command=='cloud_task_stop':
        journal.signal_stop(scene)
        try:
            if record['id']:client.request('/v1/sessions/'+record['id']+'/messages',{'type':'stop'},timeout=5)
            else:client.request('/v1/sessions/cancel-creation',{'request_id':record['create_key']},timeout=5)
            journal.stop_acknowledged(scene);return {'state':'cancelled','label':'Stopped · progress kept'}
        except (OSError,RuntimeError):return {'state':'stop_pending','label':'Stop pending · waiting for Cloud connection.'}
    if record['state'] in {'complete','cancelled','failed'} and record['delivered']:return None
    snapshot=None
    if record['id']:
        try:snapshot=client.request('/v1/sessions/'+record['id'],timeout=8)
        except (OSError,RuntimeError):pass
    task=snapshot.get('task',{}) if snapshot else {}
    return {'id':record['id'] or record['create_key'],'state':'stop_pending' if record['stop_pending'] else task.get('state',record['state']),
        'label':'Stop pending · waiting for Cloud connection.' if record['stop_pending'] else task.get('label','Cloud task saved'),
        'prompt':json.loads(record['body']).get('prompt',''),'can_resume':not bool(record['stop_pending']) and task.get('can_resume',True),
        'connected_elsewhere':lease_active(record),
        'auto_attach':bool(snapshot and snapshot.get('status') in {'running','queued','succeeded','cancelled'} and not record['stop_pending'])}


def handle(request):
    if request['command'] not in {'cloud_task_pending','cloud_task_ack','cloud_task_stop'}:return False
    from . import wk_bridge,cloud_sessions
    root=wk_bridge.ui().STORE
    def work():
        try:
            value=dispatch(request['command'],request.get('args') or {},root)
            cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],value))
        except Exception as error:
            message=str(error);cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],error=message))
    threading.Thread(target=work,daemon=True,name='FabricCloudTaskRecovery').start()
    return True
