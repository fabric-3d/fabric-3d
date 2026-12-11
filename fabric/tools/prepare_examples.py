#!/usr/bin/env python3
"""Prepare release-only examples from an explicit local manifest.

python prepare_examples.py --manifest sources.json --output fabric/examples --blender /path/to/Fabric3D
The manifest has blob_root and examples [{key,title,path,scene,conversation?,exclude_urls?}].
Source assets, histories, and the manifest stay outside Git.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys


def sanitize(value,excluded):
    if isinstance(value,str):
        for url in excluded:value=value.replace(url,'[video link removed]')
        return value
    if isinstance(value,list):return [sanitize(x,excluded) for x in value]
    if isinstance(value,dict):return {k:sanitize(v,excluded) for k,v in value.items()}
    return value


def worker(job_path):
    import bpy
    import fabric_ui
    fabric_ui.__path__.insert(0,str(Path(__file__).parents[2]/'scripts/startup/fabric_ui'))
    from fabric_ui.conversation_files import append_scene
    job=json.loads(Path(job_path).read_text());item=job['item']
    scene=append_scene(item['path'],item['scene'])
    for key in ['fabric_chat','fabric_simple_id','fabric_scene_archive','fabric_example_pending','fabric_conversation_package']:
        scene.pop(key,None)
    scene.name=item['title']
    for image in bpy.data.images:
        if image.has_data and image.source in {'FILE','GENERATED'}:
            image.pack()
    bpy.data.libraries.write(job['output'],{scene},fake_user=True,compress=True,path_remap='ABSOLUTE')
    Path(job['result']).write_text(json.dumps({'scene':scene.name,'objects':len(scene.objects)}))


def prepare(args):
    manifest=json.loads(args.manifest.read_text());args.output.mkdir(parents=True,exist_ok=True)
    # Load the pure helper without importing Blender in the coordinator.
    import ast
    source=(Path(__file__).parents[2]/'scripts/startup/fabric_ui/conversation_files.py').read_text()
    node=next(n for n in ast.parse(source).body if isinstance(n,ast.FunctionDef) and n.name=='blob_hashes')
    import re
    namespace={'re':re};exec(compile(ast.Module(body=[node],type_ignores=[]),'<blob_hashes>','exec'),namespace)
    hashes=namespace['blob_hashes'];catalog=[]
    evidence=args.output.parent/'.example-build-evidence';evidence.mkdir(exist_ok=True)
    for item in manifest['examples']:
        key=item['key']
        if not re.fullmatch(r'[a-z0-9-]+',key):raise ValueError('Invalid example key.')
        detail=json.loads(Path(item['conversation']).read_text()) if item.get('conversation') else {'messages':[],'library':[]}
        detail={k:v for k,v in detail.items() if k in {'messages','library','lastActivity','usage'}}
        detail=sanitize(detail,item.get('exclude_urls',[]))
        for digest in hashes(detail):
            source=Path(manifest['blob_root'])/digest
            if hashlib.sha256(source.read_bytes()).hexdigest()!=digest:raise ValueError('Attachment checksum mismatch.')
            destination=args.output/'blobs'/digest;destination.parent.mkdir(exist_ok=True)
            if not destination.exists():shutil.copy2(source,destination)
        detail_path=args.output/(key+'.json');detail_path.write_text(json.dumps(detail,ensure_ascii=False))
        target=args.output/(key+'.blend');result=evidence/(key+'-result.json');job=evidence/(key+'-job.json')
        job.write_text(json.dumps({'item':item,'output':str(target),'result':str(result)}))
        with (evidence/(key+'.log')).open('w') as log:
            subprocess.run([str(args.blender),'--background','--factory-startup','--disable-autoexec','--threads','4','--python-exit-code','1','--python',str(Path(__file__).resolve()),'--','--worker',str(job)],stdout=log,stderr=subprocess.STDOUT,check=True)
        info=json.loads(result.read_text())
        catalog.append({'key':key,'title':item['title'],'file':target.name,'conversation':detail_path.name,'scene':info['scene'],
                        'objects':info['objects'],'messages':len(detail.get('messages',[])),'sha256':hashlib.sha256(target.read_bytes()).hexdigest()})
        print(item['title']+': prepared',flush=True)
    (args.output/'catalog.json').write_text(json.dumps({'version':1,'examples':catalog},indent=2)+'\n')


if __name__=='__main__':
    if '--worker' in sys.argv:worker(sys.argv[-1])
    else:
        p=argparse.ArgumentParser(description=__doc__);p.add_argument('--manifest',type=Path,required=True);p.add_argument('--output',type=Path,required=True);p.add_argument('--blender',type=Path,required=True)
        prepare(p.parse_args())
