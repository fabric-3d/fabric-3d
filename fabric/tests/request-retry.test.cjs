const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Timeline = require('../ui/chat-timeline.js');
const Files = require('../ui/durable-files.js');

test('retry restores the exact prompt and attachments after durable save, including duplicate filenames', async () => {
  const original = new File(['original image'], 'reference.png', {type:'image/png'});
  const later = new File(['different image'], 'reference.png', {type:'image/png'});
  const mesh = new File(['mesh bytes'], 'apartment.glb');
  const request = Timeline.setMeta(['You','Generate this\nreference.png, apartment.glb'], {
    kind:'request',request:{text:'Generate this',files:[{id:'img1',name:original.name},{id:'img2',name:mesh.name}]}
  });
  const state = {messages:[request,['Fabric','Failed']],library:[
    {id:'img3',file:later},{id:'img1',file:original},{id:'img2',file:mesh}
  ]};
  const reopened = Files.decode(structuredClone(await Files.encode(state)));
  const retry = Timeline.requestOf(reopened.messages,reopened.messages[1],reopened.library);
  assert.equal(retry.text,'Generate this');
  assert.deepEqual(retry.missing,[]);
  assert.deepEqual(await Promise.all(retry.files.map(file=>file.text())),['original image','mesh bytes']);
});

test('retry uses legacy attachments and skips approval messages', () => {
  const image = new File(['image'],'tree.png');
  const mesh = new File(['mesh'],'monkey.glb');
  const request = ['You','Swing between these trees\ntree.png, monkey.glb'];
  const messages = [request,['You','Use this reference'],['Fabric','Failed']];
  const retry = Timeline.requestOf(messages,messages[2],[{file:image},{file:mesh}]);
  assert.equal(retry.text,'Swing between these trees');
  assert.deepEqual(retry.files,[image,mesh]);
  assert.deepEqual(retry.missing,[]);
});

test('missing original attachments cannot silently use a different image with the same name', () => {
  const request = Timeline.setMeta(['You','Generate this\nreference.png'], {
    request:{text:'Generate this',files:[{id:'removed',name:'reference.png'}]}
  });
  const retry = Timeline.requestOf([request],request,[{id:'replacement',file:new File(['wrong'],'reference.png')}]);
  assert.deepEqual(retry.files,[]);
  assert.deepEqual(retry.missing,['reference.png']);
});

// Exercise the actual button handler with the real request resolver, without
// starting a native scene or a paid agent request.
function retryButton(target) {
  const source = fs.readFileSync(require.resolve('../ui/app.js'),'utf8');
  const handler = source.slice(source.indexOf('    retry(turn){'),source.indexOf('    // "Finish the rest"'));
  const sent = [], events = [];
  const context = {
    chat:()=>target,requestOf:(chat,turn)=>Timeline.requestOf(chat.messages,turn,chat.library),
    window:{FabricAccount:{event:(...args)=>events.push(args)}},
    buildScene:(...args)=>sent.push(args),saveWorkspace:()=>{},renderChat:()=>{}
  };
  return {actions:vm.runInNewContext('({'+handler+'})',context),sent,events};
}

test('Retry button sends restored files once and does nothing during an active request', () => {
  const file = new File(['image'],'tree.png');
  const request = ['You','Make a tree\ntree.png'];
  const target = {sceneId:'monkey',messages:[request,['Fabric','Failed']],library:[{file}],attachments:[]};
  const {actions,sent,events} = retryButton(target);
  actions.retry(target.messages[1]);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],target);
  assert.equal(sent[0][1],'Make a tree');
  assert.deepEqual(sent[0][2],[file]);
  assert.equal(events.length,1);
  target.busy = true;
  actions.retry(target.messages[1]);
  assert.equal(sent.length,1);
});

test('Retry button restores the draft and reports missing files without sending an incomplete request', () => {
  const request = ['You','Make a tree\nmissing.png'];
  const target = {messages:[request,['Fabric','Failed']],library:[],attachments:[]};
  const {actions,sent} = retryButton(target);
  actions.retry(target.messages[1]);
  assert.equal(sent.length,0);
  assert.equal(target.draft,'Make a tree');
  assert.match(target.status,/Reattach missing.png/);
});
