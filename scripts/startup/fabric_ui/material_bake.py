# SPDX-License-Identifier: GPL-2.0-or-later
"""Disposable Cycles texture baking for the Simple renderer, never the live scene.

The host only fingerprints, starts a separate Blender, and polls its result. The
worker opens a private .blend copy and exports PBR textures embedded in a GLB.
"""
from array import array
import atexit
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import traceback

import bpy

VERSION = 2
RESOLUTION = 1024
JOBS = {}
CURRENT = None
# These straightforward node chains already survive the normal glTF exporter.
PORTABLE_NODES = {'ShaderNodeOutputMaterial', 'ShaderNodeBsdfPrincipled',
                  'ShaderNodeTexImage', 'ShaderNodeUVMap', 'ShaderNodeNormalMap',
                  'ShaderNodeSeparateColor', 'ShaderNodeSeparateRGB', 'NodeReroute', 'NodeFrame'}


def needs_bake(material):
    return bool(material and material.use_nodes and material.node_tree and
                any(node.bl_idname not in PORTABLE_NODES for node in material.node_tree.nodes))


def targets(scene):
    return [obj for obj in scene.objects if obj.type == 'MESH' and not obj.hide_get()
            and len(obj.data.polygons) and any(needs_bake(slot.material) for slot in obj.material_slots)]


def _value(value):
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, bpy.types.Image):
        path = Path(bpy.path.abspath(value.filepath, library=value.library)) if value.filepath else None
        stat = path.stat() if path and path.is_file() else None
        result = [value.name, value.source, list(value.size), value.colorspace_settings.name,
                  str(path), (stat.st_mtime_ns, stat.st_size) if stat else None]
        if value.packed_file:
            result.append(hashlib.sha256(value.packed_file.data).hexdigest())
        if value.is_dirty or value.source == 'GENERATED':
            pixels = array('f', [0]) * len(value.pixels)
            value.pixels.foreach_get(pixels)
            result.append(hashlib.sha256(pixels).hexdigest())
        return result
    if isinstance(value, bpy.types.Object):
        return [value.name, [list(row) for row in value.matrix_world]]
    if isinstance(value, bpy.types.ID):
        return value.name_full
    try:
        return list(value)
    except TypeError:
        return None


def _tree(tree, seen):
    if tree.as_pointer() in seen:
        return tree.name
    seen = seen | {tree.as_pointer()}
    nodes = []
    for node in tree.nodes:
        props = {}
        for prop in node.bl_rna.properties:
            if prop.identifier in {'name', 'label', 'location', 'width', 'height', 'dimensions',
                                   'select', 'show_options', 'show_preview', 'show_texture', 'hide',
                                   'color', 'use_custom_color', 'rna_type'}:
                continue
            if prop.type in {'BOOLEAN', 'INT', 'FLOAT', 'STRING', 'ENUM'}:
                props[prop.identifier] = _value(getattr(node, prop.identifier))
        for name in ('image', 'object'):
            if hasattr(node, name):
                props[name] = _value(getattr(node, name))
        if hasattr(node, 'color_ramp'):
            ramp = node.color_ramp
            props['ramp'] = [ramp.color_mode, ramp.hue_interpolation, ramp.interpolation,
                             [[e.position, list(e.color)] for e in ramp.elements]]
        if hasattr(node, 'mapping'):
            mapping = node.mapping
            props['curves'] = [[[p.location[:], p.handle_type] for p in c.points] for c in mapping.curves]
        if getattr(node, 'node_tree', None):
            props['group'] = _tree(node.node_tree, seen)
        nodes.append([node.name, node.bl_idname, props,
                      [[s.identifier, _value(s.default_value)] for s in node.inputs if hasattr(s, 'default_value')],
                      [[s.identifier, _value(s.default_value)] for s in node.outputs if hasattr(s, 'default_value')]])
    return [nodes, [[l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier]
                    for l in tree.links]]


def surface_signature(scene):
    """Include shader edits, groups, image painting/reloads and material assignments."""
    materials = {}
    objects = []
    for obj in scene.objects:
        if obj.type != 'MESH':
            continue
        slots = []
        for slot in obj.material_slots:
            mat = slot.material
            slots.append(mat.name_full if mat else None)
            if mat and mat.name_full not in materials:
                materials[mat.name_full] = [list(mat.diffuse_color), getattr(mat, 'roughness', .5),
                    getattr(mat, 'metallic', 0), mat.use_nodes,
                    getattr(mat, 'surface_render_method', ''), mat.use_backface_culling,
                    _tree(mat.node_tree, set()) if mat.use_nodes and mat.node_tree else None]
        modifiers = []
        for modifier in obj.modifiers:
            props = {}
            for prop in modifier.bl_rna.properties:
                if prop.type in {'BOOLEAN', 'INT', 'FLOAT', 'STRING', 'ENUM'} or prop.identifier in {'object', 'texture', 'node_group'}:
                    props[prop.identifier] = _value(getattr(modifier, prop.identifier))
            # Geometry Nodes supports ID properties; Armature and many other
            # native modifiers do not. Their RNA values above are sufficient.
            if modifier.type == 'NODES':
                props['inputs'] = {k: _value(v) for k, v in modifier.items()}
            group = getattr(modifier, 'node_group', None)
            if group:
                props['node_group'] = _tree(group, set())
            modifiers.append([modifier.type, props])
        objects.append([obj.name, slots, modifiers])
    from .scene_transfer import animation_signature
    return hashlib.sha256(json.dumps([materials, objects, scene.frame_current, animation_signature(scene)], sort_keys=True,
                                     default=str).encode()).hexdigest()


def _images(scene):
    images = {}
    seen = set()
    def visit(tree):
        if tree.as_pointer() in seen:
            return
        seen.add(tree.as_pointer())
        for node in tree.nodes:
            image = getattr(node, 'image', None)
            if image:
                images[image.name] = image
            if getattr(node, 'node_tree', None):
                visit(node.node_tree)
    for obj in scene.objects:
        for slot in obj.material_slots:
            if slot.material and slot.material.use_nodes:
                visit(slot.material.node_tree)
    return images


def _save_unsaved_images(scene, folder):
    # .blend libraries do not retain uncommitted texture painting. Send the
    # current buffers as private sidecars without saving/packing the live images.
    manifest = []
    for image in _images(scene).values():
        if image.source == 'GENERATED' or image.is_dirty:
            pixels = array('f', [0]) * len(image.pixels)
            image.pixels.foreach_get(pixels)
            name = hashlib.sha256(image.name.encode()).hexdigest() + '.pixels'
            with (folder / name).open('wb') as output:
                pixels.tofile(output)
            manifest.append({'name': image.name, 'file': name, 'size': list(image.size),
                             'colorspace': image.colorspace_settings.name, 'count': len(pixels)})
    _write(folder / 'images.json', manifest)


def _restore_unsaved_images(folder):
    for item in json.loads((folder / 'images.json').read_text()):
        image = bpy.data.images.get(item['name'])
        if image:
            pixels = array('f')
            with (folder / item['file']).open('rb') as source:
                pixels.fromfile(source, item['count'])
            if list(image.size) != item['size']:
                image.scale(*item['size'])
            image.colorspace_settings.name = item['colorspace']
            image.pixels.foreach_set(pixels)
            image.pack()


def _write(path, value):
    temp = path.with_suffix('.partial')
    temp.write_text(json.dumps(value))
    temp.replace(path)


def shutdown():
    global CURRENT
    for job in JOBS.values():
        process = job.get('process')
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        if job.get('log') and not job['log'].closed:
            job['log'].close()
        job['process'] = None
    CURRENT = None


atexit.register(shutdown)


def _read_status(folder):
    try:
        return json.loads((folder / 'status.json').read_text())
    except (OSError, ValueError):
        return {'state': 'idle'}


def state(key, root):
    """Return small status messages; no Blender operations or waiting here."""
    folder = Path(root) / 'material-bakes' / key
    job = JOBS.get(key)
    if job and job.get('process'):
        process = job['process']
        if process.poll() is None and time.monotonic() - job['started'] > 600:
            process.terminate()
            _write(folder / 'status.json', {'state': 'failed', 'message': 'Material baking timed out.'})
        if process.poll() is not None:
            job['log'].close()
            job['process'] = None
            source = folder / 'source.blend'
            source.unlink(missing_ok=True)
            if not (folder / 'result.glb').is_file() and _read_status(folder).get('state') != 'failed':
                _write(folder / 'status.json', {'state': 'failed',
                    'message': 'Material baking failed. The original preview is still available.'})
    result = _read_status(folder)
    if result.get('state') == 'baking' and (not job or not job.get('process')):
        return {'state': 'idle'}  # A previous app run ended before the bake completed.
    return result


def request(scene, source, revision, root):
    """Start at most one isolated bake. Cache is bounded and content addressed."""
    global CURRENT
    if not targets(scene):
        return None, {'state': 'unneeded'}
    key = hashlib.sha256(f'{VERSION}:{RESOLUTION}:{bpy.app.version_string}:{revision}'.encode()).hexdigest()
    status = state(key, root)
    folder = Path(root) / 'material-bakes' / key
    if status['state'] == 'ready' and (folder / 'result.glb').is_file():
        return key, status
    if status['state'] in {'baking', 'failed'}:
        return key, status
    # Superseded geometry/materials must never overwrite the latest scene.
    if CURRENT and CURRENT != key:
        shutdown()
    folder.mkdir(parents=True, exist_ok=True)
    import shutil
    shutil.copy2(source, folder / 'source.blend')
    _save_unsaved_images(scene, folder)
    _write(folder / 'status.json', {'state': 'baking', 'message': 'Preparing materials…', 'progress': 0})
    log = (folder / 'worker.log').open('w')
    env = dict(os.environ, FABRIC_MATERIAL_BAKE_WORKER='1')
    try:
        process = subprocess.Popen([bpy.app.binary_path, '--background', '--factory-startup',
            '--disable-autoexec', '--threads', '4', str(folder / 'source.blend'), '--python-exit-code', '1',
            '--python', str(Path(__file__).resolve()), '--', str(folder), scene.name, str(RESOLUTION)],
            stdout=log, stderr=subprocess.STDOUT, env=env)
    except OSError as error:
        log.close()
        status = {'state': 'failed', 'message': 'Could not start material baking: ' + str(error)}
        _write(folder / 'status.json', status)
        return key, status
    JOBS[key] = {'process': process, 'log': log, 'started': time.monotonic()}
    CURRENT = key
    # Keep eight previews. Private source files are removed when workers exit.
    for old in sorted(folder.parent.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)[8:]:
        if old.is_dir() and old != folder:
            shutil.rmtree(old, ignore_errors=True)
    return key, state(key, root)


def result_path(key, root):
    return Path(root) / 'material-bakes' / key / 'result.glb'


# Worker-only helpers. All changes below occur in a disposable Blender process.
def _copy_groups(tree, copies):
    for node in tree.nodes:
        group = getattr(node, 'node_tree', None)
        if group:
            pointer = group.as_pointer()
            if pointer not in copies:
                copies[pointer] = group.copy()
                _copy_groups(copies[pointer], copies)
            node.node_tree = copies[pointer]


def _emission_channel(tree, channel, seen):
    """Retain native masks/color corrections and Mix Shader factors, without light."""
    if tree.as_pointer() in seen:
        return
    seen.add(tree.as_pointer())
    if any(node.bl_idname == 'ShaderNodeShaderToRGB' for node in tree.nodes):
        raise RuntimeError('Shader to RGB requires Eevee and cannot be baked with Cycles.')
    for node in list(tree.nodes):
        if getattr(node, 'node_tree', None):
            _emission_channel(node.node_tree, channel, seen)
        shader = next((s for s in node.outputs if s.type == 'SHADER'), None)
        if shader is None or node.type in {'MIX_SHADER', 'ADD_SHADER', 'GROUP', 'GROUP_INPUT', 'GROUP_OUTPUT', 'REROUTE'}:
            continue
        if node.type not in {'BSDF_PRINCIPLED', 'BSDF_DIFFUSE', 'BSDF_GLOSSY', 'BSDF_ANISOTROPIC',
                             'BSDF_GLASS', 'BSDF_REFRACTION', 'BSDF_TRANSLUCENT', 'BSDF_SHEEN',
                             'BSDF_HAIR', 'BSDF_HAIR_PRINCIPLED', 'EMISSION', 'BSDF_TRANSPARENT', 'HOLDOUT'}:
            raise RuntimeError('Unsupported surface shader: ' + node.bl_label)
        if node.type == 'BSDF_HAIR_PRINCIPLED' and getattr(node, 'parametrization', 'COLOR') != 'COLOR':
            raise RuntimeError('Melanin-based strand shaders require a mesh material preview.')
        source = None
        default = 0.0
        if channel == 'color':
            source = None if node.type == 'EMISSION' else node.inputs.get('Base Color') or node.inputs.get('Color')
            default = 0.0 if node.type == 'EMISSION' else .8
        elif channel == 'roughness':
            source = node.inputs.get('Roughness')
            default = .5
        elif channel == 'metallic':
            source = node.inputs.get('Metallic')
            default = 1.0 if node.type in {'BSDF_GLOSSY', 'BSDF_ANISOTROPIC'} else 0.0
        elif channel == 'alpha':
            source = node.inputs.get('Alpha')
            default = 0.0 if node.type in {'BSDF_TRANSPARENT', 'HOLDOUT'} else 1.0
        elif channel == 'emission':
            source = node.inputs.get('Emission Color') if node.type == 'BSDF_PRINCIPLED' else node.inputs.get('Color') if node.type == 'EMISSION' else None
        replacement = tree.nodes.new('ShaderNodeEmission')
        if source is not None:
            if source.is_linked:
                tree.links.new(source.links[0].from_socket, replacement.inputs['Color'])
            else:
                value = source.default_value
                replacement.inputs['Color'].default_value = (value, value, value, 1) if isinstance(value, (int, float)) else value
        else:
            replacement.inputs['Color'].default_value = (default, default, default, 1)
        if channel == 'emission':
            strength = node.inputs.get('Emission Strength') or node.inputs.get('Strength')
            if strength and strength.is_linked:
                tree.links.new(strength.links[0].from_socket, replacement.inputs['Strength'])
            elif strength:
                replacement.inputs['Strength'].default_value = strength.default_value
        for link in list(shader.links):
            tree.links.new(replacement.outputs[0], link.to_socket)
        tree.nodes.remove(node)


def _has_input(tree, name):
    return any((node.inputs.get(name) is not None and node.inputs[name].is_linked)
               or (getattr(node, 'node_tree', None) and _has_input(node.node_tree, name)) for node in tree.nodes)


def _has_transparency(tree):
    return any(node.type in {'BSDF_TRANSPARENT', 'HOLDOUT'} or
               (node.inputs.get('Alpha') is not None and (node.inputs['Alpha'].is_linked or
                                                        node.inputs['Alpha'].default_value < .999)) or
               (getattr(node, 'node_tree', None) and _has_transparency(node.node_tree)) for node in tree.nodes)


def _has_emission(tree):
    return any(node.type == 'EMISSION' or (node.type == 'BSDF_PRINCIPLED' and
        (node.inputs['Emission Strength'].is_linked or node.inputs['Emission Strength'].default_value > 0) and
        (node.inputs['Emission Color'].is_linked or max(node.inputs['Emission Color'].default_value[:3]) > 0))
        or (getattr(node, 'node_tree', None) and _has_emission(node.node_tree)) for node in tree.nodes)


def _bind_source_uv(tree,name,seen):
    if not name or tree.as_pointer() in seen:return
    seen.add(tree.as_pointer())
    source=None
    for node in list(tree.nodes):
        if getattr(node,'node_tree',None):_bind_source_uv(node.node_tree,name,seen)
        if node.type in {'UVMAP','NORMAL_MAP'} and not node.uv_map:node.uv_map=name
        sockets=[]
        if node.type=='TEX_IMAGE' and not node.inputs['Vector'].is_linked:sockets.append(node.inputs['Vector'])
        if node.type=='TEX_COORD':
            sockets.extend(link.to_socket for link in list(node.outputs['UV'].links))
        if sockets:
            if source is None:source=tree.nodes.new('ShaderNodeUVMap');source.uv_map=name
            for socket in sockets:tree.links.new(source.outputs['UV'],socket)


def _bake_object(scene, obj, folder, resolution, report):
    if obj.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='DESELECT')
    obj.hide_set(False)
    obj.hide_render = False
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    # Mesh data is private already, but linked objects need independent atlases.
    if obj.data.users>1:obj.data = obj.data.copy()
    source_uv=next((layer.name for layer in obj.data.uv_layers if layer.active_render),None)
    uv = obj.data.uv_layers.new(name='Fabric Simple UV')
    # Attribute RNA pointers do not survive edit-mode/custom-data reallocations.
    uv_name=str(uv.name)
    obj.data.uv_layers.active = uv
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(island_margin=.02)
    bpy.ops.object.mode_set(mode='OBJECT')
    originals = [slot.material for slot in obj.material_slots]
    if not originals:
        return
    # Source textures keep their original render UV; bake targets use uv_layer.
    obj.data.uv_layers[source_uv or uv_name].active_render = True
    normal = any(m and m.use_nodes and _has_input(m.node_tree, 'Normal') for m in originals)
    emission = any(m and m.use_nodes and _has_emission(m.node_tree) for m in originals)
    opacity = any(m and m.use_nodes and _has_transparency(m.node_tree) for m in originals)
    channels = ['color', 'roughness', 'metallic'] + (['alpha'] if opacity else []) + (['normal'] if normal else []) + (['emission'] if emission else [])
    images = {}
    for channel in channels:
        report(channel, channels)
        image = bpy.data.images.new('Simple ' + channel, width=resolution, height=resolution, alpha=True, float_buffer=True)
        image.colorspace_settings.name = 'sRGB' if channel in {'color', 'emission'} else 'Non-Color'
        copies = []
        groups = {}
        converted = set()
        try:
            for index, original in enumerate(originals):
                material = original.copy() if original else bpy.data.materials.new('Simple empty slot')
                material.use_nodes = True
                if original and not original.use_nodes:
                    material.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = original.diffuse_color
                _copy_groups(material.node_tree, groups)
                _bind_source_uv(material.node_tree,source_uv,set())
                if channel != 'normal':
                    _emission_channel(material.node_tree, channel, converted)
                target = material.node_tree.nodes.new('ShaderNodeTexImage')
                target.image = image
                material.node_tree.nodes.active = target
                for node in material.node_tree.nodes:
                    node.select = node == target
                copies.append(material)
                obj.material_slots[index].material = material
            obj.data.uv_layers[uv_name if channel=='normal' else source_uv or uv_name].active_render=True
            result = bpy.ops.object.bake(type='NORMAL' if channel == 'normal' else 'EMIT',
                uv_layer=uv_name, margin=12, use_clear=True, use_selected_to_active=False,
                normal_space='TANGENT')
            if 'FINISHED' not in result:
                raise RuntimeError('Could not bake ' + channel)
            images[channel] = image
        finally:
            for index, material in enumerate(originals):
                obj.material_slots[index].material = material
            for material in copies:
                bpy.data.materials.remove(material)
            for tree in groups.values():
                bpy.data.node_groups.remove(tree)
    # Emission bake alpha is always opaque; put the independently baked opacity
    # into baseColor alpha so glTF and the renderer use the same cutout/mask.
    color = array('f', [0]) * len(images['color'].pixels)
    alpha = array('f', [0]) * len(color) if opacity else None
    images['color'].pixels.foreach_get(color)
    if opacity:
        images['alpha'].pixels.foreach_get(alpha)
    for index in range(3, len(color), 4):
        color[index] = max(0, min(1, alpha[index - 3])) if opacity else 1
        # Blender float image buffers use associated RGB even when the PNG
        # file is straight-alpha. Saving will divide by this opacity again.
        for component in range(index - 3, index):
            color[component] *= color[index]
    images['color'].alpha_mode = 'STRAIGHT'
    images['color'].pixels.foreach_set(color)
    material = bpy.data.materials.new(obj.name + ' · Simple baked')
    material.use_nodes = True
    material.surface_render_method = 'DITHERED'
    tree = material.node_tree
    shader = tree.nodes.get('Principled BSDF')
    coordinate = tree.nodes.new('ShaderNodeUVMap')
    coordinate.uv_map = uv_name
    emission_strength = 1.0
    for channel, image in images.items():
        if channel == 'alpha':
            bpy.data.images.remove(image)
            continue
        if channel == 'emission':
            pixels = array('f', [0]) * len(image.pixels)
            image.pixels.foreach_get(pixels)
            emission_strength = max(1.0, max(pixels))
            if emission_strength > 1:
                for index in range(len(pixels)):
                    if index % 4 != 3:
                        pixels[index] /= emission_strength
                image.pixels.foreach_set(pixels)
        image.file_format = 'PNG'
        image.filepath_raw = str(folder / (hashlib.sha256(obj.name.encode()).hexdigest()[:12] + '-' + channel + '.png'))
        image.save()
        node = tree.nodes.new('ShaderNodeTexImage')
        node.image = image
        tree.links.new(coordinate.outputs['UV'], node.inputs['Vector'])
        if channel == 'normal':
            normal_node = tree.nodes.new('ShaderNodeNormalMap')
            normal_node.uv_map = uv_name
            tree.links.new(node.outputs['Color'], normal_node.inputs['Color'])
            tree.links.new(normal_node.outputs['Normal'], shader.inputs['Normal'])
        else:
            socket = {'color': 'Base Color', 'roughness': 'Roughness', 'metallic': 'Metallic', 'emission': 'Emission Color'}[channel]
            tree.links.new(node.outputs['Color'], shader.inputs[socket])
            if channel == 'color' and opacity:
                tree.links.new(node.outputs['Alpha'], shader.inputs['Alpha'])
            if channel == 'emission':
                shader.inputs['Emission Strength'].default_value = emission_strength
    # Set the tangent basis to the atlas used by the normal map.
    obj.data.uv_layers[uv_name].active_render = True
    obj.data.materials.clear()
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.material_index = 0


def worker(folder, scene_name, resolution):
    folder = Path(folder)
    scene = bpy.data.scenes[scene_name]
    if bpy.context.window:
        bpy.context.window.scene = scene
    _restore_unsaved_images(folder)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 1
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.use_clear = True
    objects = targets(scene)
    warnings = []
    try:
        for index, obj in enumerate(objects):
            original_mesh = obj.data
            original_uvs={layer.name for layer in obj.data.uv_layers}
            original_render=next((layer.name for layer in obj.data.uv_layers if layer.active_render),None)
            originals = [slot.material for slot in obj.material_slots]
            try:
                def report(channel, channels):
                    progress = (index + channels.index(channel) / len(channels)) / max(1, len(objects))
                    _write(folder / 'status.json', {'state': 'baking', 'message': 'Preparing materials · ' + obj.name,
                           'progress': progress})
                _bake_object(scene, obj, folder, resolution, report)
            except Exception as error:
                traceback.print_exc()
                if obj.mode != 'OBJECT':
                    bpy.ops.object.mode_set(mode='OBJECT')
                obj.data = original_mesh
                for layer in list(obj.data.uv_layers):
                    if layer.name not in original_uvs:obj.data.uv_layers.remove(layer)
                if original_render:obj.data.uv_layers[original_render].active_render=True
                for slot, original in zip(obj.material_slots, originals):
                    slot.material = original
                warnings.append(obj.name + ': ' + str(error))
        output = folder / 'result.partial.glb'
        from fabric_ui.scene_transfer import export_gltf
        export_gltf(output, scene)
        output.replace(folder / 'result.glb')
        _write(folder / 'status.json', {'state': 'ready', 'progress': 1, 'objects': len(objects), 'warnings': warnings,
            'message': 'Some materials could not be baked.' if warnings else 'Materials ready'})
    except Exception as error:
        traceback.print_exc()
        _write(folder / 'status.json', {'state': 'failed', 'message': str(error)})
        raise


if __name__ == '__main__' and '--' in sys.argv:
    worker(*sys.argv[sys.argv.index('--') + 1:][:2], int(sys.argv[-1]))
