# SPDX-License-Identifier: GPL-2.0-or-later
"""Unload exclusively owned inactive scenes only after their checkpoint is durable."""
import json,time
from pathlib import Path
import bpy
from bpy.app.handlers import persistent
LAST_USED={}
RESERVED_NAMES={}
NEXT=0.0
MIN_BYTES=0
ARCHIVE='fabric_scene_archive'
LAST_REFUSAL=None


class SceneUnavailable(RuntimeError):
    code='scene_unavailable'


def checkpoint_candidates(scene):
    """Prefer the scene's own checkpoint; include retained recovery generations."""
    from . import autosave
    import fabric_ui
    folder=autosave.root();key=scene.get('fabric_simple_id');seen=set()
    names={scene.name}
    candidates=[]
    def add(path):
        path=path.resolve()
        if path not in seen and path.is_file():seen.add(path);candidates.append(path)
    name=scene.get(ARCHIVE)
    if isinstance(name,str) and (folder/name).parent==folder:add(folder/name)
    for manifest_name in ['manifest.json','manifest.previous.json']:
        try:manifest=json.loads((folder/manifest_name).read_text())
        except (OSError,ValueError):continue
        record=manifest.get('scenes',{}).get(key,{})
        if record.get('name'):names.add(record['name'])
        for item in [record.get('file'),*record.get('history',[]),manifest.get('project'),*manifest.get('project_history',[])]:
            if isinstance(item,str) and (folder/item).parent==folder:add(folder/item)
        base=manifest.get('base')
        if isinstance(base,str) and base.endswith('.blend'):add(Path(base))
    add(fabric_ui.STORE/'workspace.blend')
    return candidates,names


def _bind(scene,loaded):
    """Remap the empty cache stub only after a full matching scene is available."""
    text=bpy.data.texts.get(scene.get('fabric_chat',''));title=scene.name;key=scene.get('fabric_simple_id')
    for window in bpy.context.window_manager.windows:
        if window.scene==scene:window.scene=loaded
    scene.user_remap(loaded)
    bpy.data.scenes.remove(scene)
    loaded.name=title;loaded['fabric_simple_id']=key;loaded.pop(ARCHIVE,None)
    if text:text['fabric_scene']=loaded;loaded['fabric_chat']=text.name
    for obj in loaded.objects:
        if obj.get('fabric_autosave_name'):obj.name=obj.pop('fabric_autosave_name')
    for name in [n for n,owner in RESERVED_NAMES.items() if owner==key]:RESERVED_NAMES.pop(name,None)
    LAST_USED[key]=time.monotonic()
    return loaded


def owned_blocks(scene):
    global LAST_REFUSAL
    LAST_REFUSAL=None
    if scene.sequence_editor and len(scene.sequence_editor.strips):
        LAST_REFUSAL='sequencer';return None
    objects=set(scene.objects);blocks={scene,scene.collection,*objects,*scene.collection.children_recursive}
    trees=[]
    for obj in objects:
        if obj.parent and obj.parent not in objects:return None
        if obj.instance_collection:return None
        if len(obj.users_scene)>1:
            LAST_REFUSAL=('shared object',obj.name,[s.name for s in obj.users_scene]);return None
        if obj.data:blocks.add(obj.data)
        if getattr(obj.data,'shape_keys',None):blocks.add(obj.data.shape_keys)
        for slot in obj.material_slots:
            if slot.material:blocks.add(slot.material);trees.append(slot.material.node_tree)
        for modifier in obj.modifiers:
            for prop in modifier.bl_rna.properties:
                if prop.type=='POINTER':
                    value=getattr(modifier,prop.identifier,None)
                    if isinstance(value,bpy.types.Object) and value not in objects:return None
            if modifier.type=='NODES' and any(isinstance(value,bpy.types.Object) and value not in objects for value in modifier.values()):return None
            if getattr(modifier,'node_group',None):trees.append(modifier.node_group)
        for constraint in obj.constraints:
            if getattr(constraint,'target',None) and constraint.target not in objects:return None
    if scene.world:blocks.add(scene.world);trees.append(scene.world.node_tree)
    compositor=getattr(scene,'compositing_node_group',None) or getattr(scene,'node_tree',None)
    if compositor:trees.append(compositor)
    while trees:
        tree=trees.pop()
        if not tree or tree in blocks:continue
        blocks.add(tree)
        for node in tree.nodes:
            image=getattr(node,'image',None)
            if image:blocks.add(image)
            for socket in node.inputs:
                value=getattr(socket,'default_value',None)
                if isinstance(value,bpy.types.Image):blocks.add(value)
                if isinstance(value,bpy.types.Object) and value not in objects:return None
            other_scene=getattr(node,'scene',None)
            if other_scene and other_scene!=scene:return None
            target=getattr(node,'object',None)
            if target and target not in objects:return None
            if getattr(node,'node_tree',None):trees.append(node.node_tree)
    for block in list(blocks):
        animation=getattr(block,'animation_data',None)
        if animation:
            if animation.action:blocks.add(animation.action)
            for track in animation.nla_tracks:
                for strip in track.strips:
                    if strip.action:blocks.add(strip.action)
    for block in blocks:
        if any(isinstance(v,bpy.types.ID) and v not in blocks for v in block.values()):return None
    # Shared assets and outside references stay resident, preserving live links.
    for block,users in bpy.data.user_map(subset=blocks).items():
        for user in users:
            if user in blocks:continue
            if block==scene and isinstance(user,bpy.types.WindowManager):continue
            if isinstance(user,bpy.types.Text) and user.get('fabric_scene')==scene:continue
            LAST_REFUSAL=(block.name,user.name,type(user).__name__)
            return None
    return {block for block in blocks if block!=scene and not block.is_embedded_data}


def protected(scene):
    import fabric_ui
    from . import cloud_sessions
    if any(window.scene==scene for window in bpy.context.window_manager.windows):return True
    if any(job.scene==scene for job in cloud_sessions.JOBS.values()):return True
    return scene.get('fabric_simple_id') in fabric_ui.PAUSED_CONVERSATIONS


def estimated_bytes(scene):
    size=0;images=set();trees=[];seen=set()
    for obj in scene.objects:
        if obj.type=='MESH':size+=len(obj.data.vertices)*64+len(obj.data.loops)*32
        if isinstance(obj.data,bpy.types.Image):images.add(obj.data)
        trees.extend(getattr(slot.material,'node_tree',None) for slot in obj.material_slots)
        trees.extend(getattr(modifier,'node_group',None) for modifier in obj.modifiers)
    if scene.world:trees.append(scene.world.node_tree)
    while trees:
        tree=trees.pop()
        if not tree or tree in seen:continue
        seen.add(tree)
        for node in tree.nodes:
            if getattr(node,'image',None):images.add(node.image)
            if getattr(node,'node_tree',None):trees.append(node.node_tree)
    for image in images:
        if image.has_data:size+=int(image.size[0])*int(image.size[1])*16
        if image.packed_file:size+=image.packed_file.size
    return size


def unload(scene,force=False):
    global LAST_REFUSAL
    from . import autosave
    key=autosave.identity(scene)
    if any(other!=scene and autosave.identity(other)==key for other in bpy.data.scenes):
        LAST_REFUSAL='duplicate conversation identity';return False
    if scene.get(ARCHIVE) or protected(scene) or key in autosave.DIRTY or autosave.FUTURE is not None:
        LAST_REFUSAL=('protected or pending',protected(scene),key in autosave.DIRTY,autosave.FUTURE is not None);return False
    record=autosave.read_manifest().get('scenes',{}).get(key)
    if not record or not (autosave.root()/record['file']).is_file():return False
    if not force:
        if estimated_bytes(scene)<MIN_BYTES:return False
    blocks=owned_blocks(scene)
    if blocks is None:return False
    autosave.STAGING=True
    try:
        scene[ARCHIVE]=record['file']
        for obj in scene.objects:RESERVED_NAMES[obj.name]=key
        bpy.data.batch_remove(ids=blocks)
        LAST_USED.pop(key,None)
        return True
    finally:autosave.STAGING=False


def ensure(scene):
    if scene.get('fabric_file_pending'):
        from .conversation_files import ensure_registered
        return ensure_registered(scene)
    name=scene.get(ARCHIVE)
    if not name:return scene
    from . import autosave
    identity=scene.get('fabric_simple_id')
    if scene.objects:raise SceneUnavailable('This cached scene contains live geometry. Its recovery files have been kept for review.')
    resident=[other for other in bpy.data.scenes if other!=scene and identity and other.get('fabric_simple_id')==identity and not other.get(ARCHIVE)]
    if len(resident)>1:raise SceneUnavailable('More than one saved scene matches this conversation. Its recovery files have been kept.')
    if resident and not resident[0].objects:raise SceneUnavailable('The matching scene is empty. Its recovery files have been kept for review.')
    result=None;autosave.RESTORING=True
    try:
        if resident:result=_bind(scene,resident[0])
        else:
            paths,names=checkpoint_candidates(scene)
            result=None
            for path in paths:
                # The ID is verified after append; a filename or scene name alone
                # must never attach another conversation's geometry.
                try:
                    with bpy.data.libraries.load(str(path),link=False) as (source,_):matching=[name for name in source.scenes if name in names]
                except (OSError,RuntimeError):continue
                for name in matching:
                    before=set(bpy.data.user_map());loaded=None
                    try:
                        with bpy.data.libraries.load(str(path),link=False) as (_,target):target.scenes=[name]
                        loaded=target.scenes[0]
                    except (OSError,RuntimeError,IndexError):pass
                    if loaded and loaded.get('fabric_simple_id')==identity and not loaded.get(ARCHIVE):
                        result=_bind(scene,loaded);break
                    added={block for block in set(bpy.data.user_map())-before if not block.is_embedded_data}
                    if added:bpy.data.batch_remove(ids=added)
                if result:break
            if result is None:raise SceneUnavailable('The saved scene could not be recovered. Your conversation and recovery files have been kept.')
    finally:autosave.RESTORING=False
    autosave.mark_scene(result)
    if result.get('fabric_file_pending'):
        from .conversation_files import ensure_registered
        return ensure_registered(result)
    return result


def tick():
    global NEXT
    from . import autosave
    if time.monotonic()<NEXT or autosave.CLOSING:return
    NEXT=time.monotonic()+3
    if not autosave._safe_to_stage():return
    for scene in bpy.data.scenes:
        key=autosave.identity(scene)
        if protected(scene):LAST_USED[key]=time.monotonic();continue
        if time.monotonic()-LAST_USED.setdefault(key,time.monotonic())<2:continue
        if unload(scene):break


@persistent
def before_save(_):
    """Explicit .blend saves are self-contained, including inactive conversations."""
    active=bpy.context.scene.get('fabric_simple_id')
    for scene in list(bpy.data.scenes):ensure(scene)
    restored=next((s for s in bpy.data.scenes if s.get('fabric_simple_id')==active),None)
    if restored and bpy.context.window:bpy.context.window.scene=restored
    # Explicit workspace saves contain every conversation's portable history.
    from .conversation_files import embed,detach_package
    import fabric_ui as ui
    index=[]
    for scene in bpy.data.scenes:
        text=bpy.data.texts.get(scene.get('fabric_chat',''))
        if not text:continue
        if scene.get('fabric_example_pending') and not json.loads(text.as_string()).get('messages'):continue
        index.append({'scene':scene.name,'title':text.name[8:]})
        path=ui.STORE/'ui-workspace/scenes'/str(scene.get('fabric_simple_id'))/'conversation.json'
        detail=json.loads(path.read_text()) if path.is_file() else {}
        if not detail.get('messages'):
            detail['messages']=[[m.get('role','Fabric'),m.get('text',''),m.get('time',0)*1000] for m in json.loads(text.as_string()).get('messages',[])]
        detach_package(scene)
        embed(scene,detail,text.name[8:],ui.STORE/'ui-workspace/blobs')
    metadata=bpy.data.texts.get('.fabric-workspace-index')
    if index:
        metadata=metadata or bpy.data.texts.new('.fabric-workspace-index')
        metadata.use_fake_user=True;metadata.clear();metadata.write(json.dumps({'version':1,'conversations':index}))
    elif metadata:bpy.data.texts.remove(metadata)


@persistent
def after_save(_):
    # Packages are serialized in the workspace; keeping their base64 Text IDs
    # resident would prevent inactive geometry from being released.
    from .conversation_files import detach_package
    for scene in bpy.data.scenes:detach_package(scene)



def reset():
    LAST_USED.clear();RESERVED_NAMES.clear()
    from . import autosave
    records=autosave.read_manifest().get('scenes',{})
    for scene in bpy.data.scenes:
        if scene.get(ARCHIVE):
            identity=scene.get('fabric_simple_id')
            for name in records.get(identity,{}).get('objects',[]):RESERVED_NAMES[name]=identity


@persistent
def reserve_names(_scene,graph):
    from . import autosave
    if autosave.STAGING or autosave.RESTORING or not RESERVED_NAMES:return
    for update in graph.updates:
        obj=update.id.original
        if not isinstance(obj,bpy.types.Object):continue
        owner=RESERVED_NAMES.get(obj.name)
        if not owner or any(s.get('fabric_simple_id')==owner for s in obj.users_scene):continue
        # Match Blender's normal unique-name behavior while the older ID is on disk.
        base=obj.name
        if len(base)>4 and base[-4]=='.' and base[-3:].isdigit():base=base[:-4]
        suffix=1
        while True:
            candidate=base+'.'+str(suffix).zfill(3)
            if candidate not in RESERVED_NAMES and bpy.data.objects.get(candidate) is None:break
            suffix+=1
        obj.name=candidate



def recovery_stub(identity,record):
    """A complete checkpoint can reopen inactive chats without loading their geometry."""
    import fabric_ui
    if any(s.get('fabric_simple_id')==identity for s in bpy.data.scenes):return None
    try:
        payload=json.loads((fabric_ui.STORE/(identity+'.json')).read_text())
        if payload.get('id')!=identity:return None
    except (OSError,ValueError):return None
    from . import autosave
    path=autosave.root()/record['file']
    if path.parent!=autosave.root() or not path.is_file():return None
    scene=bpy.data.scenes.new(record['name']);scene['fabric_simple_id']=identity;scene[ARCHIVE]=record['file']
    for name in record.get('objects',[]):RESERVED_NAMES[name]=identity
    text=next((t for t in bpy.data.texts if t.get('fabric_id')==identity),None)
    if text is None:
        text=bpy.data.texts.new(record.get('chat') or '.fabric:'+payload.get('title','Untitled scene'))
        text.use_fake_user=True;text['fabric_id']=identity;text.write(json.dumps(payload,ensure_ascii=False))
    text['fabric_scene']=scene;scene['fabric_chat']=text.name
    return scene
