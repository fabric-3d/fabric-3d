# SPDX-License-Identifier: GPL-2.0-or-later
"""Native asynchronous render jobs; completion never depends on a browser image."""
import ctypes
from pathlib import Path
import time
import uuid
import bpy

from . import wk_bridge

JOBS={};DISPLAYS={};EXTERNAL={};RENDERING_SCENES=set()
ACTIVE={'running','finishing','cancelling'}


def busy():
    return bpy.app.is_job_running('RENDER') or bpy.context.window_manager.is_interface_locked


def current(scene):
    return next((job for job in reversed(list(JOBS.values())) if job['scene']==scene and job['state'] in ACTIVE),None)


def public(job):
    value={key:job.get(key) for key in ('id','state','path','message','bytes')}
    value['elapsed_seconds']=round(job.get('ended',time.monotonic())-job['started'],2)
    if job['state']=='running':
        progress=wk_bridge.executable_library().ED_fabric_render_progress
        progress.argtypes=[ctypes.c_void_p];progress.restype=ctypes.c_float
        value['progress']=float(progress(job['scene'].as_pointer()))
    else:value['progress']=1.0 if job['state']=='complete' else 0.0
    return value


def start(scene,args):
    if bpy.app.background:raise ValueError('Interactive native rendering requires the Fabric3D desktop application.')
    if bpy.app.is_job_running('RENDER') or any(j['state'] in ACTIVE for j in JOBS.values()):
        raise ValueError('A native render is already running. Wait for it or cancel it before starting another.')
    if not scene.camera:raise ValueError('Set up a camera in this conversation scene before rendering.')
    for key,prop in [('width','resolution_x'),('height','resolution_y')]:
        if key in args:
            if type(args[key]) is not int or not 1<=args[key]<=16384:raise ValueError('Render dimensions must be integers from 1 to 16384.')
            setattr(scene.render,prop,args[key]);scene.render.resolution_percentage=100
    if 'samples' in args:
        if type(args['samples']) is not int or not 1<=args['samples']<=4096:raise ValueError('Use 1 to 4096 Cycles samples.')
        scene.cycles.samples=args['samples']
    identity=uuid.uuid4().hex
    import fabric_ui
    raw=args.get('filepath')
    if raw is not None and (not isinstance(raw,str) or not raw or '\x00' in raw):raise ValueError('Use a valid output filename.')
    if raw:path=Path(bpy.path.abspath(raw)).expanduser().resolve()
    else:
        path=fabric_ui.STORE/'renders'/(str(scene.get('fabric_simple_id') or 'scene')+'-'+identity+'.png')
    formats={'.png':'PNG','.jpg':'JPEG','.jpeg':'JPEG','.exr':'OPEN_EXR','.tif':'TIFF','.tiff':'TIFF'}
    if path.suffix.lower() not in formats:raise ValueError('Render to PNG, JPEG, EXR or TIFF.')
    path.parent.mkdir(parents=True,exist_ok=True)
    scene.render.image_settings.file_format=formats[path.suffix.lower()]
    scene.render.filepath=str(path)
    job={'id':identity,'scene':scene,'state':'running','path':str(path),'started':time.monotonic(),
         'message':'Rendering','written':False,'bytes':0,'interface_lock':scene.render.use_lock_interface}
    # Keep only a small completed-job history, retaining every active job.
    for key in list(JOBS)[:-15]:
        if JOBS[key]['state'] not in ACTIVE:JOBS.pop(key)
    JOBS[identity]=job
    register()
    preference=bpy.context.preferences.view
    display=preference.render_display_type
    try:
        scene.render.use_lock_interface=True
        preference.render_display_type='NONE'
        result=bpy.ops.render.render('INVOKE_DEFAULT',write_still=True,scene=scene.name)
        if 'RUNNING_MODAL' not in result:raise RuntimeError('The native render did not start.')
    except Exception:
        scene.render.use_lock_interface=job['interface_lock']
        JOBS.pop(identity,None);raise
    finally:preference.render_display_type=display
    from . import autosave
    autosave.mark_scene(scene);DISPLAYS.clear()
    return public(job)


def command(name,args,scene):
    if name=='render_scene':return start(scene,args)
    job=JOBS.get(args.get('id'))
    if not job or job['scene']!=scene:raise ValueError('That render does not belong to this conversation.')
    if name=='cancel_render' and job['state'] in ACTIVE:
        cancel=wk_bridge.executable_library().ED_fabric_render_cancel
        cancel.argtypes=[ctypes.c_void_p];cancel.restype=None;cancel(scene.as_pointer())
        job.update(state='cancelling',message='Cancelling render')
    tick()
    return public(job)


def written(scene,*_):
    job=current(scene)
    if job:job['written']=True
    else:EXTERNAL[scene]=str(Path(bpy.path.abspath(scene.render.filepath)))


def initialized(scene,*_):RENDERING_SCENES.add(scene)


def complete(scene,*_):
    job=current(scene)
    if job and job['state']!='cancelling':job['state']='finishing'


def cancelled(scene,*_):
    job=current(scene)
    if job:job.update(state='cancelling',message='Render cancelled')
    EXTERNAL.pop(scene,None)


def tick():
    active=next((j for j in JOBS.values() if j['state'] in ACTIVE),None)
    if active and not bpy.app.is_job_running('RENDER'):
        active['scene'].render.use_lock_interface=active['interface_lock']
        path=Path(active['path'])
        if active['state']=='cancelling':active.update(state='cancelled',message='Render cancelled')
        elif active['state']=='finishing' and active['written'] and path.is_file():
            active.update(state='complete',bytes=path.stat().st_size,message='Render complete')
            from . import workspace_state
            workspace_state.record_render(active['scene'],path)
            workspace_state.tick()
        else:active.update(state='failed',message='The render ended without a verified output file.')
        active['ended']=time.monotonic();DISPLAYS.clear();active=None
    if EXTERNAL and not bpy.app.is_job_running('RENDER'):
        from . import workspace_state
        for scene,path in list(EXTERNAL.items()):
            if Path(path).is_file():workspace_state.record_render(scene,path)
        EXTERNAL.clear()
    if RENDERING_SCENES and not bpy.app.is_job_running('RENDER'):RENDERING_SCENES.clear()
    if active:
        for window in bpy.context.window_manager.windows:
            if window.workspace.name!='Rendering':continue
            key=(window.scene.as_pointer(),window.screen.as_pointer(),active['id'])
            if DISPLAYS.get(window.as_pointer())==key:continue
            from . import workspace_state
            workspace_state.show_render(window,live=window.scene==active['scene'])
            DISPLAYS[window.as_pointer()]=key


def register():
    for name,handler in [('render_init',initialized),('render_write',written),('render_complete',complete),('render_cancel',cancelled)]:
        handlers=getattr(bpy.app.handlers,name)
        if handler not in handlers:handlers.append(handler)


def reset():
    JOBS.clear();DISPLAYS.clear();EXTERNAL.clear();RENDERING_SCENES.clear()


def unregister():
    for name,handler in [('render_init',initialized),('render_write',written),('render_complete',complete),('render_cancel',cancelled)]:
        handlers=getattr(bpy.app.handlers,name)
        if handler in handlers:handlers.remove(handler)
    reset()


def cancel_all():
    if not bpy.app.is_job_running('RENDER'):return
    cancel=wk_bridge.executable_library().ED_fabric_render_cancel
    cancel.argtypes=[ctypes.c_void_p];cancel.restype=None;cancel(None)
    for job in JOBS.values():
        if job['state'] in ACTIVE:job.update(state='cancelling',message='Cancelling render')
