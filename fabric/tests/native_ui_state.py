"""Native UI registration and full .blend editor persistence in an isolated profile."""
import json
from pathlib import Path
import tempfile

import bpy
import fabric_ui


def scene_state():
    scene = bpy.context.scene
    return {
        'scene': scene.name,
        'objects': [(obj.name, obj.type, [list(row) for row in obj.matrix_world],
                     [list(vertex.co) for vertex in obj.data.vertices] if obj.type == 'MESH' else None)
                    for obj in scene.objects],
        'selection': sorted(obj.name for obj in bpy.context.selected_objects),
        'active': bpy.context.view_layer.objects.active.name if bpy.context.view_layer.objects.active else None,
    }


def editor_roles():
    return sorted(area.spaces.active.role for screen in bpy.data.screens
                  for area in screen.areas if area.spaces.active.type == 'FABRIC')


before = scene_state()
assert bpy.context.window_manager.fabric.view_mode == 'BLENDER'
for dark in (False, True):
    fabric_ui.apply_theme(dark)
editor = next(area for area in bpy.context.screen.areas if area.type == 'OUTLINER')
editor.type = 'FABRIC'
editor.spaces.active.role = 'STORYBOARD'
roles = editor_roles()
assert roles == ['STORYBOARD'], roles
with tempfile.TemporaryDirectory(prefix='fabric-ui-native-') as folder:
    target = Path(folder) / 'ui.blend'
    bpy.ops.wm.save_as_mainfile(filepath=str(target), check_existing=False)
    # Replace the in-memory editor, proving that the following read restores it.
    editor.type = 'OUTLINER'
    assert editor_roles() == []
    bpy.ops.wm.open_mainfile(filepath=str(target), load_ui=True)
    assert editor_roles() == roles, editor_roles()
assert scene_state() == before
print('NATIVE_UI_STATE_PASS', json.dumps({'roles': roles, 'same_scene_data': True, 'editor_roundtrip': True}))
