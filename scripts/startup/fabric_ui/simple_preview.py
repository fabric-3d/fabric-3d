# SPDX-License-Identifier: GPL-2.0-or-later
"""Prepare Simple display data in one isolated, script-disabled Blender worker."""
import atexit,base64,hashlib,json,os,subprocess,sys,time
from pathlib import Path
import bpy
VERSION=1
JOBS={}
CURRENT=None


def write(path,value):
    from fabric_ui.ui_commands import atomic_write
    atomic_write(path,json.dumps(value,ensure_ascii=False).encode())


def stop():
    global CURRENT
    import threading
    for job in list(JOBS.values()):
        process=job.get('process')
        if process and process.poll() is None:
            process.terminate()
            def finish(process=process,job=job):
                try:process.wait(timeout=3)
                except subprocess.TimeoutExpired:process.kill();process.wait()
                job['log'].close();job['process']=None
            threading.Thread(target=finish,daemon=True).start()
    CURRENT=None


atexit.register(stop)


def request(scene,revision,root):
    global CURRENT
    from . import material_bake,ui_commands
    key=hashlib.sha256(f'{VERSION}:{material_bake.VERSION}:{material_bake.RESOLUTION}:{scene.get("fabric_simple_id")}:{revision}'.encode()).hexdigest()
    folder=Path(root)/'simple-previews'/key
    status=state(key,root)
    if status['state'] in {'ready','baking','preparing','failed'}:return key,status
    if CURRENT and CURRENT!=key:stop()
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    from . import autosave
    names=[(obj,obj.get('fabric_history_name')) for obj in scene.objects]
    try:
        for obj,_ in names:
            if obj.mode=='EDIT':obj.update_from_editmode()
            obj['fabric_history_name']=obj.name
        bpy.data.libraries.write(str(folder/'source.blend'),{scene},fake_user=True,compress=False,path_remap='ABSOLUTE')
    finally:
        for obj,old in names:
            if old is None:obj.pop('fabric_history_name',None)
            else:obj['fabric_history_name']=old
    material_bake._save_unsaved_images(scene,folder)
    write(folder/'status.json',{'state':'preparing','message':'Preparing scene preview…','progress':0})
    log=(folder/'worker.log').open('w')
    env=dict(os.environ,FABRIC_SIMPLE_PREVIEW_WORKER='1',BLENDER_USER_CONFIG=str(folder/'worker-profile'))
    try:
        process=subprocess.Popen([bpy.app.binary_path,'--background','--factory-startup','--disable-autoexec','--threads','2',str(folder/'source.blend'),'--python-exit-code','1','--python',str(Path(__file__).resolve()),'--',str(folder),scene.name,str(root),str(material_bake.RESOLUTION)],stdout=log,stderr=subprocess.STDOUT,env=env)
    except OSError:
        log.close();raise
    JOBS[key]={'process':process,'log':log,'started':time.monotonic()};CURRENT=key
    import shutil
    for old in sorted(folder.parent.iterdir(),key=lambda p:p.stat().st_mtime,reverse=True)[8:]:
        job=JOBS.get(old.name) or {}
        if old.is_dir() and old!=folder and not (job.get('process') and job['process'].poll() is None):shutil.rmtree(old,ignore_errors=True)
    return key,state(key,root)


def state(key,root):
    folder=Path(root)/'simple-previews'/key
    try:status=json.loads((folder/'status.json').read_text())
    except (OSError,ValueError):return {'state':'idle'}
    job=JOBS.get(key)
    if job and job.get('process'):
        process=job['process']
        if process.poll() is None and time.monotonic()-job['started']>600:
            process.terminate();status={'state':'failed','message':'Preview preparation timed out.'};write(folder/'status.json',status)
        if process.poll() is not None:
            job['log'].close();job['process']=None
            (folder/'source.blend').unlink(missing_ok=True)
            (folder/'native.blend').unlink(missing_ok=True)
            for pixels in folder.glob('*.pixels'):pixels.unlink(missing_ok=True)
            if status.get('state') in {'preparing','baking'}:
                status={'state':'failed','message':'Preview preparation failed. Native scene data is unchanged.'};write(folder/'status.json',status)
    elif status.get('state') in {'preparing','baking'}:return {'state':'idle'}
    return status


def result(key,root,revision=None):
    folder=Path(root)/'simple-previews'/key;status=state(key,root)
    phase='baked' if (folder/'result.glb').is_file() and status.get('state')=='ready' else 'raw'
    current=key+':'+phase
    value={'revision':current,'materialBake':{**status,'state':'baking' if status['state']=='preparing' else status['state']}}
    metadata=folder/'asset.json';path=folder/('result.glb' if phase=='baked' else 'preview.glb')
    if not metadata.is_file() or not path.is_file():return value
    if revision==current:return value
    asset=json.loads(metadata.read_text());asset['glb']=base64.b64encode(path.read_bytes()).decode();asset['materialBake']=value['materialBake']
    value['asset']=asset
    return value


def worker(folder,scene_name,root,resolution):
    import fabric_ui
    from fabric_ui import material_bake,native_snapshots,public_scene,scene_transfer
    folder=Path(folder);root=Path(root);fabric_ui.STORE=root
    scene=bpy.data.scenes[scene_name];bpy.context.window.scene=scene
    painted=bool(json.loads((folder/'images.json').read_text()))
    material_bake._restore_unsaved_images(folder)
    native=folder/'source.blend'
    if painted:
        native=folder/'native.blend'
        bpy.data.libraries.write(str(native),{scene},fake_user=True,compress=False,path_remap='ABSOLUTE')
    scene_transfer.export_gltf(folder/'preview.glb',scene)
    objects=[o for o in scene.objects if o.type=='MESH' and not o.hide_get() and len(o.data.polygons)]
    import struct
    with (folder/'preview.glb').open('rb') as stream:
        header=stream.read(20);document=json.loads(stream.read(struct.unpack_from('<I',header,12)[0]))
    fps=scene.render.fps/scene.render.fps_base
    asset={'native':native_snapshots.put_file(native,root),'meshes':public_scene.viewport_meshes(objects,14000),'bones':public_scene.scene_bones(),'animation':[{'name':clip.get('name') or 'Scene animation','fps':fps,'imported':True} for clip in document.get('animations',[])],'materialBakeKey':folder.name}
    write(folder/'asset.json',asset)
    if material_bake.targets(scene):material_bake.worker(folder,scene_name,int(resolution))
    else:write(folder/'status.json',{'state':'ready','progress':1,'message':'Preview ready','objects':0,'warnings':[]})


if __name__=='__main__' and '--' in sys.argv:
    folder,scene_name,root,resolution=sys.argv[sys.argv.index('--')+1:]
    try:worker(folder,scene_name,root,resolution)
    except Exception as error:
        write(Path(folder)/'status.json',{'state':'failed','message':str(error)[:500]});raise
