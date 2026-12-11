# SPDX-License-Identifier: GPL-2.0-or-later
"""Portable .blend scenes with their own conversation and referenced files."""
import base64
import hashlib
import json
from pathlib import Path
import re
import time
import uuid
import bpy
from bpy.props import EnumProperty, StringProperty
from bpy.types import Operator, Menu
from bpy_extras.io_utils import ImportHelper

PACKAGE = 'fabric_conversation_package'
FIELDS = {'messages','library','lastActivity','usage'}
_SCENE_ITEMS = {}


def blob_hashes(value):
    found=set()
    def visit(item):
        if isinstance(item,dict):
            if item.get('$f') in {'Blob','File','Stored'}:
                hashes=item.get('h',[]);hashes=[hashes] if isinstance(hashes,str) else hashes
                found.update(h for h in hashes if isinstance(h,str) and re.fullmatch(r'[0-9a-f]{64}',h))
            for child in item.values():visit(child)
        elif isinstance(item,list):
            for child in item:visit(child)
    visit(value)
    return found


def embed(scene, detail, title, blob_root):
    """Run in an isolated export worker; never modify the live user's scene."""
    detail={key:value for key,value in detail.items() if key in FIELDS}
    package=bpy.data.texts.new('.fabric-package:'+uuid.uuid4().hex)
    package.write(json.dumps({'version':1,'title':title,'detail':detail},ensure_ascii=False))
    package['blobs']={}
    for digest in sorted(blob_hashes(detail)):
        path=Path(blob_root)/digest
        if not path.is_file():raise FileNotFoundError('A conversation attachment is missing: '+digest)
        raw=path.read_bytes()
        if hashlib.sha256(raw).hexdigest()!=digest:raise ValueError('Conversation attachment checksum mismatch.')
        block=bpy.data.texts.new('.fabric-blob:'+digest)
        block.write(base64.b64encode(raw).decode())
        package['blobs'][digest[:63]]=block
    scene[PACKAGE]=package
    return package


def detach_package(scene):
    package=scene.get(PACKAGE)
    if not isinstance(package,bpy.types.Text):return
    blobs=list(package.get('blobs',{}).values());scene.pop(PACKAGE,None)
    if package.users<=int(package.use_fake_user):bpy.data.texts.remove(package)
    for block in blobs:
        if isinstance(block,bpy.types.Text) and block.users<=int(block.use_fake_user):bpy.data.texts.remove(block)


def package_data(scene):
    package=scene.get(PACKAGE)
    if not isinstance(package,bpy.types.Text):return None
    value=json.loads(package.as_string())
    if value.get('version')!=1 or not isinstance(value.get('detail'),dict):raise ValueError('Unsupported conversation package.')
    return value


def install_detail(scene, identity, root):
    from .ui_commands import atomic_write
    value=package_data(scene)
    if value is None:return None
    detail={k:v for k,v in value['detail'].items() if k in FIELDS}
    package=scene[PACKAGE];blocks=package.get('blobs',{})
    for digest in sorted(blob_hashes(detail)):
        path=Path(root)/'ui-workspace/blobs'/digest
        if path.is_file():continue
        block=blocks.get(digest[:63])
        if not isinstance(block,bpy.types.Text):raise ValueError('A packaged conversation attachment is missing.')
        raw=base64.b64decode(block.as_string(),validate=True)
        if hashlib.sha256(raw).hexdigest()!=digest:raise ValueError('Packaged conversation attachment checksum mismatch.')
        atomic_write(path,raw)
    atomic_write(Path(root)/'ui-workspace/scenes'/identity/'conversation.json',json.dumps(detail,ensure_ascii=False).encode())
    return detail


def native_messages(detail):
    result=[]
    for item in detail.get('messages',[]):
        if isinstance(item,list) and len(item)>=2:
            result.append({'id':uuid.uuid4().hex,'role':str(item[0]),'text':str(item[1]),
                'time':item[2]/1000 if len(item)>2 and isinstance(item[2],(int,float)) else time.time()})
    return result


def scene_names(path):
    with bpy.data.libraries.load(str(path),link=False) as (source,_):return list(source.scenes)


def append_scene(path, name):
    path=Path(path)
    if path.suffix.lower()!='.blend' or not path.is_file():raise ValueError('Choose an existing .blend file.')
    if name not in scene_names(path):raise ValueError('The selected scene is not in this .blend file.')
    # Keep embedded scripts and Python drivers disabled when the scene is
    # subsequently activated, even if the prior document enabled auto-run.
    bpy.context.preferences.filepaths.use_scripts_auto_execute=False
    before=set(bpy.data.user_map())
    try:
        with bpy.data.libraries.load(str(path),link=False) as (_,target):target.scenes=[name]
        scene=target.scenes[0]
        if scene is None:raise ValueError('The .blend scene could not be loaded.')
        scene.pop('fabric_scene_archive',None)
        return scene
    except Exception:
        added={block for block in set(bpy.data.user_map())-before if not block.is_embedded_data}
        if added:bpy.data.batch_remove(ids=added)
        raise


def import_conversation(path, name, title=None, detail=None, blob_root=None):
    import fabric_ui as ui
    from . import view_host, autosave, cloud_sessions
    if ui.BUSY or cloud_sessions.JOBS:raise RuntimeError('Finish or stop the active agent request before importing a conversation.')
    ui.persist()
    before=set(bpy.data.user_map())
    identity=uuid.uuid4().hex
    try:
        scene=append_scene(path,name)
        data=package_data(scene)
        title=title or (data or {}).get('title') or Path(path).stem
        # Validate/install attachments before changing the active conversation.
        if detail is None:detail=install_detail(scene,identity,ui.STORE)
        else:
            from .ui_commands import atomic_write
            detail={k:v for k,v in detail.items() if k in FIELDS}
            for digest in blob_hashes(detail):
                raw=(Path(blob_root)/digest).read_bytes()
                if hashlib.sha256(raw).hexdigest()!=digest:raise ValueError('Example attachment checksum mismatch.')
                destination=ui.STORE/'ui-workspace/blobs'/digest
                if not destination.is_file():atomic_write(destination,raw)
            atomic_write(ui.STORE/'ui-workspace/scenes'/identity/'conversation.json',json.dumps(detail,ensure_ascii=False).encode())
    except Exception:
        added={block for block in set(bpy.data.user_map())-before if not block.is_embedded_data}
        if added:bpy.data.batch_remove(ids=added)
        raise
    # A loaded .blend never takes over an existing conversation identity.
    scene.pop('fabric_chat',None);scene.pop('fabric_simple_id',None)
    text=ui.new_conversation(scene,identity=identity,title=title)
    if detail:ui.MESSAGES[:]=native_messages(detail)
    ui.persist();autosave.mark_scene(scene)
    view_host.publish_conversation()
    return scene


def register_file(path):
    """Read scene names only; opening/importing never loads their geometry."""
    import fabric_ui as ui
    from . import autosave,view_host
    from .ui_commands import atomic_write
    path=Path(path).resolve()
    if path.suffix.lower()!='.blend' or not path.is_file():raise ValueError('Choose an existing .blend file.')
    names=scene_names(path)
    with bpy.data.libraries.load(str(path),link=False) as (source,target):
        target.texts=['.fabric-workspace-index'] if '.fabric-workspace-index' in source.texts else []
    if target.texts:
        index=target.texts[0]
        try:
            value=json.loads(index.as_string())
            if value.get('version')==1:names=[item['scene'] for item in value['conversations'] if item['scene'] in names]
        finally:bpy.data.texts.remove(index)
    if not names:raise ValueError('This .blend contains no scenes.')
    result=[]
    for name in names:
        identity=uuid.uuid4().hex;title=path.stem if len(names)==1 else path.stem+' · '+name
        scene=bpy.data.scenes.new(title);scene['fabric_simple_id']=identity
        scene['fabric_source_file']=str(path);scene['fabric_source_scene']=name
        scene['fabric_file_pending']=True;scene['fabric_file_unopened']=True
        text=bpy.data.texts.new('.fabric:'+title[:54]);text.use_fake_user=True
        text['fabric_id']=identity;text['fabric_scene']=scene;scene['fabric_chat']=text.name
        payload={'version':1,'id':identity,'title':title,'scene':scene.name,'messages':[],'references':[]}
        text.write(json.dumps(payload,ensure_ascii=False))
        atomic_write(ui.STORE/(identity+'.json'),json.dumps(payload,ensure_ascii=False).encode())
        autosave.mark_scene(scene);result.append(scene)
    view_host.publish_conversation();ui.redraw()
    return result


def ensure_registered(stub):
    """Resolve a conversation only when selected; keep its identity and history."""
    import fabric_ui as ui
    from . import scene_cache,autosave,wk_bridge
    from .ui_commands import atomic_write
    path=stub.get('fabric_source_file');name=stub.get('fabric_source_scene')
    if not path or not Path(path).is_file():raise scene_cache.SceneUnavailable('The source .blend is unavailable. Your conversation has been kept.')
    identity=stub['fabric_simple_id'];text=bpy.data.texts.get(stub.get('fabric_chat',''))
    before=set(bpy.data.user_map());was_active=bpy.context.scene==stub;bound=False
    try:
        loaded=append_scene(path,name)
        detail=install_detail(loaded,identity,ui.STORE) if stub.get('fabric_file_unopened') else None
        if detail and text:
            payload=json.loads(text.as_string());payload['messages']=native_messages(detail)
            text.clear();text.write(json.dumps(payload,ensure_ascii=False));atomic_write(ui.STORE/(identity+'.json'),text.as_string().encode())
        # The image/history data now lives in the conversation store, so it need
        # not keep a second in-memory copy of its embedded package.
        detach_package(loaded)
        for key in ['fabric_source_file','fabric_source_scene']:loaded[key]=stub[key]
        loaded['fabric_file_unopened']=False;loaded.pop('fabric_file_pending',None)
        loaded=scene_cache._bind(stub,loaded);bound=True
        if was_active and text:ui.MESSAGES[:]=json.loads(text.as_string()).get('messages',[])
        autosave.mark_scene(loaded)
        if detail and wk_bridge.STARTED:wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'conversationReloaded':identity}).encode())
        return loaded
    except Exception:
        if not bound:
            added={block for block in set(bpy.data.user_map())-before if not block.is_embedded_data}
            if added:bpy.data.batch_remove(ids=added)
        raise


class FABRIC_OT_import_blend(Operator,ImportHelper):
    bl_idname='fabric.import_blend_conversation'
    bl_label='Open .blend as conversations'
    filename_ext='.blend'
    filter_glob:StringProperty(default='*.blend',options={'HIDDEN'})
    def execute(self,context):
        try:
            entries=register_file(self.filepath)
            self.report({'INFO'},str(len(entries))+' conversation'+('s' if len(entries)!=1 else '')+' added; select one to load its scene.')
            return {'FINISHED'}
        except (OSError,RuntimeError,ValueError) as error:self.report({'ERROR'},str(error));return {'CANCELLED'}


class FABRIC_MT_recent_blends(Menu):
    bl_idname='FABRIC_MT_recent_blends'
    bl_label='Open Recent'
    def draw(self,context):
        path=Path(bpy.utils.user_resource('CONFIG'))/'recent-files.txt'
        names=path.read_text().splitlines()[:10] if path.is_file() else []
        for name in names:
            if name.lower().endswith('.blend') and Path(name).is_file():self.layout.operator('fabric.import_blend_conversation',text=Path(name).name).filepath=name
        if not names:self.layout.label(text='No recent workspaces')


class FABRIC_OT_export_blend(Operator):
    bl_idname='fabric.export_blend_conversation'
    bl_label='Export Blender scene with conversation'
    def execute(self,context):
        from . import file_export
        import fabric_ui as ui
        scene=context.scene
        if not ui.active_text():ui.new_conversation(scene)
        ui.persist()
        try:
            file_export.begin({'id':'menu-blend-'+uuid.uuid4().hex,'args':{'format':'blend',
                'sceneId':scene.get('fabric_simple_id'),'title':scene.name,'fromNativeView':True}})
        except (OSError,RuntimeError,ValueError) as error:
            self.report({'ERROR'},str(error));return {'CANCELLED'}
        return {'FINISHED'}


def draw_import(self,context):self.layout.operator('fabric.import_blend_conversation',text='Blender scene as conversation (.blend)')
def draw_export(self,context):self.layout.operator('fabric.export_blend_conversation',text='Blender scene with conversation (.blend)')

CLASSES=(FABRIC_OT_import_blend,FABRIC_OT_export_blend,FABRIC_MT_recent_blends)
