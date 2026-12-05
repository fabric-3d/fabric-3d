# SPDX-License-Identifier: GPL-2.0-or-later
"""Host the unchanged Fabric Simple renderer beside the open native Blender view.

Only view transitions transfer display snapshots. Native tools always edit the
currently open Blender scene; switching views never starts a second Blender.
"""
import base64
import hashlib
import json
import os
import shutil
from pathlib import Path
import time
import uuid
import bpy

WORKER = None
TRANSFER = None
PENDING = None
LAST_SNAPSHOT = 0
SNAPSHOT_NONCE = None
SNAPSHOT_SCENE = None
RUN_PARTS = None


def ui():
    import fabric_ui
    return fabric_ui


def native_app():
    return next((p for p in Path(bpy.app.binary_path).parents if p.suffix == '.app'), None)


def available():
    from . import wk_bridge
    return wk_bridge.available()


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.partial')
    temporary.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False))
    os.chmod(temporary, 0o600)
    temporary.replace(path)


def scene_api():
    # Scene display and standard user edits; no private worker source is loaded.
    from . import public_scene
    folder = ui().STORE / 'simple-transfer'
    folder.mkdir(parents=True, exist_ok=True)
    return {'folder': folder, 'viewport_meshes': public_scene.viewport_meshes,
            'scene_bones': public_scene.scene_bones,
            'animation': {'clip_groups': lambda **kwargs: []},
            'apply_edits': public_scene.apply_edits,
            'polygon_topology_file': public_scene.polygon_topology_file}



def snapshot(preview=False, bake=None, native_only=False):
    module = ui()
    if bpy.context.scene.get('fabric_simple_id'):
        saved_generations({})
    objects = [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.hide_get() and len(o.data.polygons)]
    functions = scene_api()
    folder = functions['folder']
    if preview:
        # Progress carries display geometry. The durable native workspace is
        # autosaved separately; full GLB/.blend exports belong to completion.
        with bpy.context.temp_override(**module.view_context()):
            return {'meshes': functions['viewport_meshes'](objects, 14000),
                    'bones': functions['scene_bones']()}
    glb, blend = folder / 'view.glb', folder / 'view.blend'
    context = module.view_context()
    with bpy.context.temp_override(**context):
        from .scene_transfer import export_gltf
        if not native_only:export_gltf(glb)
        names = [(obj, obj.get('fabric_history_name')) for obj in bpy.context.scene.objects]
        try:
            for obj, _ in names:
                obj['fabric_history_name'] = obj.name
            bpy.data.libraries.write(str(blend), {bpy.context.scene}, fake_user=True, compress=True, path_remap='ABSOLUTE')
        finally:
            for obj, previous in names:
                if previous is None:
                    del obj['fabric_history_name']
                else:
                    obj['fabric_history_name'] = previous
        if native_only:
            from .public_scene import native_mesh_summaries
            from .native_snapshots import put_file
            return {'glb':None,'native':put_file(blend,module.STORE),'deferredDisplay':True,
                    'meshes':native_mesh_summaries(objects),'bones':functions['scene_bones'](),'animation':[],
                    'materialBake':{'state':'idle'},'title':module.active_text().name[8:] if module.active_text() else bpy.context.scene.name}
        meshes = functions['viewport_meshes'](objects, 14000)
        bones = functions['scene_bones']()
        # The exported playback is evaluated, including constraints and retargeted rigs.
        import struct
        raw = glb.read_bytes()
        document = json.loads(raw[20:20 + struct.unpack_from('<I', raw, 12)[0]])
        fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
        animation = [{'name': clip.get('name') or 'Scene animation', 'fps': fps, 'imported': True}
                     for clip in document.get('animations', [])]
    from . import material_bake
    bake_status = {'state': 'idle'}
    bake_key = None
    if bake is True or (bake is None and module.settings().view_mode == 'SIMPLE'):
        revision = scene_signature(bpy.context.scene)
        bake_key, bake_status = material_bake.request(bpy.context.scene, blend, revision, module.STORE)
        if len(BAKE_KEYS) > 32:
            BAKE_KEYS.clear()
        BAKE_KEYS[(bpy.context.scene.get('fabric_simple_id'), revision)] = bake_key
        if bake_status['state'] == 'ready':
            glb = material_bake.result_path(bake_key, module.STORE)
    from .native_snapshots import put_file
    return {'glb': base64.b64encode(glb.read_bytes()).decode(),
            'materialBake': bake_status, 'materialBakeKey': bake_key,
            'native': put_file(blend,module.STORE),
            'meshes': meshes, 'bones': bones, 'animation': animation,
            'title': module.active_text().name[8:] if module.active_text() else bpy.context.scene.name}


def focus_native():
    from . import wk_bridge
    return wk_bridge.show(False)


def show_simple():
    global TRANSFER
    transition_time=time.time()
    if not available():
        return False
    module = ui()
    if module.simple_view():
        bpy.ops.fabric.view_mode(mode='BLENDER')
        def finish_restore():
            if module.VIEW_SWITCH_PENDING:
                return .1
            show_simple()
            return None
        bpy.app.timers.register(finish_restore, first_interval=.1)
        return True
    if bpy.context.screen.is_animation_playing:
        # Simple owns playback while visible; a hidden native player must not
        # invalidate and export the scene on every synchronization poll.
        bpy.ops.screen.animation_cancel(restore_frame=False)
    scene = bpy.context.scene
    identity = scene.get('fabric_simple_id') or uuid.uuid4().hex
    scene['fabric_simple_id'] = identity
    text = module.active_text()
    asset=snapshot(bake=True)
    revision=scene_signature(scene)
    if asset.get('materialBakeKey') and asset.get('materialBake',{}).get('state')=='ready':revision+=':'+asset['materialBakeKey']
    payload = {'sceneId': identity, 'title': text.name[8:] if text else scene.name,
               'createdAt':transition_time,'revision':revision,'draft': module.settings().prompt, 'asset': asset,
               'messages': module.MESSAGES,
               'originalMessageCount': (TRANSFER or {}).get('message_count', 0) if (TRANSFER or {}).get('scene_id') == identity else 0,
               'nonce': uuid.uuid4().hex}
    write_json(module.STORE / 'view-result.json', payload)
    module.settings().view_mode = 'SIMPLE'
    module.save_preferences()
    from . import wk_bridge
    return wk_bridge.show(True)


CONVERSATION_NONCE = None
HANDOFF_SELECTION = None


def publish_conversation():
    global CONVERSATION_NONCE
    module = ui()
    scene = bpy.context.scene
    text = module.active_text()
    identity = scene.get('fabric_simple_id') or (text.get('fabric_id') if text else None) or uuid.uuid4().hex
    scene['fabric_simple_id'] = identity
    nonce = uuid.uuid4().hex
    from . import wk_bridge
    module.WORKSPACE = None
    for area in bpy.context.screen.areas:
        if area.type == 'PROPERTIES':
            area.spaces.active.show_properties_fabric = True
            try:area.spaces.active.context = 'FABRIC'
            except TypeError:area.tag_redraw() # The next native draw refreshes context availability.
    write_json(module.STORE / 'view-result.json', {
        'sceneId': identity, 'title': text.name[8:] if text else scene.name,
        'draft': module.settings().prompt, 'asset': None, 'metadataOnly': True, 'selectionToken':HANDOFF_SELECTION, 'createdAt':time.time(), 'messages': module.MESSAGES,
        'status': module.STATUS, 'originalMessageCount': 0, 'nonce': nonce})
    # Publish the notification only after its payload is atomically readable.
    CONVERSATION_NONCE = nonce
    wk_bridge.CONVERSATION_NONCE = nonce
    wk_bridge.update_layout(force=True)
    module.redraw()


def recover_image(arguments):
    """Recover only an unambiguous cached image belonging to this conversation."""
    module = ui()
    scene = next((scene for scene in bpy.data.scenes if scene.get('fabric_simple_id') == arguments.get('sceneId')), None)
    if scene is None:return None
    text = bpy.data.texts.get(scene.get('fabric_chat', ''))
    try:references = json.loads(text.as_string()).get('references', []) if text else []
    except ValueError:references = []
    if scene == bpy.context.scene:references += list(module.IMAGES)
    matches, exact = {}, {}
    for item in references:
        path = Path(item.get('path') or '').resolve()
        if not path.is_relative_to(module.STORE.resolve()) or not path.is_file():continue
        if path.stat().st_size != arguments.get('size'):continue
        mime = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}.get(path.suffix.lower())
        if mime != arguments.get('type'):continue
        raw = path.read_bytes()
        if len(raw) > 36_000_000:continue
        digest = hashlib.sha256(raw).hexdigest()
        if item.get('sha256') and item['sha256'] != digest:continue
        value = {'base64':base64.b64encode(raw).decode(), 'mime':mime, 'name':arguments.get('name'), 'sha256':digest}
        matches[digest] = value
        if item.get('name') == arguments.get('name') or path.name == arguments.get('name'):exact[digest] = value
    candidates = exact or matches
    return next(iter(candidates.values())) if len(candidates) == 1 else None


def activate_conversation(request):
    module = ui()
    identity = request.get('sceneId') or request.get('scene_id')
    if identity == bpy.context.scene.get('fabric_simple_id'):
        return bpy.context.scene
    if module.BUSY and not module.QUESTION:
        raise RuntimeError('Stop the active request before switching conversations.')
    module.persist()
    scene = next((scene for scene in bpy.data.scenes if scene.get('fabric_simple_id') == identity), None)
    if scene and scene.get('fabric_chat'):
        if 'FINISHED' not in bpy.ops.fabric.conversation_open(conversation=scene['fabric_chat']):
            raise RuntimeError('Could not open the native conversation.')
        return scene
    module.park_waiting_conversation()
    return prepare_scene(request)


def prepare_scene(request):
    global TRANSFER
    module = ui()
    identity = request.get('scene_id') or request.get('sceneId') or uuid.uuid4().hex
    scene = next((s for s in bpy.data.scenes if s.get('fabric_simple_id') == identity), None)
    if scene is None:
        # One initial scene handoff; subsequent view changes reuse this exact Scene.
        native, glb = request.get('native'), request.get('glb')
        scene = bpy.data.scenes.new(request.get('title') or 'Untitled scene')
        bpy.context.window.scene = scene
        if native:
            path = module.STORE / 'simple-transfer/input.blend'
            path.parent.mkdir(exist_ok=True)
            from .native_snapshots import copy_to
            copy_to(native,path,module.STORE)
            with bpy.data.libraries.load(str(path), link=False) as (source, target):
                target.scenes = [source.scenes[0]] if source.scenes else []
            if target.scenes:
                empty = scene
                scene = target.scenes[0]
                bpy.context.window.scene = scene
                bpy.data.scenes.remove(empty)
        elif glb:
            path = module.STORE / 'simple-transfer/input.glb'
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(base64.b64decode(glb, validate=True))
            with bpy.context.temp_override(**module.view_context()):
                bpy.ops.import_scene.gltf(filepath=str(path))
        scene['fabric_simple_id'] = identity
        scene['fabric_chat'] = ''
    bpy.context.window.scene = scene
    text = module.active_text()
    if text is None:
        text = module.new_conversation(scene)
        text.name = '.fabric:' + (request.get('title') or 'Untitled scene')[:54]
        scene['fabric_chat'] = text.name
        scene['fabric_simple_id'] = identity
        text['fabric_id'] = identity
        module.MESSAGES[:] = request.get('messages') or []
        module.IMAGES.clear()
        module.GENERATION_PREVIEW = None
    else:
        try:
            saved = json.loads(text.as_string())
            module.MESSAGES[:] = saved.get('messages', [])
        except ValueError:
            module.MESSAGES[:] = request.get('messages') or []
    module.settings().prompt = request.get('draft', '')
    TRANSFER = {'scene_id': identity, 'message_count': len(module.MESSAGES)}
    module.persist()
    return scene


def pump():
    if not available():
        return
    module = ui()
    path = module.STORE / 'view-request.json'
    if path.is_file():
        request = json.loads(path.read_text())
        if module.BUSY and request.get('scene_id') != bpy.context.scene.get('fabric_simple_id'):
            path.unlink()
            write_json(module.STORE / 'view-error.json', {'error': 'Another scene is still being edited by the agent.'})
            return
        path.unlink()
        if not module.BUSY:
            prepare_scene(request)
        module.settings().view_mode = 'BLENDER'
        # Retain the native Blender arrangement, not the discarded Simple recreation.
        bpy.ops.fabric.view_mode(mode='BLENDER')
        module.save_preferences()
        focus_native()


def rpc_folder():
    path = ui().STORE / 'simple-ipc'
    path.mkdir(exist_ok=True)
    return path


def respond(request, result=None, error=None):
    write_json(rpc_folder() / (request['id'] + '.response.json'),
               {'error': str(error)} if error else {'result': result})


def send_event(request, value):
    path = rpc_folder() / (request['id'] + '.events.jsonl')
    with path.open('a') as stream:
        stream.write(json.dumps(value, ensure_ascii=False) + '\n')
    os.chmod(path, 0o600)


def import_file(item):
    module = ui()
    extension = Path(item['name']).suffix.lower()
    path = module.STORE / ('simple-transfer/import' + extension)
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(base64.b64decode(item['data'], validate=True))
    with bpy.context.temp_override(**module.view_context()):
        if extension == '.blend':
            with bpy.data.libraries.load(str(path), link=False) as (source,target):
                target.objects = source.objects
            for obj in target.objects:
                if obj is not None: bpy.context.scene.collection.objects.link(obj)
        else:
            operator = {'.glb':bpy.ops.import_scene.gltf,'.gltf':bpy.ops.import_scene.gltf,
                        '.obj':bpy.ops.wm.obj_import,'.fbx':bpy.ops.import_scene.fbx,
                        '.stl':bpy.ops.wm.stl_import,'.ply':bpy.ops.wm.ply_import}.get(extension)
            if operator is None: raise ValueError('Unsupported model format.')
            operator(filepath=str(path))


def edit_scene(arguments):
    module = ui()
    if module.BUSY:
        if not arguments.get('during_run'):
            raise RuntimeError('The agent is editing this scene. Stop it before applying a manual scene edit.')
        scene = bpy.context.scene
        if arguments.get('scene_id') != scene.get('fabric_simple_id'):
            raise RuntimeError('A live edit must target the active conversation.')
    else:
        scene = prepare_scene(arguments) if arguments.get('scene_id') else bpy.context.scene
    if not arguments.get('edits') and not any(o.type == 'MESH' for o in scene.objects) and arguments.get('glb'):
        path = module.STORE / 'simple-transfer/import.glb'
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(base64.b64decode(arguments['glb'], validate=True))
        with bpy.context.temp_override(**module.view_context()):
            bpy.ops.import_scene.gltf(filepath=str(path))
    functions = scene_api()
    functions['job'] = {'local_edits': True}
    with bpy.context.temp_override(**module.view_context()):
        functions['apply_edits'](arguments.get('edits', []), group_move=True)
        bpy.context.view_layer.update()
    module.AUTOSAVE_AT = time.monotonic() + 3
    result = snapshot()
    if result is None:
        raise RuntimeError('This import did not contain a visible mesh.')
    result['summary'] = 'Scene updated.'
    result['imported'] = not arguments.get('edits')
    result['sceneId'] = scene.get('fabric_simple_id')
    result['applied'] = [edit.get('name') for edit in arguments.get('edits', [])]
    result['failed'] = []
    if not bpy.app.background:
        bpy.ops.ed.undo_push(message='Edit scene from Simple view')
    return result


def mesh_polygons(arguments):
    """Return upstream's binary polygon format from the live scene."""
    module = ui()
    identity = arguments.get('scene_id')
    if identity and identity != bpy.context.scene.get('fabric_simple_id'):
        raise RuntimeError('Polygon inspection must target the active conversation.')
    names = arguments.get('names') or []
    if not 0 < len(names) <= 1024 or any(not isinstance(n, str) or not 0 < len(n) <= 256 for n in names):
        raise ValueError('Name 1 to 1024 meshes to describe.')
    objects = [bpy.context.scene.objects.get(name) for name in names]
    if any(obj is None or obj.type != 'MESH' for obj in objects):
        raise ValueError('A requested mesh is not in the active scene.')
    path = module.STORE / 'simple-transfer/polygons.bin'
    path.parent.mkdir(parents=True, exist_ok=True)
    scene_api()['polygon_topology_file'](objects, path)
    return {'base64': base64.b64encode(path.read_bytes()).decode()}


def stop_current():
    """Resolve the pending renderer call as well as stopping its cloud session."""
    global PENDING
    previous = PENDING
    bpy.ops.fabric.stop()
    PENDING = None
    if previous:
        result = snapshot() or {'messageOnly': True}
        result.update(summary='Stopped · progress kept', stopped=True)
        respond(previous, result)


def manual_scene(arguments):
    module = ui()
    if module.BUSY:
        raise RuntimeError('Stop the active request before changing scene history or pasting.')
    identity = arguments.get('scene_id')
    if identity and identity != bpy.context.scene.get('fabric_simple_id'):
        raise RuntimeError('The conversation changed before this edit could be applied.')
    return bpy.context.scene


def restore_scene(arguments):
    """Restore an explicit history snapshot without replacing the app/workspace."""
    module = ui()
    current = manual_scene(arguments)
    identity, chat = current.get('fabric_simple_id'), current.get('fabric_chat')
    path = module.STORE / 'simple-transfer/history.blend'
    native = arguments.get('native')
    if native:
        path.parent.mkdir(parents=True, exist_ok=True)
        from .native_snapshots import copy_to
        copy_to(native,path,module.STORE)
        with bpy.data.libraries.load(str(path), link=False) as (source, target):
            if not source.scenes:
                raise ValueError('The history snapshot contains no scene.')
            target.scenes = [source.scenes[0]]
        restored = target.scenes[0]
    else:
        restored = bpy.data.scenes.new(current.name + ' restored')
    # Only this conversation is restored; other scenes and their chat remain.
    name = current.name
    object_names = {obj: obj.name for obj in restored.objects}
    windows = [window for wm in bpy.data.window_managers for window in wm.windows
               if window.scene == current]
    for window in windows:
        window.scene = restored
    if not windows:
        bpy.context.window.scene = restored
    old_objects = list(current.objects)
    old_names = {obj.name for obj in old_objects}
    old_collections = list(current.collection.children_recursive)
    bpy.data.scenes.remove(current)
    for collection in old_collections:
        if collection.users == 0:
            bpy.data.collections.remove(collection)
    for obj in old_objects:
        if obj.users == 0:
            bpy.data.objects.remove(obj)
    restored.name = name
    restored['fabric_simple_id'] = identity
    restored['fabric_chat'] = chat or ''
    # Loaded names can have a numeric suffix from IDs that belonged to the old
    # scene. Names from a snapshot's GLB remain its edit/selection contract.
    for obj, loaded_name in object_names.items():
        original = obj.get('fabric_history_name')
        if not original and loaded_name.rsplit('.', 1)[0] in old_names:
            original = loaded_name.rsplit('.', 1)[0]
        if original and original not in bpy.data.objects:
            obj.name = original
    module.AUTOSAVE_AT = time.monotonic() + 1
    module.persist()
    return snapshot() or {'messageOnly': True, 'summary': 'Empty scene restored.'}


def copy_objects(arguments):
    scene = manual_scene(arguments)
    names = arguments.get('names', [])
    if not isinstance(names, list) or not 1 <= len(names) <= 64:
        raise ValueError('Select 1–64 meshes to copy.')
    objects = [scene.objects.get(name) for name in names]
    if any(obj is None or obj.type != 'MESH' for obj in objects):
        raise ValueError('The copied meshes are no longer in this scene.')
    path = ui().STORE / 'simple-transfer/clipboard.blend'
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.data.libraries.write(str(path), set(objects), path_remap='RELATIVE', compress=True)
    if path.stat().st_size > 100_000_000:
        raise ValueError('The copied meshes exceed the clipboard limit of 100 MB.')
    from .native_snapshots import put_file
    return {'native': put_file(path,ui().STORE), 'names': names}


def paste_objects(arguments):
    scene = manual_scene(arguments)
    clipboard = arguments.get('clipboard') or {}
    names = clipboard.get('names', [])
    if not isinstance(names, list) or not 1 <= len(names) <= 64:
        raise ValueError('Copy meshes before pasting.')
    path = ui().STORE / 'simple-transfer/paste.blend'
    path.parent.mkdir(parents=True, exist_ok=True)
    from .native_snapshots import copy_to
    native = clipboard.get('native')
    if not native:raise ValueError('The clipboard contains no native scene snapshot.')
    copy_to(native,path,ui().STORE)
    with bpy.data.libraries.load(str(path), link=False) as (source, target):
        if any(name not in source.objects for name in names):
            raise ValueError('The clipboard is missing one of the copied meshes.')
        target.objects = names
    for obj in target.objects:
        scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    ui().AUTOSAVE_AT = time.monotonic() + 1
    result = snapshot() or {}
    result['pasted'] = [obj.name for obj in target.objects]
    return result


def parts_folder(conversation, job=None):
    if not isinstance(conversation,str) or not conversation or len(conversation)>100:
        raise ValueError('A conversation identity is required.')
    folder = ui().STORE / 'generated-parts' / hashlib.sha256(conversation.encode()).hexdigest()
    return folder / hashlib.sha256(str(job).encode()).hexdigest() if job else folder


def begin_parts(arguments, resume=False):
    global RUN_PARTS
    conversation = bpy.context.scene.get('fabric_simple_id')
    job = arguments.get('job_id') or uuid.uuid4().hex
    folder = parts_folder(conversation,job)
    folder.mkdir(parents=True, exist_ok=True)
    previous=bpy.context.scene.get('fabric_parts_job')
    previous_folder=parts_folder(conversation,previous) if previous else None
    if resume and previous_folder and previous_folder!=folder and (previous_folder/'base.blend').is_file():
        shutil.copytree(previous_folder,folder,dirs_exist_ok=True)
    elif not (resume and (folder/'base.blend').is_file()):
        # Retain the original scene independently of UI/history or a provider.
        bpy.data.libraries.write(str(folder/'base.blend'),{bpy.context.scene},compress=True)
    bpy.context.scene['fabric_parts_job']=job
    RUN_PARTS = {'conversation':conversation,'job':job,'folder':folder}


def keep_generated(content, extension, name='Generated part'):
    scene=bpy.context.scene
    if not scene.get('fabric_parts_job'):
        return
    folder=parts_folder(scene.get('fabric_simple_id'),scene['fabric_parts_job'])
    folder.mkdir(parents=True,exist_ok=True)
    manifest_path = folder/'parts.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.is_file() else []
    filename = hashlib.sha256(content).hexdigest()+'.'+extension
    if any(item['file']==filename for item in manifest):return 'gen-'+Path(filename).stem
    (folder/filename).write_bytes(content)
    manifest.append({'file':filename,'name':str(name)[:100]})
    write_json(manifest_path,manifest)
    return 'gen-'+Path(filename).stem


def saved_generations(arguments, restore=False):
    """Reuse paid mesh bytes across this conversation's runs, in the live scene."""
    conversation = bpy.context.scene.get('fabric_simple_id')
    folder = parts_folder(conversation)
    entries = {}
    for path in sorted(folder.glob('*/parts.json'), key=lambda p: p.stat().st_mtime):
        for item in json.loads(path.read_text()):
            source = path.parent / Path(item['file']).name
            if source.is_file():
                entries['gen-'+source.stem] = (source, item, path)
    live = {}
    for obj in bpy.context.scene.objects:
        if obj.get('fabric_generation'):
            live.setdefault(obj['fabric_generation'], []).append(obj)
    for key, objects in live.items():
        if key not in entries:
            continue
        source, item, manifest_path = entries[key]
        placement = [{'name':obj.name,'matrix':[float(x) for row in obj.matrix_world for x in row]}
                     for obj in sorted(objects, key=lambda o:o.name)]
        if item.get('objects') != placement:
            item['objects'] = placement
            manifest = json.loads(manifest_path.read_text())
            for row in manifest:
                if row['file'] == item['file']:
                    row['objects'] = placement
            write_json(manifest_path, manifest)
    if restore:
        if arguments.get('id') not in entries:
            raise ValueError('That generation is not saved in this conversation.')
        source, item, _ = entries[arguments['id']]
        before = set(bpy.data.objects)
        import_file({'name':source.name,'data':base64.b64encode(source.read_bytes()).decode()})
        added = [obj for obj in bpy.data.objects if obj not in before]
        for obj in added:
            obj['fabric_generation'] = arguments['id']
        placement = 'as_generated'
        stored = item.get('objects', [])
        if arguments.get('placement', 'original') == 'original' and len(stored) == len(added):
            from mathutils import Matrix
            mapped = list(zip(sorted(added, key=lambda o:o.name), stored))
            def depth(obj):
                value = 0
                while obj.parent is not None:
                    value += 1
                    obj = obj.parent
                return value
            for obj, row in sorted(mapped, key=lambda pair:depth(pair[0])):
                flat = row['matrix']
                obj.matrix_world = Matrix([flat[i:i+4] for i in range(0,16,4)])
            placement = 'original'
        if arguments.get('name'):
            roots = [obj for obj in added if obj.parent not in added]
            if len(roots) == 1:
                roots[0].name = arguments['name']
        return {'id':arguments['id'],'restored':[obj.name for obj in added],
                'placement':placement,'paid_calls':0}
    present = {obj.get('fabric_generation') for obj in bpy.context.scene.objects}
    rows = [{'id':key,'name':item.get('name','Generated part'),'bytes':source.stat().st_size,
             'in_scene':key in present} for key,(source,item,_) in entries.items()]
    return {'generations':rows[-40:],'total':len(rows),
            'note':'Older untagged retained parts restore at their generated placement; reference previews are not retained.'}


def generated_parts(arguments, restore=False):
    conversation=arguments.get('conversation_id');folder=parts_folder(conversation,arguments.get('job_id'))
    path=folder/'parts.json'
    parts=json.loads(path.read_text()) if path.is_file() else []
    parts=[item for item in parts if (folder/Path(item['file']).name).is_file()]
    if not restore:return {'count':len(parts),'names':[item['name'] for item in parts]} if parts else None
    manual_scene({'scene_id':conversation})
    if not parts:raise ValueError('No generated parts are retained for this run.')
    from .native_snapshots import put_file
    restore_scene({'scene_id':conversation,'native':put_file(folder/'base.blend',ui().STORE)})
    for part in parts:
        source=folder/Path(part['file']).name
        import_file({'name':source.name,'data':base64.b64encode(source.read_bytes()).decode()})
    result=snapshot() or {}
    result['summary']='Restored '+str(len(parts))+' generated parts in their original scene.'
    return result


def recover_conversation(request):
    """Keep a live native scene when its old renderer conversation is in Trash.

    The old conversation remains deleted. Only the current idle scene can be
    associated with a newly allocated renderer conversation.
    """
    module = ui()
    scene = bpy.context.scene
    if module.BUSY:
        raise RuntimeError('Wait for the active request before recovering this conversation.')
    if scene.get('fabric_simple_id') != request.get('sceneId'):
        raise RuntimeError('The native conversation changed before recovery.')
    identity = str(uuid.uuid4())
    scene['fabric_simple_id'] = identity
    module.persist()
    path = module.STORE / 'view-result.json'
    if path.is_file():
        payload = json.loads(path.read_text())
        if payload.get('sceneId') == request.get('sceneId'):
            payload['sceneId'] = identity
            write_json(path, payload)
    return {'sceneId': identity}


# The native Outliner and shared renderer use the same durable tombstones.
KNOWN_CONVERSATIONS = None


def conversation_ids():
    result = {}
    for text in bpy.data.texts:
        if not text.name.startswith('.fabric:') or not text.get('fabric_id'):
            continue
        scene = text.get('fabric_scene')
        if isinstance(scene, str):
            scene = bpy.data.scenes.get(scene)
        if scene and scene.get('fabric_simple_id'):
            if text.get('fabric_id') != scene['fabric_simple_id']:
                text['fabric_id'] = scene['fabric_simple_id']
            if scene.get('fabric_chat') != text.name:
                scene['fabric_chat'] = text.name
        result[text['fabric_id']] = text.name
    return result


def delete_conversations(identities):
    global KNOWN_CONVERSATIONS
    from .ui_commands import UIStore
    store = UIStore(ui().STORE)
    deleted = set(store.read_json(store.root / 'deleted.json', []))
    deleted.update(identities)
    store.write_json(store.root / 'deleted.json', sorted(deleted))
    index = store.read_json(store.root / 'index.json')
    if index:
        index['projects'] = [item for item in index.get('projects', [])
                             if item.get('sceneId') not in deleted and item.get('id') not in deleted]
        store.write_json(store.root / 'index.json', index)
    for scene in bpy.data.scenes:
        if scene.get('fabric_simple_id') in identities:
            scene.pop('fabric_chat', None)
            scene.pop('fabric_simple_id', None)
    for text in list(bpy.data.texts):
        if text.name.startswith('.fabric:') and text.get('fabric_id') in identities:
            bpy.data.texts.remove(text)
    KNOWN_CONVERSATIONS = conversation_ids()
    # Scene geometry is retained; delete only the conversation metadata.
    if not ui().active_text():
        remaining = next(iter(KNOWN_CONVERSATIONS.values()), None)
        if remaining:
            bpy.ops.fabric.conversation_open(conversation=remaining)
        else:
            ui().new_conversation()
        publish_conversation()
    ui().redraw()


def sync_conversations():
    global KNOWN_CONVERSATIONS
    current = conversation_ids()
    removed = set(KNOWN_CONVERSATIONS or {}) - set(current)
    KNOWN_CONVERSATIONS = current
    if removed:
        delete_conversations(removed)
    from .ui_commands import UIStore
    store = UIStore(ui().STORE)
    titles = []
    for identity, name in current.items():
        text = bpy.data.texts.get(name)
        if text is None:
            continue
        for scene in bpy.data.scenes:
            if scene.get('fabric_simple_id') == identity and scene.get('fabric_chat') != text.name:
                scene['fabric_chat'] = text.name
        titles.append({'sceneId': identity, 'title': text.name[8:]})
    return {'deleted': store.read_json(store.root / 'deleted.json', []), 'titles': titles}


MESH_EPOCHS = {}
MESH_DIGESTS = {}
SURFACE_CACHE = {}
SURFACE_EPOCH = 0


def geometry_changed(scene, graph):
    global SURFACE_EPOCH
    updates=list(graph.updates)
    if updates:
        SURFACE_EPOCH+=1
        SURFACE_CACHE.clear()
    for update in updates:
        if not update.is_updated_geometry:
            continue
        value = update.id
        mesh = value if isinstance(value, bpy.types.Mesh) else getattr(value, 'data', None)
        if isinstance(mesh, bpy.types.Mesh):
            key = mesh.original.as_pointer()
            MESH_EPOCHS[key] = MESH_EPOCHS.get(key, 0) + 1


def scene_signature(scene):
    """Read native state; ID-property writes during export do not create changes."""
    from array import array
    if scene==bpy.context.scene:bpy.context.view_layer.update()
    if geometry_changed not in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.append(geometry_changed)
    digest = hashlib.sha256()
    for obj in sorted(scene.objects, key=lambda item: item.name):
        digest.update((obj.name + obj.type + str(obj.hide_get())).encode())
        digest.update(repr(tuple(tuple(row) for row in obj.matrix_world)).encode())
        if obj.type == 'MESH':
            key = obj.data.as_pointer()
            version = (MESH_EPOCHS.get(key, 0), len(obj.data.vertices), len(obj.data.loops))
            cached = MESH_DIGESTS.get(key)
            if cached is None or cached[0] != version:
                vertices = array('f', [0]) * (len(obj.data.vertices) * 3)
                obj.data.vertices.foreach_get('co', vertices)
                loops = array('i', [0]) * len(obj.data.loops)
                obj.data.loops.foreach_get('vertex_index', loops)
                mesh_digest = hashlib.sha256(vertices);mesh_digest.update(loops)
                assignments = array('i', [0]) * len(obj.data.polygons)
                obj.data.polygons.foreach_get('material_index', assignments)
                mesh_digest.update(assignments)
                smooth = array('b', [0]) * len(obj.data.polygons)
                obj.data.polygons.foreach_get('use_smooth', smooth)
                mesh_digest.update(smooth)
                # Named attributes (including vertex colors and normals) can
                # drive procedural masks without changing vertex positions.
                for attribute in obj.data.attributes:
                    field, width, code = {
                        'FLOAT': ('value', 1, 'f'), 'INT': ('value', 1, 'i'),
                        'BOOLEAN': ('value', 1, 'b'), 'FLOAT_VECTOR': ('vector', 3, 'f'),
                        'FLOAT2': ('vector', 2, 'f'), 'FLOAT_COLOR': ('color', 4, 'f'),
                        'BYTE_COLOR': ('color', 4, 'f'),
                    }.get(attribute.data_type, (None, 0, None))
                    if field:
                        values = array(code, [0]) * (len(attribute.data) * width)
                        attribute.data.foreach_get(field, values)
                        mesh_digest.update(attribute.name.encode());mesh_digest.update(values)
                for uv in obj.data.uv_layers:
                    coordinates = array('f', [0]) * (len(uv.data) * 2)
                    uv.data.foreach_get('uv', coordinates)
                    mesh_digest.update(uv.name.encode());mesh_digest.update(coordinates);mesh_digest.update(bytes([uv.active_render]))
                cached = (version, mesh_digest.digest())
                MESH_DIGESTS[key] = cached
            digest.update(cached[1])
    from . import material_bake
    key=(scene.as_pointer(),SURFACE_EPOCH,scene.frame_current,scene.frame_subframe)
    surface=SURFACE_CACHE.get(key)
    if surface is None:
        surface=material_bake.surface_signature(scene)
        SURFACE_CACHE.clear();SURFACE_CACHE[key]=surface
    digest.update(surface.encode())
    return digest.hexdigest()


BAKE_KEYS = {}


def native_scene_state(arguments):
    identity = bpy.context.scene.get('fabric_simple_id')
    if arguments.get('sceneId') != identity:
        return None
    bpy.context.view_layer.update()
    revision = scene_signature(bpy.context.scene)
    from . import material_bake
    key = BAKE_KEYS.get((identity, revision))
    status = material_bake.state(key, ui().STORE) if key else {'state': 'idle'}
    display_revision = revision + (':' + key if key and status['state'] == 'ready' else '')
    if arguments.get('revision') == display_revision:
        return {'sceneId': identity, 'revision': display_revision, 'materialBake': status}
    asset = snapshot(bake=True)
    key = asset.get('materialBakeKey')
    BAKE_KEYS.clear()
    BAKE_KEYS[(identity, revision)] = key
    status = asset['materialBake']
    display_revision = revision + (':' + key if key and status['state'] == 'ready' else '')
    return {'sceneId': identity, 'revision': display_revision, 'asset': asset, 'materialBake': status}


def rename_conversation(arguments):
    identity, title = arguments.get('sceneId'), str(arguments.get('title', '')).strip()
    if not title:
        raise ValueError('A conversation title is required.')
    text = next((item for item in bpy.data.texts if item.get('fabric_id') == identity), None)
    if text is None:
        # A new Simple conversation may not own a native scene yet.
        return {'sceneId': identity, 'title': title}
    text.name = '.fabric:' + title[:54]
    for scene in bpy.data.scenes:
        if scene.get('fabric_simple_id') == identity:
            scene['fabric_chat'] = text.name
    try:
        payload = json.loads(text.as_string())
        payload['title'] = text.name[8:]
        text.clear()
        text.write(json.dumps(payload, ensure_ascii=False))
    except ValueError:
        pass
    ui().redraw()
    return {'sceneId': identity, 'title': text.name[8:]}
