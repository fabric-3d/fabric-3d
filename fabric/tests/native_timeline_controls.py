"""Playback stays visible while the frame grid collapses; repair old hidden layouts."""
import json
import os
from pathlib import Path
import subprocess
import time
import traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge

assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT'])
phase=0;started=time.monotonic();checks=[];metrics=[];identity=None;frames=None
def timeline():return fabric_ui.native_timeline(bpy.context.window)
def controls_only():
    area=timeline();assert area is not None,'Timeline area was removed.'
    header=next(r for r in area.regions if r.type=='HEADER')
    grid=next(r for r in area.regions if r.type=='WINDOW')
    view=max((a for a in bpy.context.screen.areas if a.type=='VIEW_3D'),key=lambda a:a.width*a.height)
    assert area.y<view.y and view.y>=area.y+area.height-2,(area.y,area.height,view.y)
    assert header.height>20,(header.height,area.height)
    assert grid.height<=8,(grid.height,header.height,area.height)
    assert area.height<=header.height+10,(area.height,header.height)
    metrics.append({'workspace':bpy.context.workspace.name,'area_height':area.height,'header_height':header.height,'frame_grid_height':grid.height})
    return area
def finish(passed,error=None):
    result.write_text(json.dumps({'passed':passed,'checks':checks,'metrics':metrics,'error':error,'window':wk_bridge.window_state()},indent=2))
    if passed:subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_suffix('.png'))],capture_output=True)
    def quit_test():bpy.ops.wm.quit_blender();return None
    bpy.app.timers.register(quit_test,first_interval=.5)
def tick():
    global phase,identity,frames
    try:
        if time.monotonic()-started>30:raise TimeoutError('Timeline controls phase '+str(phase))
        if not wk_bridge.READY or not bpy.context.screen.get('fabric_timeline_controls_v1') or bpy.context.screen.get('fabric_timeline_pending'):return .2
        state_path=fabric_ui.STORE/'renderer-state.json'
        if not state_path.exists() or not json.loads(state_path.read_text()).get('conversationIds'):return .2
        if phase==0:
            area=controls_only();identity=area.as_pointer()
            frames=(bpy.context.scene.frame_current,bpy.context.scene.frame_start,bpy.context.scene.frame_end)
            header=next(r for r in area.regions if r.type=='HEADER')
            with bpy.context.temp_override(area=area,region=header):
                assert bpy.ops.screen.animation_play()=={'FINISHED'}
                assert bpy.context.screen.is_animation_playing
                bpy.ops.screen.animation_cancel(restore_frame=True)
                assert not bpy.context.screen.is_animation_playing
            checks.append('Layout shows a working playback header and no frame grid by default')
            assert bpy.ops.fabric.timeline_toggle()=={'FINISHED'};phase=1
        elif phase==1:
            area=timeline();assert area and area.as_pointer()==identity
            grid=next(r for r in area.regions if r.type=='WINDOW')
            assert grid.height>30,grid.height
            assert bpy.ops.fabric.timeline_toggle()=={'FINISHED'};phase=2
        elif phase==2:
            area=controls_only();assert area.as_pointer()==identity
            assert frames==(bpy.context.scene.frame_current,bpy.context.scene.frame_start,bpy.context.scene.frame_end)
            checks.append('Toggle expands/collapses only the frame grid; area and frame range are preserved')
            view=max((a for a in bpy.context.screen.areas if a.type=='VIEW_3D'),key=lambda a:a.width*a.height)
            with bpy.context.temp_override(area=view):
                assert bpy.ops.screen.area_join(source_xy=(view.x+view.width//2,view.y+view.height//2),target_xy=(area.x+area.width//2,area.y+area.height//2))=={'FINISHED'}
            bpy.context.screen['fabric_playback_v2']=True
            bpy.context.screen['fabric_timeline_controls_v1']=False
            fabric_ui.ensure_chat_workspace(force=True);phase=3
        elif phase==3:
            controls_only();checks.append('Previously removed timeline is restored as a controls-only strip')
            bpy.context.window.workspace=bpy.data.workspaces['Modeling'];phase=4
        elif phase==4:
            controls_only();assert bpy.context.mode=='OBJECT'
            checks.append('Modeling also defaults to visible playback controls with frame grid collapsed')
            finish(True);return None
        return .25
    except Exception:
        traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
