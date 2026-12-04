"""Visible macOS smoke test. Run with an isolated BLENDER_USER_CONFIG.

Checks the real WKWebView/native layout handshake in one Blender window. The
result file can also supply the native window number to a screenshot runner.
"""
import json
import os
from pathlib import Path
import time
import traceback

import bpy
import fabric_ui
from fabric_ui import wk_bridge
wk_bridge.PORT = 0  # Isolate this test without changing the normal renderer origin.

assert not bpy.app.background
assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
result = Path(os.environ['FABRIC_UI_RESULT'])
started = time.monotonic()
initial_scene = bpy.context.scene
initial_objects = tuple(initial_scene.objects)
initial_selection = tuple(bpy.context.selected_objects)
initial_active = bpy.context.view_layer.objects.active
phase = 0
observations = []


def tick():
    global phase
    try:
        if time.monotonic() - started > 90:
            raise TimeoutError('The shared renderer did not complete its native handshake.')
        state_path = fabric_ui.STORE / 'renderer-state.json'
        if not wk_bridge.READY or not state_path.is_file():
            return .3
        state = json.loads(state_path.read_text())
        window = wk_bridge.window_state()
        expected = 'simple' if phase == 1 else 'blender'
        if state.get('mode') != expected:
            return .3
        assert window['visible_windows'] == 1, window
        assert bpy.context.scene == initial_scene
        assert tuple(initial_scene.objects) == initial_objects
        assert tuple(bpy.context.selected_objects) == initial_selection
        assert bpy.context.view_layer.objects.active == initial_active
        composer = state.get('composer')
        assert composer and composer['w'] > 100 and composer['h'] > 20, state
        assert state['titlebar']['h'] > 10, state
        observations.append({'mode': expected, 'window': window, 'composer': composer})
        result.parent.mkdir(parents=True, exist_ok=True)
        result.write_text(json.dumps({'phase': phase, 'observations': observations}, indent=2))
        if phase == 0:
            assert any(area.type == 'DOPESHEET_EDITOR' and area.ui_type == 'TIMELINE' for area in bpy.context.screen.areas)
            assert not bpy.context.screen.show_statusbar
            bpy.ops.fabric.view_mode(mode='SIMPLE')
        elif phase == 1:
            bpy.ops.fabric.view_mode(mode='BLENDER')
        else:
            result.write_text(json.dumps({'passed': True, 'observations': observations,
                                         'same_scene': True, 'same_selection': True}, indent=2))
            print('NATIVE_EMBEDDED_UI_PASS', str(result), flush=True)
            # Keep the final window briefly available for an external screenshot.
            bpy.app.timers.register(lambda: bpy.ops.wm.quit_blender() and None, first_interval=8)
            return None
        phase += 1
        return 1
    except Exception:
        result.parent.mkdir(parents=True, exist_ok=True)
        result.write_text(json.dumps({'passed': False, 'error': traceback.format_exc()}, indent=2))
        traceback.print_exc()
        bpy.ops.wm.quit_blender()
        return None


bpy.app.timers.register(tick, first_interval=1)
