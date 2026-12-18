const test=require('node:test'),assert=require('node:assert/strict');
const {parseHTML}=require('./dom/node_modules/linkedom');
const {window:win}=parseHTML('<html><body><section id="fabric-review"><form class="composer"></form></section></body></html>');
global.document=win.document;global.window=win;
require('../ui/cloud-questions.js');
const api=win.FabricCloudQuestions;
const event={images:[{reference:true},{reference:true}],options:['Use these references','Reject reference'],question:'Reference review. One generation per item?'};
test('inline mixed review uses the original rows and ordered decisions',async()=>{
 const calls=[];
 assert.equal(api.isReview(event),true);
 assert.equal(api.isReview({...event,options:['Approve reference','Other image']}),false);
 const groups=api.reviewControls(event,async(...args)=>calls.push(args));
 for(const group of groups)document.body.append(group);
 await groups[1].querySelector('button[data-accept=false]').onclick();
 assert.equal(calls.length,0);
 await groups[0].querySelector('button[data-accept=true]').onclick();
 assert.deepEqual(calls[0][1].referenceDecisions,[true,false]);
 assert.equal(document.querySelector('.chat-input-request,.inline-review'),null);
});
test('single image reply can retry failed transport',async()=>{
 let attempts=0;
 const [group]=api.reviewControls({...event,images:event.images.slice(0,1)},async(_,d)=>{
  assert.equal(d.referenceApproved,true);
  if(++attempts===1)throw Error('Offline');
 });
 document.body.append(group);
 const button=group.querySelector('button');
 await button.onclick();assert.equal(group.querySelector('[role=alert]').textContent,'Offline');
 await button.onclick();assert.equal(attempts,2);assert.equal(group.isConnected,false);
});
