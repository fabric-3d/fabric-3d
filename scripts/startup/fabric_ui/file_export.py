# SPDX-License-Identifier: GPL-2.0-or-later
"""Local file exports through Blender's file selector and isolated native exporters."""
import base64
import atexit
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
import bpy
from bpy.props import BoolProperty, StringProperty
from bpy.types import Operator
from bpy_extras.io_utils import ExportHelper

FORMATS={'glb','gltf','blend','fbx','obj','stl','ply'}
PENDING={}


def reply(identity, saved=False, error=None):
    from . import wk_bridge
    pending=PENDING.pop(identity,None)
    if pending:
        if pending.get('log'):pending['log'].close()
        shutil.rmtree(pending['folder'],ignore_errors=True)
        wk_bridge.deliver(identity,saved,error=error)


def shutdown():
    for job in list(PENDING.values()):
        process=job.get('process')
        if process and process.poll() is None:
            process.kill();process.wait()
        if job.get('log'):job['log'].close()
        shutil.rmtree(job['folder'],ignore_errors=True)
    PENDING.clear()


atexit.register(shutdown)


def begin(request):
    args=request.get('args') or {}
    format=args.get('format','glb').lower()
    if format not in FORMATS:raise ValueError('Unsupported mesh export format.')
    if args.get('optimize'):raise ValueError('Local export preserves source topology. Remeshing is available through Blender modifiers.')
    identity=request['id']
    folder=Path(tempfile.mkdtemp(prefix='fabric-export-'))
    PENDING[identity]={'folder':folder,'format':format}
    try:
        use_display=args.get('data') and format in {'glb','gltf'} and not args.get('fromNativeView')
        if not args.get('posed') and not use_display:
            scene=next((s for s in bpy.data.scenes if s.get('fabric_simple_id')==args.get('sceneId')),None)
        else:scene=None
        if scene:
            # Freeze the requested scene before the user chooses a destination.
            # The worker never changes the open Blender document or its path.
            bpy.data.libraries.write(str(folder/'source.blend'),{scene},fake_user=True,compress=True,path_remap='ABSOLUTE')
            from .material_bake import _save_unsaved_images
            _save_unsaved_images(scene,folder)
            source='blend';title=args.get('title') or scene.name
        elif args.get('native') and not args.get('posed') and not use_display:
            import fabric_ui
            from .native_snapshots import copy_to
            copy_to(args['native'],folder/'source.blend',fabric_ui.STORE)
            source='blend';title=args.get('title') or 'Scene'
        elif args.get('data'):
            (folder/'source.glb').write_bytes(base64.b64decode(args['data'],validate=True))
            source='glb';title=args.get('title') or 'Scene'
        else:raise ValueError('The conversation has no mesh to export.')
        PENDING[identity]['source']=source
        if format=='blend':
            import fabric_ui as ui
            if scene==bpy.context.scene:ui.persist()
            detail_path=ui.STORE/'ui-workspace/scenes'/str(args.get('sceneId'))/'conversation.json'
            detail=json.loads(detail_path.read_text()) if detail_path.is_file() else {}
            if scene:
                text=bpy.data.texts.get(scene.get('fabric_chat',''))
                if text and not detail.get('messages'):
                    detail['messages']=[[m.get('role','Fabric'),m.get('text',''),m.get('time',0)*1000] for m in json.loads(text.as_string()).get('messages',[])]
            (folder/'conversation.json').write_text(json.dumps({'title':title,'detail':detail,'blob_root':str(ui.STORE/'ui-workspace/blobs')}))
        filename=(re.sub(r'[\x00-\x1f/\\:*?"<>|]','_',title).strip() or 'Scene')[:100]+'.'+format
        result=bpy.ops.fabric.export_file('INVOKE_DEFAULT',request_id=identity,format=format,
                                          filepath=str(Path.home()/'Documents'/filename),filter_glob='*.'+format)
        if 'RUNNING_MODAL' not in result:raise RuntimeError('Could not open the export file selector.')
    except Exception:
        pending=PENDING.pop(identity,None)
        if pending:shutil.rmtree(folder,ignore_errors=True)
        raise


def begin_data_export(identity,raw):
    """Save the authenticated, sanitized account export through the file picker."""
    folder=Path(tempfile.mkdtemp(prefix='fabric-history-export-'))
    (folder/'export.json').write_bytes(raw)
    PENDING[identity]={'folder':folder,'format':'json','source':'account'}
    try:
        result=bpy.ops.fabric.export_file('INVOKE_DEFAULT',request_id=identity,format='json',
            filepath=str(Path.home()/'Documents'/'Fabric3D-history.json'),filter_glob='*.json')
        if 'RUNNING_MODAL' not in result:raise RuntimeError('Could not open the history export selector.')
    except Exception as error:reply(identity,error=str(error))


class FABRIC_OT_export_file(Operator,ExportHelper):
    bl_idname='fabric.export_file'
    bl_label='Export scene'
    bl_options={'INTERNAL'}
    request_id:StringProperty(options={'HIDDEN'})
    format:StringProperty(default='glb',options={'HIDDEN'})
    filter_glob:StringProperty(default='*.glb',options={'HIDDEN'})
    check_existing:BoolProperty(default=True,options={'HIDDEN'})
    @property
    def filename_ext(self):return '.'+self.format
    def execute(self,context):
        pending=PENDING.get(self.request_id)
        if not pending:return {'CANCELLED'}
        path=Path(bpy.path.ensure_ext(self.filepath,'.'+self.format))
        if not path.parent.is_dir():
            reply(self.request_id,error='The export folder does not exist.');return {'CANCELLED'}
        folder=pending['folder']
        if pending.get('source')=='account':
            try:
                from .ui_commands import atomic_write
                atomic_write(path,(folder/'export.json').read_bytes());reply(self.request_id,True)
                return {'FINISHED'}
            except OSError as error:reply(self.request_id,error=str(error));return {'CANCELLED'}
        options={'format':self.format,'source':pending['source'],'path':str(path)}
        (folder/'options.json').write_text(json.dumps(options))
        log=(folder/'worker.log').open('w');pending['log']=log
        command=[bpy.app.binary_path,'--background','--factory-startup','--disable-autoexec','--threads','4']
        if pending['source']=='blend':command.append(str(folder/'source.blend'))
        command+=['--python-exit-code','1','--python',str(Path(__file__).resolve()),'--',str(folder)]
        try:pending['process']=subprocess.Popen(command,stdout=log,stderr=subprocess.STDOUT)
        except OSError as error:
            reply(self.request_id,error=str(error));return {'CANCELLED'}
        pending['started']=time.monotonic()
        identity=self.request_id
        def poll():
            job=PENDING.get(identity)
            if not job:return None
            process=job['process']
            if process.poll() is None:
                if time.monotonic()-job['started']>600:
                    process.kill();process.wait();reply(identity,error='Mesh export timed out.');return None
                return .2
            try:
                result=json.loads((folder/'result.json').read_text())
                if process.returncode or not result.get('saved'):raise RuntimeError(result.get('error') or 'Mesh export failed.')
                reply(identity,True)
            except Exception as error:reply(identity,error=str(error))
            return None
        bpy.app.timers.register(poll,first_interval=.2)
        return {'FINISHED'}
    def cancel(self,context):reply(self.request_id,False)


def export_to_path(folder,options):
    folder=Path(folder);format=options['format'];path=Path(options['path'])
    if format not in FORMATS:raise ValueError('Unsupported mesh export format.')
    if options['source']=='glb' and format=='glb':
        shutil.copyfile(folder/'source.glb',path)
        return
    if options['source']=='glb':
        bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
        bpy.ops.import_scene.gltf(filepath=str(folder/'source.glb'))
    scene=bpy.context.scene
    if (folder/'images.json').exists():
        from fabric_ui.material_bake import _restore_unsaved_images
        _restore_unsaved_images(folder)
    if format=='blend':
        if (folder/'conversation.json').is_file():
            from fabric_ui.conversation_files import embed
            package=json.loads((folder/'conversation.json').read_text())
            embed(scene,package['detail'],package['title'],package['blob_root'])
        for image in bpy.data.images:
            if image.has_data and image.source in {'FILE','GENERATED'}:
                try:image.pack()
                except RuntimeError:pass
        bpy.ops.wm.save_as_mainfile(filepath=str(path),check_existing=False,copy=True)
    elif format in {'glb','gltf'}:
        from fabric_ui.scene_transfer import export_gltf
        export_gltf(path,scene,'GLB' if format=='glb' else 'GLTF_SEPARATE',preview=False)
    else:
        from fabric_ui.scene_transfer import export_selection
        with export_selection(scene):
            if format=='fbx':bpy.ops.export_scene.fbx(filepath=str(path),use_selection=True,bake_anim=True,path_mode='COPY',embed_textures=True)
            elif format=='obj':bpy.ops.wm.obj_export(filepath=str(path),export_selected_objects=True,apply_modifiers=True)
            elif format=='stl':bpy.ops.wm.stl_export(filepath=str(path),export_selected_objects=True,apply_modifiers=True)
            elif format=='ply':bpy.ops.wm.ply_export(filepath=str(path),export_selected_objects=True,apply_modifiers=True)
    if not path.is_file() or not path.stat().st_size:raise RuntimeError('The exporter did not create a mesh file.')


def worker(folder):
    folder=Path(folder)
    try:
        options=json.loads((folder/'options.json').read_text())
        destination=Path(options['path'])
        staged=folder/'output';staged.mkdir()
        export_to_path(folder,{**options,'path':str(staged/destination.name)})
        # Complete the export before replacing the requested file. Commit the
        # main document last, after its glTF/OBJ sidecars are available.
        files=sorted((p for p in staged.rglob('*') if p.is_file()),key=lambda p:p.name==destination.name)
        for source in files:
            target=destination.parent/source.relative_to(staged)
            target.parent.mkdir(parents=True,exist_ok=True)
            handle,temporary=tempfile.mkstemp(prefix='.fabric-export-',dir=target.parent)
            os.close(handle)
            try:shutil.copyfile(source,temporary);os.replace(temporary,target)
            finally:Path(temporary).unlink(missing_ok=True)
        (folder/'result.json').write_text(json.dumps({'saved':True}))
    except Exception as error:
        traceback.print_exc();(folder/'result.json').write_text(json.dumps({'saved':False,'error':str(error)}));raise


if __name__=='__main__' and '--' in sys.argv:worker(sys.argv[-1])
