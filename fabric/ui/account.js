// Native Settings owns Account, billing and privacy. This renderer only welcomes
// an installation and retains an exhausted request until an explicit retry.
(root=>{
  function create({invoke,document=root.document,onRefresh=()=>{},active=()=>false}){
    let state=null,pending=null,welcomeShown=false,retry=null,lastUsage=0,wasActive=false;
    const dialog=document.createElement('dialog');dialog.className='fabric-account account-welcome';
    dialog.setAttribute('aria-labelledby','fabric-account-heading');
    dialog.innerHTML='<header><h2 id="fabric-account-heading">Welcome to Fabric3D</h2><button type="button" data-account-close aria-label="Close welcome">×</button></header><p data-account-message role="status" aria-live="polite"></p><section data-account-signin><button type="button" class="google-signin" data-account-google aria-label="Sign in with Google"><img src="icons/google-sign-in.png" alt="" height="40"></button><button type="button" data-account-email>Continue with email</button><button type="button" data-account-guest>Continue as guest</button></section>';
    document.querySelector('#fabric-review').append(dialog);
    const find=selector=>dialog.querySelector(selector);
    const message=text=>find('[data-account-message]').textContent=text||'';
    function render(){
      const signin=state?.signin_available===true;
      for(const selector of ['[data-account-google]','[data-account-email]'])find(selector).disabled=!signin;
      find('[data-account-guest]').disabled=!state?.me;
      if(state?.me?.guest===false&&dialog.open)dialog.close();
    }
    async function refresh({welcome=false}={}){
      if(pending)return pending;
      pending=(async()=>{
        try{
          state=await invoke('account_snapshot');lastUsage=Date.now();render();onRefresh(state);
          message(state.auth_error?.message||state.signin?.error||(state.signin?.state==='waiting'?'Continue in your browser.':''));
          if(welcome&&!state.welcomed&&!welcomeShown){welcomeShown=true;if(!dialog.open)dialog.showModal();}
          return state;
        }catch(error){message(String(error.message||error));render();return null}
        finally{pending=null}
      })();
      return pending;
    }
    function open(){invoke('open_preferences',{section:'ACCOUNT'}).catch(error=>message(String(error.message||error)))}
    async function signin(mode){
      if(mode==='email'){
        await invoke('open_preferences',{section:'ACCOUNT',email:true});dialog.close();
      }else{await invoke('account_browser',{mode});message('Continue in your browser.');await refresh()}
    }
    find('[data-account-close]').onclick=()=>dialog.close();
    const beginSignin=mode=>signin(mode).catch(error=>message(String(error.message||error)));
    find('[data-account-google]').onclick=()=>beginSignin('google');find('[data-account-email]').onclick=()=>beginSignin('email');
    find('[data-account-guest]').onclick=async()=>{
      try{await invoke('account_guest');dialog.close();await refresh()}catch(error){message(String(error.message||error))}
    };
    document.querySelectorAll('[data-account-open]').forEach(button=>button.onclick=open);
    root.addEventListener('focus',()=>refresh());
    let timer=null;
    const poll=()=>{clearTimeout(timer);timer=setTimeout(async()=>{
      const working=active(),finished=wasActive&&!working;wasActive=working;
      if(!document.hidden&&state){
        if(dialog.open||state.signin?.state==='waiting')await refresh();
        else if(!pending&&(finished||Date.now()-lastUsage>=(working?5000:30000))){
          lastUsage=Date.now();
          // A single lightweight GET; no catalog, auth configuration or generation retry.
          pending=(async()=>{
            try{const value=await invoke('account_usage');state={...state,me:value.me};onRefresh(state)}
            catch(error){onRefresh({...state,me:null,account_unavailable:true})}
            finally{pending=null}
          })();
          await pending;
        }
      }
      poll();
    },5000)};
    poll();
    return {open,refresh,signin,
      exhausted(request){retry=request;invoke('account_retry_state',{available:true}).catch(()=>{});open();},
      retry(){const request=retry;retry=null;invoke('account_retry_state',{available:false}).catch(()=>{});request?.();},
      message(conversation,role,content,stamp,id){
        if(!state?.me?.privacy?.training_enabled)return;
        invoke('account_share_message',{conversation_id:conversation,role,content,sent_at:stamp/1000,id}).catch(()=>{});
      },
      event(conversation,kind,duration_ms=0){
        if(!conversation)return;
        invoke('account_events',{events:[{id:crypto.randomUUID(),conversation_id:conversation,kind,duration_ms:Math.max(0,Math.min(60000,Math.round(duration_ms)))}]}).catch(()=>{});
      },
    };
  }
  if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricAccountUI={create};
})(typeof window==='undefined'?globalThis:window);
