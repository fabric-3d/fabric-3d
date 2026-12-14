// Required account and agent setup, with an optional browser-tools check.
(root=>{
  const CHECKS=['account','cloud_connection','agent_connection','text','cloud_call','image'];
  const RUNNING={account:'Checking account…',cloud_connection:'Checking cloud connection…',agent_connection:'Connecting to agent…',text:'Checking text response…',cloud_call:'Checking cloud tools…',image:'Checking image generation…'};
  const FAILED={account:'Account check failed',cloud_connection:'Cloud connection failed',agent_connection:'Agent connection failed',text:'Text check failed',cloud_call:'Cloud tools check failed',image:'Image check failed'};
  function create({invoke,document=root.document,onChoice=()=>{},onConnection=()=>{},currentChoice=()=>null,signIn=()=>invoke('account_browser',{mode:'google'}),manageAccount=()=>{},mountSelect=()=>()=>{},closeSelect=()=>{}}){
    let state={checks:{},choices:[]},eligible=false,identity=null,discovering=null,discoveryEpoch=-1,timer=null,wanted=null;
    let accountState=null,accountSeen=false,signingIn=false,signinError=null,finishing=null;
    let pending=null,runner=null,epoch=0,queued=false;
    let browser={state:'pending',message:'Browser testing · optional',installed:false,busy:false};
    const attempted=new Set();
    const dialog=document.createElement('dialog');dialog.className='fabric-account fabric-setup';dialog.setAttribute('aria-labelledby','fabric-setup-heading');
    dialog.setAttribute('closedby','none');
    const lock='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="1"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></svg>';
    dialog.innerHTML=`
      <header class="setup-header">
        <div class="setup-wordmark"><span>FABRIC3D</span><span class="setup-required">${lock}<span data-setup-required>Setup required</span></span></div>
        <h2 id="fabric-setup-heading">Set up Fabric3D</h2>
        <p class="setup-intro">Connect your account and choose an agent to start creating.</p>
      </header>
      <div class="setup-content">
        <div class="setup-columns">
          <section class="setup-column" aria-labelledby="setup-account-heading">
            <div class="setup-section-heading"><span class="setup-step" data-account-step aria-hidden="true">1</span><h3 id="setup-account-heading">Fabric account</h3></div>
            <p class="setup-description">Sign in to access your cloud tools and usage.</p>
            <button type="button" class="setup-google" data-setup-signin><img src="icons/google-g.png" alt="" width="16" height="16">Sign in with Google</button>
            <div class="setup-identity" data-setup-identity hidden><span class="setup-success" aria-hidden="true">✓</span><span data-setup-account></span></div>
            <button type="button" class="setup-text-action" data-setup-account-manage hidden>Manage account</button>
            <p class="setup-account-status" data-setup-account-status role="status" aria-live="polite"></p>
          </section>
          <section class="setup-column" data-setup-agents aria-labelledby="setup-agent-heading">
            <div class="setup-section-heading"><span class="setup-step" data-agent-step aria-hidden="true">2</span><h3 id="setup-agent-heading">Your agent</h3></div>
            <p class="setup-description">Choose who you want to work with in Fabric.</p>
            <label class="setup-agent-label" for="fabric-setup-agent">Agent</label>
            <select id="fabric-setup-agent" data-setup-agent data-native-select data-allow-reselect aria-label="Setup agent" aria-describedby="setup-agent-status setup-allowance" title="Selecting an agent runs text and image checks and may use allowance."></select>
            <div id="setup-agent-status" class="setup-status" data-setup-status role="status" aria-live="polite"><span class="setup-check-icon" data-setup-icon aria-hidden="true"></span><span data-setup-text></span></div>
            <button type="button" class="setup-text-action" data-setup-retry hidden>Check again</button>
            <p id="setup-allowance" class="setup-allowance">Connection checks may use your allowance.</p>
          </section>
        </div>
        <details class="setup-browser-tools">
          <summary><span class="setup-disclosure" aria-hidden="true">›</span><span>Browser tools</span><span class="setup-optional">Optional</span><span class="setup-browser-summary" data-browser-summary></span></summary>
          <div class="setup-browser-detail"><div><p>Preview and test pages your agent creates. You can change this later.</p><div class="setup-status" data-browser-status role="status"><span class="setup-check-icon" data-browser-icon aria-hidden="true"></span><span data-browser-text></span></div></div><button type="button" data-browser-check>Install browser</button></div>
        </details>
      </div>
      <footer class="setup-footer"><div class="setup-footer-status" role="status" aria-live="polite"><span data-setup-lock>${lock}</span><span data-setup-hint>Account and agent required</span></div><button type="button" data-setup-finish disabled>Continue<span aria-hidden="true">→</span></button></footer>`;
    document.querySelector('#fabric-review').append(dialog);
    const find=s=>dialog.querySelector(s),select=find('[data-setup-agent]');
    const refreshSelect=mountSelect(select);
    const keyOf=choice=>choice?.backend==='custom_local'?'profile:'+choice.provider:choice?.backend;
    function renderBrowser(){
      const status=find('[data-browser-status]');status.dataset.state=browser.state;
      status.title=browser.error||'';status.setAttribute('aria-description',browser.error||'');
      find('[data-browser-icon]').textContent={passed:'✓',failed:'×',pending:'–',installed:'–',not_installed:'–'}[browser.state]||'';
      find('[data-browser-text]').textContent=browser.error||browser.message||'Browser testing · optional';
      find('[data-browser-summary]').textContent=browser.busy?'Checking…':browser.state==='passed'?'✓ Ready':browser.installed?'Installed':browser.state==='failed'?'Check failed':'Not installed';
      const button=find('[data-browser-check]');button.disabled=browser.busy;
      button.textContent=browser.busy?'Checking…':browser.installed?'Check browser':'Install browser';
    }
    async function refreshBrowser(){
      try{browser=await invoke('browser_setup_status');renderBrowser()}
      catch(error){browser={...browser,state:'failed',error:String(error.message||error)};renderBrowser()}
    }
    find('[data-browser-check]').onclick=async()=>{
      browser={...browser,state:'running',message:browser.installed?'Checking browser…':'Downloading browser…',busy:true,error:null};renderBrowser();
      try{browser=await invoke('browser_setup_check',{install:!browser.installed});renderBrowser()}
      catch(error){browser={...browser,state:'failed',busy:false,error:String(error.message||error)};renderBrowser()}
    };
    function status(){
      if(!eligible)return {state:'pending',text:'Sign in to choose an agent'};
      if(discovering)return {state:'running',text:RUNNING[CHECKS.find(key=>state.checks?.[key]?.state==='running')||'account']};
      if(queued||pending||state.busy&&state.selected!==select.value)return {state:'running',text:RUNNING.agent_connection};
      const same=state.selected===select.value;
      const checks=CHECKS.filter(key=>same||['account','cloud_connection'].includes(key));
      const failed=checks.find(key=>state.checks?.[key]?.state==='failed');
      const running=checks.find(key=>state.checks?.[key]?.state==='running');
      if(running)return {state:'running',text:RUNNING[running]};
      if(same&&state.complete){
        const warnings=CHECKS.map(key=>state.checks?.[key]).filter(check=>check?.state==='warning');
        if(warnings.length){
          const local=select.value!=='fabric_cloud',exhausted=warnings.some(check=>check.status===402);
          return {state:'warning',text:(local?'Local agent ready':'Agent ready')+' · '+(exhausted?'Cloud model usage exhausted':'Cloud checks limited'),exhausted,detail:warnings.map(check=>check.message).filter(Boolean).join('\n')};
        }
      }
      if(failed)return {state:'failed',text:FAILED[failed],detail:state.error||state.checks[failed].message};
      if(state.error&&same)return {state:'failed',text:'Agent check failed',detail:state.error};
      if(same&&state.complete)return {state:'passed',text:state.checks?.image?.state==='skipped'?'Agent ready · image not verified':'Agent ready'};
      return {state:'pending',text:select.value?'Ready to check agent':'Choose an agent'};
    }
    function ready(){
      return eligible&&!!select.value&&state.complete&&state.selected===select.value&&!state.busy&&!queued&&!pending&&!runner;
    }
    function render(){
      const previous=wanted||select.value||state.selected;
      const options=(state.choices||[]).map(item=>[item.key,item.name]);
      if(JSON.stringify(options)!==select.dataset.options){
        select.replaceChildren(...[['','Choose an agent'],...options,['connect','Connect a local agent…']].map(([key,name])=>{const o=document.createElement('option');o.value=key;o.textContent=name;return o}));select.dataset.options=JSON.stringify(options);
      }
      select.value=options.some(([key])=>key===previous)?previous:'';
      if(options.length)wanted=null;
      select.disabled=!eligible;refreshSelect();
      const line=status(),container=find('[data-setup-status]');
      container.dataset.state=line.state;container.title=line.detail||'';
      container.setAttribute('aria-description',line.detail||'');
      find('[data-setup-icon]').textContent={passed:'✓',failed:'×',warning:'!',pending:'–'}[line.state]||'';
      find('[data-setup-text]').textContent=line.text;
      find('[data-setup-retry]').hidden=!eligible||state.busy||!!runner||!!discovering||!['failed','warning'].includes(line.state);
      find('#setup-allowance').textContent=line.exhausted?'Cloud orchestration and local tools remain available. Paid operations require model allowance.':line.state==='warning'?'Local tools remain available. Some Cloud checks could not be verified.':'Connection checks may use your allowance.';
      find('[data-account-step]').textContent=eligible?'✓':'1';find('[data-account-step]').dataset.state=eligible?'passed':'pending';
      find('[data-agent-step]').textContent=line.state==='passed'?'✓':'2';find('[data-agent-step]').dataset.state=line.state;
      find('[data-setup-signin]').hidden=eligible;find('[data-setup-signin]').disabled=signingIn;
      find('[data-setup-identity]').hidden=!eligible;find('[data-setup-account-manage]').hidden=!eligible;
      find('[data-setup-account]').textContent=accountState?.me?.email||'Account connected';
      const accountError=signinError||accountState?.signin?.error||accountState?.auth_error?.message||accountState?.signin_error;
      find('[data-setup-account-status]').textContent=eligible?'':accountError||((signingIn||accountState?.signin?.state==='waiting')?'Complete sign-in in your browser.':'');
      find('[data-setup-account-status]').dataset.state=accountError?'failed':'pending';
      const complete=ready();
      find('[data-setup-required]').textContent=complete?'Ready to continue':'Setup required';
      find('[data-setup-lock]').hidden=complete;
      find('[data-setup-hint]').textContent=complete?(line.state==='warning'?line.text:'Everything is ready'):!eligible?'Account and agent required':!select.value?'Choose an agent to continue':line.state==='failed'?'Check the agent connection to continue':line.text;
      const finish=find('[data-setup-finish]');finish.disabled=!complete||finishing;finish.firstChild.textContent=finishing?'Finishing…':'Continue';
      if(state.connection)onConnection(state.connection);
    }
    function update(value){if(value?.account_id&&value.account_id!==identity)return;state=value||state;render()}
    function cancel(){return invoke('setup_cancel').catch(()=>{})}
    async function discover(){
      if(discovering&&discoveryEpoch===epoch)return discovering;
      const generation=epoch;
      const previous=discovering;discoveryEpoch=generation;
      const request=Promise.resolve(previous).then(()=>generation===epoch?invoke('setup_discover'):null).then(value=>{if(generation===epoch&&value)update(value)}).catch(error=>{if(generation===epoch)update({...state,error:String(error.message||error)})}).finally(()=>{if(discovering===request)discovering=null;render()});
      discovering=request;render();return request;
    }
    async function drain(){
      while(pending&&dialog.open&&eligible){
        const request=pending;pending=null;
        const {key,generation}=request;
        if(state.busy){
          await cancel();
          // A prior check must stop before another agent may submit generation.
          while(state.busy&&generation===epoch&&dialog.open){
            await new Promise(resolve=>setTimeout(resolve,200));
            const value=await invoke('setup_status');if(generation===epoch)update(value);
          }
        }
        if(generation!==epoch||!dialog.open||!eligible)continue;
        if(pending)continue;
        if(key==='fabric_cloud'&&state.checks?.cloud_connection?.state!=='passed')await discover();
        if(generation!==epoch||!dialog.open||key==='fabric_cloud'&&state.checks?.cloud_connection?.state!=='passed')continue;
        queued=false;
        state={...state,busy:true,complete:false,selected:key,error:null,checks:{...state.checks,...Object.fromEntries(['agent_connection','text','cloud_call','image'].map(k=>[k,{state:k==='agent_connection'?'running':'pending'}]))}};render();
        try{const value=await invoke('setup_run_checks',{key,allowGeneration:true});if(generation===epoch)update(value)}
        catch(error){if(generation===epoch)update({...state,busy:false,error:String(error.message||error)})}
      }
    }
    function check(key,{force=false}={}){
      if(!key||key==='connect'||!eligible||!dialog.open)return;
      if(!force&&(attempted.has(key)||state.busy&&state.selected===key||state.complete&&state.selected===key))return;
      attempted.add(key);wanted=key;queued=true;pending={key,generation:epoch};
      if(runner||state.busy)void cancel();
      if(!runner){runner=Promise.resolve().then(drain).catch(error=>update({...state,busy:false,error:String(error.message||error)})).finally(()=>{runner=null;queued=false;render()})}
      render();
    }
    function poll(){
      clearTimeout(timer);if(!dialog.open)return;
      timer=setTimeout(async()=>{
        const generation=epoch;
        try{
          const value=await invoke('setup_status');if(generation===epoch)update(value);
          if(pending&&state.busy&&state.selected!==pending.key)void cancel();
        }catch(error){if(generation===epoch)update({...state,error:String(error.message||error)})}
        if(browser.busy)await refreshBrowser();
        poll();
      },800);
    }
    async function open(){
      wanted=wanted||select.value||state.selected;
      if(!dialog.open)dialog.showModal();render();poll();
      void refreshBrowser();
      if(eligible){await discover();if(state.busy)attempted.add(state.selected);check(select.value)}
    }
    function close(){
      if(!ready())return false;
      pending=null;queued=false;epoch++;if(browser.busy)void invoke('browser_setup_cancel').catch(()=>{});closeSelect();dialog.close();clearTimeout(timer);return true;
    }
    select.onchange=()=>{
      const key=select.value;
      if(key==='connect'){
        pending=null;queued=false;if(state.busy||runner)void cancel();wanted=state.selected||keyOf(currentChoice());render();
        void invoke('open_preferences',{section:'LOCAL_AGENTS',add:true}).catch(error=>update({...state,error:String(error.message||error)}));return;
      }
      check(key,{force:true});
    };
    find('[data-setup-signin]').onclick=async()=>{
      if(signingIn||eligible)return;
      signingIn=true;signinError=null;render();
      try{await signIn()}catch(error){signinError=String(error.message||error)}
      finally{signingIn=false;render()}
    };
    find('[data-setup-account-manage]').onclick=manageAccount;
    find('[data-setup-retry]').onclick=async()=>{await discover();check(select.value,{force:true})};
    dialog.addEventListener('cancel',event=>{event.preventDefault();find('[data-setup-hint]').textContent=ready()?'Select Continue to finish setup.':'Complete account and agent setup to continue.'});
    find('[data-setup-finish]').onclick=async()=>{
      if(!ready()||finishing)return;
      const generation=epoch,request={generation};finishing=request;render();
      try{const choice=await invoke('setup_finish');if(generation===epoch&&ready()){onChoice(choice);close()}}
      catch(error){update({...state,error:String(error.message||error)})}
      finally{if(finishing===request)finishing=null;render()}
    };
    render();renderBrowser();
    return {open,close,isOpen:()=>dialog.open,
      async account(value){
        // A failed balance/account read is not a sign-out. Keep an established
        // setup usable offline; first launch and explicit guest/sign-out states
        // still require an account, and setup_finish revalidates it natively.
        if(accountSeen&&eligible&&!value?.me&&(value?.account_unavailable||value?.auth_error))return;
        const first=!accountSeen;accountSeen=true;accountState=value;signinError=null;
        const next=value?.me?.id||null,allowed=!!next&&value.me.guest===false;
        const changed=next!==identity||allowed!==eligible;identity=next;eligible=allowed;
        if(changed||first){
          const generation=++epoch;pending=null;queued=false;wanted=null;finishing=null;attempted.clear();select.value='';
          if(state.busy||runner)await cancel();if(runner)await runner;
          if(generation!==epoch)return;
          state={checks:{},choices:[],complete:false};render();
          if(eligible){await discover();if(generation!==epoch)return;if(!state.complete&&!dialog.open)void open();else if(dialog.open)check(select.value)}
          else if(!dialog.open)void open();
        }else render();
      },
      async localAgentsChanged(id){if(dialog.open){wanted=id?'profile:'+id:null;await discover();check(select.value)}},
    };
  }
  if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricSetupUI={create};
})(typeof window==='undefined'?globalThis:window);
