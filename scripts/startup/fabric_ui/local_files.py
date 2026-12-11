# SPDX-License-Identifier: GPL-2.0-or-later
"""Disk-backed scene attachments, transferred in bounded chunks."""
import base64
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import threading

CHUNK_BYTES = 1024 * 1024
FORMATS = {'.glb','.gltf','.fbx','.obj','.blend','.blender','.stl','.ply','.meshy'}
_LOCK = threading.Lock()


def folder(root, scene, handle):
    if not isinstance(scene,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',scene):raise ValueError('Invalid conversation identity.')
    if not isinstance(handle,str) or not re.fullmatch(r'[0-9a-f]{32}',handle):raise ValueError('Invalid local attachment handle.')
    base=Path(root)/'ui-workspace/scenes'/scene/'attachments'
    result=base/handle
    if result.is_symlink() or not result.resolve().is_relative_to(base.resolve()):raise ValueError('Invalid attachment path.')
    return result


def resolve(root, scene, item):
    path=folder(root,scene,item.get('local_file'))
    value=json.loads((path/'metadata.json').read_text())
    result=path/value['name']
    if (not value.get('ready') or result.is_symlink() or not result.resolve().is_relative_to(path.resolve())
            or not result.is_file() or result.stat().st_size!=value['size']):
        raise ValueError('The saved scene attachment is incomplete or unavailable.')
    return result


def command(root, command, args):
    from .ui_commands import atomic_write
    scene=args.get('sceneId')
    with _LOCK:
        if command=='local_attachment_begin':
            name=args.get('name');size=args.get('size')
            if (not isinstance(name,str) or not 1<=len(name)<=200 or re.search(r'[\x00-\x1f/\\]',name)
                    or Path(name).suffix.lower() not in FORMATS):raise ValueError('Choose a supported scene/model file.')
            if type(size) is not int or size<=0:raise ValueError('Scene attachment is empty.')
            handle=secrets.token_hex(16);path=folder(root,scene,handle);path.mkdir(parents=True,mode=0o700)
            if size>shutil.disk_usage(path).free:
                path.rmdir();raise ValueError('Not enough free disk space to retain this scene attachment.')
            value={'local_file':handle,'name':name,'size':size,'type':str(args.get('type') or ''),
                'lastModified':args.get('lastModified',0),'sceneId':scene,'ready':False}
            atomic_write(path/'metadata.json',json.dumps(value).encode());atomic_write(path/'upload.part',b'')
            return value
        path=folder(root,scene,args.get('local_file'))
        if command=='local_attachment_abort':shutil.rmtree(path,ignore_errors=True);return None
        value=json.loads((path/'metadata.json').read_text());part=path/'upload.part'
        if command=='local_attachment_append':
            raw=base64.b64decode(args.get('data',''),validate=True)
            if not raw or len(raw)>CHUNK_BYTES:raise ValueError('Invalid attachment transfer chunk.')
            if value['ready'] or args.get('offset')!=part.stat().st_size or part.stat().st_size+len(raw)>value['size']:
                raise ValueError('Attachment transfer position changed. Please attach the file again.')
            with part.open('ab') as stream:stream.write(raw)
            return {'offset':part.stat().st_size}
        if command=='local_attachment_finish':
            if part.stat().st_size!=value['size']:raise ValueError('Scene attachment transfer is incomplete.')
            os.replace(part,path/value['name']);value['ready']=True
            atomic_write(path/'metadata.json',json.dumps(value).encode());return value
        raise ValueError('Unknown attachment transfer command.')
