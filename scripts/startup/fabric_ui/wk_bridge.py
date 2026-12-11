# SPDX-License-Identifier: GPL-2.0-or-later
"""The shared Fabric renderer inside the native Fabric3D window.

Blender owns the scene and native tools; web chat and the titlebar stay on top. Presentation commands run locally without a worker.
"""
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import sys
import mimetypes
import os
from pathlib import Path
import threading
import time
import traceback
from urllib.parse import unquote,urlsplit
import bpy

SERVER=None
STARTED=False
READY=False
NEXT_START=0
SIMPLE=False
LIBRARY=None
PORT=int(os.environ.get('FABRIC_UI_PORT', '0' if sys.platform == 'win32' else '28471'))
LAST_LAYOUT=None
LAST_THREAD_STATES=None

CONVERSATION_NONCE = None
IMAGE_EXECUTOR = None


def startup_log(message):
    folder=ui().STORE
    folder.mkdir(parents=True,exist_ok=True)
    with (folder/'renderer-startup.log').open('a') as stream:
        stream.write(time.strftime('%Y-%m-%d %H:%M:%S ') + message + '\n')


def ensure_started():
    """Recover if the one-time startup callback was interrupted by file loading."""
    global NEXT_START
    if STARTED or bpy.app.background or not bpy.context.window or not available():return
    if time.monotonic()<NEXT_START:return
    NEXT_START=time.monotonic()+5
    try:
        startup_log('Starting shared renderer: '+ui().settings().view_mode)
        ui().ensure_native_workspace()
        show(False)
    except Exception:
        startup_log(traceback.format_exc())
        traceback.print_exc()


def ui():
    import fabric_ui
    return fabric_ui


def app():
    return next((p for p in Path(bpy.app.binary_path).parents if p.suffix=='.app'),None)


def ui_root():
    root = app()
    packaged = (root / 'Contents/Resources/fabric-simple-ui' if root else
                Path(bpy.app.binary_path).parent / 'fabric-simple-ui')
    if packaged and (packaged / 'index.html').is_file():
        return packaged
    return Path(__file__).resolve().parents[3] / 'fabric/ui'


def available():
    return (sys.platform in {'darwin', 'win32'} and (ui_root() / 'index.html').is_file()
            and not os.environ.get('FABRIC_UI_NATIVE_ONLY'))


def executable_library():
    if sys.platform != 'win32':
        return ctypes.CDLL(None)
    get_module = ctypes.windll.kernel32.GetModuleHandleW
    get_module.argtypes = [ctypes.c_wchar_p]
    get_module.restype = ctypes.c_void_p
    return ctypes.CDLL(None, handle=get_module(None))


def library():
    global LIBRARY
    if LIBRARY is None:
        LIBRARY=executable_library()
        LIBRARY.GHOST_FabricEmbeddedView.argtypes=[ctypes.c_char_p,ctypes.c_bool]
        LIBRARY.GHOST_FabricEmbeddedView.restype=ctypes.c_bool
        LIBRARY.GHOST_FabricNextWebRequest.argtypes=[]
        LIBRARY.GHOST_FabricNextWebRequest.restype=ctypes.c_char_p
        LIBRARY.GHOST_FabricWebDeliver.argtypes=[ctypes.c_char_p]
        LIBRARY.GHOST_FabricWebDeliver.restype=None
        LIBRARY.GHOST_FabricWindowState.argtypes=[]
        LIBRARY.GHOST_FabricWindowState.restype=ctypes.c_char_p
        LIBRARY.GHOST_FabricWebLayout.argtypes=[ctypes.c_char_p]
        LIBRARY.GHOST_FabricWebLayout.restype=None
        LIBRARY.ED_fabric_thread_status_clear.argtypes=[]
        LIBRARY.ED_fabric_thread_status_clear.restype=None
        LIBRARY.ED_fabric_thread_status_set.argtypes=[ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p]
        LIBRARY.ED_fabric_thread_status_set.restype=None
        LIBRARY.ED_fabric_thread_status_redraw.argtypes=[ctypes.c_void_p]
        LIBRARY.ED_fabric_thread_status_redraw.restype=None
        LIBRARY.ED_fabric_mesh_face_counts.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_int64)]
        LIBRARY.ED_fabric_mesh_face_counts.restype=None
        if sys.platform == 'win32':
            LIBRARY.GHOST_FabricWebRegions.argtypes = [ctypes.POINTER(ctypes.c_double), ctypes.c_int, ctypes.c_bool]
            LIBRARY.GHOST_FabricWebRegions.restype = None
            LIBRARY.GHOST_FabricWindowAction.argtypes = [ctypes.c_char_p]
            LIBRARY.GHOST_FabricWindowAction.restype = None
            LIBRARY.GHOST_FabricWebFailed.argtypes = []
            LIBRARY.GHOST_FabricWebFailed.restype = ctypes.c_bool
            LIBRARY.GHOST_FabricWebShutdown.argtypes = []
            LIBRARY.GHOST_FabricWebShutdown.restype = None
    return LIBRARY


def close_visibility(pending):
    if not available():return
    native=library().GHOST_FabricClosePending
    native.argtypes=[ctypes.c_bool];native.restype=None
    native(pending)


def static_server():
    global SERVER,PORT
    root=ui_root()
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requested=unquote(urlsplit(self.path).path).lstrip('/') or 'index.html'
            path=(root/requested).resolve()
            if not path.is_relative_to(root.resolve()) or not path.is_file():
                self.send_error(404);return
            data=path.read_bytes()
            if self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}':
                self.send_error(403)
                return
            self.send_response(200)
            self.send_header('Content-Type',mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
            self.send_header('Content-Length',str(len(data)))
            self.send_header('Cache-Control','no-store')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob: data: wss: ws://127.0.0.1:* ws://localhost:*; worker-src 'self' blob:")
            self.end_headers()
            try:self.wfile.write(data)
            except (BrokenPipeError,ConnectionResetError):pass
        def log_message(self,*args):pass
    SERVER=ThreadingHTTPServer(('127.0.0.1',PORT),Handler)
    PORT=SERVER.server_address[1]
    SERVER.daemon_threads=True
    threading.Thread(target=SERVER.serve_forever,daemon=True).start()



def show(simple=False):
    global STARTED,SIMPLE
    if not available():return False
    module=ui()
    if SERVER is None:static_server()
    if not library().GHOST_FabricEmbeddedView(f'http://127.0.0.1:{PORT}/'.encode(),False):
        raise RuntimeError('The native Fabric window is unavailable.')
    STARTED=True
    SIMPLE=False
    update_layout(force=True)
    return True


def window_state():
    raw=library().GHOST_FabricWindowState()
    return json.loads(raw) if raw else None


def update_layout(force=False):
    global LAST_LAYOUT
    if not STARTED:return
    window=bpy.context.window
    state=window_state()
    if not window or not state:return
    # RNA Window.width/height and NSView bounds are both logical points on
    # macOS, while Blender editor/region rectangles use drawable pixels.
    # Dividing the two logical widths always yielded 1 on a Retina display.
    ratio=state['pixel_scale']
    if ratio<=0 or state['width']<=0 or state['height']<=0:return
    props=next((a for a in window.screen.areas if a.type=='PROPERTIES'),None)
    chat=None
    if props and props.spaces.active.context=='FABRIC':
        # Respect the native Properties navigation rail. It owns its own space
        # inside the editor; the chat uses only the native content region.
        content=next((r for r in props.regions if r.type=='WINDOW'),None)
        if content:
            chat={'x':content.x/ratio,'y':state['height']-(content.y+content.height)/ratio,
                  'w':content.width/ratio,'h':content.height/ratio}
    view=max((a for a in window.screen.areas if a.type=='VIEW_3D'),key=lambda a:a.width*a.height,default=None)
    viewport={}
    activity=None
    counts=None
    if view:
        if sys.platform == 'win32':
            channels = next((r for r in view.regions if r.type == 'CHANNELS' and r.width > 1
                             and r.height > 1), None)
            if channels:
                activity = {'x': channels.x / ratio,
                            'y': state['height'] - (channels.y + channels.height) / ratio,
                            'w': channels.width / ratio, 'h': channels.height / ratio,
                            'right': state['width'] - (channels.x + channels.width) / ratio,
                            'bottom': channels.y / ratio}
        region=next((r for r in view.regions if r.type=='WINDOW'),None)
        if region:
            viewport={'x':region.x/ratio+8,'top':state['height']-(region.y+region.height)/ratio+12,
                      'bottom':region.y/ratio+8,'w':max(100,region.width/ratio-16)}
            with bpy.context.temp_override(area=view,region=region):
                scope,total=ui().viewport_face_count(bpy.context)
                triangles,quads=ui().FACE_STATS_CACHE.get('topology',(0,0))
                counts=f'{scope} · {triangles:,} triangles · {quads:,} quads'
    from . import cloud_sessions
    from . import autosave
    visual=cloud_sessions.visual_state(bpy.context.scene)
    if visual and view and not SIMPLE and not visual.get('question'):
        from bpy_extras.view3d_utils import location_3d_to_region_2d
        from mathutils import Vector
        region=next((r for r in view.regions if r.type=='WINDOW'),None)
        obj=bpy.context.scene.objects.get(visual.get('object') or '')
        point=visual.get('point') or (list(obj.matrix_world.translation) if obj else None)
        if point is not None and region:
            projected=location_3d_to_region_2d(region,view.spaces.active.region_3d,Vector(point))
            if projected is not None and 0<=projected.x<=region.width and 0<=projected.y<=region.height:
                visual={**visual,'screen':{'x':(region.x+projected.x)/ratio,'y':state['height']-(region.y+projected.y)/ratio}}
    conversations=[(text.get('fabric_id'),text.name) for text in bpy.data.texts if text.name.startswith('.fabric:')]
    value={'sceneId':bpy.context.scene.get('fabric_simple_id'),'chat':chat,'activity':activity,'viewport':viewport,'counts':counts,'agentCursor':visual,'autosave':autosave.status(),'theme':{'paper':ui().settings().paper_palette,'dark':ui().settings().dark},'conversationNonce':CONVERSATION_NONCE,'conversations':conversations,
           'window':{'width':state['width'],'height':state['height'],'pixel_scale':ratio}}
    serialized=json.dumps(value,ensure_ascii=False)
    if force or serialized!=LAST_LAYOUT:
        LAST_LAYOUT=serialized
        library().GHOST_FabricWebLayout(serialized.encode())


def deliver(identity,result=None,error=None):
    if getattr(error,'code',None)=='scene_unavailable':error={'code':error.code,'message':str(error)}
    library().GHOST_FabricWebDeliver(json.dumps({'id':identity,'result':result,'error':error if isinstance(error,dict) else str(error) if error else None},ensure_ascii=False).encode())


def scene_error(identity,error):
    """Expected recovery failures use the shared dismissible notice, not a report popup."""
    startup_log('Scene recovery '+str(identity)+': '+str(error))
    if STARTED:
        library().GHOST_FabricWebDeliver(json.dumps({'sceneError':{'sceneId':identity,'message':str(error),'code':'scene_unavailable'}}).encode())
    else:
        ui().STATUS=str(error);ui().redraw()


def meta(request):
    module=ui()
    command,args=request['command'],request.get('args') or {}
    if sys.platform == 'win32':
        if command == 'fabric_ui_regions':
            regions = [rect for rect in args['regions'][:512]
                       if len(rect) == 4 and all(isinstance(x, (int, float)) and math.isfinite(x)
                                                 and abs(x) <= 100000 for x in rect)]
            coordinates = (ctypes.c_double * (4 * len(regions)))(
                *(value for rect in regions for value in rect))
            library().GHOST_FabricWebRegions(coordinates, len(regions), bool(args.get('modal')))
            return True
        if command == 'fabric_titlebar_hits':
            return True
        if command == 'window_action':
            if args['action'] == 'close':
                from . import autosave
                autosave.begin_close()
            elif args['action'] == 'fullscreen':
                bpy.ops.wm.window_fullscreen_toggle()
            else:
                library().GHOST_FabricWindowAction(args['action'].encode())
            deliver(request['id'])
            return True
        if command == 'fabric_clipboard_read':
            deliver(request['id'], {'text': bpy.context.window_manager.clipboard})
            return True
    if command=='workspace_close_ready':
        from . import autosave
        autosave.close_ready(args.get('error'))
        deliver(request['id'],{})
        return True
    if command=='local_agent_browse':
        bpy.ops.fabric.local_agent_program('INVOKE_DEFAULT',request_id=request['id'])
        return True
    if command=='export_scene':
        from .file_export import begin
        begin(request)
        return True
    if command in {'fabric_resolve_image', 'fabric_recover_runtime_images', 'workspace_read_scene'} or command.startswith('local_attachment_'):
        from concurrent.futures import ThreadPoolExecutor
        from . import cloud_sessions, image_sources
        global IMAGE_EXECUTOR
        if IMAGE_EXECUTOR is None:IMAGE_EXECUTOR = ThreadPoolExecutor(max_workers=3, thread_name_prefix='fabric-images')
        root = module.STORE
        def work():
            try:
                if command.startswith('local_attachment_'):
                    from .ui_commands import dispatch
                    value=dispatch(request,root)
                elif command == 'workspace_read_scene':
                    from .ui_commands import UIStore, binary
                    from .native_snapshots import migrate_tree
                    store=UIStore(root);path=store.path(args.get('id'),args.get('kind'))
                    if not path.is_file():raise FileNotFoundError('missing')
                    tree=migrate_tree(store.read_json(path),root)
                    value=binary(json.dumps(tree,ensure_ascii=False).encode())
                else:
                    value = image_sources.resolve_remote(root, args['url'], args.get('retry', False)) if command == 'fabric_resolve_image' else image_sources.recover_runtime_images(root, args['sceneId'])
                cloud_sessions.on_main(lambda: deliver(request['id'], value))
            except Exception as error:
                message = str(error)
                cloud_sessions.on_main(lambda: deliver(request['id'], error=message))
        IMAGE_EXECUTOR.submit(work)
        return True
    if command=='fabric_renderer_state':
        from .view_host import write_json
        write_json(module.STORE/'renderer-state.json',args)
        deliver(request['id'],{})
        return True
    if command=='fabric_renderer_error':
        startup_log('Renderer error: '+json.dumps(args,ensure_ascii=False))
        deliver(request['id'],{})
        return True
    if command=='fabric_renderer_ready':
        global READY
        if not READY:
            READY=True
            module.settings().embedded_renderer=True
            for area in bpy.context.screen.areas:
                if area.type=='PROPERTIES':
                    for prop in area.spaces.active.bl_rna.properties:
                        if prop.identifier.startswith('show_properties_'):
                            setattr(area.spaces.active,prop.identifier,True)
                    if area.spaces.active.context=='FABRIC':area.spaces.active.show_region_header=False
            from . import view_host
            view_host.publish_conversation()
            startup_log('Shared renderer ready')
            module.redraw()
        update_layout(force=True)
        deliver(request['id'],{})
        return True
    if command=='stop_scene':
        from .view_host import stop_current
        stop_current()
        deliver(request['id'],{})
        return True
    if command=='fabric_recover_image':
        from .view_host import recover_image
        deliver(request['id'],recover_image(args))
        return True
    if command=='workspace_recover_conversation':
        from .view_host import recover_conversation
        deliver(request['id'],recover_conversation(args))
        return True
    if command=='workspace_conversation':
        from . import view_host
        if args.get('existingOnly') and not any(scene.get('fabric_simple_id')==args.get('sceneId') for scene in bpy.data.scenes):
            deliver(request['id'],{'missing':True});return True
        view_host.HANDOFF_SELECTION=args.get('selectionToken')
        try:view_host.activate_conversation(args)
        finally:view_host.HANDOFF_SELECTION=None
        deliver(request['id'],{})
        return True
    if command=='workspace_view':
        from . import view_host
        if args.get('mode')!='blender':raise ValueError('Fabric3D uses the native Blender workspace.')
        view_host.activate_conversation(args)
        module.ensure_native_workspace()
        module.save_preferences()
        show(False)
        deliver(request['id'],{})
        return True
    if command=='workspace_delete_conversations':
        from .view_host import delete_conversations
        delete_conversations(set(args.get('ids', [])))
        deliver(request['id'], {})
        return True
    if command=='workspace_conversation_changes':
        from .view_host import sync_conversations
        deliver(request['id'], sync_conversations())
        return True
    if command=='workspace_focus_objects':
        from .view_host import focus_objects
        deliver(request['id'],focus_objects(args))
        return True
    if command=='workspace_native_scene':
        from .view_host import native_scene_state
        deliver(request['id'], native_scene_state(args))
        return True
    if command=='workspace_rename_conversation':
        from .view_host import rename_conversation
        deliver(request['id'], rename_conversation(args))
        return True
    if command=='workspace_view_result':
        path=module.STORE/'view-result.json'
        deliver(request['id'],json.loads(path.read_text()) if path.is_file() else None)
        return True
    if command=='workspace_view_status':
        path=module.STORE/'simple-ipc/health.json'
        value=json.loads(path.read_text()) if path.is_file() else None
        if value and value.get('snapshot') and value['snapshot']!=args.get('snapshot'):
            snapshot=module.STORE/'view-live.json'
            if snapshot.is_file():value['asset']=json.loads(snapshot.read_text())
        deliver(request['id'],value)
        return True
    if command=='fabric_theme':
        deliver(request['id'],module.set_appearance(args.get('paper','Paper'),bool(args.get('dark'))))
        return True
    return False


def update_thread_states():
    global LAST_THREAD_STATES
    from . import cloud_sessions
    from . import examples
    states=examples.thread_states()
    states.update(cloud_sessions.thread_states())
    module=ui()
    for identity,parked in module.PAUSED_CONVERSATIONS.items():
        if parked.get('question'):states.setdefault(identity,{'state':2,'detail':'Needs input: Fabric'})
    if module.BUSY:
        text=module.active_text()
        if text and text.get('fabric_id') not in states:
            states[text['fabric_id']]={'state':2 if module.QUESTION else 1,'detail':'Fabric is waiting for your reply' if module.QUESTION else 'Fabric is working'}
    changed=states!=LAST_THREAD_STATES
    if changed:
        library().ED_fabric_thread_status_clear()
        for identity,value in states.items():
            library().ED_fabric_thread_status_set(identity.encode(),value['state'],value['detail'].encode())
        LAST_THREAD_STATES=states
    if changed or states:
        for window in bpy.context.window_manager.windows:
            for area in window.screen.areas:
                if area.type=='OUTLINER':library().ED_fabric_thread_status_redraw(area.as_pointer())


def pump():
    ensure_started()
    if not STARTED:return
    if sys.platform == 'win32' and library().GHOST_FabricWebFailed():
        startup_log('WebView2 initialization failed. Verify that the Evergreen Runtime is installed.')
        shutdown_renderer()
        return
    update_layout()
    module=ui()
    from . import cloud_connection, cloud_sessions,account_services,setup_checks
    try:cloud_connection.configure(module.settings().cloud_url)
    except ValueError:pass  # An incomplete Preferences edit must not disable the UI bridge.
    cloud_sessions.pump()
    account_services.foreground(bpy.context.scene)
    module.account_preferences.poll()
    update_thread_states()
    for _ in range(20):
        raw=library().GHOST_FabricNextWebRequest()
        if not raw:break
        request=json.loads(raw)
        identity=request.get('id','')
        if len(identity)!=32 or any(c not in '0123456789abcdef' for c in identity):continue
        try:
            if account_services.handle(request):continue
            if setup_checks.handle(request):continue
            if cloud_sessions.handle(request):continue
            from . import examples
            if examples.handle(request):continue
            # A render thread reads native IDs. Keep chat/account/Stop alive,
            # but do not switch or mutate its scene from a web callback.
            from . import native_render
            immediate = {'stop_scene', 'workspace_close_ready', 'clipboard_write_text',
                         'fabric_ui_regions', 'fabric_titlebar_hits', 'fabric_renderer_state'}
            if native_render.busy() and request['command'] not in immediate:
                def deferred(request=request):
                    try:
                        if not meta(request):
                            from . import ui_commands
                            deliver(request['id'],ui_commands.dispatch(request))
                    except Exception as error:deliver(request['id'],error=error)
                cloud_sessions.on_main(deferred,ready=cloud_sessions.native_ready)
                continue
            if meta(request):continue
            from . import ui_commands
            deliver(identity, ui_commands.dispatch(request))
        except Exception as error:
            deliver(identity, error=error)


def shutdown_renderer():
    global SERVER, STARTED, READY, NEXT_START, LAST_LAYOUT
    if sys.platform == 'win32' and LIBRARY is not None:
        LIBRARY.GHOST_FabricWebShutdown()
    if SERVER:
        SERVER.shutdown()
        SERVER.server_close()
    SERVER = None
    STARTED = READY = False
    LAST_LAYOUT = None
    NEXT_START = time.monotonic() + 5


def shutdown():
    from . import examples
    examples.shutdown()
    from . import setup_checks
    setup_checks.shutdown()
    from . import local_profiles
    local_profiles.shutdown()
    global IMAGE_EXECUTOR
    if IMAGE_EXECUTOR:
        IMAGE_EXECUTOR.shutdown(wait=False, cancel_futures=True)
        IMAGE_EXECUTOR = None
    from . import cloud_sessions
    cloud_sessions.shutdown()
    shutdown_renderer()
