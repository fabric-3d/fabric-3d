const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
const IPC=require('../ui/ipc-values.js');

test('binary scene/image payloads and slices survive JSON transport',()=>{
  const original=Uint8Array.from({length:90000},(_,i)=>i%251).subarray(31,80000);
  const wire=JSON.parse(JSON.stringify(IPC.encode({image:original,scene:original.buffer})));
  const decoded=IPC.decode(wire);
  assert.deepEqual(new Uint8Array(decoded.image),original);
  assert.deepEqual(new Uint8Array(decoded.scene),new Uint8Array(original.buffer));
  assert(IPC.decode(wire,true).image instanceof Uint8Array);
});

test('visible native invoke carries binary bodies, headers, and channels',async()=>{
  let request;
  const context={crypto:require('node:crypto').webcrypto,Uint8Array,ArrayBuffer,btoa,atob,FabricIPC:IPC};
  context.window={webkit:{messageHandlers:{fabricInvoke:{postMessage:text=>{request=JSON.parse(text)}}}}};
  vm.createContext(context);
  const source=fs.readFileSync(path.join(root,'ui/native-bridge.js'),'utf8');
  vm.runInContext(source.slice(0,source.indexOf(' let geometry='))+'})();',context);
  const invoke=context.window.__TAURI__.core.invoke;
  const bytes=Uint8Array.from([0,255,80]);
  const pending=invoke('workspace_write_scene',bytes,{headers:{'fabric-scene':'chat1','fabric-kind':'asset'}});
  assert.equal(request.options.headers['fabric-scene'],'chat1');
  assert.deepEqual(IPC.decode(request.args,true),bytes);
  context.window.__fabricDeliver({id:request.id,result:IPC.encode(bytes)});
  assert.deepEqual(new Uint8Array(await pending),bytes);
});
