# SPDX-License-Identifier: GPL-2.0-or-later
"""Download examples only after confirmation, then open a separate conversation."""
from concurrent.futures import ThreadPoolExecutor
import json,time,threading,uuid
from pathlib import Path
import bpy
from . import example_downloads, example_catalog
EXECUTOR=None
JOBS={}
AWAITING={}
CATALOG=None
CATALOG_REVISION=None
OFFERED={}


def catalog_service():
    global CATALOG,CATALOG_REVISION
    if CATALOG is None:
        import fabric_ui
        CATALOG=example_catalog.Catalog(fabric_ui.STORE/'example-catalog',
            Path(__file__).with_name('assets')/'examples.json')
        CATALOG_REVISION=CATALOG.current()['revision']
    return CATALOG


def catalog():
    return catalog_service().current()['examples']


def _catalog_ready():
    global CATALOG_REVISION
    if CATALOG is None:return None
    future=CATALOG.future
    if future and not future.done():return .2
    revision=CATALOG.current()['revision']
    if revision!=CATALOG_REVISION:
        seed()
        from . import view_host
        view_host.publish_conversation()
        CATALOG_REVISION=revision
    return None


def refresh_catalog():
    future=catalog_service().refresh()
    if future and not bpy.app.timers.is_registered(_catalog_ready):
        bpy.app.timers.register(_catalog_ready,first_interval=.2)
    return future


def cache():
    import fabric_ui
    return fabric_ui.STORE/'example-cache'


def listing():
    result=[]
    for item in catalog():
        OFFERED[(item['key'],item['sha256'])]=item
        result.append({k:item[k] for k in ['key','title','description','bytes','unpacked_bytes','sha256']}|
                      {'cached':example_downloads.cached(cache(),item)})
    while len(OFFERED)>256:OFFERED.pop(next(iter(OFFERED)))
    return result


def seed():
    """The tree contains six tiny conversation labels, never bundled geometry."""
    import fabric_ui as ui
    from .ui_commands import UIStore
    from . import autosave
    store=UIStore(ui.STORE);path=ui.STORE/'example-conversations.json'
    state=store.read_json(path,{'version':1,'installed':{}});deleted=set(store.read_json(store.root/'deleted.json',[]))
    for item in catalog():
        key=item['key'];previous=state['installed'].get(key)
        if previous in deleted:continue
        existing=next((s for s in bpy.data.scenes if s.get('fabric_example_key')==key and s.get('fabric_chat')),None)
        if existing:state['installed'][key]=existing['fabric_simple_id'];continue
        identity=previous or uuid.uuid4().hex;title=item['title'];scene=bpy.data.scenes.new(title)
        scene['fabric_simple_id']=identity;scene['fabric_example_key']=key;scene['fabric_example_pending']=True
        text=bpy.data.texts.new('.fabric:'+title);text.use_fake_user=True;text['fabric_id']=identity;text['fabric_scene']=scene;scene['fabric_chat']=text.name
        payload={'version':1,'id':identity,'title':title,'scene':scene.name,'messages':[],'references':[]}
        text.write(json.dumps(payload));store.write_json(ui.STORE/(identity+'.json'),payload)
        if not store.path(identity,'conversation').is_file():store.write_json(store.path(identity,'conversation'),{'messages':[],'library':[]})
        state['installed'][key]=identity;store.write_json(path,state);autosave.mark_scene(scene)
    store.write_json(path,state)


def prompt(key,scene_id):
    AWAITING[scene_id]=key
    if bpy.context.scene.get('fabric_simple_id')==scene_id:
        for area in bpy.context.screen.areas:
            if area.type=='PROPERTIES':area.spaces.active.context='FABRIC'
    from . import wk_bridge
    def show():
        if not wk_bridge.READY:return .1
        wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'exampleRequested':{'key':key,'sceneId':scene_id}}).encode())
        return None
    if wk_bridge.READY:show()
    else:bpy.app.timers.register(show,first_interval=.1)


def handle(request):
    global EXECUTOR
    command=request['command'];args=request.get('args') or {}
    if command not in {'examples_list','examples_load','examples_cancel'}:return False
    from . import wk_bridge,cloud_sessions
    if command=='examples_list':
        future=refresh_catalog();service=CATALOG;deadline=time.monotonic()+2
        def finish_listing():
            if CATALOG is not service or service.closed:return None
            if future and not future.done() and time.monotonic()<deadline:return .1
            wk_bridge.deliver(request['id'],listing())
            return None
        bpy.app.timers.register(finish_listing,first_interval=.01)
        return True
    if command=='examples_cancel':
        for job in JOBS.values():
            if not args.get('key') or job.get('key')==args['key']:job['cancel'].set()
        AWAITING.pop(args.get('sceneId'),None)
        wk_bridge.deliver(request['id'],True);return True
    if JOBS:raise RuntimeError('An example is already downloading.')
    # Keep the exact package/size the user approved if the catalog refreshes
    # while its confirmation card is open.
    item=(OFFERED.get((args.get('key'),args['sha256'])) if args.get('sha256') else
          next((item for item in catalog() if item['key']==args.get('key')),None))
    if not item:raise ValueError('Unknown example.')
    if not item['url'].startswith('https://cloud.fabric3d.ai/examples/v1/'):raise ValueError('Unsupported example download host.')
    channel=args.get('progress',{}).get('__fabric_channel__');cancel=threading.Event();last=[0]
    def progress(received,total):
        if time.monotonic()-last[0]>.2 or received==total:
            last[0]=time.monotonic();cloud_sessions.emit(channel,{'received':received,'total':total})
    if EXECUTOR is None:EXECUTOR=ThreadPoolExecutor(max_workers=1,thread_name_prefix='fabric-example')
    from .account_services import event
    def downloaded():event(args.get('sceneId'),'example_downloaded')
    future=EXECUTOR.submit(example_downloads.prepare,cache(),item,progress,cancel,downloaded)
    JOBS[request['id']]={'cancel':cancel,'sceneId':args.get('sceneId'),'key':item['key']}
    def finish():
        if not future.done():return .15
        if not cancel.is_set() and not cloud_sessions.native_ready():return .15
        JOBS.pop(request['id'],None)
        try:
            folder=future.result()
            if cancel.is_set():raise RuntimeError('Example download cancelled.')
            from .conversation_files import import_conversation
            detail=json.loads((folder/item['conversation']).read_text())
            placeholder=next((s for s in bpy.data.scenes if s.get('fabric_example_key')==item['key'] and s.get('fabric_example_pending')),None)
            old_id=placeholder.get('fabric_simple_id') if placeholder else None
            scene=import_conversation(folder/item['file'],item['scene'],title=item['title'],detail=detail,blob_root=folder/'blobs')
            scene['fabric_example_key']=item['key'];scene.pop('fabric_example_pending',None)
            if placeholder:
                from . import view_host
                view_host.delete_conversations({old_id});bpy.data.scenes.remove(placeholder)
                import fabric_ui as ui
                text=ui.active_text();text.name='.fabric:'+item['title'];scene['fabric_chat']=text.name;scene.name=item['title'];ui.persist()
                from .ui_commands import UIStore
                store=UIStore(ui.STORE);path=ui.STORE/'example-conversations.json';state=store.read_json(path,{'version':1,'installed':{}})
                state['installed'][item['key']]=scene['fabric_simple_id'];store.write_json(path,state)
                view_host.publish_conversation()
            AWAITING.pop(args.get('sceneId'),None)
            wk_bridge.deliver(request['id'],{'sceneId':scene['fabric_simple_id']})
        except Exception as error:wk_bridge.deliver(request['id'],error=error)
        return None
    bpy.app.timers.register(finish,first_interval=.15)
    return True


def thread_states():
    states={identity:{'state':2,'detail':'Needs input: confirm example download'} for identity in AWAITING}
    for job in JOBS.values():
        if job.get('sceneId') and not job['cancel'].is_set():states[job['sceneId']]={'state':1,'detail':'Downloading example'}
    return states


def shutdown():
    global EXECUTOR,CATALOG,CATALOG_REVISION
    for job in JOBS.values():job['cancel'].set()
    if EXECUTOR:EXECUTOR.shutdown(wait=False,cancel_futures=True);EXECUTOR=None
    if bpy.app.timers.is_registered(_catalog_ready):bpy.app.timers.unregister(_catalog_ready)
    if CATALOG:CATALOG.shutdown();CATALOG=None
    CATALOG_REVISION=None
    OFFERED.clear()
