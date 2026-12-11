const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const readline = require('node:readline');
const IPC = require('../ui/ipc-values.js');
const Timeline = require('../ui/chat-timeline.js');

function bridge(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-ui-store-'));
  const script = `import importlib.util,json,sys,types,pathlib\npkg=types.ModuleType('fabric_ui');pkg.__path__=[str(pathlib.Path(sys.argv[1]).parent)];sys.modules['fabric_ui']=pkg\nspec=importlib.util.spec_from_file_location('fabric_ui.ui_commands',sys.argv[1])\nm=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\nfor line in sys.stdin:\n r=json.loads(line)\n try: out={'id':r['id'],'result':m.dispatch(r,sys.argv[2])}\n except Exception as e: out={'id':r['id'],'error':str(e)}\n print(json.dumps(out),flush=True)\n`;
  const worker = spawn(process.env.PYTHON || 'python3', ['-u', '-c', script,
    path.resolve(__dirname, '../../scripts/startup/fabric_ui/ui_commands.py'), root]);
  const pending = new Map();
  readline.createInterface({input: worker.stdout}).on('line', line => {
    const result = JSON.parse(line), callback = pending.get(result.id);
    pending.delete(result.id);
    if(result.error) callback.reject(new Error(result.error));
    else callback.resolve(IPC.decode(result.result));
  });
  worker.stderr.on('data', chunk => process.stderr.write(chunk));
  let identity = 0;
  const invoke = (command, args = {}, options = {}) => new Promise((resolve, reject) => {
    const id = ++identity; pending.set(id, {resolve, reject});
    worker.stdin.write(JSON.stringify({id, command, args: IPC.encode(args), options: IPC.encode(options)}) + '\n');
  });
  t.after(() => {worker.kill(); fs.rmSync(root, {recursive: true, force: true})});
  return {invoke, root};
}

function workspace(invoke) {
  delete require.cache[require.resolve('../ui/workspace.js')];
  const api = require('../ui/workspace.js');
  api.configure({invoke, indexedDB: null, localStorage: {getItem: () => null}, storage: null});
  return api;
}

test('real Fabric serializer saves and reopens scene, history and image bytes through the native UI store', async t => {
  const {invoke} = bridge(t);
  let api = workspace(invoke);
  assert.equal(await api.load(), null);
  const picture = new File([new Uint8Array([0, 255, 128, 3])], 'reference.png', {type: 'image/png'});
  const item = {sceneId: 'scene-roundtrip', title: 'Fixture scene', sceneLoaded: true, detailLoaded: true,
    createdAt: 123, messages: [Timeline.setMeta(['You', 'Keep this scene\nreference.png', 123],
      {kind:'request',request:{text:'Keep this scene',files:[{id:'img1',name:'reference.png'}]}})],
    library: [{id:'img1',file:picture}], board: [{image: picture}], lastActivity: [],
    asset: {native: 'B'.repeat(140000), meshes: [{name: 'Cube'}]},
    undo: [{label: 'Before move'}], redo: [], renders: new Map(), offline: new Set(['retained'])};
  await api.save([item], 0, {groups: [{id: 'group-one', name: 'Project'}]});
  api = workspace(invoke);
  const saved = await api.load();
  assert.equal(saved.projects.length, 1);
  assert.equal(saved.projects[0].title, item.title);
  const reopened = saved.projects[0];
  Object.assign(reopened, await api.loadDetail(reopened));
  Object.assign(reopened, await api.loadScene(reopened, asset => {reopened.asset = asset; return true}));
  assert.equal(reopened.asset.native, item.asset.native);
  assert.deepEqual(reopened.asset.meshes, item.asset.meshes);
  assert.deepEqual(reopened.messages, item.messages);
  const retry=Timeline.requestOf(reopened.messages,reopened.messages[0],reopened.library);
  assert.equal(retry.text,'Keep this scene');
  assert.deepEqual(retry.missing,[]);
  assert.deepEqual([...new Uint8Array(await retry.files[0].arrayBuffer())],[0,255,128,3]);
  assert.deepEqual(reopened.undo, item.undo);
  assert.deepEqual([...reopened.offline], ['retained']);
  assert.deepEqual([...new Uint8Array(await reopened.board[0].image.arrayBuffer())], [0, 255, 128, 3]);
  // An unchanged second save must retain previously written external pieces.
  await api.save([reopened], 0);
  api = workspace(invoke);
  const again = (await api.load()).projects[0];
  Object.assign(again, await api.loadScene(again, asset => {again.asset = asset; return true}));
  assert.equal(again.asset.native, item.asset.native);
});

test('invalid writes and path traversal preserve the last valid workspace record', async t => {
  const {invoke, root} = bridge(t);
  const options = {headers: {'fabric-scene': 'valid-scene', 'fabric-kind': 'conversation'}};
  const bytes = new TextEncoder().encode('{"messages":["retained"]}');
  await invoke('workspace_write_scene', bytes, options);
  await assert.rejects(invoke('workspace_write_scene', new TextEncoder().encode('{'), options));
  assert.equal(new TextDecoder().decode(await invoke('workspace_read_scene', {id: 'valid-scene', kind: 'conversation'})), new TextDecoder().decode(bytes));
  await assert.rejects(invoke('workspace_write_scene', bytes,
    {headers: {'fabric-scene': '../../outside', 'fabric-kind': 'conversation'}}), /Invalid conversation/);
  await assert.rejects(invoke('workspace_read_blob', {hash: '../outside'}), /Invalid workspace/);
  assert.equal(fs.existsSync(path.join(root, 'outside.json')), false);
});

test('UI detects local clients, separates cloud connectivity from execution, and rejects provider credentials', async t => {
  const {invoke, root} = bridge(t);
  const status=await invoke('service_status');
  assert.equal(status.ui_only, false);
  assert.equal(status.cloud_sessions, true);
  assert.equal(status.local_runtime, true);
  assert.equal(typeof status.codex, 'boolean');
  assert.equal(status.server_url, 'https://cloud.fabric3d.ai');
  assert.equal(status.cloud.agents, false);
  await assert.rejects(invoke('generate_scene', {prompt: 'Make a cube'}), /asynchronous native session bridge/);
  await assert.rejects(invoke('save_dev_settings', {key: 'test-secret'}), /UI-only build/);
  assert.equal(fs.existsSync(path.join(root, 'ui-workspace')), false);
});


test('native chat saves preserve legacy Simple assets until Blender imports them', async t => {
  const {invoke} = bridge(t);
  let api=workspace(invoke);
  const item={sceneId:'legacy-simple',title:'Keep model',sceneLoaded:true,detailLoaded:true,
    messages:[['You','Preserve my model',123]],library:[],board:[],lastActivity:[],
    asset:{glb:'legacy-glb-bytes',meshes:[{name:'Original mesh'}]},
    undo:[{label:'Before original move'}],redo:[],renders:new Map(),offline:new Set()};
  await api.save([item],0);
  api=workspace(invoke);
  const reopened=(await api.load()).projects[0];
  Object.assign(reopened,await api.loadDetail(reopened),{sceneLoaded:true,detailLoaded:true,asset:null});
  api.deferHistory(reopened);
  reopened.messages.push(['You','New native message',124]);
  await api.save([reopened],0,{nativeOnly:true});
  api=workspace(invoke);
  const again=(await api.load()).projects[0];
  const scene=await api.loadScene(again,()=>true);
  assert.equal(scene.asset.glb,'legacy-glb-bytes');
  assert.equal(scene.asset.meshes[0].name,'Original mesh');
  assert.equal(scene.undo[0].label,'Before original move');
  const detail=await api.loadDetail(again);
  assert.equal(detail.messages.at(-1)[1],'New native message');
});
