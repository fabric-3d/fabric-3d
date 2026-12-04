const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const Summary=require('../ui/run-summary.js');
const Timeline=require('../ui/chat-timeline.js');

test('native agent requests never read or serialize full scene blobs',async()=>{
 const sent=[];
 const window={webkit:{messageHandlers:{fabricInvoke:{postMessage(raw){sent.push(raw)}}}},addEventListener(){}};
 const context={window,crypto:webcrypto,document:{readyState:'loading',addEventListener(){}},console,btoa,atob};
 for(const file of ['ipc-values.js','native-bridge.js'])vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/'+file,'utf8'),context);
 const args={sceneId:'large-native-scene',prompt:'reduce the faces',progress:new window.__TAURI__.core.Channel(()=>{})};
 for(const field of ['scene','native','glb','data','asset'])Object.defineProperty(args,field,{enumerable:true,get(){throw new Error('full scene was accessed: '+field)}});
 const pending=window.__TAURI__.core.invoke('generate_scene',args);
 assert.equal(sent.length,1);assert(sent[0].length<1024);
 const request=JSON.parse(sent[0]);assert.equal(request.args.sceneId,'large-native-scene');
 assert.equal(request.args.prompt,'reduce the faces');assert(request.args.progress.__fabric_channel__);
 for(const field of ['scene','native','glb','data','asset'])assert.equal(Object.hasOwn(request.args,field),false);
 window.__fabricDeliver({id:request.id,result:{started:true}});
 assert.equal((await pending).started,true);
});

test('failed runs do not imply that native edits were restored or verified',()=>{
 for(const outcome of ['failed','stopped','agent_stopped']){
  const text=Summary.compose({outcome,reason:'RangeError: Out of memory',kept:false,asset:{meshes:[{name:'Luffy Body'}]}});
  assert.match(text,/native scene was not verified/);assert.match(text,/Last confirmed scene: Luffy Body/);
  assert.doesNotMatch(text,/In your scene now|exactly as it was/);
  const card=Timeline.resultParts(['@all',text]);assert.match(card.safety,/may contain changes/);
 }
 const legacy=Timeline.resultParts(['@all',"This didn't finish: RangeError: Out of memory. Nothing from this run was saved.\n\nIn your scene now: Luffy Body."]);
 assert.match(legacy.safety,/not verified/);assert.doesNotMatch(legacy.safety,/exactly as it was/);
 assert.match(legacy.facts.join(' '),/Last confirmed scene/);
});
