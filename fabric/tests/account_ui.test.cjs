const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {parseHTML}=require('./dom/node_modules/linkedom');

function fixture(){
  const {window}=parseHTML('<main id="fabric-review"><button data-account-open>Account</button></main>');
  const document=window.document,create=document.createElement.bind(document),calls=[];
  document.createElement=tag=>{
    const el=create(tag);
    if(tag==='dialog'){
      Object.defineProperty(el,'open',{get:()=>el.hasAttribute('open')});
      el.showModal=()=>el.setAttribute('open','');el.close=()=>el.removeAttribute('open');
    }
    return el;
  };
  const context={module:{exports:{}},addEventListener:()=>{},setTimeout:()=>1,clearTimeout:()=>{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../ui/account.js'),'utf8'),context);
  const ui=context.module.exports.create({document,invoke:async(command,args)=>{
    calls.push({command,args});
    return {me:{guest:true},signin_available:true,welcomed:false};
  }});
  return {ui,document,calls};
}

test('welcome offers Google-only sign-in and retains the guest action',async()=>{
  const {ui,document,calls}=fixture();await ui.refresh({welcome:true});
  assert.equal(document.querySelector('.fabric-account').open,true);
  assert.equal(document.querySelector('[data-account-email]'),null);
  assert.ok(document.querySelector('[data-account-guest]'));
  await document.querySelector('[data-account-google]').onclick();
  assert.equal(calls.find(call=>call.command==='account_browser').args.mode,'google');
  await assert.rejects(ui.signin('email'),/Google/);
  assert.equal(calls.some(call=>call.args?.email),false);
});
