const test=require('node:test');
const assert=require('node:assert/strict');
const pending=require('../ui/chat-pending.js');

test('live follow-ups are delivered in order once and do not create notes',async()=>{
  const job={localLive:true}, calls=[];
  const send=async text=>{calls.push(text);return 'accepted'};
  const first=['You','Change color'],second=['You','Keep the shape'];
  await Promise.all([pending.sendFollowup(job,first,send),pending.sendFollowup(job,second,send)]);
  assert.deepEqual(calls,['Change color','Keep the shape']);
  assert.equal(pending.noteState(first[0]),'Sent to the active turn');
  assert.doesNotMatch(first[0],/note/);
  assert.equal(pending.includeInHistory(first[0]),true);
  assert.deepEqual(pending.settleFollowups(job,true),{drafts:[],next:[]});
});
test('an unsupported backend queues a normal turn and stop restores drafts',async()=>{
  for(const canContinue of [true,false]){
    const job={},turn=['You','Add a lamp'];
    await pending.sendFollowup(job,turn,()=>assert.fail());
    assert.match(turn[0],/Queued/);
    const settled=pending.settleFollowups(job,canContinue);
    assert.deepEqual(settled[canContinue?'next':'drafts'],['Add a lamp']);
    assert.equal(pending.includeInHistory(turn[0]),canContinue);
    assert.deepEqual(pending.settleFollowups(job,true),{drafts:[],next:[]});
  }
});
test('ambiguous delivery is not retried and cloud labels are unchanged',async()=>{
  const job={localLive:true},turn=['You','Generate one image'];
  await pending.sendFollowup(job,turn,async()=>{throw Error('disconnected')});
  assert.deepEqual(pending.settleFollowups(job,true),{drafts:['Generate one image'],next:[]});
  assert.match(turn[0],/unconfirmed/);
  assert.equal(pending.includeInHistory(turn[0]),false);
  assert.equal(pending.noteLabel('read'),'You · note · read');
});
