const test=require('node:test');
const assert=require('node:assert/strict');
const {selectedText,install}=require('../ui/clipboard.js');
const event={key:'c',ctrlKey:true,target:{closest:()=>null}};
test('Ctrl+C and Cmd+C copy only the selected prompt text',()=>{
 const document={activeElement:{matches:()=>true,value:'before selected after',selectionStart:7,selectionEnd:15}};
 assert.equal(selectedText(document,event),'selected');
 assert.equal(selectedText(document,{...event,ctrlKey:false,metaKey:true}),'selected');
 document.activeElement.selectionEnd=7;assert.equal(selectedText(document,event),null);
 document.activeElement.type='password';document.activeElement.selectionEnd=15;assert.equal(selectedText(document,event),null);
});
test('chat selection is copied while viewport shortcuts retain their normal scope',()=>{
 const document={activeElement:{matches:()=>false},getSelection:()=>({anchorNode:{parentElement:{closest:()=>true}},toString:()=> 'chat selection'})};
 assert.equal(selectedText(document,event),'chat selection');
 assert.equal(selectedText(document,{...event,target:{closest:()=>true}}),null);
 assert.equal(selectedText(document,{...event,ctrlKey:false}),null);
});
test('a handled text copy prevents scene shortcuts and uses the native writer',async()=>{
 let handler,removed,written;const document={activeElement:{matches:()=>true,value:'copy me',selectionStart:0,selectionEnd:7},addEventListener:(name,fn)=>handler=fn,removeEventListener:(name,fn)=>removed=fn};
 const stop=install({document,writeText:async value=>written=value});let prevented=false,stopped=false;
 handler({...event,preventDefault:()=>prevented=true,stopPropagation:()=>stopped=true});await Promise.resolve();
 assert.equal(written,'copy me');assert.ok(prevented&&stopped);stop();assert.equal(removed,handler);
});
