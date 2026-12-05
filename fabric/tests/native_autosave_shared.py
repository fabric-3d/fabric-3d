"""Shared IDs stay shared across autosave and a fresh-process restart."""
import os,time
import bpy,fabric_ui
from fabric_ui import autosave
assert os.environ.get('BLENDER_USER_CONFIG')
if os.environ.get('FABRIC_AUTOSAVE_VERIFY'):
 path=autosave.startup_base();assert path
 bpy.ops.wm.open_mainfile(filepath=str(path),load_ui=False)
 assert autosave.recover()
 a=bpy.data.scenes['Shared A'];b=bpy.data.scenes['Shared B']
 assert a.objects['Cube']==b.objects['Cube']
 assert a.objects['Cube'].location.x==12
 assert a.objects['Cube'].active_material==b.objects['Cube'].active_material
 assert bpy.context.scene==b
 print('NATIVE_SHARED_RESTART_PASS: object identity, materials, transform and active conversation preserved',flush=True)
else:
 a=bpy.context.scene;a.name='Shared A';fabric_ui.new_conversation(a)
 cube=a.objects['Cube'];cube.location.x=12
 cube.active_material=bpy.data.materials.new('Shared material')
 fabric_ui.new_conversation();b=bpy.context.scene;b.name='Shared B';b.collection.objects.link(cube)
 autosave.mark_scene(a);autosave.mark_scene(b);autosave.tick(force=True)
 while autosave.FUTURE:
  time.sleep(.01);autosave.tick()
 manifest=autosave.read_manifest()
 assert manifest.get('project') and not manifest['scenes'],manifest
 assert autosave.status()['state']=='saved'
 print('NATIVE_SHARED_AUTOSAVE_PASS: linked scenes use one atomic workspace checkpoint',flush=True)
autosave.shutdown()
