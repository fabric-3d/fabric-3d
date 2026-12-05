const assert=require('node:assert/strict');
const test=require('node:test');
const {create}=require('../ui/theme-sync.js');
test('a single color choice ignores old host echoes until the new theme commits',async()=>{
  let finish;
  const sync=create({send:()=>new Promise(resolve=>finish=resolve)});
  const wanted={paper:'Sky',dark:true},old={paper:'Paper',dark:true};
  const pending=sync.request(wanted);
  assert.equal(sync.accepts(old),false);assert.equal(sync.accepts(wanted),true);
  finish(wanted);assert.deepEqual(await pending,wanted);
  assert.equal(sync.accepts({paper:'Mint',dark:false}),true);
});
test('an older request cannot overwrite a newer palette or clear its pending state',async()=>{
  const pending=[];
  const sync=create({send:theme=>new Promise(resolve=>pending.push({theme,resolve}))});
  const first=sync.request({paper:'Sky',dark:true});
  const last=sync.request({paper:'Mint',dark:false});
  pending[0].resolve(pending[0].theme);assert.equal(await first,null);
  assert.equal(sync.accepts(pending[0].theme),false);
  pending[1].resolve(pending[1].theme);assert.deepEqual(await last,pending[1].theme);
});
test('a failed request releases the pending state so native settings still work',async()=>{
  const sync=create({send:async()=>{throw new Error('fixture failure')}});
  await assert.rejects(sync.request({paper:'Sky',dark:true}),/fixture failure/);
  assert.equal(sync.accepts({paper:'Rose',dark:false}),true);
});
