# SPDX-License-Identifier: GPL-2.0-or-later
"""Dirty-scene recovery checkpoints; only serialization touches Blender's main thread."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import threading
import time
import uuid

QUIET_SECONDS=2.0
MAX_SECONDS=30.0
RETRY_SECONDS=5.0
DIRTY={}
FUTURE=None
CAPTURED={}
EXECUTOR=None
CANCEL=threading.Event()
STAGING=False
RESTORING=False
LAST_LIVE=None
RETRY_AT=0.0
STATE={'state':'idle','saved_at':None,'error':None}
NATIVE_AUTOSAVE=None
CLOSING=False
CLOSE_READY=False
CLOSE_STARTED=0.0


def root():
    import fabric_ui
    folder=fabric_ui.STORE/'autosave';folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    return folder


def identity(scene):
    return str(scene.get('fabric_simple_id') or 'scene:'+scene.name)


def read_manifest(folder=None):
    folder=Path(folder) if folder else root()
    for name in ['manifest.json','manifest.previous.json']:
        try:
            value=json.loads((folder/name).read_text())
            if value.get('version')==1:return value
        except (OSError,ValueError,AttributeError):pass
    return {'version':1,'scenes':{}}


def mark_scene(scene):
    if STAGING or RESTORING or scene is None or scene.get('fabric_scene_archive'):return
    now=time.monotonic()
    try:key=identity(scene)
    except ReferenceError:return
    old=DIRTY.get(key)
    DIRTY[key]={'since':old['since'] if old else now,'changed':now}


def status():
    value=dict(STATE)
    if FUTURE is not None:value['state']='saving'
    elif DIRTY and value['state']!='error':value['state']='pending'
    return value


def reset():
    global CANCEL,LAST_LIVE,RETRY_AT
    native_autosave(True)
    CANCEL.set();CANCEL=threading.Event()
    DIRTY.clear();LAST_LIVE=None;RETRY_AT=0
    STATE.update(state='idle',error=None)


def _finish_files(folder,staged,manifest,cancel):
    """No bpy: compress immutable staged files, then atomically publish the manifest."""
    from .ui_commands import atomic_write
    try:
        for item in staged:
            path=folder/item['file'];temporary=path.with_suffix('.partial')
            try:
                with Path(item['stage']).open('rb') as source,temporary.open('wb') as output:
                    os.chmod(temporary,0o600)
                    with gzip.GzipFile(fileobj=output,mode='wb',compresslevel=1,mtime=0) as compressed:
                        shutil.copyfileobj(source,compressed,1024*1024)
                    output.flush();os.fsync(output.fileno())
                os.replace(temporary,path)
            finally:temporary.unlink(missing_ok=True)
        if cancel.is_set():return None
        for name in manifest.get('archives',{}).values():
            path=folder/name
            if path.parent!=folder or not path.is_file():
                raise RuntimeError('A conversation checkpoint is missing. Reopen that conversation to recover it before saving.')
        old=folder/'manifest.json'
        previous=read_manifest(folder)
        if old.is_file():atomic_write(folder/'manifest.previous.json',old.read_bytes())
        atomic_write(old,json.dumps(manifest,ensure_ascii=False).encode())
        keep=set()
        for saved in (manifest,previous):
            keep.update(name for record in saved.get('scenes',{}).values() for name in [record['file'],*record.get('history',[])])
            keep.update(saved.get('archives',{}).values())
            projects={name for name in [saved.get('project'),*saved.get('project_history',[])] if name}
            keep.update(projects)
            for project in projects:keep.update(saved.get('project_archives',{}).get(project,[]))
        for path in folder.glob('scene-*.blend'):
            if path.name not in keep:path.unlink(missing_ok=True)
        return manifest
    finally:
        for item in staged:Path(item['stage']).unlink(missing_ok=True)


def _safe_to_stage():
    import bpy
    if any(window.screen.is_animation_playing for window in bpy.context.window_manager.windows):return False
    if bpy.app.is_job_running('RENDER') or bpy.app.is_job_running('OBJECT_BAKE'):return False
    for window in bpy.context.window_manager.windows:
        # UI handlers can remain installed while idle. Only running operators
        # (transforms, strokes, file selection, etc.) make staging unsafe.
        if tuple(window.modal_operators):return False
    return True


def _pack_scene_images(scene):
    """Keep painted/generated pixels in recovery files without writing external image files."""
    import bpy
    trees=[getattr(scene.world,'node_tree',None)] if scene.world else []
    trees.append(getattr(scene,'compositing_node_group',None) or getattr(scene,'node_tree',None))
    images=set()
    for obj in scene.objects:
        if isinstance(obj.data,bpy.types.Image):images.add(obj.data)
        for background in getattr(obj.data,'background_images',()):
            if background.image:images.add(background.image)
        for modifier in obj.modifiers:
            if modifier.type=='NODES':images.update(v for v in modifier.values() if isinstance(v,bpy.types.Image))
        trees.extend(getattr(slot.material,'node_tree',None) for slot in obj.material_slots)
        trees.extend(getattr(modifier,'node_group',None) for modifier in obj.modifiers)
    seen=set()
    while trees:
        tree=trees.pop()
        if not tree or tree.as_pointer() in seen:continue
        seen.add(tree.as_pointer())
        for node in tree.nodes:
            image=getattr(node,'image',None)
            if image:images.add(image)
            for socket in node.inputs:
                value=getattr(socket,'default_value',None)
                if isinstance(value,bpy.types.Image):images.add(value)
            if getattr(node,'node_tree',None):trees.append(node.node_tree)
    for image in images:
        if image.source in {'FILE','GENERATED','TILED'} and (image.is_dirty or image.source=='GENERATED' and not image.packed_file):image.pack()


def tick(force=False):
    global FUTURE,CAPTURED,EXECUTOR,STAGING,LAST_LIVE,RETRY_AT
    import bpy
    now=time.monotonic()
    if FUTURE is not None and FUTURE.done():
        try:
            result=FUTURE.result()
            if result:
                STATE.update(state='saved',saved_at=result['saved_at'],error=None)
                native_autosave(False)
        except Exception as error:
            for key,value in CAPTURED.items():
                if key not in DIRTY:DIRTY[key]=value
            STATE.update(state='error',error=str(error));RETRY_AT=now+RETRY_SECONDS
            native_autosave(True)
        FUTURE=None;CAPTURED={}
    scenes=list(bpy.data.scenes)
    live={identity(scene):scene for scene in scenes}
    duplicate_ids=len(live)!=len(scenes)
    if LAST_LIVE is None:
        LAST_LIVE=set(live);mark_scene(bpy.context.scene)
    elif set(live)!=LAST_LIVE:
        for key in set(live)-LAST_LIVE:mark_scene(live[key])
        mark_scene(bpy.context.scene);LAST_LIVE=set(live)
    for key in set(DIRTY)-set(live):DIRTY.pop(key,None)
    if FUTURE is not None or not DIRTY or now<RETRY_AT or not _safe_to_stage():return
    if not force and not (now-min(value['since'] for value in DIRTY.values())>=MAX_SECONDS or
                          now-max(value['changed'] for value in DIRTY.values())>=QUIET_SECONDS):return
    from . import workspace_state
    workspace_state.capture_visible()
    folder=root();captured=dict(DIRTY);staged=[];manifest=read_manifest(folder)
    manifest['scenes']={key:value for key,value in manifest.get('scenes',{}).items() if key in live}
    # A workspace can contain unloaded scene stubs. Its referenced files remain
    # dependencies even after that scene is reopened and its own history rotates.
    manifest['archives']={scene.name:scene.get('fabric_scene_archive') for scene in scenes if scene.get('fabric_scene_archive')}
    manifest.update(version=1,live=list(live),active=identity(bpy.context.scene),base=bpy.data.filepath,saved_at=time.time())
    try:
        STAGING=True
        from . import scene_cache
        joint=duplicate_ids or any(scene_cache.owned_blocks(live[key]) is None for key in captured)
        if joint:
            # Shared IDs must be serialized once as a workspace, preserving links.
            name='scene-project-'+uuid.uuid4().hex+'.blend';stage=folder/('.stage-'+uuid.uuid4().hex+'.blend')
            staged.append({'file':name,'stage':str(stage)})
            for scene in live.values():
                if scene.get(scene_cache.ARCHIVE):continue
                for obj in scene.objects:
                    if obj.mode=='EDIT':obj.update_from_editmode()
                _pack_scene_images(scene)
            blocks=set(bpy.data.scenes)|{text for text in bpy.data.texts if text.name.startswith('.fabric:')}
            bpy.data.libraries.write(str(stage),blocks,fake_user=True,compress=False,path_remap='ABSOLUTE')
            manifest['project_history']=([manifest['project'],*manifest.get('project_history',[])][:2] if manifest.get('project') else [])
            manifest['project']=name
            dependencies=manifest.setdefault('project_archives',{})
            dependencies[name]=list(manifest['archives'].values())
            retained={name,*manifest['project_history']}
            manifest['project_archives']={key:value for key,value in dependencies.items() if key in retained}
            archived_ids={identity(scene) for scene in scenes if scene.get(scene_cache.ARCHIVE)}
            manifest['scenes']={key:value for key,value in manifest['scenes'].items() if key in archived_ids}
        for key in ([] if joint else captured):
            scene=live[key];name='scene-'+hashlib.sha256(key.encode()).hexdigest()[:24]+'-'+uuid.uuid4().hex+'.blend'
            stage=folder/('.stage-'+uuid.uuid4().hex+'.blend')
            staged.append({'file':name,'stage':str(stage)})
            for obj in scene.objects:
                if obj.mode=='EDIT':obj.update_from_editmode()
            blocks={scene}
            for text in bpy.data.texts:
                if text.name==scene.get('fabric_chat') or text.get('fabric_scene')==scene:blocks.add(text)
            _pack_scene_images(scene)
            names=[(obj,obj.get('fabric_autosave_name')) for obj in scene.objects]
            try:
                for obj,_ in names:obj['fabric_autosave_name']=obj.name
                bpy.data.libraries.write(str(stage),blocks,fake_user=True,compress=False,path_remap='ABSOLUTE')
            finally:
                for obj,previous in names:
                    if previous is None:obj.pop('fabric_autosave_name',None)
                    else:obj['fabric_autosave_name']=previous
            previous=manifest['scenes'].get(key,{})
            history=[previous['file'],*previous.get('history',[])] if previous.get('file') else []
            manifest['scenes'][key]={'file':name,'history':history[:2],'name':scene.name,'chat':scene.get('fabric_chat'),'objects':[obj.name for obj in scene.objects]}
        CAPTURED=captured
        for key in captured:DIRTY.pop(key,None)
        if EXECUTOR is None:EXECUTOR=ThreadPoolExecutor(max_workers=1,thread_name_prefix='fabric-autosave')
        FUTURE=EXECUTOR.submit(_finish_files,folder,staged,manifest,CANCEL)
        STATE.update(state='saving',error=None)
    except Exception as error:
        for item in staged:Path(item['stage']).unlink(missing_ok=True)
        STATE.update(state='error',error=str(error));RETRY_AT=now+RETRY_SECONDS
        native_autosave(True)
    finally:STAGING=False


def startup_base():
    manifest=read_manifest()
    for name in [manifest.get('project'),*manifest.get('project_history',[])]:
        if name and (root()/name).is_file():return root()/name
    # Complete checkpoints do not need a second copy of a potentially large
    # original document in memory before recovery appends the saved scenes.
    if manifest.get('live') and set(manifest['live']).issubset(manifest.get('scenes',{})):return None
    path=Path(manifest.get('base') or '')
    if path.is_file():return path
    import fabric_ui
    fallback=fabric_ui.STORE/'workspace.blend'
    return fallback if fallback.is_file() else None


def recover():
    """Restore checkpoints over their original startup document; leave explicit file opens alone."""
    global RESTORING,LAST_LIVE
    import bpy
    folder=root();manifest=read_manifest(folder);records=manifest.get('scenes',{})
    if not records and not manifest.get('project'):return False
    restored=[];scene_names={};RESTORING=True
    def remove_scene(scene):
        from . import scene_cache
        owned=scene_cache.owned_blocks(scene)
        if owned is not None:
            bpy.data.batch_remove(ids=owned|{scene})
            return
        objects=list(scene.objects);collections=list(scene.collection.children_recursive)
        meshes={obj.data for obj in objects if obj.type=='MESH'}
        materials={slot.material for obj in objects for slot in obj.material_slots if slot.material}
        bpy.data.scenes.remove(scene)
        for collection in collections:
            if collection.users==0:bpy.data.collections.remove(collection)
        for obj in objects:
            if obj.users==0:bpy.data.objects.remove(obj)
        for mesh in meshes:
            if mesh.users==0:bpy.data.meshes.remove(mesh)
        for material in materials:
            if material.users==0:bpy.data.materials.remove(material)
    try:
        for key,record in records.items():
            if not bpy.app.background and key!=manifest.get('active'):
                from . import scene_cache
                stub=scene_cache.recovery_stub(key,record)
                if stub:
                    restored.append(stub);scene_names[stub]=record['name'];continue
            loaded=None
            for name in [record['file'],*record.get('history',[])]:
                path=folder/name
                if path.parent!=folder or not path.is_file():continue
                try:
                    with bpy.data.libraries.load(str(path),link=False) as (source,target):
                        target.scenes=[record['name'] if record['name'] in source.scenes else source.scenes[0]]
                        target.texts=[text for text in source.texts if text.startswith('.fabric:')]
                    loaded=target.scenes[0];texts=target.texts;break
                except (OSError,RuntimeError,IndexError):continue
            if loaded is None:continue
            old=next((scene for scene in bpy.data.scenes if scene!=loaded and identity(scene)==key),None)
            if old:
                for window in bpy.context.window_manager.windows:
                    if window.scene==old:window.scene=loaded
                remove_scene(old)
            loaded.name=record['name']
            scene_names[loaded]=record['name']
            # Choose survivors before removing anything: checkpoint files from
            # older builds can contain two Text IDs for one conversation.
            # Removing an incoming ID while iterating target.texts invalidates
            # the next StructRNA and aborts startup behind the splash screen.
            survivors={}
            def score(text):
                try:payload=json.loads(text.as_string())
                except ValueError:payload={}
                return (text.get('fabric_scene')==loaded,len(payload.get('messages',[])),text.name==record.get('chat'))
            for text in texts:
                identity_text=text.get('fabric_id')
                if not identity_text:continue
                previous=survivors.get(identity_text)
                if previous is None or score(text)>score(previous):survivors[identity_text]=text
            for identity_text,text in survivors.items():
                for other in list(bpy.data.texts):
                    if other==text or other.get('fabric_id')!=identity_text:continue
                    raw=other.as_string().encode()
                    if raw!=text.as_string().encode():
                        # Retain conflicting histories, without creating more
                        # scene files or altering the original checkpoints.
                        import fabric_ui
                        from .ui_commands import atomic_write
                        digest=hashlib.sha256(raw).hexdigest()
                        saved=fabric_ui.STORE/'recovery-records'/(digest+'.json')
                        if not saved.exists():atomic_write(saved,raw)
                    bpy.data.texts.remove(other)
                text.name=record.get('chat') or text.name;text['fabric_scene']=loaded
                loaded['fabric_chat']=text.name
            restored.append(loaded)
        active=next((scene for scene in bpy.data.scenes if identity(scene)==manifest.get('active')),None)
        if active:bpy.context.window.scene=active
        if restored or manifest.get('project'):
            live=set(manifest.get('live',[]))
            for scene in list(bpy.data.scenes):
                if live and scene not in restored and identity(scene) not in live and scene!=bpy.context.scene:
                    remove_scene(scene)
            # A startup editor can create its temporary chat before recovery.
            # Drop that orphan only when the committed live-scene list excludes it.
            for text in list(bpy.data.texts):
                if text.name.startswith('.fabric:') and text.get('fabric_id') not in live and text.get('fabric_scene') is None:
                    bpy.data.texts.remove(text)
            for scene in restored:
                scene.name=scene_names[scene]
                for obj in scene.objects:
                    if obj.get('fabric_autosave_name'):
                        obj.name=obj.pop('fabric_autosave_name')
            STATE.update(state='saved',saved_at=manifest.get('saved_at'),error=None)
            LAST_LIVE={identity(scene) for scene in bpy.data.scenes}
        return bool(restored or manifest.get('project'))
    finally:RESTORING=False


def shutdown():
    global EXECUTOR
    native_autosave(True)
    if EXECUTOR:EXECUTOR.shutdown(wait=True);EXECUTOR=None


def native_autosave(fallback):
    """Keep Blender's recovery timer as a fallback until Fabric has a valid checkpoint."""
    global NATIVE_AUTOSAVE
    import bpy
    if bpy.app.background:return
    prefs=bpy.context.preferences.filepaths
    if NATIVE_AUTOSAVE is None:NATIVE_AUTOSAVE=prefs.use_auto_save_temporary_files
    desired=NATIVE_AUTOSAVE if fallback else False
    if prefs.use_auto_save_temporary_files!=desired:prefs.use_auto_save_temporary_files=desired


def begin_close():
    global CLOSING,CLOSE_READY,CLOSE_STARTED,RETRY_AT
    if CLOSING:return
    import bpy,fabric_ui
    from . import cloud_sessions,wk_bridge
    CLOSING=True;CLOSE_READY=not wk_bridge.READY;CLOSE_STARTED=time.monotonic()
    STATE.update(state='saved' if STATE.get('saved_at') else 'pending',error=None);RETRY_AT=0
    try:
        wk_bridge.close_visibility(True)
        from . import workspace_state
        workspace_state.capture_visible()
        from . import native_render
        native_render.cancel_all()
        for job in cloud_sessions.JOBS.values():job.stopped.set()
        if fabric_ui.BUSY:bpy.ops.fabric.stop()
        for window in bpy.context.window_manager.windows:
            if window.screen.is_animation_playing:
                with bpy.context.temp_override(window=window):bpy.ops.screen.animation_cancel(restore_frame=False)
        fabric_ui.persist()
        if wk_bridge.READY:
            wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'closeRequested':True}).encode())
        else:close_ready()
    except Exception as error:close_failed(error)


def close_failed(error):
    global CLOSING
    CLOSING=False
    STATE.update(state='error',error=str(error))
    from . import wk_bridge
    wk_bridge.close_visibility(False)
    if wk_bridge.READY:
        wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'closeFailed':str(error)}).encode())


def close_ready(error=None):
    global CLOSE_READY
    if not CLOSING:return
    if error:
        close_failed(error);return
    import bpy
    # Dependency updates already track edits. Closing must not rewrite every
    # unchanged conversation, including large scenes in the same workspace.
    if read_manifest().get('active')!=identity(bpy.context.scene):mark_scene(bpy.context.scene)
    CLOSE_READY=True


def close_tick():
    global CLOSING
    if not CLOSING:return False
    if STATE['state']=='error':
        close_failed(STATE['error']);return True
    if not CLOSE_READY:
        if time.monotonic()-CLOSE_STARTED>30:
            close_failed('The interface did not finish saving. Close again to retry.')
        return True
    try:tick(force=True)
    except Exception as error:
        close_failed(error);return True
    if STATE['state']=='error':
        close_failed(STATE['error']);return True
    if FUTURE is None and not DIRTY and STATE['state']=='saved':
        CLOSING=False
        import bpy,ctypes
        from . import wk_bridge
        ready=wk_bridge.library().WM_fabric_checkpoint_ready
        ready.argtypes=[ctypes.c_bool];ready.restype=None;ready(True)
        bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender('EXEC_DEFAULT') and None,first_interval=.1)
    return True
