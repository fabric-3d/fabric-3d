# SPDX-License-Identifier: GPL-2.0-or-later
"""Temporary, scene-scoped Cloud previews. No Blender object or mesh datablock."""
import base64
import threading
from uuid import UUID

from . import cloud_sessions

_watchers = {}
_lock = threading.Lock()
_draw = {}
_handlers = []


def decode(value):
    import numpy as np
    scale = value['scale']
    if scale not in (12, 24, 40, 64):
        raise ValueError('Unexpected display scale')
    def array(key, dtype, limit):
        data = value[key]['base64']
        if len(data) > limit:
            raise ValueError('Display buffer exceeds limit')
        return np.frombuffer(base64.b64decode(data, validate=True), dtype=dtype).reshape(-1, 3)
    points = array('positions', 'i1', 96000).astype('f4') / scale
    faces = array('triangles', '<u2', 384000).astype('i4')
    if not faces.size or faces.max() >= len(points) or np.abs(points).max() > 1:
        raise ValueError('Invalid display geometry')
    a, b, c = points[faces].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-8)
    light = np.clip(.46 + normal @ [-.31, -.36, .49], .18, 1.)
    colors = np.ones((len(faces), 4), dtype='f4')
    colors[:, :3] = light[:, None] * [.77, .84, .91]
    return points[faces.ravel()], colors.repeat(3, axis=0)


def visible():
    import bpy
    scene = bpy.context.scene
    return [entry for (owner, _), items in _draw.items()
            if scene == owner.scene and scene.get('fabric_simple_id') == owner.args.get('sceneId')
            and not owner.stopped.is_set() and not owner.detached.is_set()
            for entry in items.values()]


def draw_models():
    import bpy
    import gpu
    from gpu_extras.batch import batch_for_shader
    entries = visible()
    if not entries:
        return
    view = bpy.context.region_data
    if not view:
        return
    shader = gpu.shader.from_builtin('SMOOTH_COLOR')
    test, mask = gpu.state.depth_test_get(), gpu.state.depth_mask_get()
    try:
        gpu.state.depth_test_set('LESS_EQUAL')
        gpu.state.depth_mask_set(True)
        for index, entry in enumerate(entries):
            if entry[1] is None:
                points, colors = entry[0]
                entry[1] = batch_for_shader(shader, 'TRIS', {'pos': points, 'color': colors})
            with gpu.matrix.push_pop():
                gpu.matrix.translate(view.view_location)
                gpu.matrix.scale_uniform(min(2.4, view.view_distance * .6) / max(1., len(entries) * .66))
                gpu.matrix.translate(((index - (len(entries)-1)/2) * 1.12, 0, 0))
                shader.bind()
                entry[1].draw(shader)
    finally:
        gpu.state.depth_mask_set(mask)
        gpu.state.depth_test_set(test)


def draw_label():
    import blf
    if visible():
        blf.position(0, 32, 44, 0)
        blf.size(0, 16)
        blf.color(0, .98, .98, .98, 1)
        blf.draw(0, 'Preview  ·  Still building')


def update(key, values):
    import bpy
    if values:
        previous = _draw.get(key, {})
        _draw[key] = {k: previous.get(k, [data, None]) for k, data in values.items()}
        if not _handlers:
            for callback, stage in ((draw_models, 'POST_VIEW'), (draw_label, 'POST_PIXEL')):
                _handlers.append(bpy.types.SpaceView3D.draw_handler_add(callback, (), 'WINDOW', stage))
    else:
        _draw.pop(key, None)
        if not _draw:
            while _handlers:
                bpy.types.SpaceView3D.draw_handler_remove(_handlers.pop(), 'WINDOW')
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


def watch(owner, identifier, direct=False):
    try:
        job = str(UUID(str(identifier)))
    except ValueError:
        return
    key = (owner, job)
    with _lock:
        if key in _watchers:
            _watchers[key].set()
            return
        wake = _watchers[key] = threading.Event()

    def poll():
        known = {}
        try:
            while not owner.stopped.is_set() and not owner.detached.is_set():
                wake.clear()
                response = owner.client.request('/v1/jobs/' + job + '/preview?known=' + ','.join(known), timeout=6)
                if response['status'] not in {'queued', 'running'}:
                    break
                if not direct and not response['building'] and not wake.is_set():
                    break
                current = {k: known[k] for k in response['active'] if k in known}
                for token, value in response['previews'].items():
                    current[UUID(hex=token).hex] = decode(value)
                with _lock:
                    if _watchers.get(key) is not wake:
                        return
                    if current.keys() != known.keys():
                        cloud_sessions.on_main(lambda values=current: update(key, values))
                known = current
                wake.wait(1.25)
        except Exception:
            # A display error cannot interrupt or resubmit Cloud work.
            pass
        finally:
            with _lock:
                if _watchers.get(key) is wake:
                    del _watchers[key]
                    cloud_sessions.on_main(lambda: update(key, {}))

    threading.Thread(target=poll, daemon=True, name='FabricPreview').start()


def close(owner=None, job=None, *, shutdown=False):
    with _lock:
        for key in list(_watchers):
            if (owner is None or key[0] is owner) and (job is None or key[1] == job):
                _watchers.pop(key).set()
                if not shutdown:
                    cloud_sessions.on_main(lambda key=key: update(key, {}))
    if shutdown:
        for key in list(_draw):
            update(key, {})
