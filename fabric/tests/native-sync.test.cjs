const {test}=require('node:test');
const assert=require('node:assert/strict');
const {start}=require('../ui/native-sync.js');
function clock(){
 let next=0;const tasks=new Map();
 return {setTimeout(fn,delay){tasks.set(++next,{fn,delay});return next},clearTimeout(id){tasks.delete(id)},
  delay(){assert.equal(tasks.size,1);return [...tasks.values()][0].delay},async fire(){const [id,job]=[...tasks][0];tasks.delete(id);await job.fn()}};
}
test('native sync rests when idle/hidden and wakes immediately for changes',async()=>{
 const timer=clock();let calls=0,simple=false,active=false,visible=true;
 const sync=start({clock:timer,run:async()=>{calls++},simple:()=>simple,active:()=>active,visible:()=>visible});
 await timer.fire();assert.equal(calls,1);assert.equal(timer.delay(),1500);
 simple=true;sync.wake();assert.equal(timer.delay(),0);await timer.fire();assert.equal(timer.delay(),1200);
 simple=false;active=true;await timer.fire();assert.equal(timer.delay(),400);
 visible=false;await timer.fire();assert.equal(calls,3);assert.equal(timer.delay(),5000);
 visible=true;sync.wake();await timer.fire();assert.equal(calls,4);
 sync.stop();
});
test('bursts during a slow native call coalesce into one follow-up without overlap',async()=>{
 const timer=clock();let finish,calls=0;
 const sync=start({clock:timer,run:()=>{calls++;return new Promise(resolve=>finish=resolve)},simple:()=>false,active:()=>false,visible:()=>true});
 const first=timer.fire();sync.wake();sync.wake();sync.wake();assert.equal(calls,1);
 finish();await first;assert.equal(timer.delay(),0);
 const second=timer.fire();assert.equal(calls,2);sync.stop();finish();await second;
});
