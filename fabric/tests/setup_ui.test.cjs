const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {parseHTML,HTMLSelectElement}=require('./dom/node_modules/linkedom');

// Linkedom parses the production markup but does not implement native dialog
// methods or a writable select value. Supply only those browser primitives.
Object.defineProperty(HTMLSelectElement.prototype,'value',{
  configurable:true,
  get(){return [...this.options].find(option=>option.hasAttribute('selected'))?.value??this.options[0]?.value??''},
  set(value){for(const option of this.options)option.toggleAttribute('selected',option.value===value)},
});
const tick=async()=>{for(let i=0;i<30;i++)await Promise.resolve()};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const signed=(id='member')=>({me:{id,guest:false,email:id+'@example.test'},signin_available:true});
const complete=(key='codex',id='member')=>({account_id:id,selected:key,complete:true,busy:false,choices:[{key:'codex',name:'Codex'},{key:'claude',name:'Claude'}],checks:Object.fromEntries(['account','cloud_connection','agent_connection','text','cloud_call','image'].map(key=>[key,{state:'passed'}]))});

function fixture(options={}){
  const {window}=parseHTML('<html><body><main id="fabric-review"></main></body></html>');
  const document=window.document,create=document.createElement.bind(document);
  document.createElement=tag=>{
    const element=create(tag);
    if(tag==='dialog'){
      Object.defineProperty(element,'open',{get:()=>element.hasAttribute('open')});
      element.showModal=()=>element.setAttribute('open','');
      element.close=()=>{element.removeAttribute('open');element.dispatchEvent(new window.Event('close'))};
    }
    return element;
  };
  const calls=[],choices=[],timers=new Map();let serial=0;
  let server={...complete(),complete:false,selected:null,checks:{account:{state:'passed'},cloud_connection:{state:'passed'}}};
  const handlers={
    setup_discover:()=>structuredClone(server),setup_status:()=>structuredClone(server),
    browser_setup_status:()=>({state:'failed',installed:false,error:'Optional browser unavailable'}),
    setup_run_checks:({key})=>{server=complete(key);return structuredClone(server)},
    setup_finish:()=>({backend:server.selected}),setup_cancel:()=>{server.busy=false;return structuredClone(server)},
    ...options.handlers,
  };
  const invoke=async(command,args)=>{calls.push({command,args});return handlers[command]?.(args)};
  const context={window,console,module:{exports:{}},setTimeout(fn,delay){const id=++serial;timers.set(id,{fn,delay});return id},clearTimeout(id){timers.delete(id)}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../ui/setup.js'),'utf8'),context);
  const setup=context.module.exports.create({invoke,document,onChoice:choice=>choices.push(choice),...options.props});
  const dialog=document.querySelector('.fabric-setup');
  return {setup,dialog,window,calls,choices,timers,find:selector=>dialog.querySelector(selector),setServer:value=>{server=value},
    async choose(key){const select=dialog.querySelector('[data-setup-agent]');select.value=key;select.onchange();await tick()},
  };
}

test('first launch and welcomed guests must connect an account; Escape and close cannot bypass setup',async()=>{
  const f=fixture();await f.setup.account({me:{id:'guest',guest:true},welcomed:true});await tick();
  assert.equal(f.dialog.open,true);assert.equal(f.find('[data-setup-close]'),null);
  assert.equal(f.find('[data-setup-signin]').textContent.trim(),'Sign in with Google');
  assert.equal(f.find('[data-setup-finish]').disabled,true);assert.equal(f.setup.close(),false);
  const cancel=new f.window.Event('cancel',{cancelable:true});f.dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented,true);assert.equal(f.dialog.open,true);
  await f.find('[data-setup-finish]').onclick();
  assert.equal(f.calls.some(call=>call.command==='setup_finish'),false);
  assert.equal(f.calls.some(call=>call.command==='setup_discover'),false);
});

test('Google sign-in failures stay visible in the required modal and can be retried',async()=>{
  let attempts=0;
  const f=fixture({props:{signIn:async()=>{attempts++;throw new Error('Google sign-in could not open')}}});
  await f.setup.account({me:null,signin_available:true});
  await f.find('[data-setup-signin]').onclick();
  assert.match(f.find('[data-setup-account-status]').textContent,/could not open/);
  assert.equal(f.dialog.open,true);assert.equal(f.find('[data-setup-finish]').disabled,true);
  await f.find('[data-setup-signin]').onclick();assert.equal(attempts,2);
});

test('an account alone is insufficient; selecting a verified agent enables Continue independently of optional browser failure',async()=>{
  const f=fixture();await f.setup.account(signed());await tick();
  assert.equal(f.dialog.open,true);assert.equal(f.find('[data-setup-agent]').value,'');
  assert.equal(f.find('[data-setup-finish]').disabled,true);assert.equal(f.setup.close(),false);
  assert.equal(f.calls.some(call=>call.command==='setup_run_checks'),false,'opening setup must not charge for a default agent');
  await f.choose('codex');
  assert.equal(f.find('[data-setup-finish]').disabled,false);
  assert.match(f.find('[data-browser-summary]').textContent,/failed/);
  await f.find('[data-setup-finish]').onclick();
  assert.equal(f.dialog.open,false);assert.equal(f.choices[0].backend,'codex');
});

test('agent checks in progress cannot dismiss setup, and a failed agent offers an explicit retry',async()=>{
  const check=deferred();let runs=0;
  const f=fixture({handlers:{setup_run_checks:async({key})=>{
    if(++runs===1)return check.promise;
    f.setServer(complete(key));return complete(key);
  }}});
  await f.setup.account(signed());await tick();await f.choose('codex');
  assert.equal(f.setup.close(),false);assert.equal(f.find('[data-setup-finish]').disabled,true);
  check.resolve({...complete(),complete:false,error:'Agent is not signed in',checks:{account:{state:'passed'},cloud_connection:{state:'passed'},agent_connection:{state:'failed'}}});await tick();
  assert.equal(f.find('[data-setup-retry]').hidden,false);
  await f.find('[data-setup-retry]').onclick();await tick();
  assert.equal(runs,2);assert.equal(f.find('[data-setup-finish]').disabled,false);
});

test('a completed saved setup does not reopen or repeat generation checks',async()=>{
  const f=fixture();f.setServer(complete());await f.setup.account(signed());await tick();
  assert.equal(f.dialog.open,false);assert.equal(f.calls.some(call=>call.command==='setup_run_checks'),false);
});

test('exhausted Cloud usage is an amber warning and Continue still selects the local agent',async()=>{
  const limited={...complete(),checks:{...complete().checks,image:{state:'warning',status:402,message:'Usage allowance exhausted.'}}};
  const f=fixture({handlers:{setup_run_checks:()=>{f.setServer(limited);return limited}}});
  await f.setup.account(signed());await tick();await f.choose('codex');
  assert.equal(f.find('[data-setup-status]').dataset.state,'warning');
  assert.match(f.find('[data-setup-text]').textContent,/Local agent ready.*usage exhausted/);
  assert.match(f.find('#setup-allowance').textContent,/Cloud orchestration and local tools remain available/);
  assert.equal(f.find('[data-setup-retry]').hidden,false);
  assert.equal(f.find('[data-setup-finish]').disabled,false);
  await f.find('[data-setup-finish]').onclick();
  assert.equal(f.dialog.open,false);assert.equal(f.choices[0].backend,'codex');
});

test('model allowance exhaustion preserves Fabric Cloud selection and enables Continue',async()=>{
  const limited={...complete('fabric_cloud'),choices:[{key:'fabric_cloud',name:'Fabric Cloud'},...complete().choices],checks:{...complete().checks,image:{state:'warning',status:402,message:'Model allowance exhausted.'}}};
  const f=fixture({handlers:{setup_run_checks:()=>{f.setServer(limited);return limited}}});
  f.setServer({...limited,selected:null,complete:false});
  await f.setup.account(signed());await tick();await f.choose('fabric_cloud');
  assert.equal(f.find('[data-setup-agent]').value,'fabric_cloud');
  assert.equal(f.find('[data-setup-finish]').disabled,false);
  assert.match(f.find('#setup-allowance').textContent,/Cloud orchestration and local tools remain available/);
  await f.find('[data-setup-finish]').onclick();
  assert.equal(f.dialog.open,false);assert.equal(f.choices[0].backend,'fabric_cloud');
});

test('an orchestration discovery failure does not prevent selecting or checking a local agent',async()=>{
  const blocked={...complete(),selected:null,complete:false,error:'Cloud usage exhausted',checks:{account:{state:'passed'},cloud_connection:{state:'failed',status:402}}};
  const f=fixture({handlers:{setup_discover:()=>blocked}});
  await f.setup.account(signed());await tick();await f.choose('codex');
  assert.equal(f.calls.filter(call=>call.command==='setup_run_checks').length,1);
  assert.equal(f.find('[data-setup-finish]').disabled,false);
});

test('account changes while finishing cannot apply the previous account agent or dismiss setup',async()=>{
  const finish=deferred();const f=fixture({handlers:{setup_finish:()=>finish.promise}});
  await f.setup.account(signed());await tick();await f.choose('codex');
  const pending=f.find('[data-setup-finish]').onclick();await tick();
  await f.setup.account({me:{id:'guest',guest:true},welcomed:true});
  assert.equal(f.dialog.open,true);assert.equal(f.choices.length,0);assert.equal(f.find('[data-setup-finish]').disabled,true);
  f.setServer(complete('claude','second'));await f.setup.account(signed('second'));await tick();
  assert.equal(f.find('[data-setup-finish]').disabled,false,'the old account finish request must not lock a verified new account');
  finish.resolve({backend:'codex'});await pending;await tick();
  assert.equal(f.dialog.open,true);assert.equal(f.choices.length,0);
});

test('a stale account discovery cannot restore its agent choices after sign-in changes',async()=>{
  const old=deferred();let discoveries=0;
  const f=fixture({handlers:{setup_discover:()=>++discoveries===1?old.promise:{...complete('claude','second'),complete:false,selected:null}}});
  const first=f.setup.account(signed());await tick();
  const second=f.setup.account(signed('second'));await tick();
  old.resolve(complete('codex'));await Promise.all([first,second]);await tick();
  assert.equal(f.find('[data-setup-agent]').value,'');
  assert.equal(f.find('[data-setup-account]').textContent,'second@example.test');
  assert.equal(f.find('[data-setup-finish]').disabled,true);
});

test('switching agents cancels the previous check without overlapping provider runs',async()=>{
  const first=deferred();let active=0,peak=0;
  const f=fixture({handlers:{
    setup_run_checks:async({key})=>{
      active++;peak=Math.max(peak,active);
      try{if(key==='codex')return await first.promise;f.setServer(complete(key));return complete(key)}
      finally{active--}
    },
    setup_cancel:()=>{const value={...complete(),complete:false};f.setServer(value);first.resolve(value);return value},
  }});
  await f.setup.account(signed());await tick();await f.choose('codex');await f.choose('claude');await tick();
  assert.equal(peak,1);
  assert.deepEqual(f.calls.filter(call=>call.command==='setup_run_checks').map(call=>call.args.key),['codex','claude']);
  assert.equal(f.find('[data-setup-finish]').disabled,false);
  await f.find('[data-setup-finish]').onclick();assert.equal(f.choices[0].backend,'claude');
});

test('temporary account-read failures preserve completed setup; an explicit guest state still requires sign-in',async()=>{
  const f=fixture();f.setServer(complete());await f.setup.account(signed());await tick();
  await f.setup.account({me:null,account_unavailable:true});assert.equal(f.dialog.open,false);
  await f.setup.account({me:null,auth_error:{message:'Offline'}});assert.equal(f.dialog.open,false);
  await f.setup.account({me:{id:'guest',guest:true},welcomed:true});await tick();
  assert.equal(f.dialog.open,true);assert.equal(f.find('[data-setup-finish]').disabled,true);
});

test('account action uses the Google browser flow directly and polls it without a separate welcome dialog',async()=>{
  const {window}=parseHTML('<html><body><main id="fabric-review"></main></body></html>');
  const document=window.document,create=document.createElement.bind(document);
  document.createElement=tag=>{const e=create(tag);if(tag==='dialog'){e.open=false;e.showModal=()=>{e.open=true};e.close=()=>{e.open=false}}return e};
  const calls=[],timers=[];let snapshot={...signed('guest'),me:{id:'guest',guest:true},welcomed:false,signin:{state:'idle'}};
  const invoke=async(command,args)=>{
    calls.push({command,args});
    if(command==='account_browser'){snapshot.signin={state:'waiting'};return {opened:true}}
    if(command==='account_snapshot')return structuredClone(snapshot);
  };
  const context={window,console,module:{exports:{}},setTimeout(fn){timers.push(fn);return timers.length},clearTimeout(){}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../ui/account.js'),'utf8'),context);
  const account=context.module.exports.create({document,invoke});
  await account.refresh();await account.signin('google');
  assert.equal(calls.find(call=>call.command==='account_browser').args.mode,'google');
  assert.equal(calls.some(call=>call.command==='open_preferences'),false);
  assert.equal(document.querySelector('.account-welcome').open,false);
  const before=calls.filter(call=>call.command==='account_snapshot').length;
  snapshot={...signed(),welcomed:true,signin:{state:'complete'}};await timers.at(-1)();
  assert.equal(calls.filter(call=>call.command==='account_snapshot').length,before+1);
});
