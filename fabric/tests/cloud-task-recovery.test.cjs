const test=require('node:test');
const assert=require('node:assert/strict');
const {parseHTML}=require('./dom/node_modules/linkedom');
const {create}=require('../ui/cloud-task-recovery.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(invoke,resume=async()=>{}){
  const {document}=parseHTML('<html><body><div id="fabric-review"><div class="composer"></div></div></body></html>');
  const one={sceneId:'one',sceneLoaded:true},two={sceneId:'two',sceneLoaded:true};let selected=one;
  const control=create({document,invoke,current:()=>selected,enabled:target=>!!target,resume});
  return {document,one,two,control,select:target=>selected=target};
}
test('changing conversations while lookup is in flight shows the latest conversation',async()=>{
  let release;const calls=[];
  const f=fixture(async(_,args)=>{calls.push(args.sceneId);if(args.sceneId==='one')await new Promise(resolve=>release=resolve);return {id:args.sceneId,label:args.sceneId,can_resume:true};});
  const pending=f.control.refresh();f.select(f.two);await f.control.refresh();release();await pending;await tick();
  assert.deepEqual(calls,['one','two']);assert.equal(f.document.querySelector('strong').textContent,'two');
});
test('automatic reattachment runs once and then displays paused status without a modal',async()=>{
  let working=true,attachments=0;
  const f=fixture(async()=>working?{id:'task',state:'working',auto_attach:true}:{id:'task',state:'blocked',label:'Needs your input',can_resume:true},async()=>{attachments++;working=false;});
  await f.control.refresh();await tick();assert.equal(attachments,1);
  assert.equal(f.document.querySelector('strong').textContent,'Needs your input');
  assert.equal(f.document.querySelectorAll('dialog').length,0);
  assert.equal(f.document.querySelector('button').textContent,'Resume task');
});
test('an unacknowledged completed result does not cause an automatic attachment loop',async()=>{
  let attachments=0;const f=fixture(async()=>({id:'task',state:'complete',auto_attach:true}),async()=>attachments++);
  await f.control.refresh();await tick();await tick();assert.equal(attachments,1);
  assert.equal(f.document.querySelector('button').textContent,'Reconnect task');
});
test('Stop saves intent through native transport and refreshes its inline status',async()=>{
  let stopped=false;const f=fixture(async(command)=>{if(command==='cloud_task_stop')stopped=true;return {id:'task',state:stopped?'stop_pending':'blocked',can_resume:!stopped,label:stopped?'Stop pending':'Needs your input'};});
  await f.control.refresh();await f.document.querySelectorAll('button')[1].onclick();
  assert(stopped);assert.equal(f.document.querySelector('button').disabled,true);
  assert.equal(f.document.querySelectorAll('button')[1].textContent,'Retry Stop');
});
test('clearing invalidates a delayed lookup',async()=>{
  let release;const f=fixture(async()=>{await new Promise(resolve=>release=resolve);return {id:'task'};});
  const pending=f.control.refresh();f.control.clear();release();await pending;
  assert.equal(f.document.querySelectorAll('.cloud-task-recovery').length,0);
});
