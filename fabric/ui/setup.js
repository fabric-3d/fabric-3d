// One status line, an agent choice, and a verified handoff to the prompt.
(root=>{
  const CHECKS=['account','cloud_connection','agent_connection','text','cloud_call','image'];
  const RUNNING={account:'Checking account…',cloud_connection:'Checking cloud connection…',agent_connection:'Connecting to agent…',text:'Checking text response…',cloud_call:'Checking cloud tools…',image:'Checking image generation…'};
  const FAILED={account:'Account check failed',cloud_connection:'Cloud connection failed',agent_connection:'Agent connection failed',text:'Text check failed',cloud_call:'Cloud tools check failed',image:'Image check failed'};
  function create({invoke,document=root.document,onChoice=()=>{},onConnection=()=>{},currentChoice=()=>null,signIn=()=>{},mountSelect=()=>()=>{},closeSelect=()=>{}}){
    let state={checks:{},choices:[]},shown=false,eligible=false,identity=null,discovering=null,timer=null,wanted=null;
    let pending=null,runner=null,epoch=0,queued=false;
    let browser={state:'pending',message:'Browser testing · optional',installed:false,busy:false};
    const attempted=new Set();
    const dialog=document.createElement('dialog');dialog.className='fabric-account fabric-setup';dialog.setAttribute('aria-labelledby','fabric-setup-heading');
    dialog.innerHTML='<header><h2 id="fabric-setup-heading">Set up Fabric3D</h2><button type="button" data-setup-close aria-label="Close setup">×</button></header><div class="setup-status" data-setup-status role="status" aria-live="polite"><span class="setup-check-icon" data-setup-icon aria-hidden="true"></span><span data-setup-text></span></div><section data-setup-agents><label class="setup-agent-label" for="fabric-setup-agent">Agent</label><select id="fabric-setup-agent" data-setup-agent data-native-select data-allow-reselect aria-label="Setup agent" title="Selecting an agent runs text and image checks and may use allowance."></select></section><footer><button type="button" data-setup-finish>Use agent</button></footer>';
    document.querySelector('#fabric-review').append(dialog);
    const browserSection=document.createElement('section');browserSection.className='setup-browser';
    browserSection.innerHTML='<div class="setup-status" data-browser-status role="status"><span class="setup-check-icon" data-browser-icon aria-hidden="true"></span><span data-browser-text>Browser testing · optional</span></div><button type="button" data-browser-check>Install browser</button>';
    dialog.querySelector('footer').before(browserSection);
    const find=s=>dialog.querySelector(s),select=find('[data-setup-agent]');
    const refreshSelect=mountSelect(select);
    const keyOf=choice=>choice?.backend==='custom_local'?'profile:'+choice.provider:choice?.backend;
    function renderBrowser(){
      const status=find('[data-browser-status]');status.dataset.state=browser.state;
      status.title=browser.error||'';status.setAttribute('aria-description',browser.error||'');
      find('[data-browser-icon]').textContent={passed:'✓',failed:'×',pending:'–',installed:'–',not_installed:'–'}[browser.state]||'';
      find('[data-browser-text]').textContent=browser.error||browser.message||'Browser testing · optional';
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
      if(!eligible)return {state:'pending',text:'Sign in to continue'};
      if(discovering)return {state:'running',text:RUNNING[CHECKS.find(key=>state.checks?.[key]?.state==='running')||'account']};
      if(queued||pending||state.busy&&state.selected!==select.value)return {state:'running',text:RUNNING.agent_connection};
      const same=state.selected===select.value;
      const checks=CHECKS.filter(key=>same||['account','cloud_connection'].includes(key));
      const failed=checks.find(key=>state.checks?.[key]?.state==='failed');
      const running=checks.find(key=>state.checks?.[key]?.state==='running');
      if(running)return {state:'running',text:RUNNING[running]};
      if(failed)return {state:'failed',text:FAILED[failed],detail:state.error||state.checks[failed].message};
      if(state.error&&same)return {state:'failed',text:'Agent check failed',detail:state.error};
      if(same&&state.complete)return {state:'passed',text:state.checks?.image?.state==='skipped'?'Agent ready · image not verified':'Agent ready'};
      return {state:'pending',text:select.value?'Ready to check agent':'Choose an agent'};
    }
    function render(){
      const previous=wanted||select.value||state.selected||keyOf(currentChoice());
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
      find('[data-setup-icon]').textContent={passed:'✓',failed:'×',pending:'–'}[line.state]||'';
      find('[data-setup-text]').textContent=line.text;
      const finish=find('[data-setup-finish]');finish.textContent=eligible?'Use agent':'Sign in';
      finish.disabled=eligible&&(!state.complete||state.selected!==select.value||state.busy||queued||!!pending||!!runner);
      if(state.connection)onConnection(state.connection);
    }
    function update(value){state=value||state;render()}
    function cancel(){return invoke('setup_cancel').catch(()=>{})}
    async function discover(){
      if(discovering)return discovering;
      const generation=epoch;
      discovering=invoke('setup_discover').then(value=>{if(generation===epoch)update(value)}).catch(error=>{if(generation===epoch)update({...state,error:String(error.message||error)})}).finally(()=>{discovering=null;render()});
      render();return discovering;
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
        if(state.checks?.cloud_connection?.state!=='passed')await discover();
        if(generation!==epoch||!dialog.open||state.checks?.cloud_connection?.state!=='passed')continue;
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
      shown=true;wanted=keyOf(currentChoice())||state.selected;
      if(!dialog.open)dialog.showModal();render();poll();
      void refreshBrowser();
      if(eligible){await discover();if(state.busy)attempted.add(state.selected);check(select.value)}
    }
    function close(){pending=null;queued=false;epoch++;if(state.busy||runner)void cancel();if(browser.busy)void invoke('browser_setup_cancel').catch(()=>{});closeSelect();dialog.close();clearTimeout(timer)}
    select.onchange=()=>{
      const key=select.value;
      if(key==='connect'){
        pending=null;queued=false;if(state.busy||runner)void cancel();wanted=state.selected||keyOf(currentChoice());render();
        void invoke('open_preferences',{section:'LOCAL_AGENTS',add:true}).catch(error=>update({...state,error:String(error.message||error)}));return;
      }
      check(key,{force:true});
    };
    find('[data-setup-close]').onclick=close;
    dialog.addEventListener('cancel',event=>{event.preventDefault();close()});
    find('[data-setup-finish]').onclick=async()=>{
      if(!eligible){signIn();return}
      try{const choice=await invoke('setup_finish');onChoice(choice);close()}
      catch(error){update({...state,error:String(error.message||error)})}
    };
    render();renderBrowser();
    return {open,close,isOpen:()=>dialog.open,
      async account(value){
        const next=value?.me?.id||null,allowed=!!next&&(value.me.guest===false||value.welcomed===true);
        const changed=next!==identity||allowed!==eligible;identity=next;eligible=allowed;
        if(changed){
          epoch++;pending=null;queued=false;attempted.clear();if(state.busy||runner)await cancel();if(runner)await runner;
          state={checks:{},choices:[],complete:false};render();
          if(eligible){await discover();if(!state.complete&&!shown)void open();else if(dialog.open)check(select.value)}
        }
      },
      async localAgentsChanged(id){if(dialog.open){wanted=id?'profile:'+id:null;await discover();check(select.value)}},
    };
  }
  if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricSetupUI={create};
})(typeof window==='undefined'?globalThis:window);
