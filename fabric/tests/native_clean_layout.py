"""Headless check of the actual native layout builder. Never use the live profile."""
import bpy
import json
import uuid

scene = bpy.context.scene
objects = tuple(scene.objects)
selection = tuple(bpy.context.selected_objects)
active = bpy.context.view_layer.objects.active
workspace = bpy.context.workspace
old_screen = bpy.context.screen
factory = next(area.spaces.active for area in old_screen.areas if area.type == 'VIEW_3D')
name = '.Clean Layout Test-' + uuid.uuid4().hex[:8]
assert 'FINISHED' in bpy.ops.screen.fabric_blender_layout(name=name)
screen = bpy.data.screens[name]
assert sorted(area.type for area in screen.areas) == ['DOPESHEET_EDITOR', 'OUTLINER', 'PROPERTIES', 'VIEW_3D']
assert any(area.type == 'DOPESHEET_EDITOR' and area.ui_type == 'TIMELINE' for area in screen.areas)
view = next(area.spaces.active for area in screen.areas if area.type == 'VIEW_3D')
assert view.show_gizmo and view.show_region_toolbar
assert view.region_3d.view_perspective == 'PERSP'
assert (view.region_3d.view_rotation - factory.region_3d.view_rotation).magnitude < 1e-5, (tuple(view.region_3d.view_rotation), tuple(factory.region_3d.view_rotation))
assert abs(view.region_3d.view_distance - factory.region_3d.view_distance) < 1e-5
properties = next(area for area in screen.areas if area.type == 'PROPERTIES')
rail = next(region for region in properties.regions if region.type == 'NAVIGATION_BAR')
assert rail.alignment == 'LEFT'
assert bpy.context.scene == scene and tuple(scene.objects) == objects
assert tuple(bpy.context.selected_objects) == selection
assert bpy.context.view_layer.objects.active == active
assert bpy.context.workspace == workspace and bpy.context.screen == old_screen
print('NATIVE_CLEAN_LAYOUT_PASS', json.dumps({'areas': [area.type for area in screen.areas],
    'timeline': True, 'native_gizmo': True, 'same_scene': True, 'same_selection': True}))
