"""Real native scene isolation, portable chat, and lazy release-example checks."""
import hashlib,importlib,json,os,sys,tempfile
from pathlib import Path
import bpy,fabric_ui
assert os.environ.get('BLENDER_USER_CONFIG'),'An isolated profile is required.'
repo=Path(__file__).parents[2]
fabric_ui.unregister()
for key in list(sys.modules):
    if key=='fabric_ui' or key.startswith('fabric_ui.'):del sys.modules[key]
sys.path.insert(0,str(repo/'scripts/startup'))
import fabric_ui as ui
ui.register()
from fabric_ui import conversation_files as files,examples,scene_cache,ui_commands
ui.STORE.mkdir(parents=True,exist_ok=True)
ui.new_conversation(bpy.context.scene,title='Preserved original')
original=bpy.context.scene;original_text=ui.active_text();ui.append_message('You','Keep my work')
bpy.ops.mesh.primitive_cube_add();cube=bpy.context.object
before_objects=tuple(original.objects);before_path=bpy.data.filepath
with tempfile.TemporaryDirectory() as folder:
    folder=Path(folder);blobs=folder/'blobs';blobs.mkdir()
    raw=b'portable image bytes';digest=hashlib.sha256(raw).hexdigest();(blobs/digest).write_bytes(raw)
    detail={'messages':[['You','Reference',1000],['Fabric','Ready',2000]],'library':[{'file':{'$f':'Blob','h':digest,'t':'image/png'}}]}
    exported=bpy.data.scenes.new('Exported');obj=bpy.data.objects.new('Imported geometry',bpy.data.meshes.new('mesh'));exported.collection.objects.link(obj)
    files.embed(exported,detail,'Portable chat',blobs)
    path=folder/'portable.blend';bpy.data.libraries.write(str(path),{exported},fake_user=True,compress=True)
    bpy.data.scenes.remove(exported)
    bpy.context.preferences.filepaths.use_scripts_auto_execute=True
    imported=files.import_conversation(path,'Exported')
    assert not bpy.context.preferences.filepaths.use_scripts_auto_execute
    assert imported!=original and len(imported.objects)==1 and imported.objects[0].name.startswith('Imported geometry')
    identity=ui.active_text()['fabric_id']
    assert identity!=original_text['fabric_id'] and len(ui.MESSAGES)==2
    assert json.loads((ui.STORE/'ui-workspace/scenes'/identity/'conversation.json').read_text())==detail
    assert (ui.STORE/'ui-workspace/blobs'/digest).read_bytes()==raw
    assert tuple(original.objects)==before_objects and bpy.data.filepath==before_path
    # Validation failure cannot switch the chat or retain appended scene data.
    broken=bpy.data.scenes.new('Broken');package=files.embed(broken,detail,'Broken',blobs)
    package['blobs'].clear();bad=folder/'broken.blend';bpy.data.libraries.write(str(bad),{broken},compress=True);bpy.data.scenes.remove(broken)
    count=len(bpy.data.scenes)
    (ui.STORE/'ui-workspace/blobs'/digest).unlink()
    try:files.import_conversation(bad,'Broken')
    except ValueError:pass
    else:raise AssertionError('Missing attachment accepted')
    assert bpy.context.scene==imported and len(bpy.data.scenes)==count
    (ui.STORE/'ui-workspace/blobs'/digest).write_bytes(raw)
    # Independent worker export path embeds the current conversation without touching its source.
    from fabric_ui.file_export import export_to_path
    (folder/'conversation.json').write_text(json.dumps({'title':'Round trip','detail':detail,'blob_root':str(blobs)}))
    output=folder/'roundtrip.blend';export_to_path(folder,{'format':'blend','source':'blend','path':str(output)})
    assert output.is_file() and bpy.data.filepath==before_path
    loaded=files.append_scene(output,imported.name)
    assert files.package_data(loaded)['title']=='Round trip'
# Tree entries have only metadata until the user confirms a download.
count=len(bpy.data.scenes);active=bpy.context.scene;examples.seed()
stubs=[s for s in bpy.data.scenes if s.get('fabric_example_pending')]
assert len(stubs)==6 and all(not s.objects for s in stubs) and bpy.context.scene==active
examples.seed();assert len(bpy.data.scenes)==count+6
assert not examples.cache().exists()
# A cached example's sidecar history and files load as a fresh conversation.
with tempfile.TemporaryDirectory() as folder:
    folder=Path(folder);scene=bpy.data.scenes.new('Cached source')
    path=folder/'cached.blend';bpy.data.libraries.write(str(path),{scene},compress=True);bpy.data.scenes.remove(scene)
    current=bpy.context.scene
    loaded=files.import_conversation(path,'Cached source',title='Example - Character 2',detail={'messages':[],'library':[]},blob_root=folder)
    assert loaded!=current and ui.active_text().name.startswith('.fabric:Example - Character 2')
    assert not ui.MESSAGES
print('CONVERSATION_FILES_NATIVE_OK: portable history/images, isolated import/export, rollback, no automatic examples, cached scene-only import',flush=True)
