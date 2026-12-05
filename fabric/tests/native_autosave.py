"""Real native checkpoints: recovery, dirty images, bounded save interval and retry."""
import gzip,json,os,time
from pathlib import Path
from unittest.mock import patch
import bpy
import fabric_ui
from fabric_ui import autosave
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
def drain():
 started=time.monotonic()
 while autosave.FUTURE is not None:
  assert time.monotonic()-started<30,'Autosave worker did not finish'
  time.sleep(.01);autosave.tick()

if os.environ.get('FABRIC_AUTOSAVE_VERIFY'):
 assert autosave.recover()
 manifest=autosave.read_manifest()
 assert len(bpy.data.scenes)==2
 a=next(scene for scene in bpy.data.scenes if scene.name=='Saved A')
 assert a.objects['Cube'].location.x==9
 image=a.objects['Cube'].active_material.node_tree.nodes['Painted texture'].image
 assert image.packed_file and abs(image.pixels[0]-.2)<.01
 assert bpy.context.scene.name=='Saved B'
 print('NATIVE_AUTOSAVE_RESTART_PASS: both scenes, active thread, object names and painted texture restored',flush=True)
else:
 a=bpy.context.scene;a.name='Saved A';ta=fabric_ui.new_conversation(a);aid=ta['fabric_id']
 a.objects['Cube'].location.x=6
 material=bpy.data.materials.new('Paint test');material.use_nodes=True;a.objects['Cube'].data.materials.clear();a.objects['Cube'].data.materials.append(material)
 image=bpy.data.images.new('Painted pixels',width=4,height=4);image.pixels[:]=[.2,.4,.6,1]*16
 node=material.node_tree.nodes.new('ShaderNodeTexImage');node.name='Painted texture';node.image=image
 tb=fabric_ui.new_conversation();b=bpy.context.scene;b.name='Saved B';bid=tb['fabric_id']
 bpy.ops.mesh.primitive_cube_add(location=(0,3,0));bpy.context.object.name='B Cube'
 autosave.reset();autosave.mark_scene(a);autosave.mark_scene(b)
 autosave.tick(force=True);drain();manifest=autosave.read_manifest()
 assert autosave.status()['state']=='saved' and {aid,bid}.issubset(manifest['scenes'])
 for record in manifest['scenes'].values():
  with gzip.open(autosave.root()/record['file'],'rb') as source:assert source.read(7)==b'BLENDER'
 unchanged=manifest['scenes'][bid]['file'];previous=(autosave.root()/'manifest.json').read_bytes()
 a.objects['Cube'].location.x=7;autosave.mark_scene(a)
 with patch('fabric_ui.ui_commands.atomic_write',side_effect=OSError('fixture disk full')):
  autosave.tick(force=True);drain()
 assert autosave.status()['state']=='error' and aid in autosave.DIRTY
 assert (autosave.root()/'manifest.json').read_bytes()==previous
 autosave.RETRY_AT=0;autosave.tick(force=True);drain()
 assert autosave.status()['state']=='saved'
 assert autosave.read_manifest()['scenes'][bid]['file']==unchanged,'Unchanged scene was rewritten'
 for x in [8,9]:
  a.objects['Cube'].location.x=x;autosave.mark_scene(a)
  autosave.DIRTY[aid]['since']=time.monotonic()-autosave.MAX_SECONDS-1
  autosave.tick();assert autosave.FUTURE is not None,'Continuous edits postponed checkpoint indefinitely'
  drain()
 assert len(autosave.read_manifest()['scenes'][aid]['history'])==2
 assert not list(autosave.root().glob('.stage-*'))
 autosave.shutdown()
 print('NATIVE_AUTOSAVE_PASS: atomic recovery files, packed dirty pixels, per-scene writes, retry, bounded interval and rotation',flush=True)
