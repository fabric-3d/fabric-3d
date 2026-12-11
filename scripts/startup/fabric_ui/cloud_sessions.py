# SPDX-License-Identifier: GPL-2.0-or-later
"""HTTP desktop-session transport. Reasoning, skills and workflows stay remote.

Network work never touches bpy. The native pump executes queued Blender calls
and publishes Channel events on its main thread. No provider implementation or
private orchestration is bundled with this client.
"""
from concurrent.futures import Future, TimeoutError as FutureTimeout
import json
import queue
import re
import ssl
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen, HTTPRedirectHandler, build_opener, HTTPSHandler
from pathlib import Path

from . import cloud_connection

MAIN = queue.Queue()
JOBS = {}
REGISTRY = {'agents': []}
_registry_at = 0
_registry_connection = None
_lock = threading.Lock()
_notes = 0


class NoRedirect(HTTPRedirectHandler):
    # Never forward an access token to a redirect target.
    def redirect_request(self, *args, **kwargs):return None


def validation_error_message(error):
    """Keep field locations/messages, without echoing request values or headers."""
    details=[]
    try:
        value=json.loads(error.read(64_000))
        errors=value.get('detail') or value.get('errors') or value.get('error',{}).get('details',[])
        if isinstance(errors,dict):errors=errors.get('errors') or errors.get('detail') or [errors]
        if isinstance(errors,list):
            for item in errors[:12]:
                if not isinstance(item,dict):continue
                location=item.get('loc') or item.get('path') or []
                if isinstance(location,(list,tuple)):location='.'.join(map(str,location))
                message=str(item.get('msg') or item.get('message') or item.get('type') or 'Invalid input')[:300]
                details.append((str(location)+': ' if location else '')+message)
    except (ValueError,TypeError,AttributeError,OSError):pass
    return 'Cloud request validation failed (HTTP 422)'+(': '+'; '.join(details) if details else '.')


class Client:
    def __init__(self, connection=None):
        self.url, self._token = connection or cloud_connection.connection()
        from .cloud_auth import session
        self.auth=session(self.url)
        self.conversation=None
        cafile = '/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
        self.opener = build_opener(NoRedirect(), HTTPSHandler(context=ssl.create_default_context(cafile=cafile)))

    @property
    def token(self):return self._token or self.auth.token()

    def open(self,route,data=None,method=None,headers=None,timeout=28):
        if (not route.startswith('/v1/') and route!='/ready') or urlsplit(route).netloc:
            raise ValueError('Invalid cloud API route.')
        headers={**(headers or {}),**({'X-Fabric-Conversation':self.conversation} if self.conversation else {})}
        if not self._token:return self.auth.open(route,data,method,headers,timeout)
        return self.opener.open(Request(self.url+route,data=data,method=method,headers={**headers,'Authorization':'Bearer '+self._token,'User-Agent':'Fabric3D/1'}),timeout=timeout)

    def request(self, route, body=None, timeout=28, method=None):
        try:
            with self.open(route,json.dumps(body).encode() if body is not None else None,method,
                           {'Accept':'application/json','Content-Type':'application/json'},timeout) as response:
                data = json.load(response)
                if not isinstance(data, dict) and not (route=='/v1/tools' and isinstance(data,list)):
                    raise ValueError('Invalid cloud API response.')
                return data
        except HTTPError as error:
            from .cloud_auth import CloudError,response_error
            if error.code==422:raise CloudError(422,'validation_error',validation_error_message(error)) from None
            raise response_error(error) from None


    def upload_file(self, name, path, mime='application/octet-stream'):
        """Retryable file iterator: never build a model-sized bytes/base64 value."""
        from pathlib import Path
        path=Path(path)
        if not path.is_file() or not path.stat().st_size:raise ValueError('Upload file is empty or unavailable.')
        if mime.startswith('image/') and path.stat().st_size>50_000_000:raise ValueError('Images must be 50 MB or smaller.')
        if not isinstance(name,str) or not 1<=len(name)<=200 or re.search(r'[\x00-\x1f/\\]',name) or name in {'.','..'}:
            raise ValueError('Invalid artifact filename.')
        class Body:
            def __iter__(self):
                with path.open('rb') as stream:
                    while chunk:=stream.read(1024*1024):yield chunk
        try:
            with self.open('/v1/artifacts?'+urlencode({'name':name}),Body(),'POST',
                    {'Content-Type':mime,'Content-Length':str(path.stat().st_size),'Accept':'application/json'},1800) as response:
                result=json.load(response)
        except HTTPError as error:
            from .cloud_auth import response_error
            raise response_error(error) from None
        if not isinstance(result,dict) or not isinstance(result.get('id'),str):raise ValueError('Cloud did not return an artifact ID.')
        return result

    def upload_artifact(self, name, raw, mime='application/octet-stream'):
        if not isinstance(name,str) or not 1<=len(name)<=200 or re.search(r'[\x00-\x1f/\\]',name) or name in {'.','..'}:
            raise ValueError('Artifact name must be a filename of 1 to 200 characters.')
        if not isinstance(raw,(bytes,bytearray)) or not raw or len(raw)>50_000_000:
            raise ValueError('Artifact must contain file bytes and be no larger than 50 MB.')
        # The upload endpoint takes a raw body, with its name in the query.
        route='/v1/artifacts?'+urlencode({'name':name})
        try:
            with self.open(route,bytes(raw),'POST',{'Content-Type':mime,'Accept':'application/json'},180) as response:
                result=json.load(response)
            if not isinstance(result,dict) or not isinstance(result.get('id'),str) or not result['id']:
                raise ValueError('Cloud did not return an artifact ID for the upload.')
            return result
        except HTTPError as error:
            if error.code==422:raise RuntimeError(validation_error_message(error)) from None
            from .cloud_auth import response_error
            raise response_error(error) from None


def registry(local=True):
    global REGISTRY, _registry_at, _registry_connection
    connection = cloud_connection.connection()
    with _lock:
        if connection == _registry_connection and time.monotonic() - _registry_at < 5:
            value = REGISTRY
        else:value = None
    if value is not None:
        if local:
            from .local_agents import registry_fallback
            return registry_fallback(value)
        return value
    try:
        value = Client(connection).request('/v1/desktop/agents', timeout=8)
        if not isinstance(value.get('agents'), list):raise ValueError('Cloud returned an invalid agent list.')
        # Only display metadata belongs on the desktop, never cloud prompts/skills.
        fields = {'id', 'name', 'description', 'role', 'enabled', 'hidden', 'coordinator', 'builtin'}
        value = {'agents': [{k: v for k, v in item.items() if k in fields} for item in value['agents']
                            if isinstance(item, dict) and isinstance(item.get('id'), str)]}
        if not any(a.get('enabled') and not a.get('hidden') for a in value['agents']):
            value['error'] = 'The cloud server has no enabled agents.'
    except (RuntimeError, OSError, ValueError) as error:
        value = {'agents': [], 'error': str(error).replace(connection[1], '[redacted]') if connection[1] else str(error)}
    with _lock:
        REGISTRY, _registry_at, _registry_connection = value, time.monotonic(), connection
    if local:
        from .local_agents import registry_fallback
        return registry_fallback(value)
    return value


def invalidate_registry():
    global _registry_at,_registry_connection
    with _lock:_registry_at=0;_registry_connection=None


def on_main(callback,ready=None):
    future = Future()
    MAIN.put((callback, future, ready))
    return future


def native_ready():
    from . import native_render
    return not native_render.busy()


def emit(channel, event):
    if channel:
        from . import wk_bridge
        on_main(lambda: wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'channel': channel, 'event': event}).encode()))


def hello(args, glb_extensions=()):
    names = {'sceneId': 'scene_id', 'selectedRegions': 'selected_regions', 'renderView': 'render_view',
             'imageSize': 'image_size', 'agentBudgets': 'agent_budgets', 'agentEfforts': 'agent_efforts',
             'turnTimeS': 'turn_time_s', 'referenceApproval': 'reference_approval',
             'referenceApproved': 'reference_approved', 'referenceDeclined': 'reference_declined',
             'referenceFeedback': 'reference_feedback', 'rejectedReferences': 'rejected_references',
             'imageLibrary': 'image_library', 'codexModel': 'model',
             'conversationEffort':'conversation_effort','stepTimeS':'step_time_s'}
    fields = {'prompt', 'agent', 'attachments', 'conversation', 'selection', 'tools', 'harness', 'reviewer'}
    result = {names.get(k, k): v for k, v in args.items() if k in names or k in fields}
    if 'image_library' in result:
        result['image_library']=[{k:v for k,v in item.items() if k not in {'data','base64','local_file','sceneId','ready'}} for item in result['image_library']]
    if result.get('reference_approval')=='every':result['reference_approval']='always'
    result={k:v for k,v in result.items() if v is not None}
    result['backend']='fabric_cloud'
    efforts = args.get('agentEfforts') or {}
    if efforts.get(args.get('agent')):result['effort'] = efforts[args['agent']]
    from .desktop_contract import VERSION,COMMANDS
    result['client_capabilities'] = {'transport':'http-poll-v1','desktop_protocol':VERSION,'native_tools':list(COMMANDS),'glb_extensions':list(glb_extensions)}
    # The backend connection/credentials and local native/GLB snapshots are
    # deliberately not serialized into the agent hello.
    return result


class Job:
    def __init__(self, args, scene=None):
        self.args, self.scene = args, scene
        self.client = Client()
        self.client.conversation=args.get('sceneId')
        self.id = args['jobId']
        self.channel = (args.get('progress') or {}).get('__fabric_channel__')
        self.session = None
        self.cursor = 0
        self.stopped = threading.Event()
        self.executed = {}
        self.request_fingerprints = {}
        self.cloud_revision = None
        self.changed = False
        self.pending_questions = set()
        self.question_lock = threading.Lock()
        self.question_images = {}
        self.visual = {'active': True, 'agent': args.get('agent') or 'all', 'object': None, 'point': None, 'question': False}
        from .image_artifacts import Images
        self.images = Images(self.client, lambda event: emit(self.channel, {**event, 'agent': self.args.get('agent')}))

    def update_visual(self, **values):
        def update():self.visual.update(values)
        on_main(update)

    def message(self, value):
        if not self.session:raise RuntimeError('The cloud session is still connecting.')
        return self.client.request('/v1/sessions/' + quote(self.session, safe='') + '/messages', value)

    def native_result(self, future):
        started = touched = time.monotonic()
        while True:
            try:return future.result(timeout=.25)
            except FutureTimeout:
                if future.done():raise
                if self.stopped.is_set() and future.cancel():return {'error': 'Request stopped before native execution.'}
                now = time.monotonic()
                if now - started > 900:
                    future.cancel()
                    raise RuntimeError('Native operation timed out. Inspect the current scene before retrying.')
                if now - touched > 15:
                    # Polling is replayable: this renews the server lease while
                    # a long native operation runs, without consuming/replaying it.
                    self.client.request('/v1/sessions/' + self.session + '/events?after=' + str(self.cursor))
                    touched = now

    def event(self, value):
        kind = value.get('type')
        if kind == 'execute':
            from . import desktop_contract as contract
            identity = value.get('id')
            if not isinstance(identity,str) or not 1<=len(identity)<=200:raise contract.ContractError('Invalid cloud request ID.')
            try:
                value=contract.validate_event(value)
                digest=contract.fingerprint(value)
                if identity in self.request_fingerprints and self.request_fingerprints[identity]!=digest:
                    raise contract.ContractError('A replayed request ID contains different arguments.','replay_conflict')
            except contract.ContractError as error:
                self.message({'type':'tool_result','id':identity,'result':error.result()});return
            if identity not in self.executed:
                from . import native_tools
                self.request_fingerprints[identity]=digest
                def execute(name,args,scene):
                    result,changed=native_tools.execute_cloud(name,args,scene,self.cloud_revision)
                    self.cloud_revision=result.get('revision',self.cloud_revision)
                    return result,changed
                self.executed[identity]=self.execute_native(value['tool'],value['arguments'],value.get('agent'),execute)
            self.message({'type': 'tool_result', 'id': identity, 'result': self.executed[identity]})
        elif kind == 'question':
            from .desktop_contract import validate_event
            self.question(validate_event(value))
        elif kind == 'ui_event':
            event = value['event']
            if event.get('kind') == 'focus':self.update_visual(object=event.get('name'), point=event.get('point'), agent=event.get('agent') or self.visual['agent'])
            emit(self.channel, event)
        elif kind == 'notes_taken':emit(self.channel, {'kind': 'notes_taken', 'ids': value.get('ids', [])})
        elif kind == 'message':
            emit(self.channel, {'kind': 'briefing', 'agent': value.get('agent') or self.args.get('agent'),
                                'message': value.get('message', '')})
        elif kind == 'usage':emit(self.channel, {'kind': 'usage', 'usage': value.get('usage', {}), 'agent': value.get('agent')})
        elif kind in {'started', 'progress'}:
            self.update_visual(agent=value.get('agent') or self.visual['agent'])
            emit(self.channel, {'kind': 'stage' if kind == 'started' else 'activity', 'canSteer': True,
                                'agent': value.get('agent') or self.args.get('agent'),
                                'message': value.get('message') or 'Connected to cloud agent'})
        elif kind == 'error':raise RuntimeError(str(value.get('message') or 'Cloud agent failed.'))
        elif kind == 'completed':
            self.images.consume(value)
            return value
        elif kind == 'stopped':self.stopped.set()

    def execute_native(self,name,args,agent,executor):
        """Shared scheduling only; the caller supplies its fixed executor."""
        def execute():
            if self.stopped.is_set():return {'error':'Request stopped; no tool was executed.'}
            try:
                from . import native_tools
                if name in {'execute_blender_code','blender_operator','blender_ui','import_asset'}:
                    from . import autosave
                    autosave.mark_scene(self.scene)
                self.visual.update(agent=agent or self.visual['agent'],active=True)
                result,changed=executor(name,args,self.scene)
                self.changed|=changed
                if changed:
                    from . import workspace_state
                    workspace_state.tick()
                    if isinstance(result,dict):result['editing_context']=workspace_state.describe(self.scene)
                    from .account_services import event
                    event(self.args.get('sceneId'),'native_action')
                focus=native_tools.focus(self.scene,args) if hasattr(native_tools,'focus') and name not in {'render_scene','get_render_status','cancel_render'} else None
                if focus:
                    self.visual.update(focus)
                    emit(self.channel,{'kind':'focus','agent':self.visual['agent'],'name':focus['object'],'point':focus['point'],'message':'Working on'})
                if changed and wk_preview_needed(self.scene):
                    from . import view_host
                    with native_tools.context(self.scene):preview=view_host.snapshot(preview=True)
                    emit(self.channel,{'kind':'preview',**preview})
                return {'result':result}
            except Exception as error:
                from .desktop_contract import ContractError
                if isinstance(error,ContractError):return error.result()
                # A local script/operator can fail after changing the scene.
                self.changed|=name in {'execute_blender_code','blender_operator','blender_ui','import_asset'}
                return {'error':str(error)}
        return self.native_result(on_main(execute,ready=None if name in {'get_render_status','cancel_render'} else native_ready))

    def question(self,value):
        with self.question_lock:self.pending_questions.add(value['id'])
        review=bool(re.search(r'\breference\b',value.get('question',''),re.I))
        pictures=[self.images.inline(item,'reference' if review or item.get('reference') else item.get('role','image'))
                  for item in value.get('images',[]) if isinstance(item,dict)]
        pictures=[item for item in pictures if item]
        self.question_images[value['id']]=pictures
        self.update_visual(question=True)
        emit(self.channel,{'kind':'cloud_question',**{k:v for k,v in value.items() if k!='type'},'images':pictures})

    def run(self):
        try:
            if self.stopped.is_set():return self.finish(stopped=True)
            if self.args.get('attachments'):
                from .local_files import resolve
                files=[]
                for item in self.args['attachments']:
                    if item.get('local_file'):
                        from . import wk_bridge
                        path=resolve(wk_bridge.ui().STORE,self.args.get('sceneId'),item)
                        artifact=self.client.upload_file(path.name,path)
                    elif item.get('data'):
                        import base64,mimetypes
                        artifact=self.client.upload_artifact(item['name'],base64.b64decode(item['data'],validate=True),
                            mimetypes.guess_type(item['name'])[0] or 'application/octet-stream')
                    else:files.append(item);continue
                    files.append({k:v for k,v in item.items() if k not in {'data','base64','local_file','sceneId','ready'}} | {'artifact':artifact['id']})
                self.args={**self.args,'attachments':files}
            from .desktop_contract import VERSION,COMMANDS
            protocol=self.client.request('/v1/desktop/protocol')
            if type(protocol.get('version')) is not int or protocol['version']!=VERSION or protocol.get('python_execution') is not False or not set(COMMANDS)<=set(protocol.get('commands',{})):
                raise RuntimeError('Cloud desktop protocol is incompatible. Update Fabric3D and the server together.')
            if self.scene is not None:
                from . import native_tools
                self.cloud_revision=on_main(lambda:native_tools.scene_revision(self.scene)).result(timeout=30)
            from .asset_capabilities import glb_extensions
            extensions=on_main(glb_extensions).result(timeout=30)
            created = self.client.request('/v1/sessions', hello(self.args,extensions))
            self.session = created.get('id')
            if not isinstance(self.session, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', self.session):
                raise ValueError('Cloud returned an invalid session ID.')
            cursor, failed_since = 0, None
            while not self.stopped.is_set():
                try:
                    batch = self.client.request('/v1/sessions/' + self.session + '/events?after=' + str(cursor))
                    failed_since = None
                except (URLError, TimeoutError, ConnectionError, OSError):
                    failed_since = failed_since or time.monotonic()
                    if time.monotonic() - failed_since > 45:raise RuntimeError('Cloud connection lost. Native scene changes are kept.')
                    emit(self.channel, {'kind': 'activity', 'agent': self.args.get('agent'), 'message': 'Reconnecting to cloud session…'})
                    if self.stopped.wait(1):break
                    continue
                acknowledged=batch.get('after')
                if type(acknowledged) is not int or acknowledged<cursor:
                    raise RuntimeError('Cloud returned an invalid event cursor.')
                delivered=cursor
                for item in batch.get('events', []):
                    sequence = item.get('sequence')
                    if type(sequence) is not int or sequence>acknowledged:raise RuntimeError('Cloud returned an invalid event sequence.')
                    if sequence<=cursor:continue
                    if sequence<=delivered:raise RuntimeError('Cloud events arrived out of order.')
                    delivered=sequence
                    result = self.event(item['event'])
                    self.cursor=sequence
                    if result:return self.finish(result)
                    if self.stopped.is_set():break
                # The server filters internal status events. Its acknowledged
                # cursor covers those invisible positions as well as visible ones.
                cursor=acknowledged;self.cursor=cursor
                if batch.get('done') and not self.stopped.is_set():
                    raise RuntimeError('The cloud session ended without a result. Native scene changes are kept.')
            try:self.message({'type': 'stop'})
            except Exception:pass
            return self.finish(stopped=True)
        except Exception as error:
            if self.stopped.is_set():return self.finish(stopped=True)
            # A failed transport must not leave the remote agent running.
            if self.session:
                try:self.message({'type': 'stop'})
                except Exception:pass
            from .cloud_auth import CloudError
            if isinstance(error,CloudError):raise
            raise RuntimeError(str(error).replace(self.client._token, '[redacted]') if self.client._token else str(error)) from None

    def finish(self, result=None, stopped=False):
        result = result or {}
        def snapshot():
            asset = {}
            if self.changed:
                from . import native_tools
                asset = native_tools.snapshot(self.scene)
            return {**asset, 'messageOnly': not self.changed,
                    'summary': result.get('summary') or ('Stopped · progress kept' if stopped else 'Finished'),
                    'agent': result.get('agent') or self.args.get('agent'), 'stopped': stopped,
                    'generated_images': result.get('generated_images', []), 'usage': result.get('usage', {}),
                    'library_used': result.get('library_used', []), 'editor_action': result.get('editor_action')}
        return on_main(snapshot).result(timeout=120)


def handle(request):
    """Return immediately. All response delivery happens through pump()."""
    command, args = request['command'], request.get('args') or {}
    if command not in {'agents_list', 'generate_scene', 'stop_scene', 'steer_scene', 'answer_scene_question',
                       'retry_scene_provider', 'decide_scene_component', 'cancel_hosted_job','local_agent_test'}:return False
    from . import wk_bridge
    def work():
        if command == 'local_agent_test':
            from .local_profiles import probe
            return probe(args.get('profile'))
        if command == 'agents_list':return registry()
        if command == 'generate_scene':
            return job.run()
        current = JOBS.get(args.get('jobId'))
        if current is None:
            if command == 'stop_scene':return None
            raise RuntimeError('This cloud request is no longer running.')
        if command == 'stop_scene':
            current.stopped.set()
            if current.session or getattr(current, 'local', False):
                try:current.message({'type': 'stop'})
                except Exception:pass
            return None
        if command == 'steer_scene':
            global _notes
            with _lock:_notes += 1; identity = _notes
            current.message({'type': 'note', 'id': identity, 'message': str(args.get('note', ''))})
            return identity
        if command == 'answer_scene_question':
            identity = args.get('id')
            with current.question_lock:
                if identity not in current.pending_questions:raise RuntimeError('This question is no longer pending.')
                current.pending_questions.remove(identity)
            answer = {'answer': str(args.get('answer', '')), 'reference_approved': args.get('referenceApproved') is True,
                      'reference_declined': args.get('referenceDeclined') is True}
            try:current.message({'type': 'answer', 'id': identity, 'result': answer})
            except Exception:
                with current.question_lock:current.pending_questions.add(identity)
                raise
            current.update_visual(question=False)
            if answer['reference_approved']:
                emit(current.channel, {'kind': 'reference_approved', 'images': current.question_images.get(identity, [])})
            return None
        current.message({'type': 'control', 'command': command, **args})
    if command == 'generate_scene':
        # The host already owns the live Scene. Do not retain legacy snapshots
        # in a job or forward them to providers.
        args={k:v for k,v in args.items() if k not in {'scene','native','glb','data','asset'}}
        request['args']=args
        import bpy
        identity = args.get('jobId')
        if not isinstance(identity, str) or not identity or identity in JOBS:
            wk_bridge.deliver(request['id'], error='Invalid or duplicate agent job ID.');return True
        if any(j.scene == bpy.context.scene for j in JOBS.values()):
            wk_bridge.deliver(request['id'], error='An agent request is already running in this scene.');return True
        if args.get('sceneId') != bpy.context.scene.get('fabric_simple_id'):
            wk_bridge.deliver(request['id'], error='Open this conversation before starting its agent request.');return True
        backend = args.get('agentBackend') or 'fabric_cloud'
        if backend in {'codex', 'claude', 'gemini', 'custom_local'}:
            from .local_agents import LocalJob
            job = LocalJob(args, bpy.context.scene, wk_bridge.ui().STORE)
        elif backend == 'fabric_cloud':job = Job(args, bpy.context.scene)
        else:
            wk_bridge.deliver(request['id'], error='Choose an available local agent or Fabric Cloud for this request.');return True
        JOBS[identity] = job
    def run():
        result, error = None, None
        try:result = work()
        except Exception as failure:
            from .cloud_auth import CloudError
            error=failure.public() if isinstance(failure,CloudError) else str(failure)
        def done():
            if command == 'generate_scene':
                job.visual['active'] = False
                JOBS.pop(args['jobId'], None)
                wk_bridge.ui().redraw()
                emit(job.channel, {'kind': 'cloud_questions_closed'})
            if command == 'agents_list':
                module = wk_bridge.ui()
                module.AGENT_REGISTRY = result or {'agents': []}
                module.REGISTRY_ERROR = (result or {}).get('error', '')
            wk_bridge.deliver(request['id'], result, error)
        on_main(done)
    threading.Thread(target=run, daemon=True, name='FabricCloud-' + command).start()
    return True


def pump():
    # A bpy tool can be slow, but network waits and idle polls never block draw.
    for _ in range(24):
        try:callback, future, ready = MAIN.get_nowait()
        except queue.Empty:break
        if future.cancelled():continue
        if ready and not ready():
            MAIN.put((callback,future,ready));continue
        if not future.set_running_or_notify_cancel():continue
        try:future.set_result(callback())
        except Exception as error:future.set_exception(error)


def visual_state(scene):
    for job in JOBS.values():
        if job.scene == scene and job.visual.get('active') and not job.stopped.is_set():return dict(job.visual)
    return None


def thread_states():
    """All active threads, independent of the currently displayed scene."""
    states={}
    for job in JOBS.values():
        identity=job.args.get('sceneId')
        if not identity:continue
        backend={'codex':'Codex','claude':'Claude','gemini':'Gemini','fabric_cloud':'Fabric Cloud'}.get(job.args.get('agentBackend'),'Fabric')
        state=3 if job.stopped.is_set() else 2 if job.visual.get('question') else 1
        if job.args.get('agentBackend')=='custom_local':backend=getattr(job,'display_name','Local agent')
        detail=backend+(' is stopping' if state==3 else ' is waiting for your reply' if state==2 else ' is working')
        states[identity]={'state':state,'detail':detail}
    return states


def wk_preview_needed(scene):
    """Blender renders every scene; cloud sessions never export web previews."""
    return False


def shutdown():
    for job in list(JOBS.values()):job.stopped.set()
