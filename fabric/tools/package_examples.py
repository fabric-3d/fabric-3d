#!/usr/bin/env python3
"""Make immutable example download bundles and a catalog to ship with the GUI."""
import argparse,ast,hashlib,json,re,zipfile
from pathlib import Path
DESCRIPTIONS={
 'cat':'Create a cat from an image reference and refine its low-poly geometry.',
 'fairy':'A layered character workflow with detailed geometry for 3D printing.',
 'monkey':'Build and refine a complete character, from references to a full-body model.',
 'robot':'Create and refine a robot with remeshing and materials.',
 'wizard':'Explore a detailed wizard scene, its objects and materials. Scene only.',
 'home':'Reconstruct a home layout from visual references and refine its architectural details.'}
def digest(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
 return h.hexdigest()
def package(source,output,catalog):
 output.mkdir(parents=True,exist_ok=True)
 code=(Path(__file__).parents[2]/'scripts/startup/fabric_ui/conversation_files.py').read_text()
 node=next(n for n in ast.parse(code).body if isinstance(n,ast.FunctionDef) and n.name=='blob_hashes');ns={'re':re};exec(compile(ast.Module(body=[node],type_ignores=[]),'<blob_hashes>','exec'),ns)
 result=[]
 for item in json.loads((source/'catalog.json').read_text())['examples']:
  detail=json.loads((source/item['conversation']).read_text());names=[item['file'],item['conversation'],*['blobs/'+h for h in sorted(ns['blob_hashes'](detail))]]
  files={name:{'bytes':(source/name).stat().st_size,'sha256':digest(source/name)} for name in names}
  temporary=output/(item['key']+'.zip')
  with zipfile.ZipFile(temporary,'w',compression=zipfile.ZIP_STORED) as archive:
   for name in names:archive.write(source/name,name)
  sha=digest(temporary);filename=item['key']+'-'+sha[:16]+'.zip';target=output/filename
  if target.exists():
   if digest(target)!=sha:raise ValueError('Refusing to replace an existing example bundle.')
   temporary.unlink()
  else:temporary.rename(target)
  result.append({k:item[k] for k in ['key','title','file','scene','conversation']}|{'description':DESCRIPTIONS[item['key']],'bytes':target.stat().st_size,'unpacked_bytes':sum(f['bytes'] for f in files.values()),'sha256':sha,'url':'https://cloud.fabric3d.ai/examples/v1/'+filename,'files':files})
  print(item['title'],target.stat().st_size,flush=True)
 catalog.parent.mkdir(parents=True,exist_ok=True);catalog.write_text(json.dumps({'version':1,'examples':result},indent=2)+'\n')
if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__)
 for name in ['source','output','catalog']:p.add_argument('--'+name,type=Path,required=True)
 a=p.parse_args();package(a.source,a.output,a.catalog)
