# SPDX-License-Identifier: GPL-2.0-or-later
"""Visible scene exports retain hidden rig dependencies and evaluated animation."""
from contextlib import contextmanager
import hashlib
from array import array
import bpy


@contextmanager
def export_selection(scene):
    layer=bpy.context.view_layer
    visible={obj for obj in scene.objects if obj.visible_get(view_layer=layer)}
    included=set(visible)
    for obj in list(visible):
        if obj.type=='MESH':
            rig=obj.find_armature()
            if rig:included.add(rig)
        parent=obj.parent
        while parent:
            included.add(parent);parent=parent.parent
    # A hidden rig still owns the visible mesh's deformation and animation.
    for obj in list(included):
        parent=obj.parent
        while parent:
            included.add(parent);parent=parent.parent
    saved=[(obj,obj.select_get(),obj.hide_get(),obj.hide_viewport) for obj in scene.objects]
    active=layer.objects.active
    frame,subframe=scene.frame_current,scene.frame_subframe
    try:
        for obj,_,_,_ in saved:
            if obj in included:
                obj.hide_viewport=False
                obj.hide_set(False)
            if obj.name in layer.objects:obj.select_set(obj in included)
        layer.update()
        yield included
    finally:
        scene.frame_set(frame,subframe=subframe)
        for obj,selected,hidden,viewport in saved:
            if obj.name in layer.objects:
                obj.select_set(selected)
                obj.hide_set(hidden)
            obj.hide_viewport=viewport
        layer.objects.active=active
        layer.update()


def export_gltf(path, scene=None, format='GLB', preview=True):
    scene=scene or bpy.context.scene
    with export_selection(scene):
        return bpy.ops.export_scene.gltf(filepath=str(path),export_format=format,
            use_active_scene=True,use_selection=True,use_visible=False,
            export_animations=True,export_animation_mode='SCENE' if preview else 'ACTIONS',
            export_frame_range=bool(preview),export_force_sampling=True)


def animation_signature(scene):
    """Invalidate cached previews when an action, NLA binding or pose changes."""
    digest=hashlib.sha256();actions=set()
    for obj in scene.objects:
        owners=[obj,getattr(obj.data,'shape_keys',None)]
        for owner in owners:
            data=getattr(owner,'animation_data',None)
            if not data:continue
            digest.update(repr((obj.name,getattr(data,'use_nla',False))).encode())
            if data.action:actions.add(data.action);digest.update(data.action.name.encode())
            for track in data.nla_tracks:
                digest.update(repr((track.name,track.mute,track.is_solo)).encode())
                for strip in track.strips:
                    if strip.action:actions.add(strip.action)
                    digest.update(repr((strip.name,strip.frame_start,strip.frame_end,strip.action_frame_start,
                        strip.action_frame_end,strip.scale,strip.repeat,strip.influence,strip.blend_type,strip.mute)).encode())
    for action in sorted(actions,key=lambda a:a.name):
        digest.update(action.name.encode())
        curves=list(getattr(action,'fcurves',[]))
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip,'channelbags',[]):curves.extend(bag.fcurves)
        for curve in curves:
            digest.update(repr((curve.data_path,curve.array_index,curve.extrapolation)).encode())
            for field in ('co','handle_left','handle_right'):
                values=array('f',[0])*(len(curve.keyframe_points)*2)
                curve.keyframe_points.foreach_get(field,values);digest.update(values.tobytes())
            digest.update(repr([(p.interpolation,p.easing) for p in curve.keyframe_points]).encode())
    return digest.hexdigest()
