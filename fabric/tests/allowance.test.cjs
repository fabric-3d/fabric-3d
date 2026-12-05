const assert=require('node:assert/strict');
const test=require('node:test');
const {describe}=require('../ui/allowance.js');
const state=(usage)=>({me:{usage},catalog:{free_weekly_hours:5,plans:[{id:'free',included_hours:20},{id:'pro',included_hours:220}]}});
test('paid allowance follows server balance without subtracting reservations twice',()=>{
  assert.equal(describe(state({plan:'pro',included_hours:110,reserved_hours:10})).fraction,.5);
  assert.equal(describe(state({plan:'pro',included_hours:55})).fraction,.25);
});
test('free circle reflects the tighter weekly and monthly limits',()=>{
  assert.equal(describe(state({plan:'free',included_hours:17,free_weekly_hours_remaining:2})).fraction,.4);
  assert.equal(describe(state({plan:'free',included_hours:1,free_weekly_hours_remaining:4})).fraction,.2);
});
test('purchased credits remain visible without inventing a total credit allocation',()=>{
  const value=describe(state({plan:'pro',included_hours:0,purchased_credits:50}));
  assert.equal(value.fraction,0);assert.match(value.label,/50 purchased credits/);
});
test('unavailable balances and missing allocation show unknown rather than exhausted',()=>{
  assert.equal(describe(null).fraction,null);
  assert.equal(describe({me:{usage:{plan:'new',included_hours:5}}}).fraction,null);
  assert.equal(describe(state({plan:'pro',included_hours:-1})).fraction,null);
});
