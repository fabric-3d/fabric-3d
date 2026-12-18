# SPDX-License-Identifier: GPL-2.0-or-later
"""Local CLI communication and generic MCP tools; no private Fabric harness.

Codex/Claude/Gemini/Antigravity use their installed CLI and existing sign-in. Native operations
share the same main-thread executor and conversation identity as cloud sessions.
"""
import base64
from concurrent.futures import Future, TimeoutError as FutureTimeout
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import queue
import re
import secrets
import shutil
import signal
import subprocess
import threading
import time
from urllib.request import Request

from . import cloud_connection, cloud_sessions

INSTRUCTIONS = '''You are Fabric3D, working in the user's live Blender scene.
Use the fabric MCP tools to inspect and edit the owning live scene. Keep the
selected local agent as coordinator for ordinary edits. Cloud controls new 3D generation. Perform ordinary Blender work locally:
transforms, selection, assembly, collections, materials, cameras, lighting and
workspace changes. Use blender_operator or execute_blender_code with standard
bpy, bmesh and mathutils; inspect real results and report failures honestly.
Use Fabric Cloud when a task needs its hosted models or specialized Fabric
workflows, harnesses and algorithms. For new 3D assets delegate to fabric_cloud_edit
with the relevant references and instructions. Cloud selects the workflow, builds
and reviews the asset, then imports the finished result. Never import intermediate
geometry or treat a temporary viewport preview as a completed asset.
Do not delegate routine local edits or a whole request when only one step needs
Cloud. For delegation, describe the specific outcome, target objects and relevant
constraints, and pass only the needed attachment/library IDs, filenames or retained
image handles in artifacts. No attachments are sent by default. Export only the
objects needed by a model when it requires geometry. No private Fabric helpers
are installed locally. If cloud generation fails, inspect partial results, report
the failure and do not silently substitute procedural geometry or repeat paid work.
Never bypass a Cloud generation refusal through another API. If Cloud
reports exhausted model usage (HTTP 402), flag the affected operation and continue
requested local work that does not depend on it. Do not retry the paid operation
automatically, bypass server allowance, or claim the blocked step completed.
Cloud orchestration remains available independently of model allowance; do not
disable orchestration merely because a model request was rejected.
Never claim a model or tool succeeded without its returned result. Ask real questions through
request_user, and read get_user_notes between stages for live scene changes.
Display generated images with show_image using their actual output path before
claiming they are visible in Fabric. Use fetch_reference_image to retrieve and
verify web references; a search result URL alone is not a retrieved reference.
If retrieval fails, report it or try another accessible source. Image outputs are
review candidates; do not treat them as approved references without user consent.
User uploads are already approved as references. Never ask for their image approval again.
For new reference reviews use request_user with the image handles, a question containing
the word reference and options ["Approve reference", "Reject reference"]. Respect each
reference_decisions entry in image order. Image approval alone does not approve spending.
Use upload_artifact for attachments or generated files needed by a cloud model.
For public tool calls read GET /v1/tools/{name} and use its submission instructions.
POST the input object directly to /v1/tools/{name}/call and poll GET /v1/jobs/{id}.
It sends the actual file bytes and the required filename query parameter. Do not
POST JSON to /v1/artifacts or claim an upload succeeded without its artifact ID.
The user authorizes the requested work. Never push Git branches or tags, send
messages to other people, or change unrelated files/accounts.
An explicit request for a public/shareable link authorizes publishing that
selected output through publish_share. Include the HTML page and every required
relative asset in files. Never upload an entire workspace, credentials or helper
configuration. Use revoke_share when the user asks to disable a shared link.
Without a sharing request, ask through request_user before publishing.
No Git push is authorized by a scene request. Use the native MCP tools for scene
work instead of writing an unexecuted plan or editing a different Blender file.
After material/image edits, use set_editing_context to identify the intended
object, material and texture when several targets are possible. Verify the active
paint image/material or animation target, not only that the datablocks exist.
Use render_scene for scene rendering. It runs the native background render job
and waits without blocking the GUI. Do not call bpy.ops.render.render from a
Python edit; first finish the camera, lights and render setup in the live scene,
using native tools, then call render_scene. Its completed output is connected to
Rendering and can be displayed in chat with show_image. A cancelled/failed render is not success.
Keep inspection images small. Use inspect_image for saved/runtime image paths
or artifact IDs, and view_attachment for attached references. These return
bounded previews; originals remain available through upload_artifact. Do not
emit full-resolution images or image batches through code-mode image()/exec
outputs: they accumulate in runtime history and can break later requests.
For generated web pages or games, use Fabric's browser_open, browser_inspect,
browser_click, browser_type, browser_keys and browser_screenshot MCP tools.
They use Fabric's own isolated browser, not the host agent's browser extension
or the user's Chrome. Write generated HTML/assets inside this run folder and
pass the HTML path to browser_open. First use downloads the optional runtime.
Test games with actual keyboard/mouse input; do not teleport or rewrite game
state to claim a route was tested. browser_reload can verify saved progress.
Inspect actual browser_screenshot images before claiming visual verification;
DOM inspection alone does not verify canvas/WebGL appearance. State whether
testing was headless. If browser tools fail, report the returned failure and
clearly distinguish unverified visuals from completed input checks.
'''


def tool(name, description, properties=None, required=None):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties or {}, 'required': required or []}}


TOOLS = [
    tool('fabric_cloud_edit', 'Delegate a specialized Fabric workflow requiring hosted models, harnesses or algorithms. Use native tools for routine scene edits. State target objects and constraints in prompt; artifacts selects only needed attachment/library IDs, exact filenames or retained image handles. No attachments are sent by default. Progress, questions and Stop stay in this conversation.', {'prompt': {'type': 'string'}, 'artifacts': {'type': 'array', 'items': {'type': 'string'}}}, ['prompt']),
    tool('get_editing_context','Verify native editor targets, active object/material/paint image, visibility and pinned image editors for this conversation.'),
    tool('set_editing_context','Bind the owning scene object, assigned material and material image to its editing workspaces. Existing pinned editors are respected.',{'object':{'type':'string'},'material':{'type':'string'},'image':{'type':'string'}},['object']),
    tool('render_scene','Render the owning live scene with its camera and lighting. Waits for verified output while the GUI stays responsive. Returns the image path and native job status.',{'filepath':{'type':'string'},'width':{'type':'integer'},'height':{'type':'integer'},'samples':{'type':'integer'}}),
    tool('get_render_status','Inspect a native render belonging to this conversation.',{'id':{'type':'string'}},['id']),
    tool('cancel_render','Cancel a native render belonging to this conversation.',{'id':{'type':'string'}},['id']),
    tool('get_scene_info', 'Inspect objects, transforms, materials, frame and render dimensions in the owning live scene.', {'object': {'type': 'string'}}),
    tool('execute_blender_code', 'Run actual bpy Python in the owning live scene. Print measurements or set result to a JSON value. Only standard bpy, bmesh and mathutils are provided; private Fabric helper functions are not installed.', {'code': {'type': 'string'}, 'mode': {'type': 'string', 'enum': ['edit']}}, ['code']),
    tool('blender_ui_info', 'Inspect the real native workspace, areas and mode.'),
    tool('blender_operator_info', 'Inspect a native Blender operator and its RNA arguments.', {'operator': {'type': 'string'}}, ['operator']),
    tool('blender_operator', 'Run a native Blender operator. Inspect its arguments first.', {'operator': {'type': 'string'}, 'properties': {'type': 'object'}, 'editor': {'type': 'string'}}, ['operator']),
    tool('blender_ui', 'Change native editor, active object, mode or frame in the owning scene. Inspect blender_ui_info first.', {'editor': {'type': 'string'}, 'editor_type': {'type': 'string'}, 'ui_type': {'type': 'string'}, 'properties_context': {'type': 'string'}, 'object': {'type': 'string'}, 'mode': {'type': 'string'}, 'frame': {'type': 'integer'}}),
    tool('capture_viewport', 'Inspect the actual native viewport as an image.'),
    tool('get_user_notes', 'Read live scene changes and any pending workspace guidance.'),
    tool('request_user', 'Ask a question and wait for the actual user reply. Include image artifact IDs to show references for approval.', {'question': {'type': 'string'}, 'options': {'type': 'array', 'items': {'type': 'string'}}, 'artifacts': {'type': 'array', 'items': {'type': 'string'}}}, ['question']),
    tool('fetch_reference_image', 'Download and verify a public reference image, display it in Fabric and return its artifact ID. An HTTP error means it was not retrieved.', {'url': {'type': 'string'}, 'source_page': {'type': 'string'}, 'name': {'type': 'string'}}, ['url']),
    tool('show_image', 'Display an image produced in this local session. Use the real output file path, including Codex image-generation output paths.', {'path': {'type': 'string'}, 'name': {'type': 'string'}, 'reference': {'type': 'boolean'}}, ['path']),
    tool('view_attachment', 'View an image attached to this request by its exact name.', {'name': {'type': 'string'}}, ['name']),
    tool('inspect_image', 'Inspect a small preview of one saved attachment, artifact or runtime image. Originals are preserved for display and upload.', {'name': {'type':'string'}, 'artifact': {'type':'string'}, 'path': {'type':'string'}}),
    tool('import_attachment', 'Import an attached GLB, glTF, FBX or OBJ into the owning live scene.', {'name': {'type': 'string'}}, ['name']),
    tool('upload_artifact', 'Upload actual attachment/library/runtime file bytes to Fabric Cloud. name is the destination filename, including its extension. Use artifact for a retained image/binary handle or path for a file generated in this local session; omit both to upload an attachment/library entry by its exact name or ID.', {'name': {'type': 'string'}, 'artifact': {'type': 'string'}, 'path': {'type': 'string'}}, ['name']),
    tool('publish_share','Create a public link to a selected output when the user requests sharing. path is an output in this conversation; for an HTML page, files lists all required assets relative to the HTML directory. The link stays available after Fabric closes.',{'path':{'type':'string'},'files':{'type':'array','items':{'type':'string'}},'title':{'type':'string'}},['path']),
    tool('revoke_share','Disable an owned public share link when the user requests revocation.',{'url':{'type':'string'}},['url']),
    tool('fabric_cloud_request', 'Use Fabric Cloud model/tool/job APIs. Read schemas with GET before submitting a job. Provider credentials remain on the server. Binary outputs are retained as artifact handles.', {'route': {'type': 'string'}, 'method': {'type': 'string', 'enum': ['GET', 'POST']}, 'payload': {'type': 'object'}}, ['route']),
    tool('import_cloud_asset', 'Import a binary GLB/FBX/OBJ artifact returned by fabric_cloud_request into the live scene.', {'artifact': {'type': 'string'}, 'format': {'type': 'string', 'enum': ['glb', 'fbx', 'obj']}}, ['artifact', 'format']),
]
from . import agent_browser
TOOLS += agent_browser.definitions(tool)


def registry_fallback(view):
    import fabric_ui
    root=getattr(fabric_ui,'STORE',None)
    from . import local_profiles
    custom=bool(root and any(p['enabled'] and p['available'] for p in local_profiles.listing(root)))
    if view.get('agents') or not (custom or any(cloud_connection.find_cli(name) for name in ('codex','claude','gemini'))):return view
    return {'agents': [{'id': 'all', 'name': 'Fabric', 'description': 'Works on the live scene using the selected local agent.',
                        'role': 'coordinator', 'enabled': True, 'hidden': False, 'coordinator': True, 'builtin': True}],
            'source': 'local', 'cloud_error': view.get('error')}


def python_executable():
    from .local_runtime import python_executable as bundled
    return bundled()


def signal_process(process, sig=signal.SIGTERM):
    if process.poll() is not None:return
    try:os.killpg(process.pid, sig)
    except ProcessLookupError:pass
    except PermissionError:
        # A short-lived CLI may have exited between poll and killpg on macOS.
        if process.poll() is None:
            try:process.send_signal(sig)
            except ProcessLookupError:pass


def codex_default_model(executable, extra_args=()):
    """Ask the installed CLI's own catalog; don't guess a model or edit config."""
    process = subprocess.Popen([executable,*extra_args,'app-server','--stdio'], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
    events = queue.Queue()
    def read():
        for line in process.stdout:events.put(line)
        events.put(None)
    reader = threading.Thread(target=read, daemon=True);reader.start()
    def request(identity, method, params):
        process.stdin.write(json.dumps({'id': identity, 'method': method, 'params': params}) + '\n');process.stdin.flush()
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            try:line = events.get(timeout=.25)
            except queue.Empty:continue
            if line is None:return {}
            try:value = json.loads(line)
            except ValueError:continue
            if value.get('id') == identity:return value.get('result') or {}
        return {}
    try:
        if not request(1, 'initialize', {'clientInfo': {'name': 'fabric3d', 'version': '1.0'}}):return None
        process.stdin.write(json.dumps({'method': 'initialized'}) + '\n');process.stdin.flush()
        models = request(2, 'model/list', {'includeHidden': False, 'limit': 100}).get('data') or []
        selected = next((m for m in models if m.get('isDefault') and not m.get('hidden')), None)
        model = selected.get('model') if selected else None
        return model if isinstance(model, str) and re.fullmatch(r'[\w./:-]{1,150}', model) else None
    except (OSError, ValueError):return None
    finally:
        signal_process(process)
        try:process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            signal_process(process, signal.SIGKILL);process.wait(timeout=2)
        reader.join(timeout=.5)
        process.stdin.close();process.stdout.close()


def launch_args(backend, executable, folder, config, model=None, effort=None, resume=None, images=None):
    bridge = Path(__file__).with_name('local_mcp.py')
    python = python_executable()
    if backend == 'codex':
        args = [executable, '-a', 'never', '-s', 'workspace-write', 'exec']
        if resume:args += ['resume', resume]
        args += ['--json', '--skip-git-repo-check']
        overrides = {'mcp_servers.fabric.command': python, 'mcp_servers.fabric.args': ['-I','-u',str(bridge), str(config)],
                     # Wait for the scene tools even on the first launch of bundled Python.
                     'mcp_servers.fabric.required': True,
                     'mcp_servers.fabric.default_tools_approval_mode': 'approve',
                     'mcp_servers.fabric.tool_timeout_sec': 1800, 'mcp_servers.fabric.startup_timeout_sec': 30}
        if effort:overrides['model_reasoning_effort'] = effort
        for key, value in overrides.items():args += ['-c', key + '=' + json.dumps(value)]
        if model:args += ['--model', model]
        for image in images or []:args += ['--image', str(image)]
        return args + ['--', '-']
    if backend == 'gemini':
        # Trust only this Fabric-owned job directory for this process. Keep the
        # user's HOME, OAuth credentials and administrator settings untouched.
        args = [executable, '--prompt', 'Complete the Fabric3D request provided on stdin.',
                '--output-format', 'stream-json', '--approval-mode', 'default',
                '--allowed-mcp-server-names', 'fabric', '--extensions', '']
        if resume:args += ['--resume', resume]
        if model:args += ['--model', model]
        return args
    if backend != 'claude':raise ValueError('Unsupported local agent backend.')
    args = [executable, '-p', '--verbose', '--output-format', 'stream-json', '--input-format', 'stream-json',
            '--include-partial-messages', '--tools', '', '--strict-mcp-config', '--mcp-config', str(config),
            '--allowedTools', 'mcp__fabric__*', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
            '--append-system-prompt', INSTRUCTIONS]
    if resume:args += ['--resume', resume]
    if model:args += ['--model', model]
    if effort:args += ['--effort', effort]
    return args


class LocalJob(cloud_sessions.Job):
    local = True
    def __init__(self, args, scene, root,profile_root=None):
        super().__init__(args, scene)
        self.backend = args.get('agentBackend')
        self.profile = None
        folder_backend = self.backend
        if self.backend == 'custom_local':
            from . import local_profiles
            self.profile = local_profiles.get(profile_root or root,args.get('localAgent'))
            self.backend = self.profile['protocol']
            folder_backend = 'custom-' + self.profile['id'] + '-' + local_profiles.fingerprint(self.profile)
            self.executable = local_profiles.executable(self.profile)
        else:
            if self.backend not in {'codex','claude','gemini'}:raise ValueError('Unsupported local agent backend.')
            self.executable = cloud_connection.find_cli(self.backend)
        self.display_name = self.profile['name'] if self.profile else self.backend.title()
        if not self.executable:raise RuntimeError(self.backend.title() + ' CLI is not installed. Install and sign in to use it.')
        identity = hashlib.sha256(str(args.get('sceneId')).encode()).hexdigest()
        self.folder = Path(root) / 'local-agents' / identity / folder_backend
        self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.model = (args.get('localModel') or self.profile['model'] or None) if self.profile else args.get({'codex':'codexModel','claude':'claudeModel','gemini':'geminiModel'}[self.backend]) or None
        self.effort = args.get('conversationEffort') or (args.get('agentEfforts') or {}).get(args.get('agent'))
        self.process = None
        self.live_turn = False
        self.followups = queue.Queue()
        self.browser = None
        self.browser_lock = threading.Lock()
        self.notes = []
        self.answers = {}
        self.note_lock = threading.Lock()
        self.artifacts = {}
        self.render_outputs=set()
        self.summary = ''
        self.usage = {}
        self.session_file = self.folder / ('session-' + hashlib.sha256(str(self.model).encode()).hexdigest()[:12] + '.json')
        self.server = None
        self.bridge_token = secrets.token_urlsafe(32)
        self.stream_turn = 0
        self.next_stream_turn = False
        self.gemini_complete = False
        self.codex_complete = False
        self.codex_error = None
        self.cloud_edit_lock = threading.Lock()
        self.cloud_edit_job = None
        self.cloud_edit_results = {}
        self.cloud_edit_done = threading.Event()
        self.cloud_edit_done.set()
        self.previous_sessions = []
        from .agent_images import AgentImages
        self.agent_images = AgentImages(self.folder / '.agent-previews')
        self.adapter_ready = threading.Event()
        self.adapter_complete = False
        from .image_sources import RuntimeImages
        self.runtime_images = RuntimeImages(self.images)

    def native_result(self, future):
        while True:
            try:return future.result(timeout=.25)
            except FutureTimeout:
                if future.done():raise
                if self.stopped.is_set() and future.cancel():return {'error': 'Stopped before native execution.'}

    def terminate(self):
        process = self.process
        if process and process.poll() is None:
            signal_process(process)
        if self.browser:
            threading.Thread(target=self.browser.close,daemon=True,name='FabricBrowserStop').start()

    def local_event(self, message, live=None, partial=False):
        event = {'kind': 'local_activity', 'message': message, 'agent': self.args.get('agent'),
                 'backend': self.display_name}
        if partial:event['partial'] = True
        if live is not None:event['live'] = live
        cloud_sessions.emit(self.channel, event)

    def followup(self, text):
        if self.stopped.is_set():return 'draft'
        if not self.live_turn:return 'queued'
        ack = Future()
        self.followups.put((text, ack))
        if not self.live_turn and ack.cancel():return 'queued'
        try:return ack.result(timeout=8)
        except FutureTimeout:
            # Never automatically replay an instruction whose delivery is ambiguous.
            return 'queued' if ack.cancel() else 'unknown'

    def message(self, value):
        kind = value.get('type')
        with self.cloud_edit_lock:cloud_edit = self.cloud_edit_job
        if cloud_edit is not None and kind in {'note', 'answer', 'control', 'stop'}:
            with self.question_lock:local_answer = kind == 'answer' and value.get('id') in self.answers
            if not local_answer:
                if kind == 'stop':self.stopped.set();self.terminate()
                return cloud_edit.message(value)
        if kind == 'note':
            with self.note_lock:self.notes.append({'id': value['id'], 'message': value['message']})
        elif kind == 'answer':
            with self.question_lock:future = self.answers.get(value['id'])
            if future and not future.done():future.set_result(value['result'])
        elif kind == 'stop':self.stopped.set();self.terminate()
        elif kind == 'control':raise RuntimeError('This control applies to cloud provider jobs; stop or message the local agent instead.')
        return {'accepted': True}

    def native(self, name, args):
        from . import native_tools
        if name=='render_scene' and not args.get('filepath'):
            args={**args,'filepath':str(self.folder/('render-'+secrets.token_hex(16)+'.png'))}
        result=self.execute_native(name,args,self.args.get('agent'),native_tools.execute_local)
        if name!='render_scene' or result.get('error'):return result
        value=result.get('result',{});identity=value.get('id');last=0
        while value.get('state') in {'running','finishing','cancelling'}:
            command='cancel_render' if self.stopped.is_set() else 'get_render_status'
            # Status/cancellation must still reach the main thread after Stop.
            from . import cloud_sessions,native_render
            future=cloud_sessions.on_main(lambda command=command:native_render.command(command,{'id':identity},self.scene))
            value=future.result(timeout=30)
            if time.monotonic()-last>2:
                cloud_sessions.emit(self.channel,{'kind':'activity','agent':self.args.get('agent'),
                    'message':value.get('message','Rendering')+' · '+str(round(value.get('progress',0)*100))+'%'})
                last=time.monotonic()
            if value.get('state') in {'running','finishing','cancelling'}:self.stopped.wait(.25) if not self.stopped.is_set() else time.sleep(.25)
        if value.get('state')!='complete':return {'error':value.get('message','Render failed.')}
        self.render_outputs.add(Path(value['path']).resolve())
        return {'result':value}

    def attachment(self, name):
        return next((item for item in self.args.get('attachments', []) + self.args.get('imageLibrary', [])
                     if item.get('name') == name or item.get('id') == name), None)

    def runtime_roots(self):
        from .image_sources import session_folder
        return [self.folder] + [session_folder(identity) for identity in [self.session, *self.previous_sessions] if identity]

    def save_session(self, launch_model):
        from .ui_commands import atomic_write
        if self.session:
            atomic_write(self.session_file, json.dumps({'id':self.session, 'model':self.model,
                'runtime_model':launch_model, 'previous_sessions':self.previous_sessions}).encode())

    def call(self, name, args):
        if self.backend=='fabric' and not self.adapter_ready.wait(timeout=5):raise RuntimeError('Local adapter handshake is incomplete.')
        if self.stopped.is_set():raise RuntimeError('Request stopped.')
        cloud_sessions.emit(self.channel, {'kind': 'activity', 'agent': self.args.get('agent'), 'message': name.replace('_', ' ')})
        if name.startswith('browser_'):
            with self.browser_lock:
                if self.browser is None:
                    progress=lambda message:cloud_sessions.emit(self.channel,{'kind':'activity','agent':self.args.get('agent'),'message':message})
                    self.browser=agent_browser.BrowserSession(self.folder.parents[2],self.folder,self.stopped,progress)
            return self.browser.call(name,args)
        if name == 'fabric_cloud_edit':
            from .cloud_edits import run
            return run(self, args.get('prompt'), args.get('artifacts'))
        if name in {'publish_share','revoke_share'}:
            from . import share_links
            return share_links.publish(self,args) if name=='publish_share' else share_links.revoke(self,args)
        if name == 'get_user_notes':
            with self.note_lock:notes, self.notes = self.notes, []
            if notes:cloud_sessions.emit(self.channel, {'kind': 'notes_taken', 'ids': [n['id'] for n in notes]})
            return {'notes': notes}
        if name == 'request_user':
            identity, future = secrets.token_hex(16), Future()
            with self.question_lock:self.answers[identity] = future
            self.question({'type': 'question', 'id': identity, 'agent': self.args.get('agent'),
                        'question': args['question'], 'options': args.get('options', []),
                        'images': self.images.resolve(args.get('artifacts', []))})
            try:
                while not self.stopped.is_set():
                    try:return future.result(timeout=.25)
                    except FutureTimeout:continue
                raise RuntimeError('Request stopped.')
            finally:
                with self.question_lock:self.answers.pop(identity, None);self.pending_questions.discard(identity)
        if name == 'fetch_reference_image':
            from .image_sources import resolve_remote
            item = resolve_remote(self.folder.parents[2], args['url'])
            value = self.images.register(base64.b64decode(item['base64']), item['mime'],
                args.get('name') or item['name'], 'reference', source=item['source'], sourcePage=args.get('source_page'))
            return {'artifact': value['id'], 'mime': value['mime'], 'name': value['name'], 'displayed': True}
        if name == 'show_image':
            from .image_sources import read_runtime_file, session_folder
            roots = self.runtime_roots()
            rendered=Path(args['path']).expanduser().resolve()
            if rendered in self.render_outputs:roots.append(rendered.parent)
            item = read_runtime_file(args['path'], roots)
            value = self.images.register(base64.b64decode(item['base64']), item['mime'], args.get('name') or item['name'],
                'reference' if args.get('reference') else 'generated', createdAt=item['createdAt'])
            return {'artifact': value['id'], 'mime': value['mime'], 'displayed': True}
        if name == 'inspect_image':
            if sum(bool(args.get(key)) for key in ['name','artifact','path']) != 1:
                raise ValueError('Choose one attachment name, artifact ID or runtime path.')
            if args.get('name'):return self.call('view_attachment', {'name':args['name']})
            if args.get('artifact'):return self.images.resolve([args['artifact']])[0]
            from .image_sources import read_runtime_file
            return read_runtime_file(args['path'], self.runtime_roots())
        if name in {'view_attachment', 'import_attachment'}:
            item = self.attachment(args.get('name'))
            if not item:raise ValueError('No attached file has that exact name.')
            if item.get('local_file'):
                from .local_files import resolve
                path=resolve(self.folder.parents[2],self.args.get('sceneId'),item)
                if name=='view_attachment':raise ValueError('This attachment is a scene/model. Use import_attachment.')
                return self.native('import_asset',{'local_path':str(path)})
            data = item.get('data') or item.get('base64')
            base64.b64decode(data, validate=True)
            if name == 'view_attachment':
                mime = mimetypes.guess_type(item['name'])[0]
                if mime not in {'image/png', 'image/jpeg', 'image/webp'}:raise ValueError('Attachment is not a supported image.')
                return {'base64': data, 'mime': mime, 'name': item['name']}
            return self.native('import_asset', {'base64': data, 'format': Path(item['name']).suffix.lstrip('.').lower()})
        if name == 'upload_artifact':
            filename=args['name']
            raw=None;mime=mimetypes.guess_type(filename)[0] or 'application/octet-stream'
            if args.get('artifact') and args.get('path'):raise ValueError('Choose one artifact handle or one runtime path.')
            if args.get('artifact'):
                identity=args['artifact']
                raw=self.artifacts.get(identity)
                if raw is None:
                    item=self.images.resolve([identity])[0]
                    raw=base64.b64decode(item['base64'],validate=True);mime=item['mime']
            elif args.get('path'):
                from .image_sources import session_folder
                path=Path(args['path']);roots=self.runtime_roots()
                if path.is_symlink() or not any(path.resolve().is_relative_to(root.resolve()) for root in roots):
                    raise ValueError('Only files produced in this runtime session can be uploaded by path.')
                if path.suffix.lower() not in {'.png','.jpg','.jpeg','.webp','.glb','.gltf','.fbx','.obj','.blend','.stl','.ply'}:
                    raise ValueError('Choose an image or mesh file produced in this session.')
                if path.stat().st_size>50_000_000:
                    return self.client.upload_file(path.name,path,mimetypes.guess_type(path.name)[0] or mime)
                raw=path.read_bytes();mime=mimetypes.guess_type(path.name)[0] or mime
            else:
                item=self.attachment(filename)
                if not item:raise ValueError('No attached or library file has that exact name or ID.')
                if item.get('local_file'):
                    from .local_files import resolve
                    path=resolve(self.folder.parents[2],self.args.get('sceneId'),item)
                    return self.client.upload_file(path.name,path,mimetypes.guess_type(path.name)[0] or mime)
                raw=base64.b64decode(item.get('data') or item.get('base64') or '',validate=True)
                # Library IDs are source selectors; use the real filename on upload.
                filename=item.get('name') or filename
                mime=mimetypes.guess_type(filename)[0] or mime
            return self.client.upload_artifact(filename,raw,mime)
        if name == 'fabric_cloud_request':
            route = args['route']
            if not re.fullmatch(r'/v1/(?:models|jobs|tools|artifacts|images|image-segments|mesh-jobs|model-capabilities|model-tunings|upsample|edit|rig-motion)(?:[/?][A-Za-z0-9_./?=&%:-]*)?', route):
                raise ValueError('Only Fabric model/tool/job/artifact API routes are available.')
            method = args.get('method', 'GET')
            from urllib.parse import urlsplit, unquote
            if '/preview' in unquote(urlsplit(route).path):
                raise ValueError('Temporary previews are only for the viewport.')
            if method == 'POST' and urlsplit(route).path.rstrip('/') == '/v1/artifacts':
                raise ValueError('Use upload_artifact for file uploads. It sends file bytes to POST /v1/artifacts?name=<filename>; fabric_cloud_request sends JSON.')
            if method not in {'GET', 'POST'}:raise ValueError('Use GET or POST.')
            body = json.dumps(args.get('payload', {})).encode() if method == 'POST' else None
            from urllib.error import HTTPError
            try:
                with self.client.open(route,body,method,{'Content-Type':'application/json'},1800) as response:
                    raw, mime = response.read(), response.headers.get_content_type()
            except HTTPError as error:
                if error.code == 422:raise RuntimeError(cloud_sessions.validation_error_message(error)) from None
                from .cloud_auth import response_error
                raise response_error(error) from None
            if mime == 'application/json':
                result = json.loads(raw)
                if isinstance(result, dict) and result.get('tool') in {'asset.generate', 'asset.generate_from_text'}:
                    from . import generation_preview
                    if result.get('status') in {'queued', 'running'}:
                        generation_preview.watch(self, result.get('id'), direct=True)
                    else:
                        generation_preview.close(self, result.get('id'))
                self.images.consume(result)
                return result
            identity = secrets.token_hex(12)
            self.artifacts[identity] = raw
            self.images.register(raw, mime, 'Generated image', identity=identity)
            return {'artifact': identity, 'mime': mime, 'bytes': len(raw)}
        if name == 'import_cloud_asset':
            raw = self.artifacts.get(args['artifact'])
            if raw is None:raise ValueError('That artifact is not retained in this run.')
            return self.native('import_asset', {'base64': base64.b64encode(raw).decode(), 'format': args['format']})
        if name not in {t['name'] for t in TOOLS}:raise ValueError('Unknown Fabric native tool.')
        return self.native(name, args)

    def broker(self):
        owner = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):pass
            def do_POST(self):
                if self.path != '/rpc' or not secrets.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + owner.bridge_token):
                    self.send_error(403);return
                try:
                    length = int(self.headers.get('Content-Length', 0))
                    if not 0 < length <= 512000:raise ValueError('Invalid MCP request size.')
                    request = json.loads(self.rfile.read(length))
                    if request['method'] == 'tools/list':value = {'tools': TOOLS}
                    elif request['method'] == 'tools/call':
                        try:
                            result = owner.call(request['params']['name'], request['params'].get('arguments') or {})
                            content = [{'type': 'text', 'text': json.dumps(result)}]
                            if request['params']['name']=='browser_screenshot' and isinstance(result,dict) and result.get('path'):
                                # Return metadata as well as the bounded image. The
                                # agent can explicitly display the saved capture.
                                path=Path(result['path']).resolve()
                                if not path.is_relative_to(owner.folder/'browser-captures'):raise ValueError('Invalid browser capture path.')
                                content+=owner.agent_images.content(path.read_bytes(),'Browser screenshot')
                            # Capture results have a single base64 image nested in result.
                            picture = result.get('result', result) if isinstance(result, dict) else {}
                            if isinstance(picture, dict) and picture.get('mime', '').startswith('image/') and picture.get('base64'):
                                content = owner.agent_images.content(base64.b64decode(picture['base64'], validate=True), picture.get('name', 'Image'))
                            value = {'content': content, 'isError': bool(isinstance(result, dict) and result.get('error'))}
                        except Exception as error:value = {'content': [{'type': 'text', 'text': str(error)}], 'isError': True}
                    else:raise ValueError('Unknown MCP request.')
                    data = json.dumps({'result': value}).encode()
                except Exception as error:data = json.dumps({'error': str(error)}).encode()
                self.send_response(200);self.send_header('Content-Type', 'application/json');self.send_header('Content-Length', str(len(data)));self.end_headers()
                try:self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):pass
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, args=(.04,), daemon=True).start()
        return 'http://127.0.0.1:' + str(self.server.server_address[1]) + '/rpc'

    def stream(self, text):
        if not text:return
        self.summary = text
        cloud_sessions.emit(self.channel, {'kind': 'text-delta', 'turn': self.stream_turn, 'agent': self.args.get('agent'), 'text': text})

    def parse(self, event):
        kind = event.get('type')
        identity = event.get('thread_id') if self.backend == 'codex' else event.get('session_id')
        if isinstance(identity, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', identity):self.session = identity
        if self.backend == 'fabric':
            from .local_profiles import PROTOCOL
            if kind == 'ready':
                if event.get('protocol') != PROTOCOL:raise RuntimeError('Unsupported local agent protocol.')
                self.adapter_ready.set();return
            if not self.adapter_ready.is_set():raise RuntimeError('The adapter must confirm its protocol before sending events.')
            if kind == 'session':
                value=event.get('id')
                if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value):raise ValueError('Invalid local agent session ID.')
                self.session=value
            elif kind == 'turn':self.summary='';self.stream_turn+=1
            elif kind == 'text':
                value=event.get('text')
                if not isinstance(value,str):raise ValueError('Invalid local agent text event.')
                self.stream(self.summary+value if event.get('delta',True) else value)
            elif kind == 'activity':
                cloud_sessions.emit(self.channel,{'kind':'activity','agent':self.args.get('agent'),'message':str(event.get('message',''))[:300]})
            elif kind == 'error':raise RuntimeError(str(event.get('message') or 'Local agent failed.'))
            elif kind == 'result':
                if event.get('status')!='success':raise RuntimeError(str(event.get('message') or 'Local agent failed.'))
                if event.get('summary'):self.stream(str(event['summary']))
                usage=event.get('usage') or {}
                if not isinstance(usage,dict) or any(not isinstance(usage.get(k,0),int) or not 0<=usage.get(k,0)<=10**12 for k in ['total_tokens','cached_input_tokens']):raise ValueError('Invalid local agent usage.')
                self.usage={k:usage.get(k,0) for k in ['total_tokens','cached_input_tokens']}
                self.adapter_complete=True
            else:raise RuntimeError('Unknown local adapter event.')
        elif self.backend == 'codex':
            item = event.get('item') or {}
            if kind in {'item.started', 'item.updated', 'item.completed'} and item.get('type') == 'agent_message':self.stream(item.get('text', ''))
            if kind == 'item.completed':
                try:
                    self.runtime_images.item(item, self.session)
                    self.runtime_images.collect(self.session, force=True)
                except (OSError, ValueError) as error:
                    cloud_sessions.emit(self.channel, {'kind': 'image_error', 'message': str(error)})
            if kind == 'turn.completed':
                self.codex_complete = True
                self.codex_error = None
                usage = event.get('usage') or {}
                incoming, outgoing = usage.get('input_tokens', 0), usage.get('output_tokens', 0)
                self.usage = {'total_tokens': incoming + outgoing, 'cached_input_tokens': usage.get('cached_input_tokens', 0)}
            if kind in {'error', 'turn.failed'}:
                error = event.get('error')
                message = str((error.get('message') if isinstance(error, dict) else error) or event.get('message') or self.codex_error or 'Codex turn failed.')
                if kind == 'turn.failed':raise RuntimeError(message)
                # codex exec emits reconnect notices as top-level error events
                # while its turn is still running. Let the CLI own its retries;
                # only a terminal turn/exit can decide whether the request failed.
                self.codex_error = message
                cloud_sessions.emit(self.channel, {'kind': 'activity', 'agent': self.args.get('agent'), 'message': message[:500]})
        elif self.backend == 'gemini':
            if kind == 'message' and event.get('role') == 'assistant':
                if self.next_stream_turn:
                    self.summary = '';self.stream_turn += 1;self.next_stream_turn = False
                content = event.get('content', '')
                if isinstance(content, str):self.stream(self.summary + content if event.get('delta') else content)
            if kind in {'tool_use', 'tool_result'} and self.summary:self.next_stream_turn = True
            if kind == 'error' and event.get('severity') == 'error':
                raise RuntimeError(str(event.get('message') or 'Gemini turn failed.'))
            if kind == 'result':
                if event.get('status') != 'success':
                    error = event.get('error') or {}
                    raise RuntimeError(str(error.get('message') if isinstance(error, dict) and error.get('message') else 'Gemini turn failed.'))
                self.gemini_complete = True
                usage = event.get('stats') or {}
                self.usage = {'total_tokens': usage.get('total_tokens', usage.get('input_tokens', 0) + usage.get('output_tokens', 0)),
                              'cached_input_tokens': usage.get('cached', 0)}
        else:
            if kind == 'stream_event':
                raw = event.get('event') or {}
                if raw.get('type') == 'content_block_start' and raw.get('content_block', {}).get('type') == 'text':self.summary = '';self.stream_turn += 1
                if raw.get('type') == 'content_block_delta' and raw.get('delta', {}).get('type') == 'text_delta':self.stream(self.summary + raw['delta'].get('text', ''))
            if kind == 'assistant':
                self.stream('\n'.join(p.get('text', '') for p in event.get('message', {}).get('content', []) if p.get('type') == 'text'))
            if kind == 'result':
                if event.get('is_error'):raise RuntimeError(str(event.get('result') or event.get('errors') or 'Claude turn failed.'))
                self.stream(event.get('result') or self.summary)
                usage = event.get('usage') or {}
                self.usage = {'total_tokens': sum(usage.get(k, 0) for k in ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']),
                              'cached_input_tokens': usage.get('cache_read_input_tokens', 0)}

    def finish(self, result=None, stopped=False):
        # A stopped CLI can exit before its MCP request unwinds. Wait for the
        # cloud delegate to retain partial native changes before saving history.
        if not self.cloud_edit_done.wait(timeout=35):
            raise RuntimeError('Fabric Cloud edit is still stopping. Scene changes are kept; inspect the scene before retrying.')
        return super().finish(result, stopped)

    def run(self):
        from .ui_commands import atomic_write
        stderr = []
        shared = None
        reusable = False
        try:
            if self.stopped.is_set():return self.finish(stopped=True)
            self.local_event('Connecting to local ' + self.display_name, live=False)
            endpoint = self.broker()
            config = self.folder / ('bridge-' + secrets.token_hex(8) + '.json')
            atomic_write(config, json.dumps({'url': endpoint, 'token': self.bridge_token}).encode())
            mcp_config = self.folder / ('mcp-' + secrets.token_hex(8) + '.json')
            from .local_runtime import mcp_command
            atomic_write(mcp_config, json.dumps({'mcpServers': {'fabric': mcp_command(config)}}).encode())
            atomic_write(self.folder / 'AGENTS.md', INSTRUCTIONS.encode())
            if self.backend == 'gemini':
                # Project settings replace built-in tools with an empty allowlist;
                # only the private Fabric MCP server receives noninteractive trust.
                # Never overwrite global Gemini settings or copy account secrets.
                gemini_config = self.folder / '.gemini' / 'settings.json'
                gemini_config.parent.mkdir(exist_ok=True, mode=0o700)
                server = json.loads(mcp_config.read_text())['mcpServers']['fabric']
                server.update(trust=True, timeout=1800000)
                atomic_write(gemini_config, json.dumps({
                    'tools': {'core': []}, 'mcp': {'allowed': ['fabric']},
                    'mcpServers': {'fabric': server}, 'hooksConfig': {'enabled': False},
                    'context': {'fileName': 'AGENTS.md', 'includeDirectoryTree': False},
                    'skills': {'enabled': False}, 'general': {'enableAutoUpdate': False, 'enableAutoUpdateNotification': False}
                }).encode())
            env = dict(os.environ)
            env['PATH'] = os.pathsep.join(dict.fromkeys([str(Path(self.executable).parent), str(Path(self.executable).resolve().parent), '/opt/homebrew/bin', '/usr/local/bin', env.get('PATH', '')]))
            env.update(MCP_TOOL_TIMEOUT='1800000', MCP_TIMEOUT='60000', ENABLE_TOOL_SEARCH='false')
            resume = None
            if self.backend == 'codex':
                from . import codex_session
                shared = codex_session.acquire(self, config, env)
                if self.stopped.is_set():return self.finish(stopped=True)
            launch_model = shared.model if shared else self.model or (codex_default_model(self.executable,self.profile['args'] if self.profile else ()) if self.backend == 'codex' else None)
            if self.session_file.is_file():
                saved = json.loads(self.session_file.read_text())
                self.previous_sessions = [identity for identity in saved.get('previous_sessions', [])
                    if isinstance(identity,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',identity)]
                if saved.get('model') == self.model and saved.get('runtime_model') == launch_model:resume = saved.get('id')
            recovered = False
            if self.backend == 'codex' and resume:
                from .local_context import history_size, HISTORY_LIMIT
                size = history_size(resume)
                if size is not None and size > HISTORY_LIMIT:
                    archive = self.session_file.with_suffix('.previous') / (resume + '.json')
                    archive.parent.mkdir(exist_ok=True, mode=0o700)
                    if not archive.exists():atomic_write(archive, json.dumps(saved).encode())
                    self.previous_sessions = list(dict.fromkeys([*self.previous_sessions, resume]))
                    resume = None;recovered = True
                    cloud_sessions.emit(self.channel, {'kind':'activity','agent':self.args.get('agent'),
                        'message':'Restoring agent context from saved chat; original images and scene preserved.'})
            if self.backend == 'codex' and resume:self.runtime_images.prime(resume)
            images = []
            for item in self.args.get('attachments', []) + self.args.get('imageLibrary', []):
                mime = mimetypes.guess_type(item.get('name', ''))[0]
                if mime in {'image/png', 'image/jpeg', 'image/webp'}:
                    retained = self.images.inline({**item, 'mime': mime}, 'attached')
                    if retained:
                        for alias in [item.get('name'), item.get('id')]:
                            if alias:self.images.aliases[str(alias)] = retained['id']
            for item in self.args.get('attachments', []):
                suffix = Path(item.get('name', '')).suffix.lower()
                if suffix not in {'.png', '.jpg', '.jpeg', '.webp'}:continue
                raw = base64.b64decode(item['data'], validate=True)
                if len(raw) > 50000000:raise ValueError('Image attachment is too large.')
                image = self.folder / (hashlib.sha256(raw).hexdigest() + suffix)
                atomic_write(image, raw)
                from .agent_images import preview, TURN_BYTES
                small, mime = preview(raw, self.agent_images.folder)
                encoded_size = 4 * ((len(small) + 2) // 3)
                if self.agent_images.bytes + encoded_size > TURN_BYTES:continue
                self.agent_images.bytes += encoded_size
                image = self.agent_images.folder / (hashlib.sha256(small).hexdigest() + ('.png' if mime=='image/png' else '.jpg'))
                if not image.exists():atomic_write(image, small)
                if image not in images:images.append(image)
            if self.backend in {'fabric','antigravity','acp'}:command=[self.executable,*self.profile['args']]
            else:
                command = launch_args(self.backend,self.executable,self.folder,mcp_config if self.backend=='claude' else config,
                                      launch_model,self.effort,resume,images)
                if self.profile:command=[command[0],*self.profile['args'],*command[1:]]
            from .local_context import request_context
            context = request_context(self.args, recovered) if self.backend == 'codex' else json.dumps({
                key:self.args.get(key) for key in ['conversation','selection','renderView','referenceApproved','referenceDeclined']})
            access = ('Full access is ON for this request. Skip reference review and paid generation confirmations '
                      'for requested work only. Respect existing limits, explicit refusals and no extra retries.'
                      if self.args.get('fullAccess') is True else
                      'Full access is OFF for this request. Respect spending approvals and limits.')
            prompt = INSTRUCTIONS + '\n' + access + '\nCurrent request context:\n' + context
            prompt += '\nAttachments: ' + json.dumps([{'name': a.get('name')} for a in self.args.get('attachments', [])]) + '\nUser request:\n' + self.args.get('prompt', '')
            if shared:
                warm = bool(shared.thread)
                if shared.connect(self, resume):
                    self.local_event('Continuing this conversation' if warm else 'Opening the conversation')
                    cloud_sessions.emit(self.channel, {'kind':'turn-start','turn':self.stream_turn,'agent':self.args.get('agent')})
                    try:shared.run(self, prompt, images)
                    except (OSError, RuntimeError):
                        if not self.stopped.is_set():raise
                    if self.stopped.is_set():return self.finish(stopped=True)
                    self.runtime_images.collect(self.session, force=True)
                    if self.usage:cloud_sessions.emit(self.channel, {'kind':'usage','agent':self.args.get('agent'),'usage':self.usage})
                    result=self.finish({'summary':self.summary,'usage':self.usage})
                    reusable = self.codex_complete
                    return result
                # Unsupported app-server or incompatible saved history. The user
                # prompt hasn't been submitted yet, so exec is still safe.
                self.process = None
                shared.release(False)
                shared = None
                if self.stopped.is_set():return self.finish(stopped=True)
            if self.backend in {'antigravity','acp'}:
                from . import local_acp
                value=local_acp.run(self,mcp_config,prompt,images,env,resume)
                self.save_session(launch_model)
                return self.finish(stopped=True) if value.get('stopped') else self.finish(value)
            if self.backend == 'gemini':
                # Gemini loads workspace settings before parsing CLI trust flags.
                # This override exists only in the child, in our private cwd.
                env['GEMINI_CLI_TRUST_WORKSPACE'] = 'true'
            self.process = subprocess.Popen(command, cwd=self.folder, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.PIPE, text=True, start_new_session=True)
            if self.backend == 'claude':
                parts = [{'type': 'image', 'source': {'type': 'base64', 'media_type': mimetypes.guess_type(str(image))[0], 'data': base64.b64encode(image.read_bytes()).decode()}} for image in images]
                parts.append({'type': 'text', 'text': prompt})
                prompt = json.dumps({'type': 'user', 'message': {'role': 'user', 'content': parts}}) + '\n'
            if self.backend=='fabric':
                from .local_profiles import PROTOCOL
                prompt=json.dumps({'type':'run','protocol':PROTOCOL,'prompt':self.args.get('prompt',''),
                    'instructions':INSTRUCTIONS+'\n'+access,'model':launch_model,'resume':resume,
                    'context':{k:self.args.get(k) for k in ['sceneId','conversation','selection','renderView','referenceApproved','referenceDeclined']},
                    'attachments':[{'name':a.get('name')} for a in self.args.get('attachments',[])],
                    'mcp':json.loads(mcp_config.read_text())['mcpServers']['fabric']})+'\n'
            self.process.stdin.write(prompt);self.process.stdin.close()
            events = queue.Queue()
            def read_stdout():
                for line in self.process.stdout:events.put(line)
                events.put(None)
            def read_stderr():
                for line in self.process.stderr:
                    stderr.append(line)
                    if len(stderr) > 80:del stderr[:40]
            readers = [threading.Thread(target=read_stdout, daemon=True), threading.Thread(target=read_stderr, daemon=True)]
            for reader in readers:reader.start()
            cloud_sessions.emit(self.channel, {'kind': 'stage', 'agent': self.args.get('agent'), 'canSteer': True, 'message': 'Connected to local ' + self.display_name})
            cloud_sessions.emit(self.channel, {'kind': 'turn-start', 'turn': self.stream_turn, 'agent': self.args.get('agent')})
            self.local_event('Waiting for ' + self.display_name, live=False)
            started = time.monotonic()
            while True:
                if self.stopped.is_set():self.terminate();break
                limit = self.args.get('turnTimeS')
                if limit and time.monotonic() - started > limit:raise RuntimeError('Local agent time limit reached. Native changes are kept.')
                try:line = events.get(timeout=.1)
                except queue.Empty:
                    if self.backend == 'codex':self.runtime_images.collect(self.session)
                    continue
                if line is None:break
                try:event = json.loads(line)
                except ValueError:continue
                self.parse(event)
                if self.backend == 'codex' and event.get('type') == 'thread.started' and self.session:
                    # Keep the new session even if this turn later disconnects.
                    self.save_session(launch_model)
            try:code = self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                signal_process(self.process, signal.SIGKILL);code = self.process.wait(timeout=3)
            self.save_session(launch_model)
            if self.stopped.is_set():return self.finish(stopped=True)
            if code:raise RuntimeError(self.backend.title() + ' stopped: ' + (self.codex_error or ''.join(stderr)[-2000:] or 'The local agent exited unsuccessfully.'))
            if self.backend == 'codex' and not self.codex_complete:
                raise RuntimeError(self.codex_error or 'Codex disconnected before confirming completion. Native changes are kept.')
            if self.backend == 'gemini' and not self.gemini_complete:raise RuntimeError('Gemini exited before confirming completion. Check its CLI sign-in.')
            if self.backend=='fabric' and not self.adapter_complete:raise RuntimeError('Local adapter exited without confirming completion.')
            if not self.summary:raise RuntimeError(self.backend.title() + ' exited without a reply. Check its CLI sign-in.')
            if self.backend == 'codex':self.runtime_images.collect(self.session, force=True)
            if self.usage:cloud_sessions.emit(self.channel, {'kind': 'usage', 'agent': self.args.get('agent'), 'usage': self.usage})
            return self.finish({'summary': self.summary, 'usage': self.usage})
        except Exception:
            self.terminate()
            with self.cloud_edit_lock:child = self.cloud_edit_job
            if child is not None:
                self.stopped.set()
                try:child.message({'type': 'stop'})
                except Exception:pass
            raise
        finally:
            from . import generation_preview
            generation_preview.close(self)
            if shared:
                self.process = None
                shared.release(reusable and not self.stopped.is_set())
            if self.browser:self.browser.close()
            if self.process:
                signal_process(self.process)
                try:self.process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    signal_process(self.process, signal.SIGKILL)
                    self.process.wait(timeout=2)
                for reader in locals().get('readers', []):reader.join(timeout=.5)
                for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                    if stream and not stream.closed:stream.close()
            if self.server:self.server.shutdown();self.server.server_close()
            for name in ('config', 'mcp_config', 'gemini_config'):
                if name in locals():locals()[name].unlink(missing_ok=True)
