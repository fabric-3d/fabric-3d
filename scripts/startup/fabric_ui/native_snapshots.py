# SPDX-License-Identifier: GPL-2.0-or-later
"""Native .blend snapshots remain on disk; the renderer only holds opaque IDs."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

KEY='__fabric_native_snapshot__'
HASH=re.compile(r'[0-9a-f]{64}\Z')
CHUNK=1024*1024


def _folder(root):
    path=Path(root)/'native-snapshots';path.mkdir(parents=True,exist_ok=True)
    return path


def path_of(reference,root):
    identity=reference.get(KEY) if isinstance(reference,dict) else None
    if not isinstance(identity,str) or not HASH.fullmatch(identity):raise ValueError('Invalid native scene snapshot reference.')
    path=_folder(root)/(identity+'.blend')
    if path.is_symlink() or not path.is_file():raise FileNotFoundError('The native scene snapshot is unavailable.')
    if reference.get('bytes') is not None and reference['bytes']!=path.stat().st_size:raise ValueError('The native scene snapshot is incomplete.')
    return path


def _commit(temporary,root):
    digest=hashlib.sha256();size=0
    with Path(temporary).open('rb') as source:
        for chunk in iter(lambda:source.read(CHUNK),b''):digest.update(chunk);size+=len(chunk)
    identity=digest.hexdigest();target=_folder(root)/(identity+'.blend')
    if target.exists():Path(temporary).unlink()
    else:os.replace(temporary,target)
    return {KEY:identity,'bytes':size}


def put_file(source,root):
    source=Path(source)
    digest=hashlib.sha256()
    with source.open('rb') as stream:
        for chunk in iter(lambda:stream.read(CHUNK),b''):digest.update(chunk)
    target=_folder(root)/(digest.hexdigest()+'.blend')
    if not target.exists():
        handle,temporary=tempfile.mkstemp(prefix='.snapshot-',dir=target.parent);os.close(handle)
        try:shutil.copyfile(source,temporary);os.replace(temporary,target)
        finally:Path(temporary).unlink(missing_ok=True)
    return {KEY:digest.hexdigest(),'bytes':target.stat().st_size}


def _legacy_chunks(value,root):
    if isinstance(value,str):
        for offset in range(0,len(value),CHUNK):yield value[offset:offset+CHUNK].encode('ascii')
        return
    if not isinstance(value,dict) or value.get('$f')!='Stored' or value.get('c')!='String':
        raise ValueError('Unsupported native snapshot encoding.')
    total=0
    for identity in value.get('h',[]):
        if not isinstance(identity,str) or not HASH.fullmatch(identity):raise ValueError('Invalid stored native snapshot chunk.')
        with (Path(root)/'ui-workspace/blobs'/identity).open('rb') as source:
            for chunk in iter(lambda:source.read(CHUNK),b''):total+=len(chunk);yield chunk
    if total!=value.get('n'):raise ValueError('Stored native scene data is incomplete.')


def from_legacy(value,root):
    if isinstance(value,dict) and KEY in value:path_of(value,root);return value
    digest=hashlib.sha256()
    if isinstance(value,dict):digest.update(json.dumps(value,sort_keys=True).encode())
    elif isinstance(value,str):
        for chunk in _legacy_chunks(value,root):digest.update(chunk)
    else:raise ValueError('Unsupported native snapshot encoding.')
    cache_key=digest.hexdigest()
    cached=_folder(root)/(cache_key+'.json')
    if cached.exists():
        reference=json.loads(cached.read_text());path_of(reference,root);return reference
    handle,temporary=tempfile.mkstemp(prefix='.decode-',dir=_folder(root))
    try:
        carry=b''
        with os.fdopen(handle,'wb') as destination:
            for chunk in _legacy_chunks(value,root):
                data=carry+chunk;end=len(data)//4*4
                if end:destination.write(base64.b64decode(data[:end],validate=True))
                carry=data[end:]
            if carry:raise ValueError('Stored native scene data has incomplete base64.')
        reference=_commit(temporary,root)
        from .ui_commands import atomic_write
        atomic_write(cached,json.dumps(reference).encode())
        return reference
    finally:Path(temporary).unlink(missing_ok=True)


def copy_to(value,destination,root):
    reference=from_legacy(value,root)
    path=Path(destination);path.parent.mkdir(parents=True,exist_ok=True)
    source=path_of(reference,root)
    if source.resolve()!=path.resolve():shutil.copyfile(source,path)
    return path


def migrate_tree(tree,root,field=None):
    """Convert legacy asset/history native strings before the WebView loads them."""
    if field=='native' and tree:
        return from_legacy(tree,root)
    if field in {'vertices','faces','normals','edge_masks','colors','glb','data'}:return tree
    if isinstance(tree,list):return [migrate_tree(value,root,field) for value in tree]
    if not isinstance(tree,dict):return tree
    # Large geometry arrays stay external. Only expand history/asset containers
    # whose metadata can itself contain legacy native snapshot references.
    if tree.get('$f')=='Parts':
        return [value for part in tree.get('v',[]) for value in migrate_tree(part,root,field)]
    if tree.get('$f')=='Stored' and tree.get('c')=='Json':
        pieces=[]
        for identity in tree.get('h',[]):
            if not HASH.fullmatch(identity):raise ValueError('Invalid stored history chunk.')
            pieces.append((Path(root)/'ui-workspace/blobs'/identity).read_bytes())
        return migrate_tree(json.loads(b''.join(pieces)),root,field)
    if tree.get('$f') in {'Stored','Parts','Ref'}:return tree
    return {key:migrate_tree(value,root,key) for key,value in tree.items()}
