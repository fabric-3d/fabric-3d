# SPDX-License-Identifier: GPL-2.0-or-later
"""Small per-scene editor bindings. No geometry copies or idle scene scans."""
from contextlib import contextmanager
import json
import time
import uuid
import bpy

KEY='fabric_editor_state_v1'
ID='fabric_editor_id'
LAST={};PENDING=set();TRACK=[];DEFERRED=set()
METRICS={'edits':0,'edit_seconds':0.0,'applications':0,'apply_seconds':0.0}


def read(scene):
    try:return json.loads(scene.get(KEY,'{}'))
    except (ValueError,TypeError):return {}


def write(scene,value):
    encoded=json.dumps(value,sort_keys=True,separators=(',',':'))
    if scene.get(KEY)!=encoded:
        scene[KEY]=encoded
        from . import autosave
        autosave.mark_scene(scene)


def ref(block):
    if not block:return None
    if block.library:return {'library':bpy.path.abspath(block.library.filepath),'name':block.name}
    if not block.get(ID):block[ID]=uuid.uuid4().hex
    value={'id':block[ID],'name':block.name}
    if isinstance(block,bpy.types.Image) and block.source=='FILE' and block.filepath:
        value['filepath']=bpy.path.abspath(block.filepath)
    return value


def resolve(collection,value):
    if not isinstance(value,dict):return None
    block=collection.get(value.get('name',''))
    if value.get('library'):
        return block if block and block.library and bpy.path.abspath(block.library.filepath)==value['library'] else None
    if not value.get('id'):return None
    if block and block.get(ID)==value.get('id'):return block
    matches=[item for item in collection if item.get(ID)==value.get('id')]
    return matches[0] if len(matches)==1 else None


def material_images(material):
    if not material or not material.node_tree:return {}
    return {node.name:node.image for node in material.node_tree.nodes
            if node.type=='TEX_IMAGE' and node.image}


def resolve_image(value):
    image=resolve(bpy.data.images,value)
    if image or not isinstance(value,dict) or not value.get('filepath'):return image
    from pathlib import Path
    path=Path(value['filepath'])
    if path.is_file() and path.suffix.lower() in {'.png','.jpg','.jpeg','.exr','.tif','.tiff','.webp'}:
        return bpy.data.images.load(str(path),check_existing=True)


def image_signature(material):
    images=material_images(material)
    active=material.node_tree.nodes.active if material and material.node_tree else None
    color=set()
    if material and material.node_tree:
        roots=[node.inputs.get('Base Color') for node in material.node_tree.nodes if node.type=='BSDF_PRINCIPLED']
        seen=set()
        while roots and len(seen)<256:
            socket=roots.pop()
            if not socket:continue
            for link in socket.links:
                node=link.from_node
                if node.as_pointer() in seen:continue
                seen.add(node.as_pointer())
                if getattr(node,'image',None):color.add(node.image.as_pointer())
                else:roots.extend(node.inputs)
    return {'images':{name:image.as_pointer() for name,image in images.items()},'color':sorted(color),
            'active':active.name if active else None,
            'active_image':getattr(active,'image',None).as_pointer() if getattr(active,'image',None) else None}


def active_object(scene):
    window=bpy.context.window
    layer=window.view_layer if window and window.scene==scene else scene.view_layers[0]
    return layer.objects.active


def updates(scene,graph):
    if not TRACK or TRACK[-1]['scene']!=scene:return
    changed=TRACK[-1]['changed']
    for update in graph.updates:
        block=update.id.original
        if isinstance(block,(bpy.types.Object,bpy.types.Material,bpy.types.NodeTree,bpy.types.Image,bpy.types.Action)):
            changed.add(block)


@contextmanager
def edit(scene,args=None):
    obj=active_object(scene);material=obj.active_material if obj else None
    before={'scene':scene,'object':obj,'material':material,'image':image_signature(material),'changed':set()}
    TRACK.append(before)
    try:
        yield
        start=time.perf_counter()
        after_edit(scene,before,args or {})
        METRICS['edits']+=1;METRICS['edit_seconds']+=time.perf_counter()-start
    finally:TRACK.pop()


def after_edit(scene,before,args):
    obj=scene.objects.get(args.get('object') or args.get('object_name') or '') or active_object(scene)
    changed=before['changed']
    # A script can edit a named inactive object without changing selection.
    candidates=[item for item in changed if isinstance(item,bpy.types.Object) and item.name in scene.objects]
    if len(candidates)==1 and obj not in candidates:obj=candidates[0]
    if not obj:return
    material=obj.active_material
    old=before['image'] if material==before['material'] else {}
    images=material_images(material);signature=image_signature(material)
    added=[image for name,image in images.items() if old.get('images',{}).get(name)!=image.as_pointer()]
    active=material.node_tree.nodes.active if material and material.node_tree else None
    image=getattr(active,'image',None)
    unchanged_active=(signature.get('active'),signature.get('active_image'))==(old.get('active'),old.get('active_image'))
    if unchanged_active:
        if signature['color']!=old.get('color') and len(signature['color'])==1:
            image=next((item for item in images.values() if item.as_pointer()==signature['color'][0]),image)
        elif len(set(added))==1:image=added[0]
    if not image and len(set(images.values()))==1:image=next(iter(images.values()))
    value=read(scene);targets=dict(value.get('targets',{}))
    if signature==old and targets.get('object')==ref(obj) and targets.get('material')==ref(material):
        image=resolve(bpy.data.images,targets.get('image'))
    targets.update(object=ref(obj),material=ref(material),image=ref(image))
    action=obj.animation_data.action if obj.animation_data else None
    targets['action']=ref(action)
    if targets!=value.get('targets'):
        value.update(targets=targets,revision=value.get('revision',0)+1)
        write(scene,value);PENDING.add(scene.as_pointer())


def set_targets(scene,args):
    """Explicit intent for ambiguous edits, restricted to this scene's resources."""
    obj=scene.objects.get(args.get('object',''))
    if obj is None:raise ValueError('Choose an object in this conversation scene.')
    material=next((slot.material for slot in obj.material_slots if slot.material and slot.material.name==args.get('material')),None) if args.get('material') else obj.active_material
    if args.get('material') and not material:raise ValueError('The material is not assigned to that object.')
    image=next((item for item in material_images(material).values() if item.name==args.get('image')),None)
    if args.get('image') and not image:raise ValueError('The image is not used by that material.')
    value=read(scene);targets=dict(value.get('targets',{}))
    targets.update(object=ref(obj),material=ref(material),image=ref(image))
    targets['action']=ref(obj.animation_data.action if obj.animation_data else None)
    if targets!=value.get('targets'):
        value.update(targets=targets,revision=value.get('revision',0)+1);write(scene,value)
    PENDING.add(scene.as_pointer())
    return {'targets':targets,'verified':True}


def record_render(scene,path):
    value=read(scene);targets=dict(value.get('targets',{}))
    targets['render_path']=str(path)
    targets['camera']=ref(scene.camera)
    value.update(targets=targets,revision=value.get('revision',0)+1)
    write(scene,value);PENDING.add(scene.as_pointer())


def show_render(window,live=False):
    from pathlib import Path
    scene=window.scene
    target=bpy.data.images.get('Render Result') if live else None
    if not live:
        path=Path(bpy.path.abspath(read(scene).get('targets',{}).get('render_path') or scene.render.filepath))
        if path.is_file() and path.suffix.lower() in {'.png','.jpg','.jpeg','.exr','.tif','.tiff','.webp'}:
            target=bpy.data.images.load(str(path),check_existing=True)
            stamp=path.stat().st_mtime_ns
            if target.get('fabric_render_stamp')!=str(stamp):
                target.reload();target['fabric_render_stamp']=str(stamp)
            target['fabric_render_preview']=True
    for area in window.screen.areas:
        if area.type=='IMAGE_EDITOR' and not area.spaces.active.use_image_pin:
            if area.spaces.active.image!=target:area.spaces.active.image=target;area.tag_redraw()
    if not live:trim_render_previews()


def trim_render_previews():
    # Completed render files remain on disk. Keep native image buffers bounded
    # while protecting every image currently displayed or used by scene data.
    displayed={space.image for screen in bpy.data.screens for area in screen.areas
               for space in area.spaces if space.type=='IMAGE_EDITOR' and space.image}
    unused=[image for image in bpy.data.images if image.get('fabric_render_preview') and image.users<=int(image.use_extra_user)
            and not image.use_fake_user and image not in displayed]
    for image in unused[:-2]:bpy.data.images.remove(image)


def capture(window,scene,screen,workspace,effective_targets=None):
    value=read(scene)
    if not value.get('targets'):return
    saved={'revision':value.get('revision',0),'properties':[], 'images':[], 'image_pins':[], 'shaders':[], 'filters':[], 'viewports':[]}
    saved['targets']=domain_targets(value,workspace) if effective_targets is None else effective_targets
    layer=scene.view_layers.get(window.view_layer.name) or scene.view_layers[0]
    obj=layer.objects.active
    saved['object']=ref(obj);saved['mode']=obj.mode if obj else 'OBJECT'
    material=obj.active_material if obj else None
    saved['material']=ref(material)
    node=material.node_tree.nodes.active if material and material.node_tree else None
    saved['paint_image']=ref(getattr(node,'image',None))
    saved['active_node']=node.name if node else None
    for area in screen.areas:
        space=area.spaces.active
        if area.type=='PROPERTIES':saved['properties'].append(space.context)
        elif area.type=='IMAGE_EDITOR':
            saved['images'].append(ref(space.image));saved['image_pins'].append(space.use_image_pin)
        elif area.type=='NODE_EDITOR':saved['shaders'].append(getattr(space,'shader_type',None))
        elif area.type in {'DOPESHEET_EDITOR','GRAPH_EDITOR'}:saved['filters'].append(space.dopesheet.show_only_selected)
        elif area.type=='VIEW_3D':
            saved['viewports'].append({'shading':space.shading.type,'overlays':space.overlay.show_overlays,
                                      'floor':space.overlay.show_floor,'ortho_grid':space.overlay.show_ortho_grid})
    states=value.setdefault('workspaces',{})
    if states.get(workspace)!=saved:states[workspace]=saved;write(scene,value)


def domain_targets(value,workspace):
    keys={'Rendering':('camera','render_path'),'Animation':('object','action')}.get(workspace,('object','material','image'))
    return {key:value.get('targets',{}).get(key) for key in keys}


def apply(window,allow_modes=True,follow_object=True,restore_editor_choices=True):
    start=time.perf_counter();scene=window.scene;screen=window.screen;name=window.workspace.name
    value=read(scene);targets=value.get('targets',{})
    if not targets:return
    saved=value.get('workspaces',{}).get(name,{})
    manual=bool(saved) and saved.get('targets')==domain_targets(value,name)
    obj=resolve(scene.objects,saved.get('object') if manual else targets.get('object'))
    material=resolve(bpy.data.materials,saved.get('material') if manual else targets.get('material'))
    image=resolve(bpy.data.images,targets.get('image'))
    specialized=name in {'Texture Paint','Shading','Animation','UV Editing','Sculpting','Modeling','Geometry Nodes'}
    if specialized and obj:
        # UI selection follows only when entering the relevant editor, never
        # while an agent temporarily edits a different conversation.
        current=window.view_layer.objects.active
        if current!=obj and not follow_object:return False
        if current and current!=obj and current.mode!='OBJECT':return False
        if not obj.hide_get(view_layer=window.view_layer):
            window.view_layer.objects.active=obj;obj.select_set(True,view_layer=window.view_layer)
        if material and material in [slot.material for slot in obj.material_slots]:
            obj.active_material_index=next(i for i,slot in enumerate(obj.material_slots) if slot.material==material)
        paint_image=resolve(bpy.data.images,saved.get('paint_image')) if manual else image
        if name in {'Texture Paint','Shading'} and paint_image and material and material.node_tree:
            node=material.node_tree.nodes.get(saved.get('active_node','')) if manual else next((node for node in material.node_tree.nodes if getattr(node,'image',None)==paint_image),None)
            if node:
                material.node_tree.nodes.active=node
                node.select=True
                for i,slot in enumerate(material.texture_paint_images):
                    if slot==paint_image:material.paint_active_slot=i;break
        if name=='Texture Paint' and obj.type=='MESH' and image and not bpy.app.background and allow_modes:
            mode=saved.get('mode','TEXTURE_PAINT') if manual else 'TEXTURE_PAINT'
            view=next((a for a in screen.areas if a.type=='VIEW_3D'),None)
            if view and obj.mode!=mode:
                with bpy.context.temp_override(window=window,area=view):
                    if bpy.ops.object.mode_set.poll():bpy.ops.object.mode_set(mode=mode)
    indices={'properties':0,'images':0,'shaders':0,'filters':0,'viewports':0}
    for area in screen.areas:
        space=area.spaces.active
        if area.type=='PROPERTIES':
            contexts=saved.get('properties',[]);i=indices['properties'];indices['properties']+=1
            if i<len(contexts):
                try:space.context=contexts[i]
                except TypeError:pass
            space.show_region_header=space.context!='FABRIC'
        elif area.type=='IMAGE_EDITOR':
            i=indices['images'];indices['images']+=1
            if restore_editor_choices and i<len(saved.get('image_pins',[])):
                if saved['image_pins'][i] and i<len(saved.get('images',[])):
                    pinned=resolve_image(saved['images'][i])
                    if pinned:space.image=pinned
                space.use_image_pin=saved['image_pins'][i]
            if space.use_image_pin:continue
            target=resolve_image(saved.get('images',[])[i]) if manual and i<len(saved.get('images',[])) else image
            if name in {'Texture Paint','UV Editing'}:
                space.image=target
            elif name=='Rendering':
                from . import native_render
                show_render(window,live=bpy.app.is_job_running('RENDER') and (scene in native_render.RENDERING_SCENES or native_render.current(scene) is not None))
        elif area.type=='NODE_EDITOR' and space.tree_type=='ShaderNodeTree' and not space.pin:
            i=indices['shaders'];indices['shaders']+=1
            previous=saved.get('shaders',[])
            space.shader_type=previous[i] if manual and i<len(previous) and previous[i] else 'OBJECT'
        elif area.type=='VIEW_3D':
            i=indices['viewports'];indices['viewports']+=1
            if i<len(saved.get('viewports',[])):
                display=saved['viewports'][i]
                space.shading.type=display['shading'];space.overlay.show_overlays=display['overlays']
                space.overlay.show_floor=display['floor'];space.overlay.show_ortho_grid=display['ortho_grid']
        if specialized and area.type in {'DOPESHEET_EDITOR','GRAPH_EDITOR'} and hasattr(space,'dopesheet'):
            i=indices['filters'];indices['filters']+=1
            if manual and i<len(saved.get('filters',[])):space.dopesheet.show_only_selected=saved['filters'][i]
            elif targets.get('action'):space.dopesheet.show_only_selected=True
        area.tag_redraw()
    METRICS['applications']+=1;METRICS['apply_seconds']+=time.perf_counter()-start
    return True


def capture_visible():
    from . import native_render
    if native_render.busy():return
    for window in bpy.context.window_manager.windows:
        if any(a.type in {'VIEW_3D','IMAGE_EDITOR','NODE_EDITOR'} for a in window.screen.areas):
            previous=LAST.get(window.as_pointer())
            if previous:
                try:capture(window,*previous[1:])
                except ReferenceError:pass


def tick():
    if bpy.context.window_manager.is_interface_locked:return
    done=set();blocked=set()
    rendering=bpy.app.is_job_running('RENDER')
    for window in bpy.context.window_manager.windows:
        if not any(a.type in {'VIEW_3D','IMAGE_EDITOR','NODE_EDITOR'} for a in window.screen.areas):continue
        if window.screen not in list(window.workspace.screens):continue
        identity=window.as_pointer();key=(window.scene.as_pointer(),window.screen.as_pointer(),window.workspace.name)
        previous=LAST.get(identity)
        pending=window.scene.as_pointer() in PENDING or identity in DEFERRED and not rendering
        if previous and previous[0]==key and not pending:continue
        if previous:
            try:capture(window,*previous[1:])
            except ReferenceError:pass
        entering=previous is None or previous[0]!=key
        if apply(window,allow_modes=not rendering,follow_object=entering,restore_editor_choices=entering) is False:
            blocked.add(window.scene.as_pointer());continue
        if rendering:DEFERRED.add(identity)
        else:DEFERRED.discard(identity)
        done.add(window.scene.as_pointer())
        LAST[identity]=(key,window.scene,window.screen,window.workspace.name,domain_targets(read(window.scene),window.workspace.name))
    PENDING.difference_update(done-blocked)


def reset():
    LAST.clear();PENDING.clear();TRACK.clear();DEFERRED.clear()


def describe(scene):
    value=read(scene);window=bpy.context.window
    visible=bool(window and window.scene==scene)
    result={'targets':value.get('targets',{}),'visible':visible,
            'state':'pending' if scene.as_pointer() in PENDING else 'ready'}
    if visible:
        obj=window.view_layer.objects.active;material=obj.active_material if obj else None
        node=material.node_tree.nodes.active if material and material.node_tree else None
        result.update(workspace=window.workspace.name,object=obj.name if obj else None,
                      material=material.name if material else None,paint_image=getattr(node,'image',None).name if getattr(node,'image',None) else None,
                      editors=[{'type':area.type,'image':area.spaces.active.image.name if area.spaces.active.image else None,
                                'pinned':area.spaces.active.use_image_pin} for area in window.screen.areas if area.type=='IMAGE_EDITOR'])
    return result
