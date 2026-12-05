# SPDX-License-Identifier: GPL-2.0-or-later
"""Standard Blender primitives for an authenticated cloud desktop session.

Only bpy operations live here. Fabric's workflows, helpers, model adapters and
skills are cloud-owned and are not imported into this public GUI.
"""
import base64
from contextlib import redirect_stdout, contextmanager
import hashlib
import io
import json
from pathlib import Path
import re
import bpy


@contextmanager
def context(scene, args=None):
    import fabric_ui
    if scene is None or scene.name not in bpy.data.scenes:
        raise ValueError('The conversation scene is no longer open.')
    window = bpy.context.window
    if window is None:raise ValueError('The native Blender window is unavailable.')
    previous = window.scene
    try:
        # A scene-only context override leaves the editor's view layer and
        # dependency graph bound to the other chat and can crash bpy operators.
        # Switch the actual window for this synchronous main-thread call, then
        # restore it before any event/network work or draw can run.
        if window.scene != scene:window.scene = scene
        with bpy.context.temp_override(**fabric_ui.view_context(args)):
            yield
    finally:
        try:
            if window.scene != previous and previous.name in bpy.data.scenes:window.scene = previous
        except ReferenceError:pass


def snapshot(scene):
    from . import view_host
    import fabric_ui
    native_only=fabric_ui.settings().view_mode!='SIMPLE' or bpy.context.scene!=scene
    with context(scene):return view_host.snapshot(native_only=native_only)


def focus(scene, args):
    with context(scene):
        name = args.get('object') or args.get('object_name') or args.get('name')
        obj = scene.objects.get(name) if isinstance(name, str) else bpy.context.object
        return {'object': obj.name, 'point': list(obj.matrix_world.translation)} if obj else None


def object_info(obj):
    value = {'name': obj.name, 'type': obj.type, 'location': list(obj.location),
             'rotation': list(obj.rotation_euler), 'scale': list(obj.scale),
             'dimensions': list(obj.dimensions), 'matrix_world': [list(row) for row in obj.matrix_world],
             'visible': not obj.hide_get(), 'selected': obj.select_get(),
             'materials': [m.name if m else None for m in getattr(obj.data, 'materials', [])]}
    if obj.type == 'MESH':
        value.update(vertices=len(obj.data.vertices), faces=len(obj.data.polygons))
    return value


def stage(args, image=False):
    import fabric_ui
    formats = {'glb', 'gltf', 'fbx', 'obj', 'abc', 'usd', 'usdz', 'png', 'jpg', 'jpeg', 'webp', 'exr', 'hdr'}
    extension = args.get('format') or {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}.get(args.get('mime'))
    if extension not in formats:raise ValueError('Unsupported staged asset format.')
    raw = base64.b64decode(args.get('base64', ''), validate=True)
    if not raw:raise ValueError('The cloud asset is empty.')
    folder = fabric_ui.STORE / 'cloud-assets'
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (hashlib.sha256(raw).hexdigest() + '.' + extension)
    if not path.exists():
        from .ui_commands import atomic_write
        atomic_write(path, raw)
    result = {'path': str(path), 'bytes': len(raw), 'format': extension}
    if image:
        loaded = bpy.data.images.load(str(path), check_existing=True)
        loaded.pack()
        result['image'] = loaded.name
    return result


def operator(name):
    if not isinstance(name, str) or not re.fullmatch(r'[a-z_]+\.[a-z_][a-z_0-9]*', name):
        raise ValueError('Use an operator name such as object.shade_smooth.')
    group, action = name.split('.')
    return getattr(getattr(bpy.ops, group), action)


def execute(name, args, scene):
    import fabric_ui
    with context(scene, args):
        if name in {'get_scene_info', 'get_object_info'}:
            target = args.get('object') or args.get('name') or args.get('object_name')
            objects = [scene.objects[target]] if target else list(scene.objects)
            return {'name': scene.name, 'objects': [object_info(obj) for obj in objects],
                    'frame': scene.frame_current, 'frame_start': scene.frame_start, 'frame_end': scene.frame_end,
                    'camera': scene.camera.name if scene.camera else None,
                    'render': {'width': scene.render.resolution_x, 'height': scene.render.resolution_y}}, False
        if name == 'blender_ui_info':
            return {'workspace': bpy.context.workspace.name if bpy.context.workspace else None,
                    'mode': bpy.context.mode,
                    'active_object': bpy.context.object.name if bpy.context.object else None,
                    'areas': [{'id': str(a.as_pointer()), 'type': a.type, 'ui_type': a.ui_type,
                               'regions': [r.type for r in a.regions]} for a in bpy.context.screen.areas] if bpy.context.screen else []}, False
        if name == 'blender_operator_info':
            rna = operator(args.get('operator')).get_rna_type()
            return {'description': rna.description, 'properties': [
                {'name': p.identifier, 'type': p.type, 'description': p.description,
                 **({'items': [i.identifier for i in p.enum_items]} if p.type == 'ENUM' else {})}
                for p in rna.properties if p.identifier != 'rna_type']}, False
        if name == 'blender_operator':
            op = operator(args.get('operator'))
            if not op.poll():raise ValueError('Operator is unavailable in this editor or mode. Inspect blender_ui_info.')
            result = op(**(args.get('properties') or {}))
            bpy.context.view_layer.update()
            return {'status': sorted(result)}, True
        if name == 'blender_ui':
            area = bpy.context.area
            if args.get('editor_type'):area.type = args['editor_type']
            if args.get('ui_type'):area.ui_type = args['ui_type']
            if args.get('properties_context'):area.spaces.active.context = args['properties_context']
            if args.get('object'):
                obj = scene.objects[args['object']]
                bpy.context.view_layer.objects.active = obj
                obj.select_set(True)
            if args.get('mode'):bpy.ops.object.mode_set(mode=args['mode'])
            if args.get('frame') is not None:scene.frame_set(int(args['frame']))
            return {'status': 'applied'}, True
        if name == 'execute_blender_code':
            code = args.get('code')
            if not isinstance(code, str) or not 0 < len(code) <= 64000:raise ValueError('Invalid Blender Python code.')
            if args.get('mode') == 'inspect':
                raise ValueError('This live executor does not run arbitrary Python in discard/inspect mode. Use get_scene_info or blender_ui_info for inspection, or mode=edit for intended native operations. Private Fabric helpers are cloud-owned; use standard bpy, bmesh and mathutils here.')
            import bmesh, mathutils
            scope = {'bpy': bpy, 'bmesh': bmesh, 'mathutils': mathutils, '__name__': '__fabric_cloud__'}
            stream = io.StringIO()
            # Mark before execution: a script can change the scene and then fail.
            with redirect_stdout(stream):exec(compile(code, '<Fabric Cloud Blender>', 'exec'), scope)
            bpy.context.view_layer.update()
            value = scope.get('result')
            try:json.dumps(value)
            except (TypeError, ValueError):value = str(value)
            return {'output': stream.getvalue()[-32000:], 'result': value}, True
        if name in {'capture_viewport', 'capture_view', 'get_viewport_screenshot'}:
            from .public_scene import capture_viewport
            folder = fabric_ui.STORE / 'cloud-assets'
            folder.mkdir(parents=True, exist_ok=True)
            return capture_viewport(folder), False
        if name == 'stage_asset':return stage(args), False
        if name == 'stage_image':return stage(args, image=True), False
        if name == 'import_asset':
            staged = stage(args)
            before = set(scene.objects)
            fmt = staged['format']
            if fmt in {'glb', 'gltf'}:bpy.ops.import_scene.gltf(filepath=staged['path'])
            elif fmt == 'fbx':bpy.ops.import_scene.fbx(filepath=staged['path'])
            elif fmt == 'obj':bpy.ops.wm.obj_import(filepath=staged['path'])
            else:raise ValueError('Native import currently supports GLB, glTF, FBX and OBJ.')
            added = [o.name for o in scene.objects if o not in before]
            return {'objects': added}, True
        if name == 'export_asset':
            folder = fabric_ui.STORE / 'cloud-assets'
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / 'export.glb'
            selected = list(bpy.context.selected_objects)
            try:
                if args.get('objects'):
                    for obj in scene.objects:obj.select_set(obj.name in args['objects'])
                bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_active_scene=True,
                                          use_selection=bool(args.get('selection_only') or args.get('objects')))
            finally:
                for obj in scene.objects:obj.select_set(obj in selected)
            return {'base64': base64.b64encode(path.read_bytes()).decode(), 'mime': 'model/gltf-binary', 'name': 'scene.glb'}, False
        raise ValueError('Unsupported desktop primitive: ' + str(name) + '. Use the generic native bpy/operator tools; Fabric workflows and helpers must execute on the cloud.')
