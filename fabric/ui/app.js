
(()=>{
  const root=document.getElementById('fabric-review');
  const find=selector=>root.querySelector(selector);

  // Viewport tool tips (owner, Nov 25: small icons, the name on hover). The
  // button's title moves to data-tip so the slow native tooltip doesn't double it.
  // The title bar and the top row use the same tip (menu items and popups don't).
  {
    const tip=document.createElement('div');
    tip.className='viewport-tip';tip.hidden=true;tip.setAttribute('role','tooltip');
    root.append(tip);
    const tipFor=target=>target?.closest?.('.viewport-toolstrip button,.viewport-header button,.viewport-toolstrip select,.viewport-header select,'
      +'.outliner-tab,.outliner-close,.titlebar .window-tools>.app-menu-anchor>button,[data-theme-toggle],[data-allowance-ring],.window-controls button,.content-topbar button');
    const show=button=>{
      if(button.title){button.dataset.tip=button.title;button.removeAttribute('title')}
      const text=button.dataset.tip||button.getAttribute('aria-label');
      if(!text)return;
      tip.classList.toggle('allowance-tip',button.matches('[data-allowance-ring]'));
      tip.textContent=text;tip.hidden=false;
      const box=button.getBoundingClientRect(),strip=!!button.closest('.viewport-toolstrip'),notch=button.matches('.outliner-tab');
      const width=tip.offsetWidth,height=tip.offsetHeight;
      // The tool strip's tips open to its right, the object tree tab's to its left, the rest below.
      const left=strip?box.right+8:notch?box.left-width-8:Math.min(window.innerWidth-width-4,Math.max(4,box.left+box.width/2-width/2));
      const top=strip||notch?box.top+Math.min(box.height,28)/2-height/2:box.bottom+6;
      tip.style.left=left+'px';tip.style.top=top+'px';
    };
    const hide=()=>{tip.hidden=true};
    root.addEventListener('pointerover',event=>{const button=tipFor(event.target);if(button)show(button)});
    root.addEventListener('pointerout',event=>{if(tipFor(event.target)&&!tipFor(event.relatedTarget))hide()});
    root.addEventListener('focusin',event=>{const button=tipFor(event.target);if(button&&event.target.matches(':focus-visible'))show(button)});
    root.addEventListener('focusout',hide);
    root.addEventListener('pointerdown',hide,true);
  }
  const all=selector=>root.querySelectorAll(selector);
  const nativeOnly=true;
  root.dataset.hostView='blender';
  const canvas=find('.viewport-overlay');
  const surface=null;
  const ctx=null;
  const composer=find('.composer');
  const input=find('.composer textarea');
  const suggestions=find('#agent-suggestions');
  const fileInput=find('[data-attach-input]');
  const windowsHost=navigator.userAgent.includes('Windows');
  const macHost=navigator.userAgent.includes('Macintosh');
  if(macHost){
    // ⌘H hides the app on a Mac; History is ⌘Y there (and ⌃H). F11 belongs to the system.
    find('[data-history-toggle]').title='History: every step, its branches and what each changed (⌘Y)';
    const maximize=find('[data-window="maximize"]');
    if(maximize)maximize.title='Maximize or restore window (⌃⌘F for full screen)';
  }else{
    find('[data-undo]').title='Undo (Ctrl+Z) · right-click for history';
    find('[data-redo]').title='Redo (Ctrl+Shift+Z)';
    find('[data-dev-status]').textContent=windowsHost
      ?'API keys are stored in Windows Credential Manager.'
      :'API keys are stored in your desktop keyring (Secret Service).';
  }
  const send=find('.composer button[type=submit]');
  const sendLabel=find('[data-send-label]');
  const {invoke,Channel}=window.__TAURI__.core;
  const pointer=find('[data-agent-pointer]');
  const viewportActivity=find('[data-viewport-activity]');
  const draftToggle=find('[data-draft-toggle]');
  const followToggle=find('[data-follow-agent]');
  // Follow agent frames each changed object; off (the default) never moves the user's camera.
  let followAgent=false;
  try{followAgent=localStorage.getItem('fabric-follow-agent')==='true'}catch{}
  const stepHistory=find('[data-step-history]');
  const viewportTriangles=find('[data-viewport-triangles]');
  const usageTotal=find('[data-usage-total]');
  const usageCached=find('[data-usage-cached]');
  const usageCost=find('[data-usage-cost]');
  usageCost.title='Dollar spend is available when the provider reports it or Fabric can estimate it from API prices. Codex CLI reports tokens only.';
  let uncachedTokens=0,cachedTokens=0;
  let spendUsd=0, pricedRequests=0, unpricedRequests=0, hasEstimatedCost=false;
  const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4});
  const agentBudgets=Object.create(null);
  try{
    const saved=JSON.parse(localStorage.getItem('fabric-agent-budgets')||'{}');
    if(saved.sculptor==null&&Number.isInteger(saved.developer))saved.sculptor=saved.developer;
    delete saved.developer;
    for(const [agent,value] of Object.entries(saved))if(Number.isInteger(value)&&value>=1&&value<=1440)agentBudgets[agent]=value;
  }catch{}
  const effortOptions = {
    '': 'Default',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra High',
    max: 'Max'
  };
  const agentEfforts = Object.create(null);
  try {
    const saved = JSON.parse(localStorage.getItem('fabric-agent-efforts') || '{}');
    for (const [agent, effort] of Object.entries(saved)) {
      if (effort && Object.hasOwn(effortOptions, effort)) agentEfforts[agent] = effort;
    }
  } catch {}
  function showUsage(usage){
    if(!usage)return;
    const tokens=usage.total_tokens;
    if(Number.isSafeInteger(tokens)&&tokens>=0){
      const cached=Number.isSafeInteger(usage.cached_input_tokens)?Math.max(0,Math.min(tokens,usage.cached_input_tokens)):0;
      cachedTokens+=cached;
      uncachedTokens+=tokens-cached;
      usageTotal.textContent=uncachedTokens.toLocaleString()+' uncached tokens';
      usageTotal.title='Uncached input and output tokens this session';
      usageCached.hidden=false;
      usageCached.textContent=cachedTokens.toLocaleString()+' cached input tokens';
    }else if(typeof usage.display==='string'&&usage.display){
      usageTotal.textContent=usage.display;
      usageTotal.title='Last reported usage: '+usage.display;
    }
    if(Number.isFinite(usage.cost_usd)&&usage.cost_usd>=0){
      spendUsd+=usage.cost_usd;
      pricedRequests++;
      hasEstimatedCost||=usage.cost_estimated===true;
    }else if(Number.isSafeInteger(tokens)||usage.display){
      unpricedRequests++;
    }
    if(pricedRequests){
      const amount=spendUsd>0&&spendUsd<0.0001?'<$0.0001':usd.format(spendUsd);
      const kind=unpricedRequests?'partial':hasEstimatedCost?'estimated':'spent';
      usageCost.textContent=amount+' '+kind+' this session';
      usageCost.title=unpricedRequests
        ?'Cost unavailable for '+unpricedRequests+' request'+(unpricedRequests===1?'':'s')+(hasEstimatedCost?'. Includes estimated prices.':'.')
        :hasEstimatedCost?'Includes estimates from published model prices.':'Total reported by the provider.';
    }
  }
  // The agent registry comes from the backend (agents_list); see agents.js.
  let agents=FabricAgents.registry(null);
  const agentColors=document.createElement('style');
  document.head.append(agentColors);
  const themes={
    Paper:['#f0efe9','#e5e5e3','#3e3e40','#1c1c1e','#5e5e62','#2b2b2b','#3a3a3a','#d6d6d2','#f0f0f0','#aaa'],
    Sky:['#d9ecff','#c7def5','#2d5b84','#17384f','#3c5f79','#24323d','#31414f','#a5cde9','#e1edf7','#c1d4e2'],
    Lemon:['#fff6cc','#ebe2b6','#7d6625','#4e4210','#786833','#363126','#464030','#dac781','#f5edcf','#ddd2ac'],
    Mint:['#ddf4e5','#c8e1d1','#2f6a4f','#1f4c38','#44745f','#25372c','#33483b','#9acfb0','#e1f1e6','#c1d8ca'],
    Rose:['#ffe1dc','#eccbc6','#8b4d47','#5f3431','#8a5854','#3d2d2b','#503c39','#e4b0aa','#f7e6e2','#e2c8c3'],
    Stone:['#dedede','#c9c9c9','#4b4b4b','#2f2f2f','#555555','#2c2c2c','#3b3b3b','#d0d0d0','#f0f0f0','#c9c9c9']
  };
  let cloudTaskRecovery=null;
  const newChat=()=>({sceneId:newId(),createdAt:Date.now(),sceneLoaded:true,title:'Untitled scene',customTitle:false,lastRun:null,draft:'',attachments:[],pendingReference:null,pendingClarification:null,references:[],library:[],libraryNext:1,rejectedReferences:0,messages:[],lastActivity:[],view:'main',axis:null,angle:.68,tilt:.42,zoom:1,panX:0,panY:0,asset:null,selection:[],points:[],pose:{},animationClip:null,animationRendered:false,renderShot:'scene',renders:new Map(),undo:[],redo:[],tools:[],job:null,busy:false,status:'',display:'Textured',shading:'studio',lightIntensity:100,textures:true,agentChoice:null});
  // A new conversation is not saved until it has something in it (conversation-start.js).
  const blankChat=()=>FabricStart.blank(newChat());
  const chats=[blankChat()];
  // Set once the Config agent fields exist; the conversation's agent menu waits for it.
  let agentChoiceReady=false;
  let selected=0, page='scene', drag, hitFaces=[], liveCycles=null;
  const chat=()=>chats[selected];

  // Startup (startup.rs): the splash (splash.js) shows until the shell and the
  // conversation list answer input; checks that can wait (Blender, disk,
  // providers) run after that, and every other conversation's messages load
  // while the app is idle. Each step is a timing mark in the diagnostics log.
  const startup={interactive:false,queue:[]};
  function startupMark(name,detail){
    try{performance.mark('fabric-'+name)}catch{}
    return invoke('startup_mark',{name,detail:detail??null}).catch(()=>{});
  }
  // Runs `run` once the window is interactive (at once if it already is).
  function afterStartup(run){
    if(startup.interactive)setTimeout(run,0);
    else startup.queue.push(run);
  }

  // Gizmo moves show at once and reach Blender one drag at a time: one edit_scene call per drag,
  // one transform per object it moved (move-queue.js). They never set target.busy, so the gizmo
  // stays usable; one undo step is one drag.
  const committingDeletions=new WeakSet();
  // The scene each conversation's last saved batch replaced, still on screen while the new one loads.
  const movedFrom=new WeakMap();
  // Edit Mode moves go through the same versioned path as gizmo moves: while an agent works they
  // wait in its run, otherwise the conversation's Blender saves them and the scene becomes the
  // conversation's, with the vertex move as one undo step. The viewer already shows the move.
  const vertexWork=new WeakMap();
  // Confirmed moves not yet saved: Undo is available (and waits for them) from the moment of the
  // confirm, as Blender may take seconds to save a large mesh.
  const vertexPending=new WeakMap();
  const vertexSaving=target=>(vertexPending.get(target)??0)>0;
  // While an agent works, a move waits in its run (user_ops.rs) and is answered when the run's next
  // Blender edit applied it (or could not: the viewer then re-bases it, rig-editor.js). Those are
  // sent at once, in order of their versions; idle saves go one at a time.
  function queuedReply(target,edit,result){
    const failed=result?.failed??[],editor=rigEditor;
    if(result?.superseded?.includes(edit.name)){
      // The agent deleted the mesh: there is nothing left to move. Said plainly, never silently.
      const entry=editor.editMode?.entry(edit);
      if(entry){editor.editMode.settle(entry,'lost');entry.reason='deleted';showEditConflict(target,[entry])}
      return;
    }
    if(failed.length){
      if(chat()===target)editor.moveFailed?.(edit,failed[0].error);
      else record(target,'Fabric 3D','Your move of '+edit.count.toLocaleString('en-US')+' vertices on '+edit.name
        +' did not fit Fabric\'s newer version of it; open this conversation to place it again.');
      return;
    }
    const entry=editor.editMode?.entry(edit);
    if(entry&&result?.applied?.length)editor.editMode.settle(entry,'done');
  }
  // A move made while the agent works waits in its run, answered later; never chained behind idle saves.
  async function queueVertexEdit(target,edit,rebased){
    try{
      const result=await invoke('scene_user_ops',{data:target.asset?.glb??'',native:target.asset?.native??null,title:target.title,
        conversation:target.sceneId,duringRun:true,edits:[edit],
        ops:[{op:'vertices',name:edit.name,from:edit.from,delta:edit.delta}]});
      // The run ended before taking it: saved on the run's final scene once that is the conversation's (SA-J4).
      if(result?.requeue)return saveVertexEdit(target,edit,{rebased,requeued:true});
      queuedReply(target,edit,result);
    }catch(error){
      record(target,'Fabric 3D','I could not keep your vertex move on '+edit.name+' ('+String(error?.message??error)+').');
      if(chat()===target)renderChat();
    }
  }
  function saveVertexEdit(target,edit,{rebased=false,requeued:handedBack=false}={}){
    if(!handedBack&&liveEditing(target)&&!!target.job){
      void queueVertexEdit(target,edit,rebased);
      return Promise.resolve();
    }
    vertexPending.set(target,(vertexPending.get(target)??0)+1);
    if(chat()===target)renderChat();
    const run=(vertexWork.get(target)??Promise.resolve()).catch(()=>{}).then(async()=>{
      await moveQueue.settle(target);
      let base,result,requeued=handedBack;
      // A run that ended before taking the edit asks for it again (a loop: a nested save would wait on itself).
      for(let attempt=0;attempt<8;attempt++){
        // Handed back by a run: sent again only once the run is over and its final scene is the
        // conversation's, never on the scene from before the run (SA-J4).
        if(requeued)for(let waited=0;target.job&&chats.includes(target)&&waited<2400;waited++)await new Promise(resolve=>setTimeout(resolve,250));
        if(requeued&&target.job)throw new Error('the scene was busy');
        base=target.asset;
        const during=liveEditing(target)&&!!target.job;
        result=await invoke('scene_user_ops',{data:base?.glb??'',native:base?.native??null,title:target.title,
          conversation:target.sceneId,duringRun:during,edits:[edit],
          ops:[{op:'vertices',name:edit.name,from:edit.from,delta:edit.delta}]});
        requeued=!!result?.requeue;
        if(requeued)continue;
        // Compare and swap: a scene that changed meanwhile is never replaced by base plus this move.
        if(!result?.queued&&target.asset!==base){result=null;continue}
        break;
      }
      if(!result||result.requeue)throw new Error('the scene was busy');
      // A run started meanwhile and took it.
      if(result?.queued)return queuedReply(target,edit,result);
      const asset=result?centerAsset(result):null;
      if(!asset)throw new Error('Blender returned no scene');
      Object.assign(asset,{center:base?.center,extent:base?.extent});
      const before=snapshot(target);
      target.asset=maskDeleted(target,asset);
      target.userScene=target.asset;
      const entry=rigEditor.editMode?.entry(edit);
      if(entry)rigEditor.editMode.settle(entry,'done');
      FabricSceneActions.remember(target,before,true,{label:(rebased?'Moved again ':'Moved ')+edit.count.toLocaleString('en-US')+' vertices of '+edit.name});
      // The viewer already shows these vertices where Blender put them: keep its objects.
      rigEditor.adopt?.(target.asset);
      saveWorkspace(true);
    }).catch(error=>{
      const entry=rigEditor.editMode?.entry(edit);
      if(entry)rigEditor.editMode.settle(entry,'done');
      // Never leave an unsaved move on screen with nothing to undo: show the saved scene again
      // and say so in the conversation (the status line is Edit Mode's own and is rewritten on each key).
      if(chat()===target&&rigEditor.asset===target.asset){target.userScene=target.asset;rigEditor.reload?.();syncViewport()}
      record(target,'Fabric 3D','I could not save your vertex move on '+edit.name+' ('+String(error?.message??error)
        +'), so the vertices are back where they were. Nothing else in your scene changed.');
    }).finally(()=>{
      vertexPending.set(target,Math.max(0,(vertexPending.get(target)??1)-1));
      if(chat()===target)renderChat();
    });
    vertexWork.set(target,run);
    return run;
  }

  // The viewport note for Edit Mode and the agent's changes: a held change of the mesh being
  // edited ("Apply now"), and moves that no longer fit the agent's version ("Re-apply", "Discard").
  let editNote=null,editingFor=null,unknownTopology=[];
  function editNoteElement(){
    if(editNote)return editNote;
    editNote=document.createElement('div');
    editNote.className='edit-note';
    editNote.dataset.editNote='';
    editNote.setAttribute('role','status');
    editNote.hidden=true;
    find('[data-rig-layer]').append(editNote);
    return editNote;
  }
  function noteButton(label,run){
    const button=document.createElement('button');
    button.type='button';
    button.textContent=label;
    button.onclick=event=>{event.stopPropagation();run();rigEditor.canvas.focus({preventScroll:true})};
    return button;
  }
  function showEditHold(held){
    const note=editNoteElement();
    // A conflict note stays until the user answers it.
    if(!held){if(note.dataset.kind==='hold'){note.hidden=true;note.replaceChildren()}return}
    note.replaceChildren();
    note.hidden=false;
    note.dataset.kind='hold';
    const text=document.createElement('span');
    text.textContent=held.removed?'Fabric removed '+held.name+'; it goes when you leave Edit Mode.'
      :'Fabric updated '+held.name+'; it applies when you leave Edit Mode.';
    note.append(text,noteButton('Apply now',()=>rigEditor.releaseHeld(true)));
  }
  function showEditConflict(target,entries){
    if(!entries?.length)return;
    const words=entry=>entry.reason==='deleted'?'Fabric deleted '+entry.name+', so your move of '+entry.count.toLocaleString('en-US')+' vertices on it could not be kept.'
      :entry.reason==='gone'?entry.name+' is not an editable mesh any more, so your move of '+entry.count.toLocaleString('en-US')+' vertices could not be placed on it.'
      :'Fabric rebuilt '+entry.name+' while you edited it, so your move of '+entry.count.toLocaleString('en-US')+' vertices no longer fits'
        +(entry.missing?' (vertices it moved are not in the new version)':'')+'.';
    for(const entry of entries)record(target,'Fabric 3D',words(entry)+(entry.reason==='deleted'?'':' Your move is kept: choose Re-apply in the viewer to put it on the nearest vertices, or Discard.'));
    if(chat()!==target)return;
    renderChat();
    const note=editNoteElement(),entry=entries.at(-1);
    if(entry.reason==='deleted')return;
    note.replaceChildren();
    note.hidden=false;
    note.dataset.kind='conflict';
    const text=document.createElement('span');
    text.textContent=words(entry);
    note.append(text,noteButton('Re-apply',()=>{
      const reason=rigEditor.reapply(entry);
      note.dataset.kind='hold';
      showEditHold(rigEditor.held);
      if(reason)record(target,'Fabric 3D','Could not re-apply your move on '+entry.name+': '+reason);
    }),noteButton('Discard',()=>{rigEditor.discard(entry);note.dataset.kind='hold';showEditHold(rigEditor.held)}));
  }

  // A job's viewer edits go to its run as versioned operations (user_ops.rs) when the run says it takes them.
  function liveEditing(target){
    return !!target?.job?.opSync&&!target.job.renderMode&&target.view==='main';
  }

  let gizmoStroke=null,gizmoStrokes=0;
  const moveQueue=new FabricMoveQueue.MoveQueue({
    invoke,
    command:'scene_user_ops',
    conversation:target=>target.sceneId,
    duringRun:target=>liveEditing(target)&&!!target.job,
    delay:200,
    // With the window open, its steps reach this history first (settleWindow): a drag is made on the newest one.
    ready:target=>target.sceneLoaded&&!!target.asset&&(!target.busy||liveEditing(target))&&!committingDeletions.has(target)
      &&(window.__fabricEmbedded||!target.inBlender||!!target.job||Date.now()-(target.windowFresh??0)<250||(void settleWindow(target),false)),
    gone:target=>!chats.includes(target),
    settled(target,{result,error,base,reverts,failed,superseded,label}){
      const asset=result?centerAsset(result):null;
      if(asset){
        Object.assign(asset,{center:base.center,extent:base.extent});
        const before=snapshot(target);
        movedFrom.set(target,before.asset);
        target.pose=FabricRigGLB.transferPose(base.glb,asset.glb,target.pose);
        target.asset=maskDeleted(target,asset);
        FabricSceneActions.remember(target,before,true,{label:label||'Moved objects',author:'user'});
        pruneSelection(target);
      }
      if(error)console.warn('Could not save gizmo moves',error);
      if(superseded?.length){
        // Newest wins: the agent changed these after the user did, and the viewer shows its change.
        target.status=(superseded.length===1?superseded[0]+' was':superseded.length+' objects were')
          +' changed by the agent after your move, so the agent\'s change is kept.';
        // The drag stayed on screen until now: show the agent's streamed change again.
        if(chat()===target){rigEditor.sceneOps?.revertAll();syncViewport()}
      }else if(failed.length){
        target.status=failed.length===1?'Could not save the move of '+failed[0]+', so it is back where it was.'
          :'Could not save '+failed.length+' moves, so those objects are back where they were.';
        if(chat()===target&&!asset)rigEditor.setTransforms(reverts);
      }
    },
    // In a task of its own, once per tick: a delete's key press already rendered the chat.
    changed(target){
      if(queueChanged.has(target))return;
      queueChanged.add(target);
      setTimeout(()=>{
        queueChanged.delete(target);
        saveWorkspace(true);
        if(chat()===target)renderChat();
        else if(moveQueue.idle(target))saveAndUnloadInactive(target);
      },0);
    }
  });

  const clock=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
  const dateTime=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
  const menu=find('.context-menu');
  // What waits for the user: drawn as the newest item of the transcript.
  const decisionDock=find('[data-decision-dock]');
  const nameDialog=find('.conversation-name');
  const nameForm=nameDialog.querySelector('form');
  const nameInput=nameForm.elements.title;
  const deleteDialog=find('#conversation-delete');
  let menuOrigin=null, renameTarget=null, deleteTarget=null;
  const dropdownButtons=new Map();

  const queueChanged=new Set();
  let workspaceReady=false;
  let workspaceTimer;
  let workspaceSave=Promise.resolve();
  // A failed save (disk full or any error) keeps everything in memory and
  // the saved files as they were; the banner says so. A full disk is retried
  // until it saves; other errors a few times (once if they repeat), then the
  // banner says Fabric stopped (disk-status.js). The next change saves again.
  let saveError=null, saveRetry=0, saveAttempts=0;
  function writeWorkspace(clearModels=false,retry=false){
    if(!retry)saveAttempts=0;
    // A task of its own: the save's encoding never lengthens the input that asked for it.
    const save=workspaceSave.then(()=>new Promise(resolve=>setTimeout(resolve,0))).then(()=>{
      // The new, still empty conversation stays out of the saved list.
      const {list,selected:index}=FabricStart.stored(chats,selected);
      return FabricWorkspace.save(list,index,{clearModels,groups:projects,summarize:conversationSummary,nativeOnly});
    });
    workspaceSave=save.then(()=>{
      saveAttempts=0;
      if(saveError){saveError=null;clearTimeout(saveRetry);showDisk()}
    },error=>{
      console.error('Could not save workspace',error);
      const failure=FabricDisk.saveFailure(error);
      const delay=FabricDisk.retryDelay(failure,saveAttempts);
      saveError={...failure,retrying:delay!==null};
      showDisk();
      clearTimeout(saveRetry);
      if(delay!==null)saveRetry=setTimeout(()=>{if(saveError){saveAttempts++;writeWorkspace(false,true).catch(()=>{})}},delay);
    });
    return save;
  }

  function saveWorkspace(immediate=false){
    if(!workspaceReady)return;
    if(collaboration?.incoming&&!collaboration.target.busy&&collaboration.target.sceneLoaded&&moveQueue.idle(collaboration.target)){
      receiveSharedScene(collaboration,collaboration.incoming);
    }
    publishScene();
    clearTimeout(workspaceTimer);
    if(immediate){
      return writeWorkspace();
    }else{
      workspaceTimer=setTimeout(()=>writeWorkspace(),250);
    }
    return workspaceSave;
  }

  const sceneLoads=new WeakMap();
  const sceneLoadFailure='Could not open the saved scene. Select the conversation to retry.';
  // "Opening scene…" over the viewport while the conversation on screen
  // loads for more than a moment (scene-loading.js).
  const sceneLoadingBox=find('[data-scene-loading]');
  const sceneLoading=FabricSceneLoading.indicator({render:view=>{
    sceneLoadingBox.hidden=!view;
    if(!view)return;
    sceneLoadingBox.querySelector('[data-scene-loading-text]').textContent=view.text;
    const bar=sceneLoadingBox.querySelector('[data-scene-loading-bar]');
    bar.toggleAttribute('data-indeterminate',view.fraction===null);
    bar.style.setProperty('--scene-progress',String(view.fraction??0));
    if(view.fraction===null)bar.removeAttribute('aria-valuenow');
    else bar.setAttribute('aria-valuenow',String(Math.round(view.fraction*100)));
  }});
  // What the conversation list shows for a conversation whose messages are
  // not read yet (workspace.js `summary`); saved with every conversation.
  function conversationSummary(item){
    const glance=FabricChatTimeline.conversationState({...item,job:null});
    const picture=FabricChatTimeline.pictureOf(item);
    return {at:FabricChatTimeline.lastActivityAt(item),count:item.messages?.length??0,state:glance.state,label:glance.label,
      out:FabricConversationUsage.recorded(item.usage)?item.usage.out:null,
      title:FabricChatTimeline.shownTitle(item,FabricWorkspace.titleFromPrompt),
      picture:picture?.file?{file:picture.file}:typeof picture?.base64==='string'&&picture.base64.length<400_000?{base64:picture.base64,mime:picture.mime??'image/png'}:null,
      thumb:summaryThumb(item,picture)};
  }
  // The list's small picture (chat-timeline.js listThumb) when it was made
  // from the picture this summary names.
  function summaryThumb(item,picture){
    const key=FabricChatTimeline.pictureKey(picture);
    const thumb=[item.listThumb,item.summary?.thumb].find(entry=>key&&entry?.key===key&&typeof entry.base64==='string');
    return thumb?{base64:thumb.base64,mime:thumb.mime,key}:null;
  }

  // A conversation's messages, picture library, activity  are
  // read from its own file when it opens, or while the app is idle.
  const detailLoads=new WeakMap();
  window.__fabricConversationReloaded=identity=>{
    const target=chats.find(item=>item.sceneId===identity);if(!target)return;
    target.messages=[];target.library=[];target.references=[];target.detailLoaded=false;detailLoads.delete(target);
    void ensureDetail(target).then(()=>{if(chat()===target)renderChat()});
  };
  function ensureDetail(target){
    if(!target||target.detailLoaded!==false)return Promise.resolve(true);
    if(!detailLoads.has(target)){
      const load=FabricWorkspace.loadDetail(target).then(detail=>{
        if(target.detailLoaded!==false)return true;
        for(const field of FabricWorkspace.detailFields){
          if(detail[field]===undefined)continue;
          // Anything added while it was read stays, after the saved items.
          const added=target[field];
          target[field]=Array.isArray(detail[field])&&Array.isArray(added)&&added.length?[...detail[field],...added]:detail[field];
        }
        target.detailLoaded=true;
        if(target.detailFailure&&target.status===target.detailFailure)target.status='';
        target.detailFailure=undefined;
        if(chat()===target)renderChat();
        void recoverRuntimeImages(target);
        renderConversations();
        return true;
      },error=>{
        // Nothing is written for it: the saved file stays as it is.
        console.error('Could not read the conversation',error);
        target.detailFailure=error?.message??String(error);
        target.status=target.detailFailure;
        if(chat()===target)renderChat();
        return false;
      }).finally(()=>detailLoads.delete(target));
      detailLoads.set(target,load);
    }
    return detailLoads.get(target);
  }

  // Every other conversation's messages, newest first, one at a time while
  // the app is idle (so search covers them and opening one is instant).
  const whenIdle=()=>new Promise(resolve=>typeof requestIdleCallback==='function'?requestIdleCallback(()=>resolve(),{timeout:400}):setTimeout(resolve,16));
  async function loadDetailsInBackground(){
    const waiting=chats.filter(item=>item.detailLoaded===false)
      .sort((a,b)=>FabricChatTimeline.lastActivityAt(b)-FabricChatTimeline.lastActivityAt(a));
    let loaded=0;
    for(const item of waiting){
      await whenIdle();
      if(item.detailLoaded===false&&!item.detailFailure&&chats.includes(item)&&await ensureDetail(item))loaded++;
    }
    // Conversations saved before summaries existed get theirs now.
    if(chats.some(item=>item.detailLoaded!==false&&!item.summary?.state&&!FabricStart.isUnsaved(item)))saveWorkspace();
    return loaded;
  }

  // The list's small pictures (chat-timeline.js listThumb). A conversation
  // saved before thumbnails had one reads its full picture once, here, and
  // keeps the thumbnail in its summary. A read or decode that fails is tried
  // once more (from disk again); after that the row shows its letter.
  async function loadSummaryPictures(){
    await Promise.all(chats.map(item=>{const shown=FabricChatTimeline.listThumb(item);return shown?.make?makeListThumb(item,shown):null}));
  }
  const listThumbs=new WeakMap();
  // A few at a time: an old workspace reads and decodes every full picture once.
  let listThumbActive=0;
  const listThumbQueue=[];
  function listThumbSlots(task){
    return new Promise((resolve,reject)=>{
      const run=()=>{listThumbActive++;task().then(resolve,reject).finally(()=>{listThumbActive--;listThumbQueue.shift()?.()})};
      if(listThumbActive<3)run();else listThumbQueue.push(run);
    });
  }
  function makeListThumb(item,shown){
    const key=shown.key??(shown.make==='summary'?true:shown.make.file);
    const running=listThumbs.get(item);
    if(running?.key===key)return running.work;
    const attempt=again=>listThumbSlots(async()=>{
      let file=null;
      if(shown.make==='summary'){const read=await FabricWorkspace.summaryPicture(item.summary);file=read?.file??read}
      else file=shown.make.base64?shown.make:again?await FabricWorkspace.rereadPicture(shown.make.file):shown.make.file;
      return FabricChatTimeline.makeThumb(file,window);
    });
    const work=(async()=>{
      let thumb=null;
      for(const again of [false,true]){
        try{thumb=await attempt(again);break}
        catch(error){if(again)console.warn('Could not make the list picture of “'+(item.title||item.summary?.title||'a conversation')+'”',error)}
        await new Promise(resolve=>setTimeout(resolve,400));
      }
      if(listThumbs.get(item)?.work!==work)return;
      listThumbs.delete(item);
      if(!thumb){item.listThumbFailed=key;renderConversations();return}
      item.listThumbFailed=undefined;
      item.listThumb={...thumb,key:shown.key,source:shown.make==='summary'?'summary':shown.make.file};
      // A summary not read yet is saved as it was read: it gets the thumbnail here.
      if(item.detailLoaded===false&&item.summary&&shown.key)item.summary.thumb={base64:thumb.base64,mime:thumb.mime,key:shown.key};
      renderConversations();
      if(shown.key&&chats.includes(item))saveWorkspace();
    })();
    listThumbs.set(item,{key,work});
    return work;
  }

  function loadConversationScene(target){
    if(target.sceneLoaded)return Promise.resolve();
    if(!sceneLoads.has(target)){
      const needed=()=>chat()===target||collaboration?.target===target;
      const load=FabricSceneLoading.load({key:target,indicator:sceneLoading,
        read:onProgress=>FabricWorkspace.loadScene(target,asset=>{
          if(asset!==undefined&&chat()===target){
            target.asset=asset;
            syncViewport();
          }
          return needed();
        },{onProgress}),
        // A result that arrives after the user moved on is dropped, so it can
        // never land in (or be saved as) another conversation.
        wanted:()=>needed()&&chats.includes(target),
        apply:scene=>applyConversationScene(target,scene),
      }).finally(()=>sceneLoads.delete(target)).then(applied=>{
        // Dropped because the user moved on, then selected again before it
        // finished: load it again.
        if(!applied&&chat()===target&&!target.sceneLoaded&&chats.includes(target))return loadConversationScene(target);
      });
      sceneLoads.set(target,load);
    }
    return sceneLoads.get(target);
  }

  // Applies a loaded scene; returns the viewport build to wait for, if any.
  function applyConversationScene(target,scene){
    const notice=scene?.notice;
    if(scene){delete scene.notice;Object.assign(target,scene)}
    // Saved screen-box regions (before selection was real) are not kept.
    delete target.selectedRegions;
    target.sceneLoaded=true;
    if(target.status===sceneLoadFailure||target.status===target.sceneFailure)target.status=notice??'';
    target.sceneFailure=undefined;
    if(collaboration?.target===target&&collaboration.sent)collaboration.sent.asset=target.asset;
    if(chat()===target){
      renderChat();
      if(rigEditor.busy)return rigEditor.work;
    }
    else saveAndUnloadInactive(target);
    return null;
  }

  let sceneError=null;
  function showSceneError(target,error){
    const message=error?.code==='scene_unavailable'?error.message:'Could not open this scene. Your saved work has been kept.';
    sceneError={target,message,details:String(error?.stack??error?.message??error).slice(0,8000)};
    if(target&&(target.status===sceneLoadFailure||target.status===target.sceneFailure||String(target.status).startsWith('Error:')))target.status='';
    const notice=find('[data-scene-error]');notice.hidden=false;
    find('[data-scene-error-message]').textContent=message;
    find('[data-scene-error-details]').textContent=sceneError.details;
    notice.querySelector('details').open=false;
  }
  find('[data-scene-error-dismiss]').onclick=()=>{sceneError=null;find('[data-scene-error]').hidden=true};
  find('[data-scene-error-retry]').onclick=()=>{
    const target=sceneError?.target;sceneError=null;find('[data-scene-error]').hidden=true;
    if(target&&chats.includes(target))openConversation(target);
  };
  window.__fabricSceneError=error=>showSceneError(chats.find(target=>target.sceneId===error.sceneId)??chat(),error);

  function sceneOpenFailed(target,error){
    console.error('Could not open conversation',error);
    // A missing or unreadable scene file says exactly that. Nothing is
    // deleted or overwritten: the scene stays unloaded and unsaved.
    target.sceneFailure=error?.sceneFile?error.message:undefined;
    target.status='';
    showSceneError(target,error);
    if(chat()===target)renderChat();
  }

  function unloadConversationScene(target){
    if(target.busy||!target.sceneLoaded)return;
    nativeHistoryLoads.delete(target);
    Object.assign(target,{asset:null,regionSelection:null,undo:[],redo:[],offline:[],renders:new Map(),sceneLoaded:false});
  }

  const conversationNavigation=FabricConversationNavigation.create();
  const deferredInactiveScenes=new Set();
  const nativeHistoryLoads=new WeakMap();
  function ensureNativeHistory(target){
    if(!nativeHistoryLoads.has(target))nativeHistoryLoads.set(target,FabricWorkspace.loadHistory(target).then(history=>{
      if(chat()!==target){FabricWorkspace.deferHistory(target);nativeHistoryLoads.delete(target);return;}
      if(history&&chats.includes(target)){Object.assign(target,history);renderChat()}
    }).catch(error=>console.warn('Could not load conversation history',error)));
    return nativeHistoryLoads.get(target);
  }
  function openConversation(target, focusInput=false, {fromNative=false}={}){
    if(!chats.includes(target))return;
    target.view='main';
    const previous=chat();
    if(!fromNative&&previous===target&&target.sceneLoaded&&page==='scene'&&transcriptRows.target===target){
      if(focusInput)input.focus();
      return;
    }
    if(previous!==target){
      if(previous)rememberTranscriptScroll(previous);
      selected=chats.indexOf(target);
      unavailableRig=null;
      hitFaces=[];
      try{
        timeline.clear('');
        rigEditor.unload();
        loadVideo(null);
        surface?.draw([],canvas.width,canvas.height);
      }catch(error){
        console.warn('Could not reset the previous viewport',error);
      }
      // Its unsaved gizmo moves go to Blender now, for that conversation only; it unloads after.
      if(previous){
        void moveQueue.flush(previous);
        if(window.__fabricEmbedded)deferredInactiveScenes.add(previous);
        else if(previous.sceneLoaded)saveAndUnloadInactive(previous);
        else previous.asset=null;
      }
    }
    if(window.__fabricEmbedded&&!nativeHistoryLoads.has(target))FabricWorkspace.deferHistory(target);
    sceneLoading.focus(target);
    showPage('scene');
    if(startup.interactive)setTimeout(heartbeat,0);
    renderChat();
    if(focusInput)input.focus();
    void ensureDetail(target);
    void recoverRuntimeImages(target);
    if(window.__fabricEmbedded){
      const request=fromNative?null:conversationNavigation.begin(target.sceneId);
      const activate=async()=>{
        if(previous!==target&&previous&&!fromNative)await moveQueue.settle(previous);
        if(request&&!conversationNavigation.current(request))return;
        if(request){
          const result=await invoke('workspace_conversation',{sceneId:target.sceneId,title:target.title,selectionToken:request.token,existingOnly:true});
          if(!conversationNavigation.current(request))return;
          if(result?.missing){
            await loadConversationScene(target);await ensureDetail(target);
            if(!conversationNavigation.current(request))return;
            const asset=exportAsset(target);
            await invoke('workspace_conversation',{sceneId:target.sceneId,title:target.title,selectionToken:request.token,
              messages:target.messages.map(([role,text,time])=>({role:role==='You'?'You':'Fabric',text:String(text??''),time:time/1000})),
              native:asset?.native??null,glb:asset?.glb??null});
          }
        }
        if(chat()!==target)return;
        if(sceneError?.target===target){sceneError=null;find('[data-scene-error]').hidden=true;}
        target.sceneLoaded=true;
        void cloudTaskRecovery?.refresh(target);
        for(const inactive of deferredInactiveScenes){
          deferredInactiveScenes.delete(inactive);
          if(inactive!==target&&chats.includes(inactive))void saveAndUnloadInactive(inactive);
        }
        if(request||!target.asset?.glb)target.nativeRevision=null;
        nativeSync.wake();
        setTimeout(()=>{if(chat()===target)void ensureNativeHistory(target)},200);
      };
      void activate().catch(error=>{
        if(request&&!conversationNavigation.current(request))return;
        sceneOpenFailed(target,error);
        if(chat()===target&&previous&&previous!==target&&chats.includes(previous))openConversation(previous,false,{fromNative:true});
      });
    }else void loadConversationScene(target).catch(error=>sceneOpenFailed(target,error));
  }

  async function saveAndUnloadInactive(target){
    // The new, empty conversation has nothing on disk to reload it from.
    if(target===chat()||target.busy||!target.sceneLoaded||!workspaceReady||FabricStart.isUnsaved(target)
      ||!moveQueue.idle(target))return;
    try{
      await writeWorkspace();
      if(target!==chat()&&!target.busy&&moveQueue.idle(target))unloadConversationScene(target);
    }catch(error){
      console.error('Could not unload saved scene',error);
    }
  }

  function record(target, sender, message, image, skills){
    target.messages.push([sender,message,Date.now(),image,skills,target.job?.efforts]);
    const turn=target.messages.at(-1);
    const backend=FabricAgentChoice.effective(target,defaultAgentChoice())?.backend;
    if(['codex','claude','gemini','custom_local'].includes(backend)&&(sender==='You'||sender==='Fabric'||String(sender).startsWith('@')))
      window.FabricAccount?.message(target.sceneId,sender==='You'?'user':'assistant',String(message??''),turn[2],target.messages.length);
    // A vague first message ("can you make her?") is titled once @all's
    // first reply says what is being made.
    const wait=target.job?.titleWait;
    const reply=wait&&FabricWorkspace.titleReply(sender,message);
    if(reply){target.job.titleWait=null;requestAiTitle(target,{...wait,reply})}
    saveWorkspace();
  }
  // `imageFile`: the first attached image, sent to the title model as the
  // user attached it (image uploads are 50 MB at most).
  async function requestAiTitle(target,{imageFile,...request}){
    let image=null;
    if(imageFile){try{image={data:(await readFile(imageFile,50_000_000)).data}}catch(error){console.warn('Title image unreadable',error)}}
    const applied=await FabricWorkspace.aiTitle(target,chats,{...request,image,ask:sent=>invoke('conversation_title',sent)});
    if(applied){renderConversations();if(chat()===target)renderChat();saveWorkspace()}
  }

  // The conversation's image library: every image that appeared in the chat
  // (attachments, proposed and generated references, generated images), with
  // an id and label, kept with the conversation. Agents can use any of them
  // by id without the user attaching it again.
  function libraryAdd(target,file,details){
    if(!Array.isArray(target.library))target.library=[];
    const next=Math.max(target.libraryNext|0,1);
    const entry=FabricReferences.addToLibrary(target.library,next,file,{message:target.messages.length-1,...details});
    if(entry?.id==='img'+next)target.libraryNext=next+1;
    return entry;
  }
  function libraryApprove(target,file){
    const entry=target.library?.find(item=>item.file===file);
    if(entry)entry.approved=true;
  }
  // A picture that arrived as base64 (a check view, a segment mask, a 3D
  // model input) joins the library once, by its content.
  function libraryAddView(target,view,details){
    const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[view?.mime];
    if(!ext||typeof view.base64!=='string'||!view.base64)return null;
    const key=FabricReferences.contentKey(view.base64);
    const known=target.library?.find(entry=>entry.key===key);
    if(known)return known;
    const file=new File([FabricRigGLB.decode(view.base64)],(details.origin||'view')+'-'+key+'.'+ext,{type:view.mime});
    return libraryAdd(target,file,{...details,key});
  }
  // Every picture the chat shows is in the library: renders, check views and
  // an older conversation's pictures are added here, in message order.
  function syncLibrary(target){
    if(!Array.isArray(target.library))target.library=[];
    target.libraryNext=FabricReferences.syncLibrary(target.library,Math.max(target.libraryNext|0,1),target.messages,target.references,target.pendingReference);
  }
  async function libraryHash(entry){
    if(!entry.hash){
      const payload=await readFile(entry.file,50_000_000);
      const digest=await crypto.subtle.digest('SHA-256',FabricRigGLB.decode(payload.data));
      entry.hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    }
    return entry.hash;
  }
  const libraryExtension=name=>{const ext=String(name).split('.').pop().toLowerCase();return ext==='jpeg'?'jpg':ext};
  // Fabric keeps each picture once in the conversation's data folder
  // (conversation_library.rs). The bytes of those it lacks (a render, a
  // check view, an older conversation's pictures) go once each, outside
  // the scene request.
  const libraryStored=new WeakMap();
  async function storeLibrary(target){
    const stored=libraryStored.get(target)??new Set();
    libraryStored.set(target,stored);
    const unknown=[];
    for(const entry of target.library??[]){
      if(!(entry.file instanceof Blob)||entry.kind==='model'||entry.file.size>50_000_000||!/\.(png|jpe?g|webp)$/i.test(entry.name))continue;
      const name=await libraryHash(entry)+'.'+libraryExtension(entry.name);
      if(!stored.has(name))unknown.push([entry,name]);
    }
    if(!unknown.length)return;
    const held=new Set(await invoke('conversation_library_has',{conversationId:target.sceneId,files:unknown.map(([,name])=>name)}));
    const missing=unknown.filter(([,name])=>held.has(name)?(stored.add(name),false):true);
    for(let start=0;start<missing.length;start++){
      const files=await Promise.all(missing.slice(start,start+1).map(async([entry])=>
        ({data:(await readFile(entry.file,50_000_000)).data,extension:libraryExtension(entry.name)})));
      for(const name of await invoke('conversation_library_put',{conversationId:target.sceneId,files}))stored.add(name);
    }
  }
  // Sent with every scene request: the whole library as metadata (ids,
  // labels, origins, status, sizes), no bytes. Agents fetch any entry by id.
  async function libraryPayload(target){
    syncLibrary(target);
    for(const entry of target.library)if(entry.file instanceof Blob){try{await libraryHash(entry)}catch(error){if(!(error instanceof MissingImageError))throw error}}
    try{await storeLibrary(target)}catch(error){console.warn('Conversation files not kept',error)}
    const metadata=FabricReferences.libraryRequest(target.library,target.references);
    if(!window.__fabricEmbedded)return metadata;
    const missing=[];
    const values=await Promise.all(metadata.map(async entry=>{
      const source=target.library.find(item=>item.id===entry.id);
      if(entry.kind==='model')return FabricUploads.isLocal(source.file)?{...entry,local_file:source.file.local_file}:entry;
      try{return {...entry,data:(await readFile(source.file,50_000_000)).data}}
      catch(error){if(error instanceof MissingImageError){missing.push(entry.name);return entry}throw error}
    }));
    target.unavailableImageNames=missing;
    return values;
  }
  // The whole conversation as the agents read it, each file in it replaced
  // by its reference ([file img3: "…", image]) where it appeared. The work
  // group's specialist reports and hand-offs are in it too, labelled, so a
  // later turn knows what was measured and decided.
  function agentTranscript(target){
    syncLibrary(target);
    return FabricReferences.transcript(target.messages,target.library,turn=>{
      if(!FabricChatPending.includeInHistory(turn[0]))return null;
      const shown=FabricProgressCards.agentTurn(turn);
      if(!shown||!userVisibleTurn(shown))return null;
      const [sender,,,,skills]=shown;
      if(!(sender!=='Usage'&&sender!==FabricAgentChoice.SWITCH_SENDER&&!skills))return null;
      return FabricReferences.workLabel(shown,FabricChatTimeline.metaOf(turn));
    });
  }

  const mentionPattern=/(?<![\w@])@([\w-]+)/g;
  function markMentions(element,value,efforts){
    element.replaceChildren(...mentionNodes(value,efforts));
  }
  // Text with each known @agent handle as a coloured mention (and, given the
  // requested efforts, an effort chip after it).
  function mentionNodes(value,efforts){
    const text=String(value??'');
    const nodes=[];
    let start=0;
    for(const match of text.matchAll(mentionPattern)){
      const handle=match[1].toLowerCase();
      if(!agents.known(handle))continue;
      nodes.push(text.slice(start,match.index));
      const mention=document.createElement('span');
      mention.className='agent-mention';
      mention.dataset.agentColor=handle;
      if(!agents.isEnabled(handle)){
        mention.classList.add('disabled');
        mention.title='@'+handle+' is disabled';
      }
      mention.textContent=match[0];
      nodes.push(mention);
      if(efforts){
        const effort=document.createElement('span');
        effort.className='chat-agent-effort';
        effort.textContent=effortOptions[efforts[handle]??''];
        effort.title='Requested reasoning effort: '+effort.textContent;
        nodes.push(effort);
      }
      start=match.index+match[0].length;
    }
    nodes.push(text.slice(start));
    return nodes.filter(node=>node!=='');
  }

  let mentionOptions=[], mentionIndex=0, mentionRange=null;
  function closeMentions(){
    suggestions.hidden=true;
    mentionRange=null;
    input.removeAttribute('aria-activedescendant');
  }

  function highlightSuggestion(index){
    mentionIndex=(index+mentionOptions.length)%mentionOptions.length;
    for(const [i,option] of Array.from(suggestions.children).entries()){
      option.setAttribute('aria-selected',String(i===mentionIndex));
    }
    const active=suggestions.children[mentionIndex];
    input.setAttribute('aria-activedescendant',active.id);
    active.scrollIntoView({block:'nearest'});
  }

  function completeMention(handle){
    if(!mentionRange)return;
    const {start,end}=mentionRange;
    const separator=/^\s/.test(input.value.slice(end))?'':' ';
    input.setRangeText('@'+handle+separator,start,end,'end');
    input.focus();
    input.dispatchEvent(new Event('input',{bubbles:true}));
    closeMentions();
  }

  function suggestMentions(){
    const caret=input.selectionStart;
    const match=input.value.slice(0,caret).match(/(?<![\w@])@([\w-]*)$/);
    if(input.readOnly || input.selectionEnd!==caret || !match){closeMentions();return}
    const prefix=match[1].toLowerCase();
    mentionOptions=FabricAgents.suggestions(prefix,agents);
    if(!mentionOptions.length){
      closeMentions();
      if(window.__fabricEmbedded&&!agents.agents.length){suggestions.textContent=agents.view?.error||'Connecting to cloud agents…';suggestions.hidden=false;}
      return;
    }
    const suffix=input.value.slice(caret).match(/^[\w-]*/)[0];
    mentionRange={start:caret-match[0].length,end:caret+suffix.length};
    suggestions.replaceChildren();
    for(const [index,handle] of mentionOptions.entries()){
      const option=document.createElement('div');
      option.id='agent-option-'+index;
      option.setAttribute('role','option');
      option.dataset.agentColor=handle;
      option.textContent='@'+handle;
      const name=agents.get(handle)?.name;
      if(name&&name.toLowerCase()!==handle){
        const label=document.createElement('small');
        label.textContent=name;
        option.append(' ',label);
      }
      option.onpointerdown=event=>event.preventDefault();
      option.onclick=()=>completeMention(handle);
      suggestions.append(option);
    }
    suggestions.hidden=false;
    highlightSuggestion(0);
  }

  input.addEventListener('click',suggestMentions);
  input.addEventListener('blur',closeMentions);
  input.addEventListener('keyup',event=>{
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'||event.key==='Home'||event.key==='End')suggestMentions();
  });
  input.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    const enter=event.key==='Enter'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey;
    if(mentionRange){
      if(event.key==='Escape'){
        event.preventDefault();
        closeMentions();
      }else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();
        highlightSuggestion(mentionIndex+(event.key==='ArrowDown'?1:-1));
      }else if(enter||(event.key==='Tab'&&!event.shiftKey)){
        event.preventDefault();
        completeMention(mentionOptions[mentionIndex]);
      }
      return;
    }
    if(enter){
      event.preventDefault();
      if(!event.repeat&&!send.disabled)composer.requestSubmit(send);
    }
  });

  function formatRuntime(ms){
    const seconds=Math.max(0,Math.floor(ms/1000));
    const hours=Math.floor(seconds/3600);
    const minutes=Math.floor(seconds/60)%60;
    const rest=seconds%60;
    return hours?`${hours}h ${minutes}m ${rest}s`:minutes?`${minutes}m ${rest}s`:`${rest}s`;
  }

  function refreshRuntime(){
    for(const timer of all('[data-conversation-runtime]')){
      const job=chats[Number(timer.dataset.conversationRuntime)]?.job;
      if(job)timer.textContent=formatRuntime(performance.now()-job.started);
    }
    syncPendingRow();
    const {job,lastRun}=chat();
    const display=find('[data-run-time]');
    display.hidden=!job&&!lastRun;
    if(!job&&!lastRun)return;
    // The state is named beside it ([data-run-state], renderChat).
    display.textContent=job?formatRuntime(performance.now()-job.started):'in '+formatRuntime(lastRun.duration);
    display.title=lastRun&&!job?dateTime.format(lastRun.finished):'Elapsed run time';
  }
  window.setInterval(refreshRuntime,1000);

  function closeMenu(restoreFocus=false){
    if(menu.hidden)return;
    if(menu.matches(':popover-open'))menu.hidePopover();
    menu.hidden=true;
    if(menuOrigin?.hasAttribute('aria-haspopup'))menuOrigin.setAttribute('aria-expanded','false');
    if(restoreFocus)menuOrigin?.focus();
    menuOrigin=null;
  }

  function showMenu(origin, actions, {x,y,anchor=false,label='Context actions'}={}){
    closeMenu();
    menuOrigin=origin;
    menuAnchored=anchor;
    (origin.closest('dialog')||root).append(menu);
    menu.setAttribute('popover','manual');
    const bounds=origin.getBoundingClientRect();
    menu.setAttribute('aria-label',label);
    menu.replaceChildren();
    for(const {label,run,disabled,checked,title,shortcut} of actions){
      const button=document.createElement('button');
      button.type='button';
      button.setAttribute('role',checked===undefined?'menuitem':'menuitemradio');
      if(checked!==undefined)button.setAttribute('aria-checked',String(checked));
      button.textContent=label;
      if(shortcut){
        const keys=document.createElement('kbd');
        keys.textContent=shortcut;
        button.append(keys);
      }
      if(title)button.title=title;
      // A greyed entry says why, in the menu and as its tooltip.
      if(disabled&&title&&!anchor){
        const reason=document.createElement('small');
        reason.className='menu-reason';
        reason.textContent=title;
        button.append(reason);
      }
      button.disabled=!!disabled;
      button.onclick=()=>{closeMenu(true);run()};
      menu.append(button);
    }
    menu.style.minWidth=anchor?Math.min(bounds.width,window.innerWidth-12)+'px':'';
    menu.hidden=false;
    menu.showPopover();
    if(anchor)origin.setAttribute('aria-expanded','true');
    const left=x??bounds.left;
    const below=y??bounds.bottom+4;
    // Kept inside the window: a dropdown flips above its button, and a
    // context menu opens upward from the pointer when it would run off the bottom.
    menu.style.maxHeight=(window.innerHeight-12)+'px';
    const top=anchor&&below+menu.offsetHeight>window.innerHeight-6&&bounds.top>menu.offsetHeight
      ?bounds.top-menu.offsetHeight-4
      :!anchor&&y!==undefined&&below+menu.offsetHeight>window.innerHeight-6?below-menu.offsetHeight:below;
    menu.style.left=Math.max(6,Math.min(left,window.innerWidth-menu.offsetWidth-6))+'px';
    menu.style.top=Math.max(6,Math.min(top,window.innerHeight-menu.offsetHeight-6))+'px';
    const initial=menu.querySelector('button[aria-checked="true"]:not(:disabled)')
      ||menu.querySelector('button:not(:disabled)');
    initial?.focus();
  }

  function showContextMenu(event, actions){
    event.preventDefault();
    showMenu(event.currentTarget,actions,{x:event.clientX||undefined,y:event.clientY||undefined});
  }

  function refreshDropdown(select){
    const button=dropdownButtons.get(select);
    if(!button)return;
    const label=select.getAttribute('aria-label');
    const choice=select.selectedOptions[0]?.textContent??'';
    button.querySelector('span').textContent=choice;
    button.setAttribute('aria-label',choice?label+' · '+choice:label);
    button.disabled=select.disabled;
  }

  function openDropdown(select,origin){
    if(menuOrigin===origin&&!menu.hidden){closeMenu(true);return}
    if(select.disabled)return;
    const actions=Array.from(select.options,(option,index)=>({
      label:option.textContent,
      disabled:option.disabled,
      checked:select.selectedIndex===index,
      run(){
        if(select.selectedIndex===index&&!select.hasAttribute('data-allow-reselect'))return;
        select.selectedIndex=index;
        select.dispatchEvent(new Event('change',{bubbles:true}));
      }
    })).filter((_,index)=>!select.options[index].hidden);
    showMenu(origin,actions,{anchor:true,label:select.getAttribute('aria-label')});
  }

  function mountDropdown(select){
    const button=document.createElement('button');
    button.type='button';
    button.className='paper-select';
    if(select.hasAttribute('autofocus')){button.autofocus=true;select.removeAttribute('autofocus');}
    button.setAttribute('aria-haspopup','menu');
    button.setAttribute('aria-expanded','false');
    button.append(document.createElement('span'));
    button.onclick=()=>openDropdown(select,button);
    button.onkeydown=event=>{
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();
        openDropdown(select,button);
      }
    };
    dropdownButtons.set(select,button);
    select.after(button);
    select.hidden=true;
    select.addEventListener('change',()=>refreshDropdown(select));
    refreshDropdown(select);
  }

  function renameConversation(item){
    renameTarget=item;
    nameInput.value=item.title==='Untitled scene'?'':item.title;
    nameDialog.showModal();
    nameInput.select();
  }

  nameForm.onsubmit=async event=>{
    event.preventDefault();
    const title=nameInput.value.trim();
    if(!title||!renameTarget)return;
    if(window.__fabricEmbedded){
      try{const renamed=await invoke('workspace_rename_conversation',{sceneId:renameTarget.sceneId,title});renameTarget.title=renamed.title;}
      catch(error){chat().status=String(error);renderChat();return;}
    }else renameTarget.title=title;
    renameTarget.customTitle=true;
    await saveWorkspace(true);
    nameDialog.close();
    renderChat();
  };
  find('[data-cancel-rename]').onclick=()=>nameDialog.close();
  nameDialog.addEventListener('close',()=>{renameTarget=null;});

  // One conversation or a group (the list's selection). A running one is
  // never deleted: the dialog names it as kept. Each goes the way a single
  // delete goes (its renders released, its parts and Blender link dropped,
  // its scene to Fabric's trash), and the one save after names every deleted
  // conversation at once, so the list and the files never disagree.
  const deleteHeading=find('#conversation-delete-heading');
  const deleteDetail=find('#conversation-delete-detail');
  const deleteNames=find('[data-delete-names]');
  const deleteKept=find('[data-delete-kept]');
  const deleteSubmit=find('[data-confirm-delete]');
  const deleteCancel=find('[data-cancel-delete]');
  const keptLine=running=>running.length
    ?FabricConversationSelection.nameList(running.map(item=>item.title))+(running.length===1?' is running and is kept.':' are running and are kept.')
    :'';
  function confirmDeleteConversation(item){
    if(item.busy)return;
    confirmDeleteConversations([item]);
  }
  function confirmDeleteConversations(items){
    const {deleting,running}=FabricConversationSelection.partitionForDelete(items.filter(item=>chats.includes(item)));
    if(!deleting.length&&!running.length)return;
    deleteTarget=deleting;
    const group=items.length>1;
    deleteHeading.textContent=group?'Delete '+deleting.length+' '+(deleting.length===1?'conversation':'conversations')+'?':'Delete conversation?';
    deleteDetail.textContent=!deleting.length
      ?'Every selected conversation is running. Wait for them to finish, then delete.'
      :group
        ?'Delete these conversations and their chats, scenes, s from Fabric 3D?'
        :'Delete “'+deleting[0].title+'” and its chat, scene,  from Fabric 3D?';
    const shown=group?deleting.slice(0,5):[];
    deleteNames.replaceChildren(...shown.map(item=>{
      const line=document.createElement('li');
      line.textContent=item.title;
      return line;
    }));
    if(deleting.length>shown.length&&shown.length){
      const more=document.createElement('li');
      more.className='conversation-delete-more';
      more.textContent='and '+(deleting.length-shown.length)+' more';
      deleteNames.append(more);
    }
    deleteNames.hidden=!shown.length;
    deleteKept.textContent=keptLine(running);
    deleteKept.hidden=!running.length;
    deleteSubmit.hidden=false;
    deleteSubmit.disabled=!deleting.length;
    deleteSubmit.textContent=group&&deleting.length>1?'Delete '+deleting.length:'Delete';
    deleteCancel.textContent='Cancel';
    deleteDialog.showModal();
  }

  deleteDialog.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const targets=(deleteTarget??[]).filter(item=>chats.includes(item));
    if(!targets.length||deleteSubmit.disabled){deleteDialog.close();return}
    deleteSubmit.disabled=true;
    let kept=[];
    try{
      const renders=new Map(await Promise.all(targets.map(async item=>
        [item,item.sceneLoaded?item.renders:await FabricWorkspace.loadRenders(item.sceneId)])));
      // A run may have started while the renders were read: that one is kept.
      kept=targets.filter(item=>item.busy||!chats.includes(item));
      const deleting=targets.filter(item=>!kept.includes(item));
      kept=kept.filter(item=>chats.includes(item));
      const active=chat();
      let next=active;
      if(deleting.includes(active)){
        next=FabricConversationSelection.nextAfterDelete(chats,active,deleting)??blankChat();
        if(!chats.includes(next))chats.push(next);
        openConversation(next);
        if(chat()===active)return;
      }
      if(window.__fabricEmbedded)await invoke('workspace_delete_conversations',{ids:deleting.map(item=>item.sceneId)});
      for(const target of deleting){
        for(const {video} of renders.get(target)?.values()??[])releaseVideo(video);
        invoke('delete_generated_parts',{conversationId:target.sceneId}).catch(error=>console.warn('Kept parts not deleted',error));
        if(collaboration?.target===target)collaboration.socket.close();
        // The user's delete: its scene moves to Fabric's trash on the next save.
        // A new conversation that was never saved has nothing on disk to move.
        if(!FabricStart.isUnsaved(target))FabricWorkspace.forget(target.sceneId);
        chats.splice(chats.indexOf(target),1);
        conversationSelection.ids.delete(target.sceneId);
      }
      selected=chats.indexOf(next);
      if(kept.length){
        // Said in the dialog, which stays open until the user closes it.
        deleteTarget=null;
        deleteHeading.textContent=deleting.length?'Deleted '+deleting.length+' '+(deleting.length===1?'conversation':'conversations'):'Nothing deleted';
        deleteDetail.textContent='';
        deleteNames.hidden=true;
        deleteKept.textContent=FabricConversationSelection.nameList(kept.map(item=>item.title))+(kept.length===1?' started running and was kept.':' started running and were kept.');
        deleteKept.hidden=false;
        deleteSubmit.hidden=true;
        deleteCancel.textContent='Close';
      }else deleteDialog.close();
      renderChat();
      paintConversationSelection();
    }catch(error){
      console.error('Could not delete conversation',error);
    }finally{
      deleteSubmit.disabled=false;
    }
    if(!deleteDialog.open)find('.conversation-list [aria-current=true]')?.focus();
  };
  deleteCancel.onclick=()=>deleteDialog.close();
  deleteDialog.addEventListener('close',()=>{if(!deleteDialog.open)deleteTarget=null});
  // Any press outside an open menu closes it. Listened for on the window in
  // the capture phase: the 3D canvas and the splitters keep their pointer
  // events to themselves, so a bubbling listener never heard them. A press
  // on the button a dropdown hangs from is left to that button (it toggles);
  // a context menu has no such button, so a press on the canvas closes it.
  let menuAnchored=false;
  const closeMenuOutside=event=>{
    if(menu.hidden||menu.contains(event.target))return;
    if(menuAnchored&&menuOrigin?.contains(event.target))return;
    closeMenu();
  };
  window.addEventListener('pointerdown',closeMenuOutside,true);
  window.addEventListener('contextmenu',closeMenuOutside,true);
  window.addEventListener('wheel',event=>{if(!menu.hidden&&!menu.contains(event.target))closeMenu()},{capture:true,passive:true});
  window.addEventListener('blur',()=>closeMenu());
  window.addEventListener('resize',()=>closeMenu());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)closeMenu()});
  window.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||menu.hidden||menu.contains(event.target))return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  },true);
  menu.addEventListener('keydown',event=>{
    if(event.key==='Escape'||event.key==='Tab'){
      closeMenu(true);
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();}
      return;
    }
    const items=[...menu.querySelectorAll('button:not(:disabled)')];
    const index=items.indexOf(document.activeElement);
    const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:items.length-1}[event.key];
    if(next!==undefined&&items.length){
      event.preventDefault();
      items[(next+items.length)%items.length].focus();
    }
  });

  // While an agent works, the shaded viewport keeps the newest scene that has a GLB: the scene the job
  // started from, then each stage result or checkpoint. Live drafts from running Blender scripts carry
  // decimated geometry only, so they show in the flat view on request or when nothing shaded exists yet.
  function shadedAsset(target){
    return target.job?.shaded!==undefined?target.job.shaded:target.asset;
  }
  // A live asset is the scene the job started from plus the incremental updates streamed since.
  function hasShadedScene(asset){
    return !!(asset?.glb||asset?.live);
  }
  function liveDraft(target){
    const preview=target.job?.preview;
    return preview!==undefined&&!preview?.glb;
  }
  function showingDraft(target){
    return liveDraft(target)&&(target.job.componentDraft||target.job.showDraft||!hasShadedScene(shadedAsset(target)));
  }
  function displayedAsset(target){
    return maskDeleted(target,showingDraft(target)?target.job.preview:shadedAsset(target));
  }

  const deletionViews=new WeakMap();
  const deletionWork=new WeakMap();
  function maskDeleted(target,asset){
    const names=target.deletedObjects??[];
    if(!asset||!names.length)return asset;
    const key=JSON.stringify(names),cached=deletionViews.get(asset);
    if(cached?.key===key)return cached.asset;
    const filtered=FabricSceneActions.withoutObjects(asset,names,FabricRigGLB.withoutObjects);
    deletionViews.set(asset,{key,asset:filtered});
    return filtered;
  }

  async function commitDeletions(asset,names,title,conversation=null,source=null){
    if(!asset||!names.length)return asset;
    // Versioned viewer edits, in the conversation's own Blender (user_ops.rs); `source` is logged.
    const result=await invoke('scene_user_ops',{data:asset.glb,native:asset.native??null,title,conversation,source,
      edits:names.map(name=>({name,action:'delete'})),ops:names.map(name=>({op:'remove',name}))});
    const next=centerAsset(result);
    if(next)Object.assign(next,{center:asset.center,extent:asset.extent});
    return next;
  }

  async function finishDeletions(target){
    // New deletions can arrive while a native copy is being updated.
    while(target.deletedObjects?.length){
      // One Blender change at a time: saved gizmo moves first, and no batch starts during the commit.
      await moveQueue.settle(target);
      const names=[...target.deletedObjects],asset=target.asset;
      committingDeletions.add(target);
      try{target.asset=await commitDeletions(asset,names,target.title,target.sceneId,target.deleteSource??null)}
      finally{committingDeletions.delete(target)}
      target.deletedObjects=target.deletedObjects.filter(name=>!names.includes(name));
      window.FabricAccount?.event(target.sceneId,'deleted');
    }
  }

  let silhouettePointerAnimation=null,silhouettePointerPath='';
  const pointerReducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
  function stopSilhouettePointer(){
    silhouettePointerAnimation?.cancel();
    silhouettePointerAnimation=null;silhouettePointerPath='';
    pointer.removeAttribute('data-surveying');
  }
  function followSilhouette(placeholder){
    if(!placeholder?.contour?.length||generationSilhouette.hidden){stopSilhouettePointer();return false}
    const box={left:generationSilhouette.offsetLeft-generationSilhouette.clientWidth/2,
      top:generationSilhouette.offsetTop-generationSilhouette.clientHeight/2,
      width:generationSilhouette.clientWidth,height:generationSilhouette.clientHeight};
    const key=[placeholder.url,box.left,box.top,box.width,box.height,pointerReducedMotion.matches].join(':');
    if(key===silhouettePointerPath)return true;
    const progress=silhouettePointerAnimation
      ?(silhouettePointerAnimation.currentTime/silhouettePointerAnimation.effect.getTiming().duration)%1:0;
    stopSilhouettePointer();
    const tipWidth=parseFloat(getComputedStyle(pointer).getPropertyValue('--pointer-width'))||12;
    // Anchor the triangle's point, rather than the button's top-left corner.
    const points=FabricGenerationSilhouette.fittedContour(placeholder,box)
      .map(([x,y])=>[x-tipWidth,y-tipWidth/Math.sqrt(3)]);
    if(!box.width||!box.height)return false;
    pointer.setAttribute('data-surveying','');
    silhouettePointerPath=key;
    pointer.style.left=points[0][0]+'px';pointer.style.top=points[0][1]+'px';
    if(!pointerReducedMotion.matches){
      const closed=[...points,points[0]];
      const perimeter=points.reduce((sum,[x,y],i)=>sum+Math.hypot(closed[i+1][0]-x,closed[i+1][1]-y),0);
      const duration=Math.max(9000,perimeter/85*1000);
      silhouettePointerAnimation=pointer.animate(closed.map(([x,y])=>({left:x+'px',top:y+'px'})),
        {duration,iterations:Infinity,easing:'linear'});
      silhouettePointerAnimation.currentTime=progress*duration;
    }
    return true;
  }
  pointerReducedMotion.addEventListener('change',()=>draw());

  function drawPointer(width,height,projected=[],meshes=[],project){
    const {job,selection}=chat();
    pointer.hidden=!job?.agent||job.stopping||chat().view!=='main';
    if(pointer.hidden){stopSilhouettePointer();return}
    const placeholder=job.generationSilhouette;
    const surveying=!placeholder?.ready&&followSilhouette(placeholder);
    if(!surveying)stopSilhouettePointer();
    const index=meshes.findIndex(mesh=>mesh.name===(job.focus||selection.at(-1)));
    const points=projected[index];
    let x=width/2,y=height/2;
    if(!surveying&&project&&job.focusPoint){
      [x,y]=project(job.focusPoint);
    }else if(!surveying&&points?.length){
      let left=width,right=0,top=height,bottom=0;
      for(const [px,py] of points){
        left=Math.min(left,px);right=Math.max(right,px);
        top=Math.min(top,py);bottom=Math.max(bottom,py);
      }
      x=(left+right)/2;
      y=(top+bottom)/2;
    }
    if(!surveying){
      pointer.style.left=Math.max(8,Math.min(width-155,x))+'px';
      pointer.style.top=Math.max(34,Math.min(height-34,y))+'px';
    }
    pointer.dataset.agentColor=agents.known(job.agent)?job.agent:agents.fallback();
    // One voice: the pointer is Fabric's, whichever agent moves it.
    pointer.firstElementChild.textContent='Fabric';
    pointer.title=job.focus?FabricProgressCards.chatText((job.action??'Editing')+' · '+job.focus):'Jump to the latest message in chat';
  }

  const reviewStack=find('[data-review-stack]');
  const reviewPhotos=find('[data-review-photos]');
  const reviewComponents=find('[data-review-components]');
  const componentProgress=find('[data-component-progress]');
  const generationSilhouette=find('[data-generation-silhouette]');
  generationSilhouette.addEventListener('animationend',event=>{
    if(event.animationName==='generation-reveal'){
      generationSilhouette.hidden=true;
      generationSilhouette.removeAttribute('src');
    }
  });

  function syncGenerationSilhouette(target){
    const {job}=target;
    const placeholder=job?.generationSilhouette;
    const visible=page==='scene'&&target.view==='main'&&!job?.stopping&&placeholder?.url;
    if(!visible||placeholder.ready)stopSilhouettePointer();
    if(!visible||placeholder.ready&&generationSilhouette.getAttribute('src')!==placeholder.url){
      generationSilhouette.hidden=true;
      generationSilhouette.removeAttribute('src');
      return;
    }
    if(!placeholder.ready&&generationSilhouette.getAttribute('src')!==placeholder.url){
      generationSilhouette.src=placeholder.url;
    }
    generationSilhouette.hidden=false;
    generationSilhouette.dataset.phase=placeholder.ready?'reveal':'loading';
    if(!placeholder.ready&&!pointer.hidden)followSilhouette(placeholder);
  }

  function revealGeneratedMesh(job){
    if(job.generationSilhouette)job.generationSilhouette.ready=true;
  }

  async function showGenerationSilhouette(target,job,event){
    if(target.asset?.meshes?.length||job.preview?.meshes?.length||job.checkpoint?.meshes?.length)return;
    const placeholder=job.generationSilhouette={};
    try{Object.assign(placeholder,await FabricGenerationSilhouette.prepare(event.image))}
    catch{return}
    if(target.job===job&&chat()===target){syncActivity(target);draw()}
  }
  const reviewDialog=find('[data-review-dialog]');
  const reviewFull=find('[data-review-full]');
  const reviewPrev=find('[data-review-prev]');
  const reviewNext=find('[data-review-next]');
  const reviewGallery=FabricReviewGallery.attach(reviewPhotos,reviewDialog,document);
  window.__fabricNativeInteraction=()=>reviewGallery.collapse();
  let displayedViews, reviewPanelJob;
  let openImages=[], openImageIndex=0;

  function showReviewImage(index){
    openImageIndex=(index+openImages.length)%openImages.length;
    const view=openImages[openImageIndex];
    const label=view.name||'Reference image';
    find('[data-review-label]').textContent=label;
    find('[data-review-position]').textContent=(openImageIndex+1)+' / '+openImages.length;
    reviewFull.src=view.url||('data:'+view.mime+';base64,'+view.base64);
    reviewFull.alt=label;
    reviewPrev.hidden=reviewNext.hidden=openImages.length<2;
  }

  let cornerTarget=null,cornerFiles=[],cornerViews=[];
  function retainedCornerViews(target){
    const entries=[...(target.references??[]).map(item=>({file:item.file,title:'Reference'})),
      ...(target.library??[]).filter(item=>!item.rejected).slice(-8)];
    const unique=[];
    for(const entry of entries){
      if(!(entry.file instanceof Blob)||!entry.file.type.startsWith('image/')||unique.some(item=>item.file===entry.file))continue;
      unique.push(entry);
    }
    const shown=unique.slice(0,8);
    if(cornerTarget===target&&shown.length===cornerFiles.length&&shown.every((entry,i)=>entry.file===cornerFiles[i]))return cornerViews;
    for(const view of cornerViews)URL.revokeObjectURL(view.url);
    cornerTarget=target;cornerFiles=shown.map(entry=>entry.file);
    cornerViews=shown.map(entry=>({url:URL.createObjectURL(entry.file),mime:entry.file.type,name:entry.title||entry.file.name||'Reference image'}));
    return cornerViews;
  }

  function syncImageViews(target){
    const job=target.job;
    const active=page==='scene'&&target.view==='main'&&!job?.stopping;
    const views=active?(job?.imageViews?.length?job.imageViews:job?.componentViews?.length?job.componentViews:retainedCornerViews(target)):null;
    if(displayedViews!==views){
      displayedViews=views;
      const entries=views??[];
      for(const [index,view] of entries.entries()){
        let button=reviewPhotos.children[index];
        if(!button){
          button=document.createElement('button');
          button.type='button';
          const image=document.createElement('img');
          image.alt='';
          button.append(image);
          reviewPhotos.append(button);
        }
        const label=view.name||'Agent image';
        const src=view.url||('data:'+view.mime+';base64,'+view.base64);
        button.setAttribute('aria-label','Enlarge '+label);
        button.title=label;
        if(button.firstElementChild.getAttribute('src')!==src)button.firstElementChild.src=src;
        button.onclick=event=>{
          if(event.pointerType==='touch'&&entries.length>1&&!reviewPhotos.dataset.spread){
            reviewPhotos.dataset.spread='true';
            return;
          }
          openImages=entries;
          showReviewImage(index);
          reviewDialog.showModal();
        };
      }
      while(reviewPhotos.children.length>entries.length)reviewPhotos.lastElementChild.remove();
    }
    const partCount=active?(job?.components?.size??0):0;
    reviewStack.hidden=!views?.length&&!partCount;
    if(!reviewStack.hidden&&reviewPanelJob!==job){
      reviewPanelJob=job;
      delete reviewPhotos.dataset.spread;
      reviewComponents.open=false;
    }
    reviewPhotos.hidden=!views?.length;
    reviewComponents.hidden=!partCount;
  }
  find('[data-review-close]').onclick=()=>reviewDialog.close();
  reviewPrev.onclick=()=>showReviewImage(openImageIndex-1);
  reviewNext.onclick=()=>showReviewImage(openImageIndex+1);
  reviewDialog.addEventListener('keydown',event=>{
    if(openImages.length<2)return;
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
      event.preventDefault();
      showReviewImage(openImageIndex+(event.key==='ArrowLeft'?-1:1));
    }
  });
  reviewDialog.addEventListener('close',()=>{
    reviewFull.removeAttribute('src');
    openImages=[];
  });

  function componentStatus(state){
    if(/^Mesh preview ready/.test(state))return 'Ready';
    if(/^Skipped/.test(state))return 'Skipped';
    if(/^Component failed/.test(state))return 'Needs review';
    if(/^(Mesh received|Fitting)/.test(state))return 'Fitting';
    if(/^(Waiting|TRELLIS busy)/.test(state))return 'Queued';
    if(/^(Segment|Mask|Reconstruct)/.test(state))return 'Preparing';
    if(/^(Generating|Retrying)/.test(state))return 'Generating';
    return state;
  }

  function syncComponentProgress(target){
    const job=target.job,parts=job?.components;
    componentProgress.hidden=page!=='scene'||target.view!=='main'||!parts?.size||job.stopping;
    if(componentProgress.hidden)return;
    const project=Array.from(parts.values());
    find('[data-review-count]').textContent=project.filter(part=>componentStatus(part.state)==='Ready').length+' of '+project.length+' ready';
    const prefix=project.length>1?Array.from(parts.keys())[0].match(/^([^_]+)_/)?.[1]:null;
    const common=prefix&&Array.from(parts.keys()).every(name=>name.startsWith(prefix+'_'));
    // Provider updates are frequent. Retain existing rows so links and buttons keep focus.
    const existing=new Map(Array.from(componentProgress.children,row=>[row.dataset.part,row]));
    for(const [name,part] of parts){
      const old=existing.get(name);
      existing.delete(name);
      if(old?.part===part)continue;
      const row=document.createElement('section');
      row.dataset.part=name;
      row.part=part;
      const thumbnail=document.createElement('span');
      thumbnail.className='part-thumbnail';
      if(part.mask){
        const image=document.createElement('img');
        image.src=part.mask;
        image.alt='';
        thumbnail.append(image);
      }
      const title=document.createElement('strong');
      const label=(common?name.slice(prefix.length+1):name).replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2');
      title.textContent=label;
      title.title=name;
      const status=document.createElement('span');
      status.textContent=componentStatus(part.state);
      status.title=part.state;
      row.append(thumbnail,title,status);
      if(part.error){
        const error=document.createElement('span');
        error.textContent=part.error;
        row.append(error);
        const actions=document.createElement('div');
        for(const [label,retry] of [['Retry',true],['Skip part',false]]){
          const button=document.createElement('button');
          button.type='button';
          button.textContent=label;
          button.onclick=async()=>{
            for(const choice of actions.children)choice.disabled=true;
            try{await invoke('decide_scene_component',{jobId:job.id,name,retry})}
            catch(reason){
              error.textContent=String(reason);
              for(const choice of actions.children)choice.disabled=false;
            }
          };
          actions.append(button);
        }
        row.append(actions);
      }
      if(old)old.replaceWith(row);
      else componentProgress.append(row);
    }
    for(const row of existing.values())row.remove();
  }

  function previewComponent(target,job,event){
    const meshes=Array.isArray(event.meshes)?event.meshes:[];
    const part=centerAsset({meshes},true);
    if(!part)return;
    revealGeneratedMesh(job);
    const [left,top,right,bottom]=event.box??[0,0,1,1];
    const scale=Math.max(right-left,bottom-top)/part.extent;
    const position=[(left+right)/2-.5,0,.5-(top+bottom)/2];
    const fitted=meshes.map(mesh=>({...mesh,name:event.name+' · '+mesh.name,
      vertices:mesh.vertices.map(vertex=>vertex.map((value,axis)=>(value-part.center[axis])*scale+position[axis]))}));
    job.componentMeshes??=new Map();
    job.componentMeshes.set(event.name,fitted);
    job.preview={meshes:Array.from(job.componentMeshes.values()).flat(),bones:[],center:[0,0,0],extent:1.15};
    job.componentDraft=!!job.preview;
    if(chat()===target&&target.view==='main')syncViewport();
  }

  function syncActivity(target){
    if(target===chat())syncPendingRow();
    syncImageViews(target);
    syncComponentProgress(target);
    syncGenerationSilhouette(target);
    const job=target.job;
    const editing=page==='scene'&&target.view==='main';
    viewportTriangles.hidden=!editing;
    if(editing){
      // The Three.js view draws the GLB at full resolution; the flat view draws the worker's preview,
      // which decimates dense triangle meshes, so it says how much of the mesh it shows.
      const counts=FabricTopology.counterText(FabricTopology.meshCounts(displayedAsset(target)?.meshes,target.selection),
        {simplified:rigLayer.hidden,unknown:rigLayer.hidden?0:unknownTopology.length});
      viewportTriangles.textContent=counts.text;
      viewportTriangles.setAttribute('aria-label',counts.label);
      viewportTriangles.title=counts.title;
      viewportTriangles.toggleAttribute('data-simplified',counts.reduced);
    }
    const active=editing&&job?.agent&&!job.stopping;
    const steps=job?.steps??target.lastActivity??[];
    const visible=!!target;
    root.dataset.activityOpen=String(!!target.activityOpen);
    find('[data-activity-toggle]').setAttribute('aria-expanded',String(!!target.activityOpen));
    viewportActivity.hidden=!visible;
    const expanded=visible&&!!target.activityOpen;
    viewportActivity.setAttribute('aria-expanded',String(expanded));
    stepHistory.hidden=!expanded;
    // Follow agent belongs to a running job.
    followToggle.hidden=!active;
    if(!visible)return;
    const latest=steps.at(-1);
    const agent=latest?.agent??job?.agent;
    viewportActivity.dataset.agentColor=agent??agents.fallback();
    const spinner=viewportActivity.querySelector('.running-spinner');
    spinner.hidden=!active;
    spinner.classList.toggle('paused',!!job?.providerPaused);
    // The closed bar is for the user: Fabric, and the latest step in plain
    // words. Agent handles and internals stay in the opened log.
    const plainStep=FabricChatTimeline.activityLine(steps,job?.action);
    find('[data-active-agent]').textContent='Fabric';
    find('[data-active-action]').textContent=plainStep||'No activity yet';
    viewportActivity.title=plainStep;
    const draft=active&&showingDraft(target);
    find('[data-live-draft]').hidden=!draft;
    // Offer the untextured live draft only when a shaded model is there to switch back to.
    draftToggle.hidden=!active||!liveDraft(target)||!hasShadedScene(shadedAsset(target));
    draftToggle.setAttribute('aria-pressed',String(draft));
    followToggle.setAttribute('aria-pressed',String(followAgent));
    if(expanded){
      if(stepHistory.renderedSteps!==steps||stepHistory.renderedLast!==latest){
        stepHistory.renderedSteps=steps;
        stepHistory.renderedLast=latest;
        stepHistory.replaceChildren(...steps.slice().reverse().map(step=>{
          const row=document.createElement('li');
          const time=document.createElement('time');
          time.textContent=formatRuntime(step.elapsed);
          const content=document.createElement('div');
          if(step.agent){
            const name=document.createElement('strong');
            name.dataset.agentColor=step.agent;
            name.textContent='@'+step.agent+' ';
            content.append(name);
          }
          // The detailed log, readable: Markdown drawn, not shown as marks.
          const words=document.createElement('div');
          words.className='activity-words';
          words.append(FabricMarkdown.render(String(step.message??''),document,{breaks:true}));
          content.append(words);
          // A long report shows its first lines; "Show more" opens the rest.
          if(step.report&&String(step.message).length>600){
            words.dataset.clamped='';
            const more=document.createElement('button');
            more.type='button';
            more.className='activity-more';
            more.textContent='Show more';
            more.onclick=event=>{
              event.stopPropagation();
              const open='clamped' in words.dataset;
              if(open)delete words.dataset.clamped;else words.dataset.clamped='';
              more.textContent=open?'Show less':'Show more';
            };
            content.append(more);
          }
          row.append(time,content);
          return row;
        }));
      }
    }
  }

  viewportActivity.onclick=()=>{
    const target=chat();
    target.activityOpen=!target.activityOpen;
    syncActivity(target);
  };

  draftToggle.onclick=()=>{
    const job=chat().job;
    if(!job)return;
    job.showDraft=!job.showDraft;
    syncViewport();
  };

  followToggle.onclick=()=>{
    followAgent=!followAgent;
    try{localStorage.setItem('fabric-follow-agent',String(followAgent))}catch{}
    syncViewport();
    // Turning it on frames the newest change right away.
    if(followAgent)rigEditor.followLatest();
  };

  // A streamed change: the job's shaded scene becomes a live asset one update longer, the pointer
  // moves to the changed object and the activity chip says what changed.
  // A copy of a scene (with streamed operations on top) is the same scene to the viewer.
  function sameTag(copy,original){
    const tag=original&&rigEditor.tagOf(original);
    if(tag?.revision)rigEditor.tagAsset(copy,tag.revision,tag.images);
  }

  function receiveSceneUpdate(target,job,event){
    const current=shadedAsset(target);
    const next=FabricLive.applyUpdate(current,event,{baseRevision:job.baseRevision,baseImages:job.baseImages});
    if(!next){
      // Out of step (for example after a missed message): the checkpoint that follows resyncs.
      job.liveStale=true;
      console.warn('Live update',event.seq,'does not apply to the scene on screen; waiting for the checkpoint.');
      return false;
    }
    job.liveStale=false;
    job.shaded=next.live?liveCenter(next,current):centerAsset(next)??liveCenter(next,current);
    // Streamed operations newer than this commit stay on top of it (scene-ops.js).
    job.shaded=FabricSceneOps.carry(job.shaded,current,event.opVersion);
    // A committed change supersedes the running script's draft.
    job.preview=undefined;
    job.showDraft=false;
    const {agent,message}=FabricLive.changeLabel(event,job.agent);
    job.agent=agent;
    job.focus=typeof event.focus==='string'?event.focus:null;
    job.focusPoint=null;
    job.action=message;
    addActivityStep(job,agent,message);
    target.status='@'+agent+' '+message;
    return true;
  }

  // The status line and the activity bar follow the newest step, in
  // Fabric's own plain words (progress_lines.rs).
  function followStep(target,job,event){
    if((event.kind!=='step-start'&&event.kind!=='step-end')||event.card!=null||job.stopping)return;
    const latest=FabricStream.latestStep(job.stream);
    if(!latest)return;
    job.action=latest.label;
    target.status=latest.label;
    if(event.kind==='step-end')addActivityStep(job,event.agent,latest.label);
    if(chat()===target){markMentions(find('[data-work-status]'),target.status);syncActivity(target)}
  }

  // Each live update the viewer applied is one line in the run's diagnostics
  // (live_log.rs), timed at the next drawn frame.
  function reportApplied(job,report){
    if(!job?.id||!report)return;
    let sent=false;
    const send=()=>{
      if(sent)return;
      sent=true;
      invoke('live_sync_applied',{jobId:job.id,report:{...report,viewerAt:Date.now()}}).catch(()=>{});
    };
    // A hidden webview draws no frames: the timer reports it anyway.
    requestAnimationFrame(send);
    setTimeout(send,250);
  }

  function liveCenter(asset,previous){
    if(asset.meshes?.length&&centerAsset(asset,true))return asset;
    asset.center=previous?.center??[0,0,0];
    asset.extent=previous?.extent??1;
    return asset;
  }

  function addActivityStep(job,agent,message,whole=false){
    if(typeof message!=='string'||!message.trim())return;
    const steps=job.steps??=[];
    // A specialist's report is kept whole (the log shows its first lines and opens the rest).
    const next={agent:agent||job.agent,message:whole?message:message.slice(0,600),elapsed:performance.now()-job.started,...(whole?{report:true}:{})};
    const last=steps.at(-1);
    if(last?.agent===next.agent&&last.message===next.message)return;
    // "Planned: X" or "Measuring… (no changes): X" right after X is the same step, now labelled.
    if(last?.agent===next.agent&&/^(Planned|Measuring… \(no changes\)): /.test(next.message)&&next.message.endsWith(': '+last.message)){
      last.message=next.message;
      return;
    }
    // Read-only checks in a row are one step, so it is clear nothing changed yet.
    const measuring=/^Measuring… \(no changes\)(?: · (\d+) checks)?: /;
    if(last?.agent===next.agent&&measuring.test(last.message)&&measuring.test(next.message)){
      const count=Number(measuring.exec(last.message)[1]??1)+1;
      last.message=next.message.replace(measuring,'Measuring… (no changes) · '+count+' checks: ');
      return;
    }
    // A running status repeats with its elapsed time ("Generating face close-up… · 15 s"): update its step.
    const running=message=>message.replace(/ · \d+ s$/,'');
    if(last?.agent===next.agent&&/ · \d+ s$/.test(next.message)&&running(last.message)===running(next.message)){
      last.message=next.message;
      return;
    }
    steps.push(next);
    if(steps.length>180)steps.shift();
  }

  pointer.onclick=()=>{
    const target=chat();
    if(target.job?.focus&&displayedAsset(target)?.meshes.some(mesh=>mesh.name===target.job.focus)){
      target.selection=[target.job.focus];
      renderChat();
    }
    const log=find('.transcript');
    log.scrollTop=log.scrollHeight;
    log.focus();
  };

  // The agent pointer over the shaded viewport, placed from the Three.js camera.
  function drawRigPointer(){
    const {job,selection}=chat();
    const name=job?.focus||selection.at(-1);
    const corners=name?rigEditor.screenCorners(name):null;
    drawPointer(rigEditor.canvas.clientWidth,rigEditor.canvas.clientHeight,corners?[corners]:[],corners?[{name}]:[],
      job?.focusPoint?point=>rigEditor.projectScenePoint(point):undefined);
  }

  function draw(){
    if(nativeOnly)return;
    if(!rigLayer.hidden){drawRigPointer();return}
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(canvas.hidden||!width||!height)return;
    const ratio=Math.min(2,window.devicePixelRatio||1);
    canvas.width=width*ratio;
    canvas.height=height*ratio;
    ctx.setTransform(ratio,0,0,ratio,0,0);
    drawMeshes(width,height);
    scheduleLiveCamera();
  }

  let layerPlacement=null;
  function activePlacement(target){
    return layerPlacement?.target===target&&layerPlacement.asset===target.asset&&!target.busy
      ?layerPlacement:null;
  }

  function layerTransform({rotation,pivot,scale,delta}){
    const [ax,ay,az]=rotation;
    const [cx,cy,cz]=[Math.cos(ax),Math.cos(ay),Math.cos(az)];
    const [sx,sy,sz]=[Math.sin(ax),Math.sin(ay),Math.sin(az)];
    const [px,py,pz]=pivot;
    const [dx,dy,dz]=delta;
    return ([x,y,z])=>{
      x=(x-px)*scale;
      y=(y-py)*scale;
      z=(z-pz)*scale;
      const pitchY=y*cx-z*sx,pitchZ=y*sx+z*cx;
      const rollX=x*cy+pitchZ*sy,rollZ=-x*sy+pitchZ*cy;
      return [rollX*cz-pitchY*sz+px+dx,rollX*sz+pitchY*cz+py+dy,rollZ+pz+dz];
    };
  }

  function drawMeshes(width,height){
    const {axis,angle,tilt,zoom,panX,panY,selection,display,textures}=chat();
    const look=viewportLook(chat());
    const selectedNames=new Set(selection);
    const asset=displayedAsset(chat());
    hitFaces=[];
    if(!asset){surface?.draw([],canvas.width,canvas.height);drawPointer(width,height);return;}
    const cos=Math.cos(angle),sin=Math.sin(angle);
    const scale=Math.min(width,height)*.66*zoom/asset.extent;
    const viewVector=([x,y,z])=>{
      let u,v,d;
      if(axis==='x'){[u,v,d]=[y,z,x]}
      else if(axis==='y'){[u,v,d]=[x,z,-y]}
      else if(axis==='z'){[u,v,d]=[x,y,z]}
      else {
        const depth=x*sin+y*cos;
        u=x*cos-y*sin;v=z*Math.sqrt(1-tilt*tilt)-depth*tilt;d=depth*Math.sqrt(1-tilt*tilt)+z*tilt;
      }
      return [u,v,d];
    };
    const project=point=>{
      const [u,v,d]=viewVector(point.map((value,index)=>value-asset.center[index]));
      return [width/2+u*scale-panX,height/2-v*scale-panY,d];
    };
    const gpuVertices=[];
    let maximumDepth=asset.extent;
    const placement=activePlacement(chat());
    const transform=placement&&layerTransform(placement);
    const hiddenNames=FabricVisibility.hiddenSet(chat());
    const showing=hiddenNames.size?asset.meshes.filter(mesh=>!hiddenNames.has(mesh.name)):asset.meshes;
    const meshes=transform?showing.map(mesh=>placement.names.has(mesh.name)
      ?{...mesh,normals:null,vertices:mesh.vertices.map(transform)}:mesh):showing;
    const projected=meshes.map(mesh=>mesh.vertices.map(project));
    drawPointer(width,height,projected,meshes,project);
    for(const points of projected)for(const point of points)maximumDepth=Math.max(maximumDepth,Math.abs(point[2]));
    const depthScale=maximumDepth*1.05;
    for(const [meshIndex,mesh] of meshes.entries()){
      const points=projected[meshIndex];
      for(const [faceIndex,[i,j,k,m]] of mesh.faces.entries()){
        const a=points[i], b=points[j], c=points[k];
        const area=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
        if(Math.abs(area)<.01)continue;
        const materialColor=textures?mesh.colors[m]:null;
        const tint=selectedNames.has(mesh.name)?[.94,.67,.25]:(materialColor??[.62,.65,.65]);
        const light=look.style==='unlit'?1:Math.min(1,(area>0?.86:.68)*look.intensity);
        if(surface&&display!=='Mesh'){
          const fallback=()=>{
            const p=mesh.vertices[i],u=mesh.vertices[j].map((value,n)=>value-p[n]),v=mesh.vertices[k].map((value,n)=>value-p[n]);
            return [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
          };
          const normals=(look.style!=='flat'&&mesh.normals?.[faceIndex])||[fallback(),fallback(),fallback()];
          [a,b,c].forEach(([x,y,z],n)=>{
            const normal=viewVector(normals[n]);
            const length=Math.hypot(...normal)||1;
            const color=display==='Skeleton'?tint.map(value=>value*.56):tint;
            gpuVertices.push(x/width*2-1,1-y/height*2,-z/depthScale,
              ...normal.map(value=>value/length),...color);
          });
        }
        hitFaces.push({a,b,c,edgeMask:mesh.edge_masks?.[faceIndex]??7,name:mesh.name,world:[mesh.vertices[i],mesh.vertices[j],mesh.vertices[k]],depth:(a[2]+b[2]+c[2])/3,
          color:'rgb('+tint.map(channel=>Math.round(255*channel*(display==='Mesh'?1:light))).join(',')+')'});
      }
    }
    hitFaces.sort((a,b)=>a.depth-b.depth);
    surface?.draw(gpuVertices,canvas.width,canvas.height,look);
    if(!surface||display==='Mesh')for(const {a,b,c,color,edgeMask} of hitFaces){
      ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.lineTo(c[0],c[1]);ctx.closePath();
      ctx.fillStyle=color;ctx.fill();
      ctx.lineWidth=.75;
      // Seal raster seams with the face color before marking its topology.
      ctx.strokeStyle=color;ctx.stroke();
      if(display==='Mesh'&&edgeMask){
        ctx.beginPath();
        for(const [index,[from,to]] of [[a,b],[b,c],[c,a]].entries()){
          if(edgeMask&(1<<index)){ctx.moveTo(from[0],from[1]);ctx.lineTo(to[0],to[1])}
        }
        ctx.strokeStyle='#313531';ctx.stroke();
      }
    }
    if(display==='Skeleton'){
      for(const bone of asset.bones??[]){
        const [x,y]=project(bone.head),[endX,endY]=project(bone.tail);
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(endX,endY);
        ctx.lineWidth=5;ctx.strokeStyle='#15222c';ctx.stroke();
        ctx.lineWidth=2;ctx.strokeStyle='#81ebdb';ctx.stroke();
        for(const [cx,cy] of [[x,y],[endX,endY]]){
          ctx.beginPath();ctx.arc(cx,cy,3,0,Math.PI*2);ctx.fillStyle='#c3fff0';ctx.fill();
        }
      }
    }
  }

  function centerAsset(asset,preview=false){
    if((!preview&&!asset.glb&&!(window.__fabricEmbedded&&asset.deferredDisplay&&asset.native))||!asset.meshes?.length)return null;
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(const mesh of asset.meshes)for(const point of mesh.vertices)point.forEach((value,axis)=>{
      min[axis]=Math.min(min[axis],value);max[axis]=Math.max(max[axis],value);
    });
    asset.center=min.map((value,axis)=>(value+max[axis])/2);
    asset.extent=Math.max(.001,...max.map((value,axis)=>value-min[axis]));
    return asset;
  }

  function showPage(next){
    if(next==='config'&&window.__fabricEmbedded){invoke('open_preferences').catch(console.error);return;}
    page=next;
    all('[data-page]').forEach(button=>{
      if(button.dataset.page===page)button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    });
    all('[data-panel]').forEach(panel=>{panel.hidden=panel.dataset.panel!==page});
    find('[data-title]').textContent={scene:FabricChatTimeline.shownTitle(chat(),FabricWorkspace.titleFromPrompt),agents:'Agents',config:'Configuration',diagnostics:'Diagnostics'}[page];
    find('[data-file-actions]').hidden=page!=='scene';
    find('[data-scene-tabs]').hidden=true;
    syncExportButton(chat());
    if(page==='config'){renderUsageTable();loadConfig();void refreshFeedbackConfig();void hardware.load()}
    if(page==='agents')renderTools();
    if(page==='diagnostics')refreshLog();
    if(page==='scene')syncViewport();
    else {cancelBox();timeline.clear('');rigEditor.hide();loadVideo(null);stopLive()}
  }
  function renderTools(){
    const list=find('[data-tool-list]');
    list.replaceChildren();
    find('[data-scene-tools]').hidden=!chat().tools.length;
    for(const tool of chat().tools){
      const row=document.createElement('p');
      row.textContent=tool.name+'('+tool.parameters.join(', ')+')';
      list.append(row);
    }
  }
  const logOutput=find('[data-log-output]');
  const logStatus=find('[data-log-status]');
  let readingLog=false,logRevision=0;
  async function refreshLog(){
    if(readingLog||clearingLog)return;
    readingLog=true;
    const revision=logRevision;
    try{
      const {path,entries}=await invoke('diagnostics_read');
      if(revision!==logRevision)return;
      find('[data-log-path]').textContent=path;
      const nearBottom=logOutput.scrollHeight-logOutput.scrollTop-logOutput.clientHeight<24;
      const output=entries.map(entry=>{
        const time=new Date(entry.time).toLocaleTimeString();
        return time+'  ['+entry.id+']  '+entry.operation+' · '+entry.elapsed+' ms · '+entry.level.toUpperCase()+'\n'+entry.message;
      }).join('\n\n');
      if(logOutput.value!==output){
        const previousTop=logOutput.scrollTop;
        const start=logOutput.selectionStart,end=logOutput.selectionEnd;
        logOutput.value=output;
        if(start!==end)logOutput.setSelectionRange(start,end);
        logOutput.scrollTop=nearBottom?logOutput.scrollHeight:previousTop;
      }
    }catch(error){logStatus.textContent=String(error)}
    finally{readingLog=false}
  }
  let clearingLog=false;
  const clearLog=find('[data-clear-log]');
  clearLog.onclick=async()=>{
    clearingLog=true;
    logRevision++;
    clearLog.disabled=true;
    try{
      await invoke('diagnostics_clear');
      logOutput.value='';
      logStatus.textContent='Log cleared.';
    }catch(error){logStatus.textContent=String(error)}
    finally{clearingLog=false;clearLog.disabled=false}
  };
  find('[data-refresh-log]').onclick=refreshLog;
  find('[data-copy-log]').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(logOutput.value);
      logStatus.textContent='Copied log.';
    }catch{
      logOutput.focus();
      logOutput.select();
      logStatus.textContent=`Press ${macHost?'⌘C':'Ctrl+C'} to copy the selected log.`;
    }
  };
  find('[data-open-activity-log]').onclick=()=>{
    chat().activityOpen=true;syncActivity(chat());
    for(const words of stepHistory.querySelectorAll('[data-clamped]'))delete words.dataset.clamped;
    stepHistory.scrollIntoView({block:'nearest'});
  };
  find('[data-activity-toggle]').onclick=()=>{
    chat().activityOpen=!chat().activityOpen;
    if(window.__fabricEmbedded&&root.dataset.nativeChat==='hidden')invoke('fabric_properties_chat').catch(console.error);
    syncActivity(chat());
  };
  find('[data-properties-chat]').onclick=()=>find('.composer textarea')?.focus();
  find('[data-properties-menu]').onclick=()=>invoke('fabric_properties_menu').catch(console.error);
  find('[data-title]').ondblclick=()=>{if(page==='scene')renameConversation(chat())};
  setInterval(()=>{if(page==='diagnostics')refreshLog()},900);
  const service=invoke('service_status');
  const blenderNotice=find('[data-blender-status]');
  // Scene work needs Blender 5.2. Check again when the window regains focus,
  // so installing or upgrading Blender clears the alert without a restart.
  async function checkBlender(){
    try{
      const status=await invoke('blender_status');
      blenderNotice.textContent=status.ready?'':status.message;
      blenderNotice.hidden=!!status.ready;
    }catch(error){
      blenderNotice.textContent=String(error);
      blenderNotice.hidden=false;
    }
  }
  afterStartup(checkBlender);
  window.addEventListener('focus',()=>{if(startup.interactive)checkBlender()});
  // The storage banner and the alert before jobs (disk-status.js): free space
  // on the projects and temp disks, checked at startup, every minute and
  // before each job. Below 5 GB a job asks first; below 1 GB none starts.
  const diskNotice=find('[data-disk-status]');
  const diskDialog=find('#disk-low');
  let diskStatus=null, diskAnswer=null;
  function showDisk(){
    const shown=FabricDisk.banner(diskStatus,saveError);
    diskNotice.querySelector('[data-disk-text]').textContent=shown?.text??'';
    diskNotice.dataset.kind=shown?.kind??'';
    diskNotice.querySelector('[data-disk-banner-cleanup]').hidden=!shown?.cleanup;
    diskNotice.hidden=!shown;
  }
  async function checkDisk(){
    try{diskStatus=await invoke('disk_status')}
    catch(error){console.warn('Could not check free disk space',error)}
    showDisk();
    return diskStatus;
  }
  function showDiskPrompt(status){
    const shown=FabricDisk.prompt(status);
    diskDialog.querySelector('h2').textContent=shown.heading;
    diskDialog.querySelector('[data-disk-free]').textContent=shown.available;
    find('#disk-low-detail').textContent=shown.detail;
    diskDialog.querySelector('[data-disk-usage]').textContent=shown.usage;
    diskDialog.querySelector('[data-disk-continue]').hidden=!shown.canContinue;
    const cleanup=diskDialog.querySelector('[data-disk-cleanup]');
    cleanup.textContent=shown.cleanupLabel;
    cleanup.disabled=false;
  }
  async function cleanTempFiles(){
    const result=await invoke('clean_temp_files');
    diskStatus=result.status??diskStatus;
    showDisk();
    // Space may be back: retry a failed save now.
    if(saveError)writeWorkspace().catch(()=>{});
    return result;
  }
  // Whether a job may start now. Low space asks (Clean up, Continue anyway,
  // Cancel); critical space waits until a cleanup frees enough.
  async function diskAllows(){
    const status=await checkDisk();
    if(FabricDisk.gate(status)==='run')return true;
    if(diskAnswer)return diskAnswer;
    diskAnswer=new Promise(resolve=>{
      diskDialog.querySelector('[data-disk-result]').textContent='';
      showDiskPrompt(status);
      let finished=false;
      const finish=answer=>{
        if(finished)return;
        finished=true;
        diskDialog.onclose=null;
        if(diskDialog.open)diskDialog.close();
        diskAnswer=null;
        resolve(answer);
      };
      diskDialog.onclose=()=>{if(!diskDialog.open)finish(false)};
      diskDialog.querySelector('form').onsubmit=event=>{
        event.preventDefault();
        if(FabricDisk.gate(diskStatus)!=='block')finish(true);
      };
      diskDialog.querySelector('[data-disk-cancel]').onclick=()=>finish(false);
      diskDialog.querySelector('[data-disk-cleanup]').onclick=async()=>{
        const button=diskDialog.querySelector('[data-disk-cleanup]');
        const cleanup=FabricDisk.prompt(diskStatus).canCleanup;
        button.disabled=true;
        button.textContent=cleanup?'Cleaning…':'Checking…';
        try{
          const result=cleanup?await cleanTempFiles():await checkDisk();
          if(finished)return;
          diskDialog.querySelector('[data-disk-result]').textContent=cleanup
            ?FabricDisk.cleanupText(result):'Storage checked. '+FabricDisk.prompt(diskStatus).available+' available.';
          if(FabricDisk.gate(diskStatus)==='run')return finish(true);
          showDiskPrompt(diskStatus);
        }catch(error){
          if(finished)return;
          diskDialog.querySelector('[data-disk-result]').textContent=(cleanup?'Clean up':'Storage check')+' failed: '+String(error?.message??error);
          showDiskPrompt(diskStatus);
        }
      };
      diskDialog.showModal();
    });
    return diskAnswer;
  }
  diskNotice.querySelector('[data-disk-banner-cleanup]').onclick=async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    try{
      const result=await cleanTempFiles();
      if(!saveError&&chat()&&!chat().busy){chat().status=FabricDisk.cleanupText(result);renderChat()}
    }catch(error){console.warn('Clean up failed',error)}
    finally{button.disabled=false}
  };
  afterStartup(()=>void checkDisk());
  setInterval(()=>{if(document.visibilityState!=='hidden')void checkDisk()},FabricDisk.CHECK_MS);

  // The connection banner: the machine's online state, the Fabric server's
  // health check (every minute, every 15 s while something is down, paused
  // while the window is hidden) and provider connection failures from jobs.
  const networkNotice=find('[data-network-status]');
  const network={online:navigator.onLine!==false,server:null,provider:null};
  let networkTimer=0,networkClear=0;
  function showNetwork(before){
    const shown=FabricNetwork.transition(before,network);
    clearTimeout(networkClear);
    networkNotice.textContent=shown?.text??'';
    networkNotice.dataset.kind=shown?.kind??'';
    networkNotice.hidden=!shown;
    if(shown?.clearAfter)networkClear=setTimeout(()=>{networkNotice.hidden=true},shown.clearAfter);
  }
  // `quiet` drops a cleared problem without the "restored" note (a job that
  // hit an unreachable provider ended, which proves nothing came back).
  function setNetwork(change,quiet=false){
    const before={...network};
    Object.assign(network,change);
    if(FabricNetwork.banner(before)?.text!==FabricNetwork.banner(network)?.text)showNetwork(quiet?network:before);
    // A run that waited for the network continues by itself once it is back.
    for(const target of chats){
      const job=target.job;
      if(job&&FabricNetwork.resumesOnline(before,network,job))invoke('retry_scene_provider',{jobId:job.id}).catch(error=>console.warn('Could not resume the run',error));
    }
  }
  // `change` is applied with the result, so coming back online shows
  // "restored" only once the server has answered.
  async function checkServer(recheck=false,change={}){
    const online=change.online??network.online;
    if(!online){const indicator=find('[data-cloud-connection]');if(indicator){indicator.textContent='Cloud disconnected';indicator.dataset.state='offline';}}
    if(online&&document.visibilityState!=='hidden'){
      try{
        const status=await invoke('connection_status',{recheck});
        if(serviceStatus){serviceStatus.cloud=status;renderAgentChoice();}
        change={...change,server:{reachable:status.reachable!==false,error:status.error??null}};
        const indicator=find('[data-cloud-connection]');
        if(indicator){indicator.textContent=status.label||'Cloud disconnected';indicator.dataset.state=status.state||'offline';indicator.title=(status.detail||'')+' Click to check again.';}
        if(window.__fabricEmbedded)void refreshCloudAgents();
      }catch(error){
        const indicator=find('[data-cloud-connection]');
        if(indicator){indicator.textContent='Cloud disconnected';indicator.dataset.state='offline';}
        change={...change,server:{reachable:false,error:String(error)}};
      }
    }
    setNetwork(change);
    clearTimeout(networkTimer);
    networkTimer=setTimeout(()=>checkServer(FabricNetwork.problem(network)!==null),find('[data-cloud-connection]')?.dataset.state==='checking'?1000:FabricNetwork.nextCheckMs(network));
  }
  window.addEventListener('offline',()=>checkServer(false,{online:false}));
  window.addEventListener('online',()=>checkServer(true,{online:true}));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkServer(FabricNetwork.problem(network)!==null)});
  if(!network.online)showNetwork(network);
  afterStartup(()=>checkServer());
  find('[data-cloud-connection]')?.addEventListener('click',()=>checkServer(true));
  const agentBackend=find('[data-agent-backend]');
  const serverToken={value:''}; // Credentials stay in the native OS credential store.
  const roomCode=find('[data-room-code]');
  const roomStatus=find('[data-room-status]');
  function newId(){
    const bytes=crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&15)|64;
    bytes[8]=(bytes[8]&63)|128;
    const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  }
  const installId=localStorage.getItem('fabric-install-id')||newId();
  localStorage.setItem('fabric-install-id',installId);
  find('[data-install-id]').value=installId;
  invoke('app_version').then(({version,commit})=>{
    find('[data-titlebar-version]').textContent='v'+version;
    find('[data-app-version]').textContent='Version '+version+' ('+(commit||'unknown')+')';
    // Always in the window, under the conversation list.
    const build=find('[data-build-version]');
    build.textContent=FabricChatTimeline.versionText({version,commit});
    build.title='Fabric version '+build.textContent;
    build.hidden=!build.textContent;
  }).catch(()=>{});
  // The server URL is built into the app; drop the URL older versions stored.
  localStorage.removeItem('fabric-server-url');
  localStorage.removeItem('fabric-server-token');
  if(window.__fabricEmbedded)FabricClipboard.install({document,writeText:window.__fabricWriteClipboard});
  const accountStatus=find('[data-fabric-account]');
  const roomHint=find('[data-room-hint]');
  const serverConfig=()=>({id:installId});
  window.FabricAccount=window.__fabricEmbedded?FabricAccountUI.create({invoke,active:()=>chats.some(item=>item.busy),onRefresh:state=>{
    void window.FabricSetup?.account(state);
    const me=state?.me;accountStatus.textContent=me?'Fabric Cloud · '+(me.guest?'Guest':me.email||'Signed in'):'Sign in from Account.';
    const ring=find('[data-allowance-ring]'),usage=FabricAllowance.describe(state);
    ring.style.setProperty('--allowance',usage.fraction??0);
    ring.toggleAttribute('data-unknown',usage.fraction===null);
    ring.title=usage.label;ring.setAttribute('aria-label',usage.label);
  }}):null;
  window.FabricSetup=window.__fabricEmbedded?FabricSetupUI.create({invoke,document,
    mountSelect:select=>{
      mountDropdown(select);
      const button=dropdownButtons.get(select);button.id='fabric-setup-agent-button';button.dataset.setupAgentButton='';
      select.closest('section').querySelector('label').htmlFor=button.id;
      return()=>refreshDropdown(select);
    },
    closeSelect:()=>closeMenu(),
    currentChoice:()=>agentChoiceReady?FabricAgentChoice.effective(chat(),defaultAgentChoice()):null,
    signIn:()=>window.FabricAccount?.signin('google'),
    manageAccount:()=>window.FabricAccount?.open(),
    onConnection:connection=>{if(serviceStatus&&JSON.stringify(serviceStatus.cloud)!==JSON.stringify(connection)){serviceStatus.cloud=connection;renderAgentChoice();}},
    onChoice:choice=>{
      agentBackend.value=choice.backend;chosenBackend=choice.backend;savedAgentBackend=choice.backend;
      localStorage.setItem('fabric-agent-backend',choice.backend);
      if(choice.provider){localAgentDefault.value=choice.provider;localStorage.setItem('fabric-local-agent',choice.provider);}
      chooseConversationAgent(choice);syncAgentFields();renderAgentChoice();
      void refreshCloudAgents();
    },
  }):null;
  async function refreshFabricAccount(){
    find('[data-room-create]').disabled=true;find('[data-room-join]').disabled=true;
    roomHint.hidden=false;roomHint.textContent='Collaboration rooms are unavailable with this cloud server.';
    await window.FabricAccount?.refresh();
  }
  afterStartup(()=>void refreshFabricAccount());
  let collaboration;
  const maxSharedBytes=96*1024*1024;
  const sharedImageTypes=new Set(['image/png','image/jpeg','image/webp']);
  function sharedVersion(target){
    return {asset:target.asset,title:target.title,count:target.messages.length,last:target.messages.at(-1),references:target.references};
  }
  function sameSharedVersion(a,b){
    return !!a&&!!b&&a.asset===b.asset&&a.title===b.title&&a.count===b.count&&a.last===b.last&&a.references===b.references;
  }
  const validSource=source=>typeof source==='string'&&source.length<=2000&&/^https?:\/\//i.test(source)?source:null;
  async function shareMessage(turn){
    if(FabricProgressCards.isCardTurn(turn))return [turn[0],turn[1],turn[2],null,null,null,null,FabricProgressCards.cleanSnapshot(turn[7])];
    const [sender,message,stamp,image,skills,efforts]=turn;
    const file=image?.file;
    const picture=file&&sharedImageTypes.has(file.type)
      ?{mime:file.type,name:file.name,prompt:image.prompt,width:image.width,height:image.height,
        source:image.source??null,sourcePage:image.sourcePage??null,
        base64:FabricRigGLB.encode(new Uint8Array(await file.arrayBuffer()))}
      :null;
    return [sender,message,stamp,picture,skills,efforts];
  }
  // The active reference travels with the shared conversation, within the
  // same per-image limit as attachments.
  async function shareReference({file,source}){
    return {name:file.name,mime:file.type,source:source??null,base64:FabricRigGLB.encode(new Uint8Array(await file.arrayBuffer()))};
  }
  function restoreSharedReferences(references){
    if(!Array.isArray(references))return null;
    return references.slice(0,3).flatMap(item=>{
      if(!sharedImageTypes.has(item?.mime)||typeof item.base64!=='string'||item.base64.length>4*Math.ceil(50_000_000/3))return [];
      try{
        const file=new File([FabricRigGLB.decode(item.base64)],String(item.name||'Shared reference').slice(0,120),{type:item.mime});
        return isImage(file)&&file.size<=50_000_000?[{file,source:validSource(item.source)}]:[];
      }catch{return []}
    });
  }
  function restoreSharedMessages(messages){
    if(!Array.isArray(messages))return null;
    return messages.filter(turn=>Array.isArray(turn)&&typeof turn[0]==='string'&&typeof turn[1]==='string')
      .map(([sender,message,stamp,picture,skills,efforts,,card])=>{
        if(sender===FabricProgressCards.CARD_SENDER){
          const snapshot=FabricProgressCards.cleanSnapshot(card);
          if(snapshot)return [sender,message.slice(0,600),Number.isFinite(stamp)?stamp:null,null,null,null,null,snapshot];
        }
        let image=null;
        if(sharedImageTypes.has(picture?.mime)&&typeof picture.base64==='string'){
          try{
            const file=new File([FabricRigGLB.decode(picture.base64)],picture.name||'Shared image',{type:picture.mime});
            image={file,prompt:String(picture.prompt??''),width:picture.width,height:picture.height,
              source:validSource(picture.source),sourcePage:validSource(picture.sourcePage)};
          }catch{}
        }
        return [sender,message,Number.isFinite(stamp)&&Math.abs(stamp)<=8.64e15?stamp:null,image,
          Array.isArray(skills)?skills.filter(skill=>skill&&typeof skill.title==='string'):null,
          efforts&&typeof efforts==='object'?efforts:null];
      });
  }
  async function publishScene(){
    const room=collaboration;
    if(!room?.joined||!room.target?.sceneLoaded||room.socket.readyState!==WebSocket.OPEN
      ||room.target.busy||room.encoding||room.pending||room.incoming||room.receiving)return;
    const target=room.target, version=sharedVersion(target);
    if(sameSharedVersion(room.sent,version)||sameSharedVersion(room.oversized,version))return;
    const revision=room.revision;
    room.encoding=true;
    try{
      const messages=await Promise.all(target.messages.map(shareMessage));
      const references=await Promise.all(target.references.map(shareReference));
      if(collaboration!==room||room.socket.readyState!==WebSocket.OPEN
        ||room.revision!==revision||target.busy||room.receiving||!sameSharedVersion(version,sharedVersion(target)))return;
      const body=JSON.stringify({type:'scene',revision,scene:{asset:version.asset,title:version.title,messages,references}});
      if(new Blob([body]).size>=maxSharedBytes){
        room.oversized=version;
        roomStatus.textContent='This session exceeds the 96 MiB collaboration limit.';
        return;
      }
      room.pending=version;
      room.socket.send(body);
    }catch(error){
      room.pending=null;
      room.oversized=version;
      roomStatus.textContent='Could not share this session: '+String(error);
    }finally{
      room.encoding=false;
      if(collaboration===room&&room.target===target&&!sameSharedVersion(version,sharedVersion(target)))void publishScene();
    }
  }
  async function connectRoom(create){
    try{
      const target=create?chat():null;
      const token=serverToken.value.trim();
      if(!token)throw new Error('Rooms need a Fabric access token. Choose Fabric Cloud in Config to enter yours.');
      const code=roomCode.value.trim();
      if(!create&&!code)throw new Error('Enter a room code.');
      const url=new URL((await service).server_url);
      const local=['localhost','127.0.0.1'].includes(url.hostname);
      if(url.protocol!=='https:'&&!(local&&url.protocol==='http:'))throw new Error('Use HTTPS or a localhost server.');
      url.protocol=url.protocol==='https:'?'wss:':'ws:';
      url.pathname=url.pathname.replace(/\/$/,'')+'/collab';
      collaboration?.socket.close();
      const socket=new WebSocket(url);
      const room={socket,target,revision:0,joined:false,queue:Promise.resolve(),receiving:0};
      collaboration=room;
      roomStatus.textContent='Connecting…';
      socket.onopen=()=>socket.send(JSON.stringify({id:installId,create,room:code,token}));
      socket.onmessage=event=>{
        if(collaboration!==room)return;
        room.receiving++;
        room.queue=room.queue.then(async()=>{
          if(collaboration!==room)return;
          const update=JSON.parse(event.data);
          if(update.type==='error'){room.failure=true;roomStatus.textContent=update.message;return;}
          room.revision=update.revision;
          if(update.type==='joined'){
            room.joined=true;
            roomCode.value=update.room;
            roomStatus.textContent=create?'Connected. Share the room code to invite someone.':'Joined shared conversation.';
            if(create){
              room.target.sharedRoom=update.room;
              saveWorkspace();
              return;
            }
            room.target=chats.find(item=>item.sharedRoom===update.room)??newChat();
            room.target.sharedRoom=update.room;
            if(!chats.includes(room.target)){
              room.target.title='Shared conversation';
              chats.push(room.target);
            }
            openConversation(room.target);
            room.sent=sharedVersion(room.target);
            saveWorkspace(true);
          }else if(update.type==='scene'&&update.author===installId){
            if(room.pending)room.sent=room.pending;
            room.pending=null;
            return;
          }
          const target=room.target;
          if(!target||!update.scene)return;
          if(update.type==='conflict'){
            room.pending=null;
            roomStatus.textContent='A newer shared revision took precedence.';
          }
          if(target.busy){
            room.incoming=update.scene;
            roomStatus.textContent='A shared edit is waiting for this run to finish.';
          }else if(target.sceneLoaded){
            receiveSharedScene(room,update.scene);
          }else{
            await loadConversationScene(target);
            receiveSharedScene(room,update.scene);
            saveAndUnloadInactive(target);
          }
        }).catch(error=>{
          room.failure=true;
          roomStatus.textContent='Could not load the shared conversation: '+String(error);
        }).finally(()=>{
          room.receiving--;
          if(collaboration===room)void publishScene();
        });
      };
      socket.onerror=()=>{
        if(collaboration===room){room.failure=true;roomStatus.textContent='Could not connect to the collaboration server.'}
      };
      socket.onclose=()=>{
        if(collaboration===room){
          collaboration=null;
          if(!room.failure)roomStatus.textContent='Disconnected. The shared conversation is saved locally.';
        }
      };
    }catch(error){roomStatus.textContent=error?.message??String(error)}
  }
  function receiveSharedScene(room,scene){
    const target=room.target;
    if(scene.asset&&(!Array.isArray(scene.asset.meshes)||typeof scene.asset.glb!=='string')){
      room.incoming=null;
      roomStatus.textContent='The shared scene has an invalid model.';
      return;
    }
    const asset=scene.asset?centerAsset(scene.asset):null;
    if(target.asset?.glb!==asset?.glb){
      remember(target);
      target.selection=[];
      target.pose={};
    }
    target.asset=asset;
    if(typeof scene.title==='string')target.title=scene.title;
    const messages=restoreSharedMessages(scene.messages);
    if(messages)target.messages=messages;
    const references=restoreSharedReferences(scene.references);
    if(references)target.references=references;
    room.sent=sharedVersion(target);
    room.incoming=null;
    saveWorkspace();
    if(chat()===target)renderChat();
    else renderConversations();
  }
  find('[data-room-create]').onclick=()=>connectRoom(true);
  find('[data-room-join]').onclick=()=>connectRoom(false);
  find('[data-room-leave]').onclick=()=>collaboration?.socket.close();
  let localAgents=[];
  const localAgentDefault=find('[data-local-agent-default]');
  const localDialog=find('#local-agent-editor');
  const localForm=localDialog.querySelector('form');
  const localError=find('[data-local-agent-error]');
  const localTestStatus=find('[data-local-agent-test-status]');
  const localStatus=find('[data-local-agents-status]');
  let editingLocal=null,localDialogGeneration=0;
  function localAgentFields(){
    return {...(editingLocal?{id:editingLocal.id}:{}),name:localForm.elements.name.value.trim(),
      executable:localForm.elements.executable.value.trim(),protocol:localForm.elements.protocol.value,
      args:JSON.parse(localForm.elements.args.value.trim()||'[]'),model:localForm.elements.model.value.trim(),
      enabled:editingLocal?.enabled??true};
  }
  function renderLocalAgents(){
    const selected=localAgentDefault.value||localStorage.getItem('fabric-local-agent');
    localAgentDefault.replaceChildren();
    const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Choose local agent';localAgentDefault.append(placeholder);
    const list=find('[data-local-agent-list]');list.replaceChildren();
    for(const profile of localAgents){
      if(profile.enabled&&profile.available){const option=document.createElement('option');option.value=profile.id;option.textContent=profile.name;localAgentDefault.append(option)}
      const row=document.createElement('div');row.className='local-agent-row';
      const enabled=document.createElement('input');enabled.type='checkbox';enabled.checked=profile.enabled;enabled.setAttribute('aria-label','Enable '+profile.name);
      enabled.onchange=async()=>{enabled.disabled=true;try{await invoke('local_agent_save',{profile:cleanLocalProfile({...profile,enabled:enabled.checked})});await loadLocalAgents()}catch(error){localStatus.textContent=String(error);enabled.checked=profile.enabled}finally{enabled.disabled=false}};
      const name=document.createElement('span');name.className='local-agent-name';name.textContent=profile.name;
      const status=document.createElement('span');status.className='hint';status.textContent=!profile.enabled?'Disabled':profile.available?'Available':'Executable not found';
      const edit=document.createElement('button');edit.type='button';edit.textContent='Edit';edit.onclick=()=>openLocalAgent(profile);
      const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';
      remove.onclick=()=>confirmAgent('Remove '+profile.name+'?','Existing chats and scene changes are kept.','Remove',async()=>{
        try{await invoke('local_agent_remove',{id:profile.id});await loadLocalAgents()}catch(error){localStatus.textContent=String(error)}
      });
      row.append(enabled,name,status,edit,remove);list.append(row);
    }
    localAgentDefault.value=[...localAgentDefault.options].some(o=>o.value===selected)?selected:'';
    refreshDropdown(localAgentDefault);
    const option=[...agentBackend.options].find(o=>o.value==='custom_local');
    if(option){option.hidden=!localAgents.some(p=>p.enabled&&p.available)||!!serviceStatus&&!serviceStatus.local_runtime;option.disabled=option.hidden}
    refreshDropdown(agentBackend);renderAgentChoice();
  }
  function cleanLocalProfile(profile){const {available,...saved}=profile;return saved}
  async function loadLocalAgents(){localAgents=await invoke('local_agents_list');renderLocalAgents();return localAgents}
  const localAgentsReady=loadLocalAgents().catch(error=>{find('[data-local-agents-section]').hidden=true;localStatus.textContent=String(error);return []});
  function openLocalAgent(profile=null){
    editingLocal=profile;localDialogGeneration++;localError.textContent='';localTestStatus.textContent='';
    localForm.reset();find('#local-agent-heading').textContent=profile?'Edit local agent':'Add local agent';
    for(const key of ['name','executable','protocol','model'])localForm.elements[key].value=profile?.[key]??(key==='protocol'?'fabric':'');
    localForm.elements.args.value=JSON.stringify(profile?.args??[]);
    updateLocalProtocolNote();refreshDropdown(localForm.elements.protocol);localDialog.showModal();localForm.elements.name.focus();
  }
  function updateLocalProtocolNote(){find('[data-local-agent-protocol-note]').textContent=localForm.elements.protocol.value==='fabric'
    ?'Requires a fabric-local-agent-v1 adapter with Fabric MCP support.'
    :'The executable must accept the selected CLI’s arguments and streaming format.'}
  localForm.elements.protocol.onchange=()=>{updateLocalProtocolNote();localTestStatus.textContent=''};
  find('[data-local-agent-add]').onclick=()=>invoke('open_preferences',{section:'LOCAL_AGENTS',add:true}).catch(error=>{localStatus.textContent=String(error)});
  find('[data-local-agent-cancel]').onclick=()=>{localDialogGeneration++;localDialog.close()};
  localDialog.addEventListener('cancel',()=>localDialogGeneration++);
  find('[data-local-agent-browse]').onclick=async()=>{
    localError.textContent='';try{const path=await invoke('local_agent_browse');if(path){localForm.elements.executable.value=path;localTestStatus.textContent=''}}catch(error){localError.textContent=String(error)}
  };
  find('[data-local-agent-test]').onclick=async event=>{
    localError.textContent='';localTestStatus.textContent='';let profile;
    try{if(!localForm.reportValidity())return;profile=localAgentFields()}catch{localError.textContent='Arguments must be a JSON array of strings.';return}
    const button=event.currentTarget;button.disabled=true;const generation=localDialogGeneration;
    localTestStatus.textContent='Testing…';
    try{const result=await invoke('local_agent_test',{profile});if(generation===localDialogGeneration&&localDialog.open){localTestStatus.textContent=JSON.stringify(profile)===JSON.stringify(localAgentFields())?result.message:'Settings changed. Test again.'}}
    catch(error){if(generation===localDialogGeneration){localTestStatus.textContent='';localError.textContent=String(error)}}
    finally{button.disabled=false}
  };
  localForm.onsubmit=async event=>{
    event.preventDefault();localError.textContent='';let profile;
    try{profile=localAgentFields()}catch{localError.textContent='Arguments must be a JSON array of strings.';return}
    const button=localForm.querySelector('button[type="submit"]');button.disabled=true;
    try{const saved=await invoke('local_agent_save',{profile});localAgentDefault.value=saved.id;localStorage.setItem('fabric-local-agent',saved.id);await loadLocalAgents();localDialogGeneration++;localDialog.close();localStatus.textContent=''}
    catch(error){localError.textContent=String(error)}finally{button.disabled=false}
  };
  localAgentDefault.onchange=()=>{localStorage.setItem('fabric-local-agent',localAgentDefault.value);renderAgentChoice()};
  window.__fabricLocalAgentsChanged=async identity=>{
    await loadLocalAgents();
    void window.FabricSetup?.localAgentsChanged(identity);
    if(identity){const profile=localAgents.find(p=>p.id===identity&&p.enabled&&p.available);if(profile)chooseConversationAgent({backend:'custom_local',provider:profile.id,model:profile.model||null})}
  };

  const codexModel=find('[data-codex-model]');
  codexModel.value=localStorage.getItem('fabric-codex-model')??'';
  codexModel.onchange=()=>localStorage.setItem('fabric-codex-model',codexModel.value.trim());
  // Blank keeps Gemini CLI's configured model.
  const geminiModel=find('[data-gemini-model]');
  geminiModel.value=localStorage.getItem('fabric-gemini-model')??'';
  geminiModel.onchange=()=>localStorage.setItem('fabric-gemini-model',geminiModel.value.trim());
  // A Claude Code model alias from the list, or a full model ID under Custom.
  // Blank uses the model set in Claude Code.
  const claudeModel=find('[data-claude-model]');
  const claudeModelId=find('[data-claude-model-id]');
  const savedClaudeModel=(localStorage.getItem('fabric-claude-model')??'').trim();
  const listedClaudeModel=[...claudeModel.options].some(option=>option.value===savedClaudeModel&&option.value!=='custom');
  claudeModel.value=listedClaudeModel?savedClaudeModel:'custom';
  claudeModelId.value=listedClaudeModel?'':savedClaudeModel;
  const chosenClaudeModel=()=>claudeModel.value==='custom'?claudeModelId.value.trim():claudeModel.value;
  const saveClaudeModel=()=>localStorage.setItem('fabric-claude-model',chosenClaudeModel());
  // Only the selected agent's fields are visible.
  const syncAgentFields=()=>{
    for(const fields of all('[data-agent-fields]'))fields.hidden=fields.dataset.agentFields!==agentBackend.value;
    find('[data-claude-model-custom]').hidden=claudeModel.value!=='custom';
    find('[data-turn-limit-fields]').hidden=!['claude','codex','gemini','custom_local'].includes(agentBackend.value);
  };
  claudeModel.addEventListener('change',()=>{
    saveClaudeModel();
    syncAgentFields();
    if(claudeModel.value==='custom')claudeModelId.focus();
  });
  claudeModelId.onchange=saveClaudeModel;
  // The soft limit on one Claude Code or Codex reply, in seconds: blank is
  // Fabric's default (300), 0 turns it off.
  const turnTime=find('[data-turn-time]');
  const validTurnTime=value=>Number.isInteger(value)&&(value===0||(value>=30&&value<=3600));
  const savedTurnTime=Number.parseInt(localStorage.getItem('fabric-turn-time')??'',10);
  turnTime.value=validTurnTime(savedTurnTime)?String(savedTurnTime):'';
  const chosenTurnTime=()=>turnTime.value===''?null:validTurnTime(turnTime.valueAsNumber)?turnTime.valueAsNumber:null;
  turnTime.onchange=()=>{
    if(turnTime.value!==''&&!validTurnTime(turnTime.valueAsNumber)){
      turnTime.setCustomValidity('Use 0 (off) or 30 to 3600 seconds.');
      turnTime.reportValidity();
      turnTime.setCustomValidity('');
      turnTime.value=validTurnTime(savedTurnTime)?String(savedTurnTime):'';
      return;
    }
    try{
      if(turnTime.value==='')localStorage.removeItem('fabric-turn-time');
      else localStorage.setItem('fabric-turn-time',String(turnTime.valueAsNumber));
    }catch{}
  };
  // The limit on one Blender script step (step_limit.rs), in seconds: blank
  // is Fabric's default (120), 0 turns it off. Any backend: Blender runs here.
  const stepTime=find('[data-step-time]');
  const savedStepTime=Number.parseInt(localStorage.getItem('fabric-step-time')??'',10);
  stepTime.value=validTurnTime(savedStepTime)?String(savedStepTime):'';
  const chosenStepTime=()=>stepTime.value===''?null:validTurnTime(stepTime.valueAsNumber)?stepTime.valueAsNumber:null;
  stepTime.onchange=()=>{
    if(stepTime.value!==''&&!validTurnTime(stepTime.valueAsNumber)){
      stepTime.setCustomValidity('Use 0 (off) or 30 to 3600 seconds.');
      stepTime.reportValidity();
      stepTime.setCustomValidity('');
      stepTime.value=validTurnTime(savedStepTime)?String(savedStepTime):'';
      return;
    }
    try{
      if(stepTime.value==='')localStorage.removeItem('fabric-step-time');
      else localStorage.setItem('fabric-step-time',String(stepTime.valueAsNumber));
    }catch{}
  };
  // This computer: its detected tier and specs, and the override (hardware.js).
  const hardware=FabricHardware.mount({tier:find('[data-hardware-tier]'),specs:find('[data-hardware-specs]'),
    defaults:find('[data-hardware-defaults]'),select:find('[data-hardware-choice]'),status:find('[data-hardware-status]'),stepTime},invoke);
  // How a request is run: the team of specialist agents (the default), or
  // one assistant with every tool (opt-in); and the one review of a first build.
  const soloMode=find('[data-solo-mode]'),reviewer=find('[data-reviewer]');
  try{
    soloMode.checked=localStorage.getItem('fabric-harness')==='solo';
    reviewer.checked=localStorage.getItem('fabric-reviewer')!=='off';
  }catch{}
  soloMode.onchange=()=>{try{localStorage.setItem('fabric-harness',soloMode.checked?'solo':'team')}catch{}};
  reviewer.onchange=()=>{try{localStorage.setItem('fabric-reviewer',reviewer.checked?'on':'off')}catch{}};
  // Saved choices from before the four-option Config page.
  const legacyAgents={remote_codex:'fabric_cloud',provider:'custom_api'};
  let savedAgentBackend=localStorage.getItem('fabric-agent-backend');
  if(legacyAgents[savedAgentBackend]){
    savedAgentBackend=legacyAgents[savedAgentBackend];
    localStorage.setItem('fabric-agent-backend',savedAgentBackend);
  }
  function activeBackend(status){
    if(status.cloud_sessions&&!status.local_runtime)return 'fabric_cloud';
    if(status.startup_server_token)return 'fabric_cloud';
    if(savedAgentBackend==='fabric_cloud'||savedAgentBackend==='custom_api')return savedAgentBackend;
    if(savedAgentBackend==='claude'&&status.claude)return 'claude';
    if(savedAgentBackend==='codex'&&status.codex)return 'codex';
    if(savedAgentBackend==='gemini'&&status.gemini)return 'gemini';
    if(savedAgentBackend==='custom_local'&&localAgents.some(p=>p.id===localAgentDefault.value&&p.enabled&&p.available))return 'custom_local';
    return status.codex?'codex':status.claude?'claude':status.gemini?'gemini':status.cloud_configured||serverToken.value.trim()?'fabric_cloud':'custom_api';
  }
  const backendReady=Promise.all([service,localAgentsReady]).then(([status])=>{
    if(status.startup_server_token){
      // A local development server; its token is not saved for later sessions.
      serverToken.value='';
      void refreshFabricAccount();
      localStorage.setItem('fabric-agent-backend','fabric_cloud');
    }
    agentBackend.value=activeBackend(status);
    if(status.local_runtime)for(const option of agentBackend.options){
      const missing=['codex','claude','gemini'].includes(option.value)&&!status[option.value];
      option.hidden=missing;option.disabled=missing||option.value==='custom_api';
    }
    else if(status.cloud_sessions)for(const option of agentBackend.options)option.disabled=option.value!=='fabric_cloud';
    chosenBackend=agentBackend.value;
    refreshDropdown(agentBackend);
    syncAgentFields();
    find('[data-codex-status]').textContent=status.ui_only
      ?(status.codex?'Codex CLI detected. Agent execution is not connected in this build.':'Codex CLI not found on this computer.')
      :status.native_host
      ?'Codex runs in Fabric Cloud with its skills and tools. Blender executes scene changes locally.'
      :status.codex
      ?'Uses your Codex CLI sign-in, plugins and trusted hooks, with web search. Shell tools write only in the job workspace.'
      :'Codex CLI not found. Install it and run codex login to use this option.';
    find('[data-claude-status]').textContent=status.ui_only
      ?'AI services are not included in this UI-only build.'
      :status.claude
      ?(windowsHost
        ?'Uses Claude Code signed in with your Claude subscription, with web search and your plugins. No shell on Windows.'
        :'Uses Claude Code signed in with your Claude subscription, with web search, your plugins and a sandboxed shell.')
      :'Claude Code not found. Install it and sign in with your Claude subscription to use this option.';
    if(status.local_runtime){
      find('[data-codex-status]').textContent=status.codex?'Uses your installed Codex CLI and existing sign-in. Native tools edit the open Blender scene.':'Codex CLI not found. Install it and sign in to use it.';
      find('[data-claude-status]').textContent=status.claude?'Uses your installed Claude Code CLI and existing sign-in. Native tools edit the open Blender scene.':'Claude Code CLI not found. Install it and sign in to use it.';
    }else if(status.cloud_sessions)find('[data-claude-status]').textContent='Local agent runtimes are not connected. This build uses Fabric Cloud.';
    find('[data-gemini-status]').textContent=status.local_runtime
      ?status.gemini?'Uses your installed Gemini CLI and existing sign-in. Native tools edit the open scene.':'Gemini CLI not found. Install it and run gemini to sign in.'
      :'Local agent runtimes are not connected in this build.';
    serviceStatus=status;
    find('[data-local-agents-section]').hidden=!status.local_runtime;
    renderLocalAgents();
    renderAgentChoice();
  }).catch(error=>{find('[data-codex-status]').textContent=String(error)});
  // Config sets the default for new conversations; each conversation keeps its own.
  let chosenBackend=localStorage.getItem('fabric-agent-backend');
  const chooseBackend=()=>{chosenBackend=agentBackend.value;localStorage.setItem('fabric-agent-backend',agentBackend.value);syncAgentFields();renderAgentChoice()};
  // Choosing the Custom API with a default provider known to be text-only
  // asks first: the critic, texture, sculptor and coordinator need images.
  agentBackend.onchange=()=>{
    const warning=agentBackend.value==='custom_api'&&chosenBackend!=='custom_api'
      &&FabricVision.backendWarning(providerImages(defaultCustomProvider),agents.view);
    if(!warning)return chooseBackend();
    agentBackend.value=chosenBackend&&chosenBackend!=='custom_api'?chosenBackend:'codex';
    refreshDropdown(agentBackend);
    confirmAgent(warning.heading,warning.detail,warning.label,()=>{
      agentBackend.value='custom_api';
      refreshDropdown(agentBackend);
      chooseBackend();
    });
  };
  codexModel.addEventListener('change',()=>renderAgentChoice());
  geminiModel.addEventListener('change',()=>renderAgentChoice());
  claudeModel.addEventListener('change',()=>renderAgentChoice());
  claudeModelId.addEventListener('change',()=>renderAgentChoice());
  let serviceStatus=null;

  // Generated meshes keep their source geometry. Clear the retired automatic setting.
  try{localStorage.setItem('fabric-optimize-models','off')}catch{}
  // How often the user reviews generated references (agent_tools::asks_for_reference).
  const accessSwitch=find('[data-full-access]');
  const fullAccessChats=new WeakSet();
  function syncAccess(){
    accessSwitch.setAttribute('aria-checked',String(fullAccessChats.has(chat())));
    accessSwitch.disabled=!!chat()?.busy;
  }
  accessSwitch.onclick=()=>{
    const target=chat();
    if(!target||target.busy)return;
    if(fullAccessChats.has(target))fullAccessChats.delete(target);else fullAccessChats.add(target);
    syncAccess();
  };
  const referenceApproval=find('[data-reference-approval]');
  try{const saved=localStorage.getItem('fabric-reference-approval');if(['first','every','never'].includes(saved))referenceApproval.value=saved}catch{}
  referenceApproval.onchange=()=>{try{localStorage.setItem('fabric-reference-approval',referenceApproval.value)}catch{}};
  const topologySelect=find('[data-topology]');
  try{const saved=localStorage.getItem('fabric-model-topology');if(['quads','triangles','source'].includes(saved))topologySelect.value=saved}catch{}
  topologySelect.onchange=()=>{try{localStorage.setItem('fabric-model-topology',topologySelect.value)}catch{}};
  // Remeshing is an explicit export choice; no contract fixes, LODs or automatic budget.
  function deliveryOptions(){return {budget:'none',join:'none',contract:false,lods:[1],topology:topologySelect.value}}
  // Custom API: an OpenAI-compatible Chat Completions endpoint. The key goes
  // to the system keychain through Rust and is never kept in the page.
  const customApi=find('[data-custom-api]');
  const devStatus=find('[data-dev-status]');
  const clearKey=find('[data-clear-key]');
  const testApi=find('[data-test-api]');
  // Saved providers (name, base URL, model; never the key). Each conversation
  // picks one in its agent menu; the one saved last is the Config default.
  const customProviderSelect=find('[data-custom-provider]');
  const removeProvider=find('[data-remove-provider]');
  let customProviders=[], defaultCustomProvider=null, editingProvider='new';
  // Whether a provider's model can see images: checked once per endpoint and
  // model (vision.rs) and kept as provider.image_input; shown under the form,
  // with Re-check, and as the agent menu's badge.
  const imagesStatus=find('[data-custom-api-images]');
  const recheckImages=find('[data-recheck-images]');
  const providerImages=id=>customProviders.find(provider=>provider.id===id)?.image_input??null;
  // The image check for the conversation's Custom API provider; null on other agents.
  function conversationImages(){
    const choice=FabricAgentChoice.effective(chat(),defaultAgentChoice());
    return FabricAgentChoice.providerFor(choice,agentContext())?.image_input??null;
  }
  function showImages(check){
    imagesStatus.textContent=check?FabricVision.label(check):'';
    imagesStatus.dataset.images=check?.status??'';
    recheckImages.hidden=!check||check.status==='checking';
  }
  async function checkImages(){
    const fields=customApiFields();
    if(!fields.baseUrl||!fields.model)return;
    const previous=providerImages(editingProvider);
    showImages({status:'checking'});
    try{
      const check=await invoke('check_custom_api_images',fields);
      // Every saved provider on this model shares the result.
      for(const provider of customProviders){
        if(provider.base_url===fields.baseUrl.replace(/\/+$/,'')&&provider.model===check.model){
          provider.image_input=check;
          provider.images=check.status==='supported'?true:check.status==='unsupported'?false:null;
        }
      }
      showImages(check);
      renderAgentChoice();
      const warning=FabricVision.backendWarning(check,agents.view);
      if(warning)devStatus.textContent=warning.detail;
    }catch(error){
      showImages(previous);
      imagesStatus.textContent='Images: could not check. '+(error?.message??String(error));
    }
  }
  recheckImages.onclick=()=>void checkImages();
  function fillCustomApi(provider){
    customApi.elements.name.value=provider?.name??'';
    customApi.elements.base.value=provider?.base_url??'';
    customApi.elements.model.value=provider?.model??'';
    customApi.elements.key.value='';
    customApi.elements.key.placeholder=provider?.has_key?'Saved · leave blank to keep':'';
    clearKey.hidden=!provider?.has_key;
    removeProvider.hidden=!provider;
    showImages(provider?provider.image_input??{status:'unchecked'}:null);
  }
  function showCustomApi(config,editing=editingProvider){
    customProviders=Array.isArray(config.providers)?config.providers:[];
    defaultCustomProvider=config.default??null;
    editingProvider=customProviders.some(provider=>provider.id===editing)?editing:defaultCustomProvider??'new';
    customProviderSelect.replaceChildren(...customProviders.map(provider=>new Option(provider.name+' · '+provider.model,provider.id)),new Option('New provider…','new'));
    customProviderSelect.value=editingProvider;
    find('[data-custom-provider-field]').hidden=!customProviders.length;
    refreshDropdown(customProviderSelect);
    fillCustomApi(customProviders.find(provider=>provider.id===editingProvider));
    renderAgentChoice();
  }
  customProviderSelect.onchange=()=>{
    editingProvider=customProviderSelect.value;
    fillCustomApi(customProviders.find(provider=>provider.id===editingProvider));
    devStatus.textContent='';
    if(editingProvider==='new')customApi.elements.name.focus();
  };
  const customApiFields=()=>({
    baseUrl:customApi.elements.base.value.trim(),model:customApi.elements.model.value.trim(),
    key:customApi.elements.key.value.trim()||null
  });
  async function loadConfig(){
    try{
      const status=await service;
      const managed=find('[data-managed-config]');
      managed.hidden=!status.managed;
      if(status.managed){
        find('[data-cloud-status]').textContent=[
          status.configured?'Agent endpoint connected.':'No managed agent endpoint.',
          status.image_service?'Images use the managed endpoint.':''
        ].filter(Boolean).join(' ');
      }
      if(!customApi.contains(document.activeElement))showCustomApi(await invoke('dev_settings'));
    }catch(error){devStatus.textContent=String(error)}
  }
  async function saveCustomApi(clear=false){
    const fields=customApiFields();
    if(!fields.baseUrl||!fields.model)throw new Error('Enter the base URL and model.');
    const id=editingProvider==='new'?newId():editingProvider;
    const before=customProviders.find(provider=>provider.id===id);
    const saved=await invoke('save_dev_settings',{...fields,clearKey:clear,id,name:customApi.elements.name.value.trim()||null});
    showCustomApi(saved,id);
    const provider=customProviders.find(provider=>provider.id===id)??saved;
    // A new provider, endpoint or model is checked for image support right away.
    if(!before||before.base_url!==provider.base_url||before.model!==provider.model
      ||!provider.image_input||provider.image_input.status==='unchecked')void checkImages();
    return provider;
  }
  removeProvider.onclick=async()=>{
    if(editingProvider==='new')return;
    removeProvider.disabled=true;
    try{
      const name=customProviders.find(provider=>provider.id===editingProvider)?.name??'The provider';
      showCustomApi(await invoke('remove_custom_provider',{id:editingProvider}));
      devStatus.textContent=name+' was removed. Conversations that used it ask for another agent.';
    }catch(error){devStatus.textContent=error?.message??String(error)}
    finally{removeProvider.disabled=false}
  };
  customApi.onsubmit=async event=>{
    event.preventDefault();
    const submit=customApi.querySelector('[type=submit]');
    submit.disabled=true;
    try{
      const saved=await saveCustomApi();
      devStatus.textContent='Saved '+saved.name+(saved.has_key?' with an API key.':' without an API key.')+' New conversations use it by default.';
    }catch(error){devStatus.textContent=error?.message??String(error)}
    finally{submit.disabled=false}
  };
  clearKey.onclick=async()=>{
    clearKey.disabled=true;
    try{
      await saveCustomApi(true);
      devStatus.textContent='The saved API key is no longer sent.';
    }catch(error){devStatus.textContent=error?.message??String(error)}
    finally{clearKey.disabled=false}
  };
  testApi.onclick=async()=>{
    const fields=customApiFields();
    if(!fields.baseUrl||!fields.model){devStatus.textContent='Enter the base URL and model first.';return}
    testApi.disabled=true;
    devStatus.textContent='Testing connection…';
    try{devStatus.textContent=await invoke('test_custom_api',fields)}
    catch(error){devStatus.textContent=String(error)}
    finally{testApi.disabled=false}
  };
  // The conversation's agent and model (agent-choice.js). A conversation on
  // the default follows Config until its first request, then keeps it.
  const conversationAgent=find('[data-conversation-agent]');
  const modelDialog=find('#conversation-model');
  const modelForm=modelDialog.querySelector('form');
  let modelBackend=null,modelProvider=null;
  function defaultAgentChoice(){
    const backend=agentBackend.value;
    return FabricAgentChoice.normalize({backend,
      model:backend==='codex'?codexModel.value.trim():backend==='claude'?chosenClaudeModel():backend==='gemini'?geminiModel.value.trim():backend==='custom_local'?localAgents.find(p=>p.id===localAgentDefault.value)?.model:null,
      provider:backend==='custom_api'?defaultCustomProvider:backend==='custom_local'?localAgentDefault.value:null});
  }
  function agentContext(){
    const configured=chosenClaudeModel();
    const claudeModels=[...claudeModel.options].filter(option=>option.value!=='custom').map(option=>({value:option.value,label:option.textContent}));
    if(configured&&!claudeModels.some(option=>option.value===configured))claudeModels.push({value:configured,label:configured});
    const codexModels=[{value:'',label:serviceStatus?.local_runtime?'CLI configured model':'Default model ('+FabricAgentChoice.CODEX_DEFAULT+')'}];
    const configuredCodex=codexModel.value.trim();
    if(configuredCodex&&configuredCodex!==FabricAgentChoice.CODEX_DEFAULT)codexModels.push({value:configuredCodex,label:configuredCodex});
    const geminiModels=[{value:'',label:'CLI configured model'}];
    const configuredGemini=geminiModel.value.trim();
    if(configuredGemini)geminiModels.push({value:configuredGemini,label:configuredGemini});
    return {localAgents,geminiModels,status:serviceStatus,token:serverToken.value.trim()||(serviceStatus?.cloud_configured?'configured':''),providers:customProviders,defaultProvider:defaultCustomProvider,claudeModels,codexModels};
  }
  function renderAgentChoice(){
    if(!agentChoiceReady)return;
    if(serviceStatus?.cloud_sessions&&!serviceStatus?.local_runtime&&chat().agentChoice?.backend!=='fabric_cloud')chat().agentChoice={backend:'fabric_cloud',effort:chat().agentChoice?.effort??null};
    const context=agentContext();
    const choice=FabricAgentChoice.effective(chat(),defaultAgentChoice());
    const name=FabricAgentChoice.label(choice,context);
    const reason=FabricAgentChoice.unavailableReason(choice,context);
    conversationAgent.querySelector('span').textContent=name;
    conversationAgent.setAttribute('aria-label','Agent for this conversation · '+name);
    conversationAgent.title=reason||(chat().agentChoice?'Agent, model and reasoning effort for this conversation':'Agent and model for this conversation (the Config default)');
    conversationAgent.classList.toggle('unavailable',!!reason&&!!serviceStatus);
  }
  const switchNotes=new WeakMap();
  function chooseConversationAgent(choice){
    const target=chat();
    const note=FabricAgentChoice.switchTo(target,choice,defaultAgentChoice(),agentContext());
    // A quiet line at the end of the chat until the next message; it is not
    // part of the conversation (earlier builds saved it as a message from "Agent").
    switchNotes.set(target,note||null);
    saveWorkspace();
    renderChat();
  }
  conversationAgent.onclick=()=>{
    if(menuOrigin===conversationAgent&&!menu.hidden){closeMenu(true);return}
    const context=agentContext();
    const current=FabricAgentChoice.effective(chat(),defaultAgentChoice());
    showMenu(conversationAgent,[...FabricAgentChoice.entries(current,context),...(!FabricAgentChoice.unavailableReason(current,context)?FabricAgentChoice.effortEntries(current):[])].map(entry=>({
      label:entry.label,disabled:entry.disabled,checked:entry.other||entry.disabled&&!entry.checked?undefined:!!entry.checked,
      title:entry.reason,
      run(){
        if(entry.other)openModelDialog(entry.other,current,entry.provider);
        else if(entry.choice)chooseConversationAgent(entry.choice);
      }
    })),{anchor:true,label:'Agent for this conversation'});
  };
  function openModelDialog(backend,current,provider=null){
    modelBackend=backend;modelProvider=provider;
    find('[data-conversation-model-label]').textContent=(backend==='custom_local'?localAgents.find(p=>p.id===provider)?.name??'Local agent':FabricAgentChoice.NAMES[backend])+' model ID';
    find('[data-conversation-model-hint]').textContent=backend==='claude'
      ?'An alias such as opus or sonnet, or a full model ID such as claude-opus-5-5. Claude Code says so if your sign-in can’t use it.'
      :backend==='custom_local'?'A model ID supported by this local agent.'
      :backend==='gemini'?'A model ID supported by your Gemini CLI account. The CLI reports unavailable models.'
      :'A Codex model ID such as '+FabricAgentChoice.CODEX_DEFAULT+'. Codex says so if your sign-in can’t use it.';
    modelForm.elements.model.value=backend==='custom_local'?current?.provider===provider?current.model??'':localAgents.find(p=>p.id===provider)?.model??'':current?.backend===backend?current.model??'':'';
    modelDialog.showModal();
    modelForm.elements.model.select();
  }
  modelForm.onsubmit=event=>{
    event.preventDefault();
    const model=modelForm.elements.model.value.trim();
    // The same characters the CLIs' model flags accept in Fabric (claude_backend.rs, codex_backend.rs).
    if(!model||/[^\w.:/\[\]-]/.test(model)){modelForm.elements.model.setCustomValidity('Use a model alias or ID without spaces.');modelForm.reportValidity();return}
    modelDialog.close();
    chooseConversationAgent({backend:modelBackend,provider:modelProvider,model,effort:FabricAgentChoice.effective(chat(),defaultAgentChoice())?.effort});
  };
  modelForm.elements.model.oninput=()=>modelForm.elements.model.setCustomValidity('');
  find('[data-cancel-model]').onclick=()=>modelDialog.close();
  agentChoiceReady=true;

  // Quick drafts (Recraft through OpenRouter). The key goes to the system
  // keychain through Rust and is never kept in the page.
  const openRouter=find('[data-openrouter]');
  const openRouterStatus=find('[data-openrouter-status]');
  let draftsAvailable=false;
  function showOpenRouter(status){
    draftsAvailable=status?.configured===true;
    const source={environment:'OPENROUTER_API_KEY','openrouter.env':'openrouter.env',config:'the saved key'}[status?.source];
    openRouterStatus.textContent=draftsAvailable?'Quick pose sketches on ('+status.model+', key from '+source+').':'Quick pose sketches off: no OpenRouter key.';
    openRouter.elements.key.placeholder=status?.source==='config'?'Saved · leave blank to keep':'';
    find('[data-reference-drafts]').hidden=!draftsAvailable;
    // Quick drafts are an internal option: without a key nothing about them
    // shows, so the app looks complete to everyone else. A saved key keeps
    // the section visible so it can be replaced or removed.
    find('[data-openrouter-section]').hidden=!draftsAvailable;
  }
  invoke('dev_settings').then(config=>showCustomApi(config)).catch(()=>{});
  invoke('openrouter_status').then(showOpenRouter).catch(()=>showOpenRouter(null));
  openRouter.onsubmit=async event=>{
    event.preventDefault();
    const submit=openRouter.querySelector('[type=submit]');
    submit.disabled=true;
    try{
      showOpenRouter(await invoke('save_openrouter_key',{key:openRouter.elements.key.value.trim()||null}));
      openRouter.elements.key.value='';
    }catch(error){openRouterStatus.textContent=error?.message??String(error)}
    finally{submit.disabled=false}
  };
  let attachmentThumbnails=[];
  function previewFile(target,file,label=file.name){
    FabricChatTimeline.openPictures(document,[{picture:{file},label,entry:target.library?.find(entry=>entry.file===file)}],0,
      {actions:()=>[chatImageActions(target,{file,prompt:label})]});
  }
  function previewThumbnail(image,target,file){
    image.alt=file.name;image.tabIndex=0;image.setAttribute('role','button');image.title='Preview '+file.name;
    image.onclick=event=>{event.preventDefault();event.stopPropagation();previewFile(target,file);};
    image.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();previewFile(target,file);}};
  }
  function renderAttachments(){
    const box=find('.attachments');
    for(const url of attachmentThumbnails)URL.revokeObjectURL(url);
    attachmentThumbnails=[];
    box.replaceChildren();
    const target=chat();
    for(const reference of target.references){
      const remove=document.createElement('button');
      remove.type='button';
      remove.className='reference-chip';
      const image=document.createElement('img');
      image.alt='';
      image.src=URL.createObjectURL(reference.file);
      previewThumbnail(image,target,reference.file);
      attachmentThumbnails.push(image.src);
      remove.append(image,document.createTextNode('Reference: '+reference.file.name+' ×'));
      remove.setAttribute('aria-label','Remove reference '+reference.file.name);
      remove.title=(reference.source?'From '+reference.source+'. ':'')+'Sent with every request in this conversation until you remove it.';
      remove.onclick=()=>{
        target.references=target.references.filter(item=>item!==reference);
        saveWorkspace(true);
        renderAttachments();
      };
      box.append(remove);
    }
    // "Chat about it": the proposed picture rides with the next message. It
    // is not approved, and it cannot be removed here (Reject does that).
    if(target.pendingReference?.discussing&&!target.busy)for(const candidate of target.pendingReference.candidates){
      const chip=document.createElement('span');
      chip.className='reference-chip reference-chip-pending';
      chip.dataset.pendingReferenceChip='';
      const image=document.createElement('img');
      image.alt='';
      image.src=URL.createObjectURL(candidate.reference);
      attachmentThumbnails.push(image.src);
      chip.append(image,document.createTextNode('Proposed reference: '+candidate.reference.name));
      chip.title='Sent with your message so Fabric knows which picture you mean. Not approved yet.';
      box.append(chip);
    }
    // Iterate: the sketch the next message is about, set on its library entry.
    const iterating=!target.busy&&FabricReferences.iteratingSketch(target.library);
    if(iterating){
      const chip=document.createElement('button');
      chip.type='button';
      chip.className='reference-chip';
      chip.dataset.iteratingSketchChip='';
      const image=document.createElement('img');
      image.alt='';
      image.src=URL.createObjectURL(iterating.file);
      attachmentThumbnails.push(image.src);
      chip.append(image,document.createTextNode('Iterating on '+(iterating.sketch??'this sketch')+' ×'));
      chip.setAttribute('aria-label','Stop iterating on '+(iterating.sketch??'this sketch'));
      chip.title='Your next message changes this sketch.';
      chip.onclick=()=>{
        FabricReferences.iterateOnSketch(target.library,null);
        saveWorkspace(true);
        renderAttachments();
      };
      box.append(chip);
    }
    (target.points??[]).forEach((point,index)=>{
      const chip=document.createElement('button');
      chip.type='button';
      chip.className='point-chip';
      chip.dataset.pointChip='';
      const number=document.createElement('span');
      number.className='point-chip-number';
      number.textContent=String(index+1);
      chip.append(number,document.createTextNode(FabricPointing.label(point,index,FabricRunSummary.displayName)+' ×'));
      chip.setAttribute('aria-label','Remove point '+(index+1)+' on '+FabricRunSummary.displayName(point.object));
      chip.title=FabricPointing.title(point);
      chip.onclick=()=>{
        target.points=FabricPointing.remove(target.points??[],index);
        pointsChanged(target);
      };
      box.append(chip);
    });
    chat().attachments.forEach((file,index)=>{
      const remove=document.createElement('button');
      remove.type='button';
      if(isImage(file)){
        const image=document.createElement('img');
        image.alt='';
        image.src=URL.createObjectURL(file);
        previewThumbnail(image,target,file);
        attachmentThumbnails.push(image.src);
        remove.append(image);
      }
      remove.append(document.createTextNode(file.name+' ×'));
      remove.setAttribute('aria-label','Remove '+file.name);
      remove.onclick=()=>{
        target.attachments.splice(index,1);
        renderAttachments();
        renderComposerActions();
      };
      box.append(remove);
    });
  }
  const maxModelAttachmentBytes=50_000_000;
  const fileIdentity=file=>[file.name,file.size,file.lastModified].join('|');
  const isImage=file=>/\.(png|jpe?g|webp)$/i.test(file.name);
  const rigLayer=find('[data-rig-layer]');
  const poseMode=find('[data-pose-mode]');
  const poseAxis=find('[data-pose-axis]');
  const resetTransforms=find('[data-reset-transforms]');
  const undoButton=find('[data-undo]');
  const movesStatus=find('[data-moves-status]');
  const redoButton=find('[data-redo]');
  const boxButton=find('button[data-box-select]');
  const selectToolButton=find('button[data-select-tool]');
  // The viewport's floating tool strip (left) and view header (top right); see setupFloatingPanels.
  const toolStrip=find('[data-tool-strip]');
  const viewportHeader=find('[data-viewport-header]');
  const displayControl=find('[data-display-control]');
  const renderMenu=find('[data-render-menu]');
  const renderActions=find('[data-render-actions]');
  const textureButton=find('[data-toggle-textures]');
  const shadingControl=find('[data-shading]');
  const shadingStorage='fabric-viewport-shading-presets';
  const shadingPresets=new Map();
  function addShadingPresets(presets){
    let selected;
    for(const preset of presets){
      const id='custom:'+preset.name.toLowerCase();
      if(!shadingPresets.has(id)&&shadingPresets.size>=50)continue;
      if(!shadingPresets.has(id))shadingControl.add(new Option(preset.name,id));
      shadingPresets.set(id,preset);
      selected=id;
    }
    return selected;
  }
  try{addShadingPresets(JSON.parse(localStorage.getItem(shadingStorage)||'[]'))}
  catch(error){console.warn('Could not load viewport presets',error)}
  const lightControl=find('[data-light-control]');
  const lightSlider=find('[data-light-intensity]');
  const lightValue=find('[data-light-value]');
  const viewportLighting={key:[3,5,4],color:'#fffbf4',power:1.35,fill:.5,environment:1};
  function availableShading(id){
    return id==='studio'||id==='toon'||id==='cycles'||shadingPresets.has(id)?id:'studio';
  }

  function viewportLook(target){
    // Live Cycles draws over the Studio look, which still shows while a pass renders.
    const id=availableShading(target.shading)==='cycles'?'studio':availableShading(target.shading);
    const preset=shadingPresets.get(id)??{style:id,exposure:0};
    return {...preset,lighting:viewportLighting,intensity:target.lightIntensity/100};
  }

  const stage=find('.stage');
  // ---- Pointing at the model ----------------------------------------------
  // "Point at this": the user clicks spots on the model; each is a numbered
  // pin on the surface and a chip in the composer, and rides with the next
  // message (render_view.user_points, pointing.rs). Esc stops pointing.
  const pointButton=find('button[data-point-mode]');
  pointButton.hidden=true;
  let pointMode=false,pointPress=null;
  function setPointMode(active){
    pointMode=!!active&&page==='scene'&&chat().view==='main';
    pointButton.setAttribute('aria-pressed',String(pointMode));
    stage.toggleAttribute('data-point-mode',pointMode);
    if(pointMode&&boxButton.getAttribute('aria-pressed')==='true')setBoxMode(false);
  }
  function showPins(){
    const target=chat();
    rigEditor.showPins(page==='scene'&&target.view==='main'?target.points??[]:[],index=>{
      target.points=FabricPointing.remove(target.points??[],index);
      pointsChanged(target);
    });
  }
  function pointsChanged(target){
    saveWorkspace(true);
    if(chat()===target){renderAttachments();showPins()}
  }
  function addPoint(target,point){
    if(!point)return false;
    target.points=FabricPointing.add(target.points??[],point);
    pointsChanged(target);
    return true;
  }
  pointButton.onclick=()=>setPointMode(!pointMode);
  const axes=find('.axis-controls');
  const renderedPlayer=find('[data-rendered-player]');
  const renderedVideo=find('[data-rendered-video]');
  const renderPlaceholder=find('[data-rendered-placeholder]');
  const renderedToggle=find('[data-animation-rendered]');
  const renderShot=find('[data-render-shot]');
  const renderButton=find('[data-render-animation]');
  const exportRender=find('[data-export-render]');
  const renderStatus=find('[data-render-status]');
  const animationToolbar=find('[data-animation-toolbar]');
  const marquee=find('.selection-box');
  let boxDrag=null;
  // B or C in Object mode ({kind, painting}), the circle's size, a right-click that cancelled one.
  let objectPick=null,circleRadius=40,quietMenu=false;
  const xrayButton=find('button[data-xray]');
  let unavailableRig=null;

  const snapshot=FabricSceneActions.snapshot;
  const remember=(target,before=snapshot(target))=>FabricSceneActions.remember(target,before,true);
  let meshClipboard=null;

  // Undo, redo and restore reach the conversation's own Blender (its session, shown or not): it opens
  // the scene the app now holds (history.rs history_moved).
  // One at a time, newest last: a quick second undo waits and sends only its own scene.
  function historyToBlender(target,label){
    const asset=target.asset;
    if(!target.sceneId||!asset?.native)return;
    // The window's steps made before this are older than what it shows next (scene-actions.js windowEvents).
    target.windowShownAt=Date.now();
    target.historySync=(target.historySync??Promise.resolve()).catch(()=>{}).then(()=>{
      if(target.asset!==asset)return;
      return invoke('scene_history_moved',{conversation:target.sceneId,native:asset.native,glb:asset.glb??'',title:target.title,label})
        .catch(error=>{target.status='Blender could not follow the '+label+': '+String(error?.message??error);if(chat()===target)renderChat()});
    });
  }
  // The moves that waited while steps loaded, in the order they were asked for.
  function drainHistory(target){
    FabricSceneActions.drain(target,(kind,a,b)=>kind==='traverse'?traverseHistory(a,target,b)
      :kind==='checkout'?checkoutHistory(target,a):restoreScene(target,a,b));
  }
  // One timeline with the conversation's Blender window: before Fabric moves its history, every
  // step and move the window made reaches this history first (window.rs blender_window_settle,
  // then the events it sent), so an Undo here right after a drag in Blender undoes that drag.
  const windowSettling=new WeakMap();
  function settleWindow(target){
    if(!target.inBlender||!target.sceneId)return null;
    if(windowSettling.has(target))return windowSettling.get(target);
    const settled=invoke('blender_window_settle',{conversation:target.sceneId}).then(async answer=>{
      for(let wait=0;wait<120&&(target.windowReceived|0)<(answer?.sent|0);wait++)await new Promise(resolve=>setTimeout(resolve,25));
      takeWindowScene(target);
      target.windowFresh=answer?.settled&&!target.windowQueue?.length?Date.now():0;
    }).catch(()=>{}).finally(()=>windowSettling.delete(target));
    windowSettling.set(target,settled);
    return settled;
  }
  // `steps` null: one press of Undo or Redo, which crosses one step, or a whole group (an agent's
  // step split per object, scene-actions.js unitSteps); counted when it runs. `fromWindow`: the
  // window's own Undo (it needs no settling: it is one of its events).
  function traverseHistory(undo,target=chat(),steps=null,fromWindow=false){
    if(target.deleting||target.busy||!target.sceneLoaded)return false;
    const settling=fromWindow?null:settleWindow(target);
    if(settling){void settling.then(()=>traverseHistory(undo,target,steps,true));return true}
    // Unsaved moves are saved first, as one batch, so the step undone is a whole batch.
    if(!moveQueue.idle(target)){
      void moveQueue.settle(target).then(()=>{if(moveQueue.idle(target))traverseHistory(undo,target,steps,true)});
      return true;
    }
    // A confirmed Edit Mode move still saving is the newest step: wait for it.
    if(vertexSaving(target)){
      void vertexWork.get(target)?.finally(()=>{if(!vertexSaving(target))traverseHistory(undo,target,steps,true)});
      return true;
    }
    // Steps beyond the newest ones keep their scene in the project history on disk: load them first.
    // A press while steps load waits its turn (FabricSceneActions.wait), in order, none dropped.
    if(target.loadingHistory){FabricSceneActions.wait(target,['traverse',undo,steps]);return true}
    if(steps===null)steps=FabricSceneActions.unitSteps(target,undo?'undo':'redo');
    if(!steps)return false;
    if(FabricSceneActions.missing(target,undo?'undo':'redo',steps).length){
      target.loadingHistory=true;
      target.status='Opening an earlier version…';
      if(chat()===target)renderChat();
      void FabricSceneActions.hydrate(target,undo?'undo':'redo',steps)
        .then(()=>{target.loadingHistory=false;target.status=target.busy?'The agent started before that version opened, so the scene was left as it is.':'';traverseHistory(undo,target,steps,true);drainHistory(target)})
        .catch(error=>{target.loadingHistory=false;target.historyWaiting=[];target.status=String(error?.message??error);if(chat()===target)renderChat()});
      return true;
    }
    if(window.__fabricEmbedded){
      const source=undo?'undo':'redo';
      if(!Number.isSafeInteger(steps)||steps<1||steps>target[source].length)return false;
      const state=target[source].at(-steps);
      target.busy=true;
      void invoke('native_scene_history',{sceneId:target.sceneId,native:state.asset?.native??null}).then(result=>{
        FabricSceneActions.restore(target,undo?'undo':'redo',steps);
        if(undo)window.FabricAccount?.event(target.sceneId,'undo');
        // The restored native snapshot remains the authoritative geometry.
        target.asset=centerAsset(result);layerPlacement=null;pruneSelection(target);target.status='';
      }).catch(error=>{target.status=String(error)}).finally(()=>{
        target.busy=false;saveWorkspace(true);if(chat()===target)renderChat();
      });
      return true;
    }
    const restored=FabricSceneActions.restore(target,undo?'undo':'redo',steps);
    if(restored){
      if(undo)window.FabricAccount?.event(target.sceneId,'undo');
      historyToBlender(target,undo?'undo':'redo');
      target.userScene=target.asset;
      layerPlacement=null;
      pruneSelection(target);
      target.status=chat()===target&&rigEditor.editMode?.active?rigEditor.editMode.status():'';
      saveWorkspace(true);
      if(chat()===target)renderChat();
    }
    return restored;
  }

  // Checks out any step of the history tree (the History panel): the scene on screen becomes that
  // version, the steps after it on its branch are the redo list, and nothing is thrown away. Waits
  // for unsaved moves first, as Undo does; the version's scene loads from disk when it is there.
  function checkoutHistory(target,id,settled=false){
    if(target.deleting||target.busy||!target.sceneLoaded)return false;
    const settling=settled?null:settleWindow(target);
    if(settling){void settling.then(()=>checkoutHistory(target,id,true));return true}
    if(!moveQueue.idle(target)){
      void moveQueue.settle(target).then(()=>{if(moveQueue.idle(target))checkoutHistory(target,id,true)});
      return true;
    }
    if(vertexSaving(target)){
      void vertexWork.get(target)?.finally(()=>{if(!vertexSaving(target))checkoutHistory(target,id,true)});
      return true;
    }
    if(target.loadingHistory){FabricSceneActions.wait(target,['checkout',id]);return true}
    if(FabricSceneActions.checkoutMissing(target,id)){
      target.loadingHistory=true;
      target.status='Opening that version…';
      if(chat()===target)renderChat();
      void FabricSceneActions.hydrateNode(target,id)
        .then(scene=>{target.loadingHistory=false;target.status='';landCheckout(target,id,scene);drainHistory(target)})
        .catch(error=>{target.loadingHistory=false;target.historyWaiting=[];target.status=String(error?.message??error);if(chat()===target)renderChat()});
      return true;
    }
    return landCheckout(target,id,null);
  }
  function landCheckout(target,id,scene){
    // The version loaded from disk while a run started (a prompt sent meanwhile): the agent works
    // on the scene on screen, so that scene stays and the conversation's Blender keeps it too.
    if(target.deleting||target.busy){
      target.status=target.deleting?'':'The agent started before that version opened, so the scene was left as it is.';
      if(chat()===target)renderChat();
      return false;
    }
    const moved=FabricSceneActions.checkout(target,id,scene);
    if(moved){
      historyToBlender(target,'checkout');
      target.userScene=target.asset;
      layerPlacement=null;
      pruneSelection(target);
      target.status='';
      saveWorkspace(true);
      if(chat()===target)renderChat();
    }
    return moved;
  }
  window.FabricHistoryCheckout=(id,target=chat())=>checkoutHistory(target,id);
  // "Restore this object from here" (History panel): one object as a step had it, brought into the
  // scene as it is now (history.rs restore_objects), as a new step. Everything else stays.
  // `replacing`: names of the scene now that the restored object takes the place of (a rename
  // undone: the new name goes as the old one comes back), removed in the same restore.
  async function restoreObjectFrom(target,id,name,replacing=[]){
    if(target.busy||target.deleting||!target.sceneLoaded||!target.asset?.native||target.restoringObject)return false;
    target.restoringObject=true;
    const node=FabricSceneActions.graph(target).nodes.get(id);
    const from=node?.point?.label?'“'+node.point.label+'”':'the start';
    target.status='Restoring '+name+' from '+from+'…';
    if(chat()===target)renderChat();
    try{
      await moveQueue.settle(target);
      const key=await FabricSceneActions.treeKey(target,id);
      const base=target.asset;
      const others=(Array.isArray(replacing)?replacing:[]).filter(other=>typeof other==='string'&&other&&other!==name);
      const result=await invoke('history_restore_objects',{conversation:target.sceneId,key,names:[name,...others],base:{native:base.native}});
      // Compare and swap: a scene that changed meanwhile is never replaced by the old one plus this.
      if(target.asset!==base)throw new Error('the scene changed while it was restored; try again');
      const asset=centerAsset(result);
      if(!asset)throw new Error('Blender returned no scene');
      const before=snapshot(target);
      target.asset=maskDeleted(target,asset);
      FabricSceneActions.remember(target,before,true,{label:'Restored '+name+' from '+from,author:'user',
        changes:others.length===1?[{name,from:others[0],what:['renamed','restored']}]:[{name,what:['restored']},...others.map(other=>({name:other,what:['removed']}))]});
      historyToBlender(target,'restore');
      target.userScene=target.asset;
      pruneSelection(target);
      target.status='';
      saveWorkspace(true);
      return true;
    }catch(error){
      target.status='Could not restore '+name+': '+String(error?.message??error);
      return false;
    }finally{
      target.restoringObject=false;
      if(chat()===target)renderChat();
    }
  }

  // Returns the scene to a restore point, exactly as saved: by id, or with
  // none to how it was before the newest request that changed it. One
  // function for the agents' restore, the typed command and the app's
  // "Restore to before this request" (window.FabricRestore).
  function restoreScene(target=chat(),point=null,{guard=false,quiet=false}={}){
    if(target.deleting||target.busy||!target.sceneLoaded)return false;
    if(vertexSaving(target)){
      void vertexWork.get(target)?.finally(()=>{if(!vertexSaving(target))restoreScene(target,point,{guard,quiet})});
      return true;
    }
    if(target.loadingHistory){FabricSceneActions.wait(target,['restore',point,{guard,quiet}]);return true}
    const steps=FabricSceneActions.stepsTo(target,point);
    if(steps&&FabricSceneActions.missing(target,'undo',steps).length){
      target.loadingHistory=true;
      void FabricSceneActions.hydrate(target,'undo',steps)
        .then(()=>{target.loadingHistory=false;restoreScene(target,point,{guard,quiet});drainHistory(target)})
        .catch(error=>{target.loadingHistory=false;target.historyWaiting=[];record(target,'Fabric 3D','Could not open that earlier version: '+String(error?.message??error))});
      return true;
    }
    const outcome=FabricSceneActions.restoreTo(target,point,guard);
    if(outcome.ok){
      historyToBlender(target,'restore');
      target.userScene=target.asset;
      layerPlacement=null;
      pruneSelection(target);
      target.status='';
      saveWorkspace(true);
    }
    if(!quiet)record(target,'Fabric 3D',outcome.ok
      ?'Put your scene back to an earlier version ('+outcome.name.replace(/^Before: /,'from before: ')+'). In your scene now: '+FabricSceneActions.sceneSummary(target.asset)+'.'
      :outcome.reason==='empty'?'I didn\'t go back that far: it would have removed everything in your scene. Your model is unchanged.'
      :FabricSceneActions.NOTHING_EARLIER);
    if(chat()===target)renderChat();
    return outcome.ok;
  }
  // For the app's own controls: the restore points of a conversation, and
  // going back to one, or to before a request (by its job id).
  window.FabricRestore={
    points:(target=chat())=>FabricSceneActions.points(target),
    toPoint:(id,target=chat())=>restoreScene(target,id),
    beforeLastRequest:(target=chat())=>restoreScene(target,null),
    beforeRequest:(request,target=chat())=>{
      const point=FabricSceneActions.points(target).findLast(point=>point.request===request&&point.request_start);
      return point?restoreScene(target,point.id):false;
    }};

  async function runSceneCommand(target,spec){
    const {action,steps=1}=spec;
    if(!target.sceneLoaded)return;
    if(!target.busy)await moveQueue.settle(target);
    if(target.busy){
      if(action==='undo'&&target.job&&!target.job.renderMode){
        const job=target.job;
        if(job.stopping)return;
        job.undoRequest=steps;
        job.stopping=true;
        target.status='Stopping work and restoring the previous scene…';
        if(chat()===target)renderChat();
        try{await invoke('stop_scene',{jobId:job.id})}
        catch(error){
          if(target.job===job){job.stopping=false;job.undoRequest=null;target.status=String(error)}
          if(chat()===target)renderChat();
        }
      }else if(!spec.fromKey){
        record(target,'Fabric 3D','Wait for the current action to finish before '+action+'.');
        if(chat()===target)renderChat();
      }
      return;
    }
    if(action==='restore'){
      restoreScene(target,spec.point==='start'?null:spec.point??null,{guard:!!spec.fromAgent});
      return;
    }
    if(action==='undo'||action==='redo'){
      // An agent may not undo its way to an empty scene: 2:57 PM, "undoing
      // the misaligned face repaint (1 saved step)" removed the character.
      if(action==='undo'&&spec.fromAgent&&FabricSceneActions.wouldEmpty(target,steps)){
        record(target,'Fabric 3D','I didn\'t undo that: it would have removed everything in your scene. Your model is unchanged.');
        if(chat()===target)renderChat();
        return;
      }
      const restored=traverseHistory(action==='undo',target,steps);
      record(target,'Fabric 3D',restored?(action==='undo'?'Undid ':'Redid ')+steps+' scene '+(steps===1?'action.':'actions.')
        :action==='undo'?FabricSceneActions.NOTHING_EARLIER
        :'There is nothing to redo.');
      if(chat()===target)renderChat();
      return;
    }
    const before=snapshot(target);
    target.busy=true;
    target.status=action==='paste'?'Pasting meshes…':'Copying meshes…';
    if(chat()===target)renderChat();
    try{
      if(action==='copy'||action==='cut'){
        const names=spec.objects?.length?spec.objects:target.selection;
        if(!names?.length)throw new Error('Select the meshes to '+action+', or name them in your message.');
        const clipboard=await invoke('copy_scene_objects',{sceneId:target.sceneId,data:sceneData(target),
          native:Object.keys(target.pose).length?null:target.asset?.native??null,names});
        if(action==='cut'){
          const result=await invoke('scene_user_ops',{data:before.asset.glb,native:before.asset.native??null,
            title:target.title,conversation:target.sceneId,edits:names.map(name=>({name,action:'delete'})),source:'scene command cut'});
          target.asset=centerAsset(result);
          target.pose=FabricRigGLB.transferPose(before.asset.glb,target.asset?.glb,before.pose);
          target.selection=[];
          remember(target,before);
        }
        meshClipboard=clipboard;
        record(target,'Fabric 3D',(action==='copy'?'Copied ':'Cut ')+names.length+' '+(names.length===1?'mesh.':'meshes.'));
      }else if(action==='paste'){
        if(!meshClipboard)throw new Error('Copy or cut meshes before pasting.');
        const result=await invoke('paste_scene_objects',{sceneId:target.sceneId,data:target.asset?.glb??null,native:target.asset?.native??null,
          clipboard:meshClipboard,title:target.title});
        const asset=centerAsset(result);
        if(!asset)throw new Error('The pasted meshes could not be loaded.');
        target.asset=asset;
        target.pose=FabricRigGLB.transferPose(before.asset?.glb,asset.glb,before.pose);
        target.selection=result.pasted??[];
        remember(target,before);
        record(target,'Fabric 3D','Pasted '+target.selection.length+' '+(target.selection.length===1?'mesh':'meshes')+' at the copied position.');
      }
      target.status='';
    }catch(error){
      // A keyboard shortcut never writes to the chat: its failure is the status line only.
      target.status=String(error?.message??error);
      if(!spec.fromKey)record(target,'Fabric 3D',target.status);
    }
    finally{
      target.busy=false;
      saveWorkspace(true);
      if(chat()===target)renderChat();
      else saveAndUnloadInactive(target);
    }
  }

  // The selection a request carries: the vertices selected in Edit Mode on this conversation's
  // scene (edit-mode.js `payload`), else the selected objects. Null with nothing selected.
  function userSelection(target){
    const edit=rigEditor.editMode;
    if(edit?.active&&chat()===target&&!rigLayer.hidden){
      const payload=edit.payload();
      if(payload)return payload;
    }
    return target.selection.length?{mode:'object',objects:[...target.selection]}:null;
  }

  // Objects a box or circle took: 'set' replaces the selection, 'add' adds, 'subtract' removes.
  function selectObjects(names,op){
    const target=chat();
    const picked=[...names];
    target.selection=op==='subtract'?target.selection.filter(name=>!names.has(name))
      :[...new Set([...(op==='add'?target.selection:[]),...picked])];
    renderChat();
  }

  function selectMesh(name,extend){
    const target=chat();
    if(!extend){target.selection=name?[name]:[];}
    else if(name)target.selection=target.selection.includes(name)
      ? target.selection.filter(item=>item!==name)
      : [...target.selection,name];
    renderChat();
  }

  function selectParts(names,extend=false){
    const target=chat();
    target.selection=[...new Set(extend?[...target.selection,...names]:names)];
    renderChat();
  }

  function pruneSelection(target){
    const names=new Set(target.asset?.meshes.map(mesh=>mesh.name));
    target.selection=target.selection.filter(name=>names.has(name));
  }

  function sceneData(target,asset=target.asset){
    if(!asset?.glb)return null;
    if(asset!==target.asset||!Object.keys(target.pose).length)return asset.glb;
    return FabricRigGLB.encode(FabricRigGLB.withPose(FabricRigGLB.decode(asset.glb),target.pose));
  }

  function releaseVideo(video){
    invoke('release_render',{id:video.id}).catch(error=>console.warn('Could not release rendered clip',error));
  }

  function currentRender(target){
    return target.renders.get(target.animationClip||'Scene animation');
  }

  function storeVideo(target, video, asset){
    const previous=target.renders.get(video.clip);
    if(previous&&previous.video.id!==video.id)releaseVideo(previous.video);
    target.renders=new Map(target.renders).set(video.clip,{video,asset});
    target.animationClip=video.clip;
    target.animationRendered=true;
    saveWorkspace();
  }

  let activeVideo=null, videoUrl=null, videoLoad=0;
  function showVideoFrame(video){
    if(!video?.frames?.length)return;
    const [first,last]=video.frames;
    const frame=Math.min(last,first+Math.floor(renderedVideo.currentTime*video.fps));
    timeline.counter.textContent='Frame '+frame+' / '+last+' · '+Number(video.fps).toLocaleString(undefined,{maximumFractionDigits:2})+' fps';
  }
  renderedVideo.ontimeupdate=()=>{
    if(chat().animationRendered&&activeVideo)showVideoFrame(currentRender(chat())?.video);
  };
  function loadVideo(video){
    const id=video?.id??null;
    if(activeVideo===id)return;
    activeVideo=id;
    const token=++videoLoad;
    if(videoUrl){
      renderedVideo.pause();
      renderedVideo.removeAttribute('src');
      renderedVideo.load();
      URL.revokeObjectURL(videoUrl);
      videoUrl=null;
    }
    renderedVideo.hidden=true;
    renderPlaceholder.hidden=false;
    renderPlaceholder.textContent='Render this clip to see its MP4 here.';
    if(!video)return;
    if(video.bytes>256*1024*1024){
      renderPlaceholder.textContent='This MP4 is too large for inline playback. Export it to watch in a video player.';
      return;
    }
    renderPlaceholder.textContent='Loading MP4…';
    (async()=>{
      const parts=[];
      let offset=0;
      while(offset<video.bytes){
        const raw=await invoke('read_render_chunk',{id:video.id,offset});
        if(token!==videoLoad)return;
        const bytes=new Uint8Array(raw);
        if(!bytes.length||bytes.length>video.bytes-offset)throw Error('The MP4 is incomplete.');
        parts.push(bytes);
        offset+=bytes.length;
      }
      videoUrl=URL.createObjectURL(new Blob(parts,{type:'video/mp4'}));
      renderedVideo.src=videoUrl;
      renderedVideo.hidden=false;
      renderPlaceholder.hidden=true;
    })().catch(error=>{
      if(token===videoLoad)renderPlaceholder.textContent=String(error);
    });
  }

  renderedVideo.onerror=()=>{
    if(!activeVideo||!videoUrl)return;
    renderedVideo.hidden=true;
    renderPlaceholder.hidden=false;
    renderPlaceholder.textContent='Could not play this MP4 here. Export it to open in a video player.';
  };

  function syncRenderedView(target, animation){
    const rendered=animation&&target.animationRendered;
    const cached=currentRender(target);
    find('[data-animation-header]').hidden=!animation;
    timeline.panel.toggleAttribute('data-rendered',rendered);
    renderedToggle.setAttribute('aria-pressed',String(rendered));
    // "Rendered" switches to the MP4, so it shows once there is one (or while it is on).
    renderedToggle.hidden=!animation||(!cached&&!rendered);
    renderActions.hidden=!animation;
    axes.hidden=animation;
    animationToolbar.hidden=!animation;
    timeline.play.hidden=rendered;
    renderedPlayer.hidden=!rendered;
    renderShot.value=target.renderShot;
    renderShot.disabled=target.busy;
    refreshDropdown(renderShot);
    renderButton.disabled=!target.sceneLoaded||target.busy||!target.asset||
      (!(timeline.asset===target.asset&&timeline.clip)&&!target.asset.animation?.length);
    renderButton.textContent=target.job?.renderMode?'Rendering…':cached?'Render again':'Render MP4';
    exportRender.hidden=!cached;
    const {video,asset}=cached??{};
    const count=video?.frames?.length?video.frames[1]-video.frames[0]+1:0;
    renderStatus.textContent=target.job?.renderFrames?'Rendered '+target.job.renderFrames
      :video?(asset?.glb!==target.asset?.glb||video.stale?'Earlier scene · ':'')+count+' rendered':'';
    renderStatus.title=video?video.width+' × '+video.height+' · '+video.fps+' fps':'';
    loadVideo(rendered?video:null);
    if(rendered&&video)showVideoFrame(video);
    if(rendered&&!video){
      timeline.counter.textContent='';
      renderPlaceholder.textContent=target.job?.renderMode?'Rendering MP4…':'Render this clip to see its MP4 here.';
    }
  }

  renderShot.onchange=()=>{chat().renderShot=renderShot.value};
  renderedToggle.onclick=()=>{
    chat().animationRendered=!chat().animationRendered;
    timeline.stop();
    syncViewport();
    if(!chat().animationRendered&&timeline.clip){
      rigEditor.setPreviewCamera(timeline.camera.value);
      timeline.setFrame(timeline.frame);
    }
  };
  exportRender.onclick=async()=>{
    const target=chat();
    const cached=currentRender(target);
    if(!cached)return;
    exportRender.disabled=true;
    try{
      if(await invoke('export_render',{id:cached.video.id})&&chat()===target){
        target.status='MP4 exported.';
        renderChat();
      }
    }catch(error){
      if(chat()===target){target.status=String(error);renderChat()}
    }finally{exportRender.disabled=false}
  };

  function selectedCamera(target){
    return timeline.asset===target.asset&&timeline.camera.value!==''?timeline.camera.selectedOptions[0]?.textContent:null;
  }

  renderButton.onclick=async()=>{
    if(!await diskAllows())return;
    const target=chat();
    if(!target.busy)await moveQueue.settle(target);
    const asset=target.asset;
    if(!target.sceneLoaded||!asset||target.busy)return;
    const clip=timeline.asset===asset?timeline.clip?.name:target.animationClip;
    const shot={clip:clip==='Scene animation'?null:clip,shot:target.renderShot};
    if(shot.shot==='scene')shot.camera=selectedCamera(target);
    if(shot.shot==='close-up')shot.subjects=[...target.selection].slice(0,40);
    const job={started:performance.now(),id:crypto.getRandomValues(new Uint32Array(4)).join('-'),
      agent:renderAgent(),focus:null,stopping:false,canSteer:false,note:'',renderMode:true};
    const progress=Channel?new Channel(event=>receiveProgress(target,job,event)):null;
    target.job=job;
    target.busy=true;
    target.status='@'+job.agent+' · Preparing the Blender render…';
    timeline.stop();
    record(target,'@'+job.agent,'Rendering '+(clip||'the scene animation')+' as an MP4…');
    renderChat();
    let outcome='Finished';
    try{
      const video=await invoke('render_animation',{
        jobId:job.id,progress,native:asset.native??null,glb:asset.native?null:asset.glb,shot,
        budgetMinutes:agentBudgets.renderer??null
      });
      if(job.stopping){releaseVideo(video);throw Error('Render stopped.')}
      storeVideo(target,video,asset);
      target.status='';
      record(target,'@renderer','Rendered '+video.clip+' · '+video.width+' × '+video.height+'. Play or export the MP4 in Animation.');
    }catch(error){
      outcome=job.stopping?'Stopped':'Failed';
      target.status=job.stopping?'Render stopped.':String(error);
      record(target,'@renderer',target.status);
    }finally{
      target.lastRun={label:outcome,duration:performance.now()-job.started,finished:Date.now(),...(job.cloudTaskResult?{cloudTaskId:job.cloudTaskResult,cloudTaskStatus:job.cloudTaskStatus}: {})};
      target.job=null;
      target.busy=false;
      saveWorkspace(true);
      runQueuedApproval(target,outcome);
      if(outcome!=='Stopped')invoke('notify_scene_result',{
        conversation:target.title,outcome,duration:formatRuntime(target.lastRun.duration)
      }).catch(error=>console.warn('Completion notification unavailable',error));
      if(chat()===target)renderChat();
      else {renderConversations();saveAndUnloadInactive(target)}
    }
  };

  // Cycles: a path-traced still of the current view, rendered by Blender from a temporary copy of the scene.
  const cyclesButton=find('[data-cycles-render]');
  const cyclesOverlay=find('[data-cycles-overlay]');
  const cyclesImage=find('[data-cycles-image]');
  const cyclesCaption=find('[data-cycles-caption]');
  const cyclesBusy=find('[data-cycles-busy]');
  const cyclesProgress=find('[data-cycles-progress]');
  const cyclesError=find('[data-cycles-error]');
  const cyclesSave=find('[data-cycles-save]');
  let cyclesRender=null;

  // The flat viewport (wire display and running jobs) is an orthographic view of Blender space.
  // Rebuild its camera from the same axes drawMeshes projects with, then express it in Three.js space.
  function legacyViewSpec(target){
    const asset=displayedAsset(target);
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(!asset?.center||!width||!height)return null;
    const {axis,angle,tilt,zoom,panX,panY}=target;
    const scale=Math.min(width,height)*.66*zoom/asset.extent;
    let right,up,back;
    if(axis==='x'){right=[0,1,0];up=[0,0,1]}
    else if(axis==='y'){right=[1,0,0];up=[0,0,1]}
    else if(axis==='z'){right=[1,0,0];up=[0,1,0]}
    else{
      const lift=Math.sqrt(1-tilt*tilt);
      right=[Math.cos(angle),-Math.sin(angle),0];
      up=[-Math.sin(angle)*tilt,-Math.cos(angle)*tilt,lift];
      // The flat view draws the surfaces facing its depth axis, seen mirrored left to right.
      // A real camera on that side sees the same surfaces, unmirrored.
      back=[Math.sin(angle)*lift,Math.cos(angle)*lift,tilt];
    }
    back??=[right[1]*up[2]-right[2]*up[1],right[2]*up[0]-right[0]*up[2],right[0]*up[1]-right[1]*up[0]];
    const center=asset.center.map((value,i)=>value+(right[i]*panX-up[i]*panY)/scale);
    const position=center.map((value,i)=>value+back[i]*asset.extent*4);
    const three=([x,y,z])=>[x,z,-y];
    const ratio=window.devicePixelRatio||1;
    return {position:three(position),target:three(center),up:three(up),orthoHeight:height/scale,
      near:asset.extent/1000,far:asset.extent*10,size:[width*ratio,height*ratio]};
  }

  function cyclesView(target){
    const spec=rigLayer.hidden?legacyViewSpec(target):rigEditor.viewSpec();
    if(!spec)return null;
    const clip=timeline.asset===target.asset?timeline.clip:null;
    if(page==='scene'&&target.view==='animation'&&clip){
      spec.time=Math.max(0,(timeline.frame-clip.start)/clip.fps);
      if(clip.name!=='Scene animation')spec.clip=clip.name;
    }
    return spec;
  }

  function syncCyclesButton(){
    const target=chat();
    const animation=page==='scene'&&target.view==='animation';
    cyclesButton.hidden=!(page==='scene'&&target.view==='main')&&!animation;
    cyclesButton.disabled=!target.asset||!!cyclesRender?.running||(animation&&target.animationRendered);
    renderMenu.hidden=cyclesButton.hidden&&renderActions.hidden;
    if(renderMenu.hidden)closePopovers();
  }

  function showCycles(mode,text){
    cyclesOverlay.hidden=false;
    cyclesOverlay.toggleAttribute('data-busy',mode==='busy');
    cyclesBusy.hidden=mode!=='busy';
    cyclesError.hidden=mode!=='error';
    cyclesImage.hidden=mode!=='done';
    cyclesSave.hidden=mode!=='done';
    if(mode!=='done')cyclesImage.removeAttribute('src');
    if(mode==='busy'){cyclesProgress.textContent=text;cyclesCaption.textContent=''}
    if(mode==='error'){cyclesError.textContent=text;cyclesCaption.textContent='Cycles render'}
  }

  function cancelCycles(){
    const state=cyclesRender;
    if(!state?.running||state.cancelled)return;
    state.cancelled=true;
    cyclesProgress.textContent='Cancelling…';
    invoke('stop_scene',{jobId:state.id}).catch(error=>console.warn('Could not cancel the render',error));
  }

  function closeCycles(){
    cancelCycles();
    cyclesRender=null;
    cyclesOverlay.hidden=true;
    cyclesImage.removeAttribute('src');
    syncCyclesButton();
  }

  cyclesButton.onclick=async()=>{
    if(!cyclesRender?.running&&chat().asset&&!await diskAllows())return;
    const target=chat(),asset=target.asset;
    if(!asset||cyclesRender?.running)return;
    const view=cyclesView(target);
    if(!view){showCycles('error','The viewport is not ready to render yet.');return}
    // Unsaved joint poses exist only in the viewport's GLB, as for export.
    const native=Object.keys(target.pose).length?null:asset.native??null;
    const glb=native?null:sceneData(target);
    const state={target,id:'cycles-'+crypto.getRandomValues(new Uint32Array(3)).join('-'),running:true,cancelled:false,result:null};
    cyclesRender=state;
    showCycles('busy','Rendering in Blender (Cycles)…');
    syncCyclesButton();
    const progress=new Channel(event=>{
      if(cyclesRender===state&&!state.cancelled&&event.kind==='render_progress'&&event.samples)
        cyclesProgress.textContent='Rendering in Blender (Cycles) · '+event.samples+' samples';
    });
    try{
      const result=await invoke('render_viewport',{jobId:state.id,progress,native,glb,view});
      if(cyclesRender!==state)return;
      state.result=result;
      showCycles('done');
      cyclesImage.src='data:image/png;base64,'+result.base64;
      cyclesImage.alt='Cycles render of '+target.title;
      cyclesCaption.textContent='Cycles render · '+result.device+' · '+Number(result.seconds).toFixed(1)+' s';
      cyclesCaption.title=result.width+' × '+result.height+' · '+result.samples+' samples · '
        +(result.lighting==='studio'?'neutral studio light':'scene lights')+(result.camera?' · '+result.camera:'');
    }catch(error){
      if(cyclesRender===state)showCycles('error',state.cancelled?'Render cancelled.':String(error?.message??error));
    }finally{
      state.running=false;
      syncCyclesButton();
    }
  };
  find('[data-cycles-cancel]').onclick=cancelCycles;
  find('[data-cycles-close]').onclick=closeCycles;
  cyclesSave.onclick=async()=>{
    const state=cyclesRender;
    if(!state?.result)return;
    cyclesSave.disabled=true;
    try{
      if(await invoke('save_viewport_render',{base64:state.result.base64})&&cyclesRender===state)cyclesSave.textContent='Saved';
    }catch(error){
      if(cyclesRender===state)cyclesCaption.textContent=String(error?.message??error);
    }finally{
      cyclesSave.disabled=false;
      setTimeout(()=>{cyclesSave.textContent='Save PNG…'},1600);
    }
  };
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||cyclesOverlay.hidden||page!=='scene'||root.querySelector('dialog[open]')||!menu.hidden)return;
    event.preventDefault();
    if(cyclesRender?.running)cancelCycles();
    else closeCycles();
  },true);

  // Live Cycles: the "Cycles (live)" shading keeps one Blender worker rendering the current view.
  // Its image sits over the viewport canvas, which still takes orbit, pan, zoom and selection.
  const liveLayer=find('[data-cycles-live]');
  const liveImage=find('[data-cycles-live-image]');
  const liveStatus=find('[data-cycles-live-status]');

  // While agents work, Live Cycles renders the newest checkpoint (it has the native scene).
  function cyclesAsset(target){
    return target.job?.checkpoint?.native?target.job.checkpoint:target.asset;
  }

  function liveWanted(target){
    return page==='scene'&&target.shading==='cycles'&&!!cyclesAsset(target)&&(
      (target.view==='main'&&target.display!=='Mesh')||(target.view==='animation'&&!target.animationRendered));
  }

  function liveScene(target){
    const asset=cyclesAsset(target);
    if(asset!==target.asset)return {native:asset.native,glb:null};
    const native=Object.keys(target.pose).length?null:target.asset.native??null;
    return {native,glb:native?null:sceneData(target)};
  }

  function syncLive(){
    const target=chat();
    if(!liveWanted(target)){stopLive();return}
    const state=liveCycles;
    if(!state){startLive(target);return}
    // A finished job hands over the checkpoint Cycles already renders as a new object: same revision, no reload.
    const asset=cyclesAsset(target);
    const same=state.asset===asset||(!!asset?.revision&&asset.revision===state.asset?.revision);
    if(state.target!==target||!same||state.pose!==target.pose)reloadLive(state,target);
  }

  async function startLive(target){
    const state={target,asset:cyclesAsset(target),pose:target.pose,session:null,seq:0,view:'',timer:0,sent:0,device:''};
    // Agents can commit faster than Blender reloads: one reload runs and only the newest scene waits.
    state.reload=FabricLive.reloadQueue(scene=>{
      if(liveCycles!==state)return Promise.resolve();
      liveStatus.textContent='Cycles · '+(state.device||'Blender')+' · updating the scene…';
      return invoke('live_cycles_reload',{session:state.session,...scene})
        .then(()=>scheduleLiveCamera(true))
        .catch(error=>failLive(state,String(error?.message??error)));
    });
    liveCycles=state;
    clearTimeout(liveLayer.noticeTimer);
    liveLayer.hidden=false;
    liveLayer.removeAttribute('data-error');
    liveImage.hidden=true;
    liveImage.removeAttribute('src');
    liveStatus.textContent='Cycles · starting Blender…';
    const events=new Channel(event=>liveEvent(state,event));
    try{
      const session=await invoke('live_cycles_start',{events,...liveScene(target)});
      if(liveCycles!==state){invoke('live_cycles_stop',{session}).catch(()=>{});return}
      state.session=session;
      scheduleLiveCamera(true);
    }catch(error){failLive(state,String(error?.message??error))}
  }

  function reloadLive(state,target){
    Object.assign(state,{target,asset:cyclesAsset(target),pose:target.pose});
    if(state.session===null){stopLive();startLive(target);return}
    state.reload(liveScene(target));
  }

  function stopLive(){
    const state=liveCycles;
    if(!state)return;
    liveCycles=null;
    clearTimeout(state.timer);
    liveLayer.hidden=true;
    liveImage.hidden=true;
    liveImage.removeAttribute('src');
    liveStatus.textContent='';
    if(state.session!==null)invoke('live_cycles_stop',{session:state.session}).catch(error=>console.warn('Could not stop live Cycles',error));
  }

  // Blender fails or stops: return to the normal viewport and say why for a few seconds.
  function failLive(state,message){
    if(liveCycles!==state)return;
    stopLive();
    if(state.target.shading==='cycles'){state.target.shading='studio';saveWorkspace()}
    liveLayer.hidden=false;
    liveLayer.setAttribute('data-error','');
    liveStatus.textContent=message+' Showing the Studio viewport.';
    liveLayer.noticeTimer=setTimeout(()=>{
      if(!liveCycles){liveLayer.hidden=true;liveLayer.removeAttribute('data-error');liveStatus.textContent=''}
    },9000);
    if(chat()===state.target)syncViewport();
  }

  // Coalesce redraws: send the newest camera at most every 80 ms, and only when it changed.
  function scheduleLiveCamera(force){
    const state=liveCycles;
    if(!state||state.session===null)return;
    if(force)state.view='';
    if(state.timer)return;
    state.timer=setTimeout(()=>{
      state.timer=0;
      if(liveCycles!==state)return;
      const view=cyclesView(state.target);
      const key=view&&JSON.stringify(view);
      if(!view||key===state.view)return;
      state.view=key;
      state.sent=performance.now();
      if(state.device)liveStatus.textContent='Cycles · '+state.device+' · rendering…';      invoke('live_cycles_camera',{session:state.session,seq:++state.seq,view})
        .catch(error=>failLive(state,String(error?.message??error)));
    },Math.max(0,state.sent+80-performance.now()));
  }

  function liveEvent(state,event){
    if(liveCycles!==state)return;
    const device='Cycles · '+(event.device||state.device||'Blender');
    if(event.kind==='ready'||event.kind==='reloaded'){
      state.device=event.device;
      liveStatus.textContent=device+' · rendering…';
    }else if(event.kind==='restarted'){
      liveStatus.textContent=device+' · restarting Blender for the new view…';
    }else if(event.kind==='samples'){
      liveStatus.textContent=device+' · '+event.samples+' samples';
    }else if(event.kind==='frame'){
      liveImage.src='data:'+event.mime+';base64,'+event.base64;
      liveImage.hidden=false;
      liveLayer.removeAttribute('data-error');
      const final=event.pass+1>=event.passes;
      liveStatus.textContent=device+' · '+(final?event.samples+' samples':event.pass===0?'preview':'refining…')
        +(event.reduced?' · preview lowered for speed':'');
      liveStatus.title=event.width+' × '+event.height+' · '+event.seconds.toFixed(2)+' s';
    }else if(event.kind==='error'){
      liveLayer.setAttribute('data-error','');
      liveStatus.textContent=device+' · '+event.message;
    }else if(event.kind==='exit'&&event.message){
      failLive(state,event.message);
    }
  }

  const timeline=new FabricAnimation(find('[data-view-animation]'),{
    counter:find('[data-animation-counter]'),
    toolbar:animationToolbar,
    seek:(clip,time)=>{
      chat().animationClip=clip;
      rigEditor.seekAnimation(clip,time);
    },
    cameras:index=>rigEditor.setPreviewCamera(index),
    save:async edits=>{
      const target=chat();
      const error=await applySceneEdits(target,edits);
      if(chat()===target&&target.view==='animation')timeline.status.textContent=error||'Keyframes saved.';
    }
  });
  timeline.picker.addEventListener('change',()=>syncRenderedView(chat(),page==='scene'&&chat().view==='animation'));
  // The Simulate list (simulate.js): Bake/Rebake/Clear are viewer edits, so
  // each is one step of the history; Play shows the baked clip on the timeline.
  const simulations=new FabricSimulate(find('[data-simulations]'),{
    // One user operation of the project's history (user_ops.rs), so Undo takes it back.
    run:async(name,op)=>{
      const target=chat();
      if(!target.sceneLoaded||!target.asset||target.busy)return;
      const before=snapshot(target);
      target.busy=true;
      target.status=(op==='bake'?'Baking ':'Clearing ')+name+'…';
      renderChat();
      let error='';
      try{
        const result=await invoke('scene_user_ops',{data:before.asset.glb,native:before.asset.native??null,
          title:target.title,conversation:target.sceneId,edits:[{action:'simulate',name,op}]});
        const failed=result?.failed?.find?.(entry=>entry.name===name);
        if(failed)throw new Error(failed.error??'The simulation could not be '+(op==='bake'?'baked.':'cleared.'));
        target.asset=centerAsset(result);
        target.pose=FabricRigGLB.transferPose(before.asset.glb,target.asset?.glb,before.pose);
        remember(target,before);
        target.status='';
      }catch(caught){error=target.status=String(caught?.message??caught)}
      finally{
        target.busy=false;
        saveWorkspace(true);
        if(chat()===target){
          renderChat();
          if(target.view==='animation')timeline.status.textContent=error||(op==='bake'?name+' baked.':name+' cleared.');
        }else saveAndUnloadInactive(target);
      }
    },
    play:clip=>{
      const index=timeline.items.findIndex(item=>item.name===clip);
      if(index<0)return;
      timeline.select(String(index));
      chat().animationClip=clip;
      refreshDropdown(timeline.picker);
      syncRenderedView(chat(),true);
      timeline.play.focus();
    },
  });
  function syncSimulations(target,animation){
    simulations.render(animation?target.asset:null,target.busy||!target.sceneLoaded,
      timeline.asset===target.asset?(timeline.items??[]):[]);
  }

  // Blender's polygons for the Mesh display and Edit Mode, fetched per mesh version when a view
  // needs them (polygon-store.js, scene.rs mesh_polygons): scene results carry only counts and keys.
  const polygonStore=FabricPolygonStore.createPolygonStore({fetch:names=>{
    const shown=rigEditor.asset,current=chat()?.asset;
    const asset=shown?.native?shown:current?.native&&current.glb===shown?.glb?current:shown;
    if(!asset?.native&&!asset?.glb)return Promise.reject(new Error('There is no scene to describe.'));
    return invoke('mesh_polygons',{data:asset.native?null:asset.glb,native:asset.native??null,names,conversation:chat()?.sceneId??null});
  }});
  const rigEditor=new window.FabricNativeViewport(rigLayer);
  // The UI preview harness (tools/ui-preview) drives the viewer in its checks; the app has no such page.
  if(window.__preview)window.__preview.viewer=rigEditor;

  const topologyLoads=new WeakSet();
  async function refreshTopology(target){
    const asset=target.asset;
    if(!target.sceneLoaded||target.job||!asset?.native||!asset.meshes.some(mesh=>!mesh.edge_masks||!mesh.polygon_arities)||topologyLoads.has(asset))return;
    topologyLoads.add(asset);
    try{
      const updated=await invoke('edit_scene',{sceneId:target.sceneId,data:asset.glb,native:asset.native,edits:[],title:target.title});
      if(target.asset!==asset||!updated.meshes?.every(mesh=>Array.isArray(mesh.edge_masks)))return;
      target.asset=centerAsset({...asset,meshes:updated.meshes});
      saveWorkspace();
      if(chat()===target)syncViewport();
    }catch(error){
      console.warn('Could not load polygon edges',error);
    }
  }

  // The toolbar's Object/Edit mode toggle and, in Edit Mode, its select modes and proportional editing.
  const editTools={mode:find('[data-edit-mode]'),options:find('[data-edit-options]'),
    selects:[...all('[data-select-mode]')],tools:[...all('[data-edit-tool]')],proportional:find('[data-proportional]'),falloff:find('[data-falloff]'),
    connected:find('[data-proportional-connected]'),picks:[...all('[data-edit-pick]')]};
  function syncEditTools(){
    const edit=rigEditor.editMode,target=chat();
    if(!edit||!editTools.mode)return;
    const on=!!edit.active;
    const can=page==='scene'&&target.view==='main'&&!rigLayer.hidden&&target.selection.length===1
      &&target.display!=='Skeleton'&&(!target.busy||liveEditing(target));
    editTools.mode.disabled=!on&&!can;
    editTools.mode.textContent=on?'Edit mode':'Object mode';
    editTools.mode.setAttribute('aria-pressed',String(on));
    editTools.mode.title=on?'Back to Object mode (Tab)':can?'Edit the selected mesh\'s vertices (Tab)':'Select one mesh to edit its vertices (Tab)';
    editTools.options.hidden=!on;
    toolStrip.toggleAttribute('data-editing',on);
    // Select, Box, Circle and Move/Rotate/Scale are one choice, as in Blender's toolbar: the box
    // tool is Object mode's (setBoxMode), the circle Edit Mode's C until it is put away.
    const box=boxButton.getAttribute('aria-pressed')==='true',circle=edit.picking?.kind==='circle';
    for(const button of editTools.tools)button.setAttribute('aria-pressed',String(edit.tool===button.dataset.editTool&&!(button.dataset.editTool==='select'&&(box||circle))));
    for(const button of editTools.picks)button.setAttribute('aria-pressed',String(button.dataset.editPick==='box'?box:circle));
    for(const button of editTools.selects)button.setAttribute('aria-pressed',String(edit.selectMode===button.dataset.selectMode));
    editTools.proportional.setAttribute('aria-pressed',String(edit.proportional.on));
    editTools.falloff.value=edit.proportional.type;
    editTools.falloff.disabled=!edit.proportional.on;
    editTools.connected.checked=edit.proportional.connected;
    editTools.connected.disabled=!edit.proportional.on;
    scheduleKeyHints();
  }
  // Toolbar clicks hand focus back to the 3D view, so Tab and the other keys keep working there.
  const backToView=()=>rigEditor.canvas.focus({preventScroll:true});

  // ---- Floating viewport panels --------------------------------------------
  // The tool strip and the view header float over the 3D view. They never take the focus
  // from it (Edit Mode's keys need the canvas focused): a press on their buttons does not
  // focus the button, and a changed select, slider or checkbox hands the focus back.
  // Their containers let pointer events through, so orbiting works right up to their edges.
  // Popovers (light, render, proportional falloff) close on a press outside, on choosing an
  // action, or on Escape while the focus is inside them.
  function closePopovers(except){
    for(const toggle of all('[data-popover-toggle]')){
      const popover=document.getElementById(toggle.dataset.popoverToggle);
      if(!popover||popover===except||popover.contains(except??null))continue;
      popover.hidden=true;
      toggle.setAttribute('aria-expanded','false');
    }
  }
  function closeOverflow(){
    viewportHeader.removeAttribute('data-open');
    find('[data-header-overflow]').setAttribute('aria-expanded','false');
  }
  for(const panel of [toolStrip,viewportHeader]){
    panel.addEventListener('mousedown',event=>{if(event.button===0&&event.target.closest?.('button'))event.preventDefault()});
    panel.addEventListener('change',event=>{if(!event.target.closest?.('[data-popover]'))backToView()});
    panel.addEventListener('click',event=>{
      const button=event.target.closest?.('button');
      if(!button||button.disabled)return;
      const popover=button.closest('[data-popover]');
      if(popover&&!button.hasAttribute('aria-haspopup')){closePopovers();closeOverflow()}
    });
  }
  for(const toggle of all('[data-popover-toggle]')){
    toggle.addEventListener('click',()=>{
      const popover=document.getElementById(toggle.dataset.popoverToggle);
      const open=popover.hidden;
      closePopovers(open?popover:undefined);
      popover.hidden=!open;
      toggle.setAttribute('aria-expanded',String(open));
    });
  }
  find('[data-header-overflow]').addEventListener('click',()=>{
    const open=!viewportHeader.hasAttribute('data-open');
    viewportHeader.toggleAttribute('data-open',open);
    find('[data-header-overflow]').setAttribute('aria-expanded',String(open));
    if(!open)closePopovers();
  });
  document.addEventListener('pointerdown',event=>{
    const target=event.target;
    if(menu.contains(target))return;
    // In the "⋯" menu a popover opens in place; closing it there would move the item under the pointer.
    const inMenu=viewportHeader.hasAttribute('data-compact')&&viewportHeader.contains(target);
    if(!target.closest?.('.viewport-popover-anchor')&&!inMenu)closePopovers();
    if(!viewportHeader.contains(target))closeOverflow();
  },true);
  for(const popover of all('[data-popover]')){
    popover.addEventListener('keydown',event=>{
      if(event.key!=='Escape')return;
      event.preventDefault();
      event.stopPropagation();
      closePopovers();
      backToView();
    });
    // A slider or checkbox in a popover keeps the popover open; leaving it hands the focus back.
    popover.addEventListener('change',event=>{if(event.target.type!=='range')backToView()});
    popover.addEventListener('pointerup',event=>{if(event.target.type==='range')backToView()});
  }
  // A narrow viewport (under 700 px) folds the header into its "⋯" menu.
  const compactHeader=()=>{
    const compact=stage.clientWidth>0&&stage.clientWidth<700;
    viewportHeader.toggleAttribute('data-compact',compact);
    if(!compact)closeOverflow();
  };
  if(window.ResizeObserver)new ResizeObserver(compactHeader).observe(stage);
  window.addEventListener('resize',compactHeader);
  compactHeader();
  if(editTools.mode){
    editTools.mode.onclick=()=>{
      const edit=rigEditor.editMode,target=chat();
      if(edit.active)edit.leave();
      else{
        const reason=edit.enter(target.selection[0]);
        if(reason){target.status=reason;markMentions(find('[data-work-status]'),target.status)}
      }
      syncEditTools();backToView();
    };
    for(const button of editTools.tools)button.onclick=()=>{
      const edit=rigEditor.editMode;
      setBoxMode(false);
      if(edit.picking?.kind==='circle')edit.stopPicking();
      edit.setTool(button.dataset.editTool);syncEditTools();backToView();
    };
    // Box: the box tool (every left drag a box) on Select; Circle: C, until pressed again or put away.
    for(const button of editTools.picks)button.onclick=()=>{
      const edit=rigEditor.editMode;
      if(!edit.active)return;
      const circle=edit.picking?.kind==='circle';
      if(edit.picking)edit.stopPicking();
      if(button.dataset.editPick==='box'){
        const on=boxButton.getAttribute('aria-pressed')!=='true';
        setBoxMode(on);
        if(on&&edit.tool!=='select')edit.setTool('select');
      }else{
        setBoxMode(false);
        if(!circle)edit.startPicking('circle');
      }
      edit.editor.onEditMode?.(true,edit.active.name);
      backToView();
    };
    for(const button of editTools.selects)button.onclick=()=>{rigEditor.editMode.setSelectMode(button.dataset.selectMode);backToView()};
    editTools.proportional.onclick=()=>{const p=rigEditor.editMode.proportional;p.on=!p.on;rigEditor.editMode.editor.onEditMode?.(true,rigEditor.editMode.active?.name);backToView()};
    editTools.falloff.onchange=()=>{rigEditor.editMode.proportional.type=editTools.falloff.value;syncEditTools();backToView()};
    editTools.connected.onchange=()=>{rigEditor.editMode.proportional.connected=editTools.connected.checked;syncEditTools();backToView()};
  }

  function syncViewport(){
    const target=chat();
    if(nativeOnly){
      cancelBox();stopLive();loadVideo(null);
      if(rigEditor.asset||rigEditor.target||rigEditor.model||rigEditor.loading||rigEditor.busy)rigEditor.unload();
      rigLayer.hidden=true;canvas.hidden=true;find('.viewport-surface').hidden=true;
      syncExportButton(target);syncActivity(target);return;
    }
    renderObjects();
    syncEditTools();
    syncExportButton(target);
    const hasPose=Object.keys(target.pose).length>0;
    const editing=page==='scene'&&target.view==='main';
    moveQueue.resume(target);
    movesStatus.hidden=!editing||moveQueue.idle(target);
    const animation=page==='scene'&&target.view==='animation';
    const rendered=animation&&target.animationRendered;
    stage.toggleAttribute('data-box-mode',editing&&boxButton.getAttribute('aria-pressed')==='true');
    const preview=animation&&target.asset?.glb&&target.asset!==unavailableRig;
    const posing=editing&&!target.job&&target.asset?.bones?.length>0&&target.asset!==unavailableRig
      && (target.display==='Skeleton'||(hasPose&&target.display!=='Mesh'));
    if(editing&&!activePlacement(target))refreshTopology(target);
    if(!editing&&pointMode)setPointMode(false);
    showPins();
    // Agent work keeps the shaded view: the last scene with a GLB stays textured until a newer one arrives.
    // Mesh display draws that GLB's real topology too; only geometry-only drafts use the flat view.
    const shaded=displayedAsset(target);
    const texturedAsset=editing&&!showingDraft(target)&&hasShadedScene(shaded)&&shaded!==unavailableRig;
    const placing=editing&&activePlacement(target);
    const showRig=!placing&&((preview&&(!rendered||timeline.asset!==target.asset))||posing||texturedAsset);
    find('[data-place-layer]').hidden=!!placing||!editing||!target.sceneLoaded||target.busy
      ||!target.asset?.glb||!target.asset.meshes.some(mesh=>target.selection.includes(mesh.name));
    find('[data-layer-placement]').hidden=!placing;
    toolStrip.hidden=!editing;
    toolStrip.toggleAttribute('data-placing',!!placing);
    // Display mode is a 3D Editor view setting (Mesh, and Skeleton for posing there).
    displayControl.hidden=!editing;
    stage.toggleAttribute('data-placing',!!placing);
    const shadingButton=dropdownButtons.get(shadingControl);
    if(shadingButton)shadingButton.hidden=!editing&&!animation;
    shadingControl.disabled=rendered||!displayedAsset(target)||(editing&&target.display==='Mesh');
    lightControl.hidden=!editing&&!animation;
    lightSlider.disabled=shadingControl.disabled||viewportLook(target).style==='unlit'||target.shading==='cycles';
    lightSlider.value=target.lightIntensity;
    lightSlider.setAttribute('aria-valuetext',target.lightIntensity+'%');
    lightValue.value=target.lightIntensity+'%';
    shadingControl.value=availableShading(target.shading);
    refreshDropdown(shadingControl);
    textureButton.hidden=!editing&&!animation;
    textureButton.disabled=rendered||(animation?!preview:!displayedAsset(target));
    textureButton.setAttribute('aria-pressed',String(target.textures));
    if(!preview || (timeline.asset&&timeline.asset!==target.asset)){
      timeline.clear(preview?'Opening animation preview…':animation&&target.asset===unavailableRig
        ?'Animation preview unavailable.':'No animation clips');
      refreshDropdown(timeline.picker);
    }
    const firstPreview=showRig&&texturedAsset&&!posing&&!rigEditor.model&&shaded.meshes?.length
      &&shaded.meshes.reduce((total,mesh)=>total+(mesh.faces?.length??0),0)<=50000;
    const shadedVisible=showRig&&!firstPreview;
    if(boxDrag&&(!editing||boxDrag.chat!==target||boxDrag.canvas!==(shadedVisible?rigEditor.canvas:canvas))){
      cancelBox();
    }
    if(objectPick&&!editing)stopObjectPick();
    canvas.hidden=shadedVisible||rendered;
    find('.viewport-surface').hidden=shadedVisible||rendered;
    rigLayer.hidden=!shadedVisible;
    if(showRig){
      const asset=animation||posing?target.asset:shaded;
      rigEditor.show(asset,{
        pose:asset===target.asset&&(animation||target.display!=='Mesh')?target.pose:{},selection:animation?[]:target.selection,display:animation?'Textured':target.display,
        textures:target.textures,look:viewportLook(target),animation,
        deletedObjects:[...(target.deletedObjects??[]),...(target.hiddenObjects??[])],overrides:animation?null:moveQueue.overrides(target),
        previewFirst:!!firstPreview,locked:animation||(target.busy&&!liveEditing(target))||!target.sceneLoaded,
        axis:Number(poseAxis.value),mode:poseMode.value,cameraAxis:target.axis,
        live:!!target.job,liveEdits:liveEditing(target),follow:!!target.job&&followAgent,
        // A scene the user brought back (undo, redo, restore, their own Blender): Edit Mode moves onto it at once.
        userScene:!!target.userScene&&target.userScene===target.asset,sceneKey:target.sceneId
      });
      if(animation)pointer.hidden=true;
      else if(firstPreview)draw();
      else drawRigPointer();
    }else{
      rigEditor.hide();
      if(page==='scene'&&!rendered)draw();
    }
    find('[data-pose-controls]').hidden=!posing||(target.display!=='Skeleton'&&!hasPose);
    poseMode.disabled=poseAxis.disabled=target.busy||target.display!=='Skeleton';
    refreshDropdown(poseMode);
    refreshDropdown(poseAxis);
    resetTransforms.disabled=!target.sceneLoaded||target.busy||!hasPose;
    syncActivity(target);
    syncRenderedView(target,animation);
    syncSimulations(target,animation);
    if(cyclesRender&&cyclesRender.target!==target)closeCycles();
    syncCyclesButton();
    syncLive();
  }

  lightSlider.oninput=()=>{
    chat().lightIntensity=Number(lightSlider.value);
    syncViewport();
    saveWorkspace();
  };

  shadingControl.onchange=()=>{
    chat().shading=shadingControl.value;
    syncViewport();
    saveWorkspace();
  };

  textureButton.onclick=()=>{
    chat().textures=!chat().textures;
    syncViewport();
    saveWorkspace();
  };
  undoButton.onclick=()=>traverseHistory(true);
  // The whole history (right-click Undo): every restore point, newest first, with its position in
  // the project's history; choosing one goes back to it.
  undoButton.oncontextmenu=event=>{
    event.preventDefault();
    const target=chat(),points=FabricSceneActions.points(target).slice(0,40);
    if(!points.length)return;
    showMenu(undoButton,points.map(point=>({label:point.name.replace(/^Before: /,'Before ')+(point.position!==null?'  ·  #'+point.position:''),
      title:point.scene,disabled:target.busy,run:()=>restoreScene(target,point.id)})),{anchor:true,label:'Scene history'});
  };
  redoButton.onclick=()=>traverseHistory(false);
  // ---- History panel (history-panel.js): the steps as a Git-like log, newest first ------------
  const historyToggle=find('[data-history-toggle]');
  const historyElement=find('[data-history-panel]');
  // A small picture of each scene, taken when it is on screen (cached on its step; the first
  // scene's on the conversation): the panel shows what a step left without opening it.
  // A small picture of the viewport, read back and encoded off the commit path (Nov 26: a delete on a
  // heavy scene spent 1.3 s here, synchronously, on every commit): the readback goes through
  // createImageBitmap and the encoding through an OffscreenCanvas blob, each yielding.
  async function viewportThumb(){
    if(!rigEditor.renderer||rigLayer.hidden)return null;
    try{
      rigEditor.render();
      const source=rigEditor.canvas,width=source.width,height=source.height;
      if(!width||!height)return null;
      const side=Math.min(width,height),size=72;
      if(typeof OffscreenCanvas==='function'&&typeof createImageBitmap==='function'){
        const bitmap=await createImageBitmap(source,(width-side)/2,(height-side)/2,side,side,{resizeWidth:size,resizeHeight:size,resizeQuality:'medium'});
        const canvas=new OffscreenCanvas(size,size);
        canvas.getContext('2d').drawImage(bitmap,0,0);
        bitmap.close?.();
        const blob=await canvas.convertToBlob({type:'image/webp',quality:.62});
        return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob)});
      }
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=size;
      canvas.getContext('2d').drawImage(source,(width-side)/2,(height-side)/2,side,side,0,0,size,size);
      return canvas.toDataURL('image/webp',.62);
    }catch{return null}
  }
  // Only while the History panel is open (opening it takes the current step's picture), when the
  // page is idle.
  let historyThumbTimer=0,historyThumbIdle=0;
  function scheduleHistoryThumb(target){
    clearTimeout(historyThumbTimer);
    if(historyThumbIdle&&window.cancelIdleCallback)cancelIdleCallback(historyThumbIdle);
    if(historyElement.hidden)return;
    historyThumbTimer=setTimeout(()=>{
      const idle=window.requestIdleCallback??(run=>setTimeout(run,0));
      historyThumbIdle=idle(async()=>{
        historyThumbIdle=0;
        const ready=()=>chat()===target&&target.view==='main'&&target.asset&&rigEditor.asset===target.asset&&!target.job&&!historyElement.hidden;
        if(!ready())return;
        const {line,head}=FabricSceneActions.graph(target),node=line[head];
        const holder=node.point??(target.historyRootPoint??={});
        if(holder.thumbOf===node.id&&holder.thumb)return;
        const thumb=await viewportThumb();
        if(!thumb||!ready()||FabricSceneActions.graph(target).line[FabricSceneActions.graph(target).head]!==node)return;
        holder.thumb=thumb;holder.thumbOf=node.id;
        historyPanel.update();
      },{timeout:3000});
    },900);
  }
  const historyPanel=new FabricHistoryPanel.HistoryPanel(historyElement,{
    graph:()=>chat()?.sceneLoaded?FabricSceneActions.graph(chat()):null,
    childrenOf:FabricSceneActions.childrenOf,
    checkout:id=>{
      const target=chat();
      // A run changes the scene step by step: going to another step waits until it ends (as Undo does).
      if(!checkoutHistory(target,id)&&target.busy){target.status='Wait for the current work to finish, or stop it, to go to another step.';renderChat()}
      historyPanel.update();
    },
    restoreObject:(id,name,replacing)=>restoreObjectFrom(chat(),id,name,replacing),
    menu:(anchor,items)=>showMenu(anchor,items.map(item=>({...item,run:()=>{item.run();historyPanel.update()}})),{anchor:true,label:'History step'}),
    close:()=>setHistoryPanel(false),
    thumb:row=>row.point?(row.point.thumbOf===row.id?row.point.thumb:null):chat().historyRootPoint?.thumb??null,
  });
  let historyShown='';
  function setHistoryPanel(open){
    historyElement.hidden=!open;
    historyToggle.setAttribute('aria-expanded',String(open));
    historyShown='';
    if(open){syncHistoryPanel(true);historyPanel.reveal();historyElement.querySelector('[data-history-list]').focus({preventScroll:true});scheduleHistoryThumb(chat())}
    else if(historyElement.contains(document.activeElement))historyToggle.focus({preventScroll:true});
  }
  // Redrawn when the history changed (not on every render of the chat).
  function syncHistoryPanel(force=false){
    historyToggle.disabled=!chat()?.sceneLoaded||!!chat()?.deleting;
    if(historyElement.hidden)return;
    const target=chat();
    const key=[target.sceneId,target.undo?.length,target.redo?.length,target.offline?.length,target.undo?.at(-1)?.point?.id,
      target.redo?.at(-1)?.point?.id,target.asset===target.undo?.at(-1)?.asset,target.loadingHistory].join('|');
    if(!force&&key===historyShown)return;
    historyShown=key;
    historyPanel.update();
  }
  historyToggle.onclick=()=>setHistoryPanel(historyElement.hidden);
  historyElement.addEventListener('pointerdown',event=>event.stopPropagation());
  document.addEventListener('pointerdown',event=>{
    if(!historyElement.hidden&&!historyElement.contains(event.target)&&!historyToggle.contains(event.target)&&!menu.contains(event.target))setHistoryPanel(false);
  });
  poseMode.onchange=poseAxis.onchange=syncViewport;
  resetTransforms.onclick=()=>{
    const target=chat();
    if(!target.sceneLoaded||target.busy||!Object.keys(target.pose).length)return;
    remember(target);
    target.pose={};
    renderChat();
  };
  root.addEventListener('keydown',event=>{
    if(page!=='scene'||nameDialog.open||event.defaultPrevented||!(event.metaKey||event.ctrlKey)
      ||event.target.closest('textarea,input,select,[contenteditable]'))return;
    const key=event.key.toLowerCase();
    // History: Ctrl+H; on a Mac ⌘Y (Safari's History) or Control+H, since ⌘H hides the app there.
    const historyKey=macHost?(event.metaKey&&key==='y')||(event.ctrlKey&&!event.metaKey&&key==='h'):key==='h';
    if(historyKey&&!event.shiftKey&&!event.altKey){
      event.preventDefault();
      if(chat()?.sceneLoaded)setHistoryPanel(historyElement.hidden);
      return;
    }
    if(['c','x','v'].includes(key)){
      // Text the user selected (chat, activity, anywhere) is copied by the
      // browser. Meshes are copied only from the focused 3D view.
      const target=chat();
      const action=FabricSceneActions.shortcut({key,selectedText:String(getSelection?.()??''),
        viewportFocused:!!(event.target.closest?.('.viewport-panel')||document.activeElement?.closest?.('.viewport-panel')),
        view:target.view,busy:!!(target.busy||target.deleting),selectedMeshes:target.selection?.length??0,
        clipboardMeshes:meshClipboard?.names?.length??0});
      if(!action)return;
      event.preventDefault();
      void runSceneCommand(target,{action,fromKey:true});
    }else if(key==='z'||key==='y'){
      // Scene undo only from the 3D view: with text selected or the chat in
      // use, Ctrl+Z is not a scene command.
      if(!FabricSceneActions.shortcut({key,selectedText:String(getSelection?.()??''),
        // In Edit Mode the page itself (nothing focused) is the 3D view too, as Edit Mode's keys treat it.
        viewportFocused:!!(event.target.closest?.('.viewport-panel')||document.activeElement?.closest?.('.viewport-panel')
          ||rigEditor.editMode?.active&&(!document.activeElement||document.activeElement===document.body))}))return;
      event.preventDefault();
      traverseHistory(key==='z'&&!event.shiftKey);
    }
  });

  const promptHighlight=find('.prompt-highlight');
  const syncPromptScroll=()=>{promptHighlight.scrollTop=input.scrollTop};
  input.addEventListener('scroll',syncPromptScroll);
  function resizePrompt(){
    const log=find('.transcript');
    const nearBottom=log.scrollHeight-log.clientHeight-log.scrollTop<24;
    markMentions(promptHighlight,input.value+'\n');
    syncMentionHint();
    input.style.height='auto';
    const limit=Math.min(160,Math.max(68,find('.chat').clientHeight*.27));
    input.style.overflowY='hidden';
    const contentHeight=input.scrollHeight+2;
    input.style.height=Math.min(contentHeight,limit)+'px';
    input.style.overflowY=contentHeight>limit?'auto':'hidden';
    promptHighlight.style.width=input.clientWidth+2+'px';
    syncPromptScroll();
    if(nearBottom)log.scrollTop=log.scrollHeight;
  }
  new ResizeObserver(resizePrompt).observe(find('.chat'));

  const transcriptRows=new FabricTranscript();
  async function decodeChatImage(result,prompt,stem='Concept-'+Date.now()){
    const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[result.mime];
    if(!ext)throw new Error('The provider returned an unsupported image type.');
    const file=new File([FabricRigGLB.decode(result.base64)],stem+'.'+ext,{type:result.mime});
    const url=URL.createObjectURL(file);
    try{
      const image=new Image();
      image.src=url;
      await image.decode();
      const width=image.naturalWidth,height=image.naturalHeight;
      const requested=result.requested_size;
      return {file,prompt,width,height,otherSize:requested&&requested!==width+'x'+height?requested:null};
    }catch{throw new Error('The provider returned an unreadable image.')}
    finally{URL.revokeObjectURL(url)}
  }

  const remoteImages=new Map(),runtimeRecoveries=new WeakMap();
  function remoteChatImage(target,node,turn){
    if(!window.__fabricEmbedded)return null;
    const holder=document.createElement('span');
    holder.className='remote-chat-image';holder.dataset.remoteImage='';
    const load=async(retry=false)=>{
      await Promise.resolve(); // The transcript inserts this holder after rendering Markdown.
      if(!holder.isConnected)return;
      holder.replaceChildren();
      const status=document.createElement('span');status.className='hint';status.setAttribute('role','status');
      status.textContent='Loading reference image…';holder.append(status);
      try{
        let entry=target.library?.find(item=>item.source===node.source&&item.file instanceof Blob);
        if(!entry){
          if(retry)remoteImages.delete(node.source);
          if(!remoteImages.has(node.source))remoteImages.set(node.source,invoke('fabric_resolve_image',{url:node.source,retry}));
          const result=await remoteImages.get(node.source);
          const decoded=await decodeChatImage(result,node.alt||'Reference image');
          entry=libraryAddView(target,result,{title:node.alt||result.name||'Reference image',origin:'fetched',
            source:node.source,sourcePage:result.sourcePage??null,message:target.messages.indexOf(turn),approved:false});
          if(!entry)throw new Error('The image could not be retained.');
          entry.width=decoded.width;entry.height=decoded.height;
          saveWorkspace(true);renderConversations();
        }
        if(!holder.isConnected)return;
        holder.replaceChildren();
        appendChatImage(holder,target,{file:entry.file,prompt:node.alt||entry.name||'Reference image',source:node.source,sourcePage:entry.sourcePage});
      }catch(error){
        if(!holder.isConnected)return;
        status.textContent='Reference image unavailable · '+String(error);
        const retryButton=document.createElement('button');retryButton.type='button';retryButton.textContent='Retry';retryButton.onclick=()=>void load(true);
        const source=document.createElement('a');source.textContent='Open source';source.dataset.externalHref=node.source;source.tabIndex=0;source.setAttribute('role','link');
        holder.append(retryButton,source);
      }
    };
    void load();
    return holder;
  }
  function recoverRuntimeImages(target){
    if(!window.__fabricEmbedded||!target||target.busy||target.detailLoaded===false)return Promise.resolve();
    if(runtimeRecoveries.has(target))return runtimeRecoveries.get(target);
    const recovery=(async()=>{
      try{
        const result=await invoke('fabric_recover_runtime_images',{sceneId:target.sceneId});
        if(!chats.includes(target)||target.busy)return;
        let changed=false;
        for(const item of result.images??[]){
          const key=FabricReferences.contentKey(item.base64);
          if(target.library?.some(entry=>entry.key===key))continue;
          const image=await decodeChatImage(item,'Generated image');
          const entry=libraryAddView(target,item,{title:'Generated image',origin:'generated_image',approved:false});
          if(!entry)continue;
          const candidate=target.messages.find(turn=>turn[0]!=='You'&&!turn[3]&&Number.isFinite(turn[2])&&
            turn[2]>=item.createdAt-2000&&turn[2]<=item.createdAt+300_000);
          const stored={...image,file:entry.file};
          if(candidate){candidate[3]=stored;entry.message=target.messages.indexOf(candidate);}
          else{record(target,'Fabric 3D','Recovered generated image',stored);entry.message=target.messages.length-1;}
          changed=true;
        }
        if(changed){await saveWorkspace(true);if(chat()===target)renderChat();}
      }catch(error){console.warn('Could not recover runtime images',error);runtimeRecoveries.delete(target);}
    })();
    runtimeRecoveries.set(target,recovery);
    return recovery;
  }

  async function appendRenderedImages(target,job,outputs){
    await FabricRenderImages.deliver(job,outputs,async output=>{
      const title=output.name||'Scene render';
      const image=await decodeChatImage(output,title,'Render-'+output.id);
      image.kind='render';
      image.renderId=output.id;
      image.review=FabricRenderImages.review(output);
      record(target,'@'+(agents.known(output.agent)?output.agent:job.agent),image.review?title:title+' · '+image.width+' × '+image.height,image);
      if(chat()===target)renderChat();
    });
  }

  function imageResultMessage({width,height,otherSize}){
    return 'Image ready · '+width+' × '+height+(otherSize?' (provider returned a different size than '+otherSize.replace('x',' × ')+')':'');
  }

  function appendChatImage(row, target, {file,prompt,source,sourcePage,kind}){
    const img=document.createElement('img');
    img.className='chat-image';
    img.alt=(source?'Reference image from '+source:(kind==='render'?'Scene render: ':'Generated image: ')+prompt.slice(0,150)).slice(0,300);
    img.src=URL.createObjectURL(file);
    previewThumbnail(img,target,file);
    row.chatImageUrl=img.src;
    img.onerror=async()=>{
      img.onerror=null;
      try{
        const data=await readFile(file,36_000_000);
        const restored=new Blob([FabricRigGLB.decode(data.data)],{type:file.type});
        img.src=URL.createObjectURL(restored);row.chatImageUrl=img.src;
      }catch{img.alt='Image unavailable · '+file.name;img.title='You can continue without this image.'}
    };
    img.onload=()=>{
      const log=row.parentElement;
      if(log&&transcriptPositions.get(transcriptTarget)==null)log.scrollTop=log.scrollHeight;
    };

    row.append(img);
    if(source){
      const credit=document.createElement('p');
      credit.className='chat-image-source';
      credit.textContent='Source: '+source+(sourcePage&&sourcePage!==source?' (found on '+sourcePage+')':'')+'. Private reference for this scene.';
      row.append(credit);
    }
    let actions=null,actionState=null;
    row.refreshImageActions=()=>{
      const state=[target.busy,target.pendingReference,target.pendingReference?.candidates?.length];
      if(actionState&&state.every((value,index)=>value===actionState[index]))return;
      const updated=chatImageActions(target,{file,prompt});
      if(actions)actions.replaceWith(updated);else row.append(updated);
      actions=updated;actionState=state;
    };
    row.refreshImageActions();
  }

  function chatImageActions(target,{file,prompt}){
    const actions=document.createElement('div');
    actions.className='chat-image-actions';
    const use=document.createElement('button');
    use.type='button';
    use.textContent='Use as reference';
    use.disabled=target.busy;
    use.onclick=async()=>{
      try{
        const reference=await fitReference(file);
        if(chat()===target&&!target.busy){
          if(!target.references.some(item=>item.file===reference)){
            if(target.references.length>=6)throw new Error('Use up to six active reference images.');
            const entry=target.library?.find(item=>item.file===file);
            target.references.push({file:reference,source:entry?.source??null});
            libraryApprove(target,file);saveWorkspace(true);renderAttachments();renderComposerActions();
          }
          input.focus();
        }
      }catch(error){
        if(chat()===target){target.status=String(error);renderChat()}
      }
    };
    const exportImage=document.createElement('button');
    exportImage.type='button';
    exportImage.className='image-export';
    exportImage.title='Export image';
    exportImage.setAttribute('aria-label','Export image');
    exportImage.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3m-4 4 4-4 4 4M5 13v7h14v-7"/></svg>';
    exportImage.onclick=async()=>{
      exportImage.disabled=true;
      try{
        if(await invoke('save_generated_image',{base64:(await readFile(file,50_000_000)).data})&&chat()===target){
          target.status='Image exported.';
          markMentions(find('[data-work-status]'),target.status);
        }
      }catch(error){
        if(chat()===target){target.status=String(error);markMentions(find('[data-work-status]'),target.status)}
      }finally{exportImage.disabled=false}
    };
    const pending=target.pendingReference;
    const candidate=pending?.candidates?.find(item=>item.image.file===file);
    // A quick draft: build from it, iterate on it, or make the final reference.
    const draft=!candidate&&target.library?.find(entry=>entry.file===file&&entry.origin==='draft');
    if(draft)actions.append(...draftActions(target,draft),exportImage);
    else if(!candidate)actions.append(use,exportImage);
    else{
      // A proposed view: approve it (or the whole set) from here. The proposal
      // is final, so a running turn only delays the build (see queueApproval).
      const index=pending.candidates.indexOf(candidate),count=pending.candidates.length;
      const choose=(button,label,indices)=>{
        button.type='button';
        button.textContent=label;
        button.disabled=false;
        button.onclick=()=>queueApproval(target,pending,indices);
        return button;
      };
      // The picture's own card never approves: that is the decision above the
      // composer. Saving and exporting stay here.
      void choose;
      actions.append(exportImage);
      // Reject one image of a set; the rest stay for one approval together.
      if(count>1){
        const drop=document.createElement('button');
        drop.type='button';
        drop.textContent='Reject this one';
        drop.disabled=target.busy;
        drop.onclick=()=>dropCandidate(target,pending,candidate);
        actions.append(drop);
      }
      actions.append(exportImage);
    }

    return actions;
  }

  function setView(view){
    if(nativeOnly){
      chat().view='main';
      renderComposerActions();return;
    }
    const target=chat();
    target.view=view;
    saveWorkspace();
    const animation=view==='animation';
    all('[data-view]').forEach(button=>button.setAttribute('aria-pressed',button.dataset.view===view));
    const display=find('[data-display]');
    find('[data-viewer-actions]').hidden=animation;
    const asset=displayedAsset(target);
    display.disabled=!asset;
    display.options[2].disabled=!asset?.bones?.length;
    if(display.options[2].disabled&&target.display==='Skeleton')target.display='Textured';
    display.value=target.display;
    refreshDropdown(display);
    find('[data-view-animation]').hidden=!animation;
    find('.stage').hidden=false;
    setAxis(target.axis);
    renderComposerActions();
  }

  function renderComposerActions(){
    const target=chat(),job=target.job;
    const action=job?.localBackend?(job.localLive?'Send follow-up':'Queue follow-up'):job?'Send message':'Send prompt';
    send.setAttribute('aria-label',action);
    sendLabel.hidden=action==='Send prompt';
    sendLabel.textContent=sendLabel.hidden?'':action;
    const hasText=!!input.value.trim();
    send.disabled=!target.sceneLoaded||(target.busy
      ? !!job?.stopping||!job||!hasText
      : !hasText&&!target.attachments.length);
  }
  const conversationList=find('.conversation-list');
  const conversationSearch=find('.conversation-search');
  const projectList=find('.conversation-project-list');
  const ungroupedList=find('.ungrouped-conversation-list');
  const noConversationMatches=find('.conversation-list > .conversation-empty');
  const projectNameDialog=find('#conversation-project-name');
  const projectActionsTemplate=find('#conversation-project-actions');
  const projectDeleteDialog=find('#conversation-project-delete');
  const projectNameForm=projectNameDialog.querySelector('form');
  const projectNameInput=projectNameForm.elements.title;
  const moveDialog=find('#conversation-project-move');
  const moveForm=moveDialog.querySelector('form');
  const projectSelect=moveForm.elements.project;
  const projectStorage='fabric-conversation-projects';
  let projects=[], editingProject=null, movingConversation=null, deletingProject=null;
  let draggedConversation=null, draggedGroup=[];
  const conversationDragType='application/x-fabric-conversation';
  // The group selection (conversation-selection.js): scene ids of the rows
  // picked with Ctrl/Cmd-click, Shift-click or Ctrl/Cmd+A. Drawn on the rows
  // without rebuilding the list; the bar appears from two rows up.
  const conversationSelection=FabricConversationSelection.create();
  const selectionBar=find('[data-conversation-selection]');
  const selectionCount=find('[data-selection-count]');
  const selectionMove=find('[data-selection-move]');
  const selectionDelete=find('[data-selection-delete]');
  const conversationRows=()=>[...conversationList.querySelectorAll('button[data-conversation-scene]')];
  // Rows the user can see: not filtered out, not in a collapsed project or section.
  const visibleConversationOrder=()=>conversationRows()
    .filter(row=>!row.closest('[hidden],details:not([open])')).map(row=>row.dataset.conversationScene);
  const selectedConversations=()=>FabricConversationSelection.selected(conversationSelection,visibleConversationOrder(),chats);
  function paintConversationSelection(){
    FabricConversationSelection.retain(conversationSelection,visibleConversationOrder());
    for(const row of conversationRows()){
      const on=conversationSelection.ids.has(row.dataset.conversationScene);
      row.setAttribute('aria-selected',String(on));
      row.toggleAttribute('data-selected',on);
      const label=(row.getAttribute('aria-label')??'').replace(/ · Selected$/,'');
      row.setAttribute('aria-label',on?label+' · Selected':label);
    }
    const items=selectedConversations();
    selectionBar.hidden=items.length<2;
    selectionCount.textContent=items.length+' selected';
    selectionMove.disabled=!projects.length;
    selectionDelete.disabled=!items.some(item=>!item.busy);
    selectionDelete.title=selectionDelete.disabled?'The selected conversations are running':'';
  }
  function clearConversationSelection(){
    if(!conversationSelection.ids.size)return false;
    FabricConversationSelection.clear(conversationSelection);
    paintConversationSelection();
    return true;
  }
  function groupMenu(items){
    const {deleting}=FabricConversationSelection.partitionForDelete(items);
    return [
      {label:'Move to project…',disabled:!projects.length,run:()=>moveConversation(items)},
      {label:deleting.length?'Delete '+items.length+' conversations…':'Delete '+items.length+' conversations (running)',disabled:!deleting.length,
        run:()=>confirmDeleteConversations(items)}
    ];
  }
  selectionMove.onclick=()=>moveConversation(selectedConversations());
  selectionDelete.onclick=()=>confirmDeleteConversations(selectedConversations());
  find('[data-selection-clear]').onclick=()=>{
    clearConversationSelection();
    find('.conversation-list [aria-current=true]')?.focus({preventScroll:true});
  };
  // Ctrl/Cmd+A selects every visible row, Ctrl/Cmd+Space toggles the focused
  // one, Esc clears. The search box keeps its own Ctrl+A and Esc.
  function selectionKeys(event){
    if(event.target.closest?.('input,textarea,select'))return;
    const mod=(event.ctrlKey||event.metaKey)&&!event.altKey;
    if(mod&&!event.shiftKey&&event.key.toLowerCase()==='a'){
      event.preventDefault();
      FabricConversationSelection.all(conversationSelection,visibleConversationOrder());
      paintConversationSelection();
    }else if(mod&&event.key===' '&&event.target.dataset?.conversationScene){
      event.preventDefault();
      FabricConversationSelection.toggle(conversationSelection,event.target.dataset.conversationScene);
      paintConversationSelection();
    }else if(event.key==='Escape'&&clearConversationSelection()){
      event.preventDefault();
      event.stopPropagation();
    }
  }
  conversationList.addEventListener('keydown',selectionKeys);
  selectionBar.addEventListener('keydown',selectionKeys);
  // Projects are saved with the workspace (workspace.js), not in browser
  // storage; the old localStorage list is read once, when it is migrated.
  void projectStorage;
  function restoreConversationProjects(saved){
    if(Array.isArray(saved))projects=saved.filter(project=>typeof project?.id==='string'&&typeof project?.name==='string');
  }

  function renderProject(project,rows,searching){
    const entry=document.createElement('div');
    entry.className='conversation-project';
    entry.dataset.projectId=project.id;
    const details=document.createElement('details');
    details.open=searching||!project.collapsed;
    const summary=document.createElement('summary');
    summary.textContent=project.name;
    summary.title=project.name;
    summary.dataset.projectSummary=project.id;
    summary.onclick=event=>{
      if(searching){event.preventDefault();return}
      project.collapsed=details.open;
      saveConversationProjects();
    };
    summary.ondragover=event=>{
      if(!canDropConversation(event,project.id))return;
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      summary.setAttribute('data-project-drop','');
    };
    summary.ondragleave=()=>summary.removeAttribute('data-project-drop');
    summary.ondrop=event=>{
      summary.removeAttribute('data-project-drop');
      if(!canDropConversation(event,project.id))return;
      event.preventDefault();
      const item=draggedConversation, group=draggedGroup.filter(entry=>chats.includes(entry));
      draggedConversation=null;
      draggedGroup=[];
      assignConversationProject(group.length?group:[item],project.id);
      revealConversation(item);
    };
    summary.oncontextmenu=event=>showContextMenu(event,[
      {label:'New conversation',run:()=>createConversation(project)},
      {label:'Rename project…',run:()=>openProjectName(project)}
    ]);
    summary.onkeydown=event=>{
      if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))summary.oncontextmenu(event);
    };
    if(!rows.childElementCount){
      const empty=document.createElement('p');
      empty.className='conversation-empty';
      empty.textContent='No conversations yet';
      rows.append(empty);
    }
    details.append(summary,rows);
    details.addEventListener('toggle',paintConversationSelection);
    const actions=projectActionsTemplate.content.cloneNode(true);
    const add=actions.querySelector('[data-project-new-chat]');
    const remove=actions.querySelector('[data-project-delete]');
    add.title='New conversation in '+project.name;
    remove.title='Delete project '+project.name;
    add.setAttribute('aria-label',add.title);
    remove.setAttribute('aria-label',remove.title);
    add.onclick=()=>createConversation(project);
    remove.onclick=()=>confirmDeleteProject(project);
    entry.append(details,actions);
    return entry;
  }

  function saveConversationProjects(){
    saveWorkspace(true);
  }

  const projectDeleteForm=projectDeleteDialog.querySelector('form');
  const projectDeleteSubmit=projectDeleteForm.querySelector('[type=submit]');
  const projectDeleteCancel=find('[data-cancel-project-delete]');
  const projectDeleteDetail=find('#project-delete-detail');

  function confirmDeleteProject(project){
    deletingProject=project;
    const members=chats.filter(item=>item.projectId===project.id);
    const count=members.length;
    const busy=members.some(item=>item.busy);
    projectDeleteSubmit.disabled=busy;
    projectDeleteDetail.textContent=busy
      ?'Wait for the running conversations to finish before deleting “'+project.name+'”.'
      :'Delete “'+project.name+'” and its '+count+' '+(count===1?'conversation':'conversations')+'? This also deletes their scenes.';
    projectDeleteDialog.showModal();
  }

  projectDeleteCancel.onclick=()=>projectDeleteDialog.close();
  projectDeleteDialog.addEventListener('cancel',event=>{
    if(projectDeleteCancel.disabled)event.preventDefault();
  });
  projectDeleteForm.onsubmit=async event=>{
    event.preventDefault();
    const project=deletingProject;
    if(projectDeleteSubmit.disabled||!projects.includes(project))return;
    projectDeleteSubmit.disabled=true;
    projectDeleteCancel.disabled=true;
    try{
      const members=chats.filter(item=>item.projectId===project.id);
      if(members.some(item=>item.busy)){
        projectDeleteDetail.textContent='Wait for the running conversations to finish before deleting this project.';
        return;
      }
      const renders=await Promise.all(members.map(item=>
        item.sceneLoaded?item.renders:FabricWorkspace.loadRenders(item.sceneId)
      ));
      if(members.some(item=>item.busy)){
        projectDeleteDetail.textContent='Wait for the running conversations to finish before deleting this project.';
        return;
      }
      let active=chat();
      if(members.includes(active)){
        const existing=chats.find(item=>item.projectId!==project.id);
        const next=existing??blankChat();
        if(!existing)chats.push(next);
        openConversation(next);
        active=next;
      }
      for(const item of members){
        if(collaboration?.target===item)collaboration.socket.close();
        FabricWorkspace.forget(item.sceneId);
      }
      const remaining=chats.filter(item=>item.projectId!==project.id);
      chats.splice(0,chats.length,...remaining);
      selected=chats.indexOf(active);
      projects=projects.filter(entry=>entry!==project);
      saveConversationProjects();
      saveWorkspace(true);
      for(const collection of renders){
        for(const {video} of collection?.values()??[])releaseVideo(video);
      }
      projectDeleteDialog.close();
      renderConversations();
      find('[data-add-project]').focus({preventScroll:true});
    }catch(error){
      console.error('Could not delete project',error);
      projectDeleteDetail.textContent='Could not delete this project. Try again.';
    }finally{
      projectDeleteSubmit.disabled=false;
      projectDeleteCancel.disabled=false;
    }
  };

  function openProjectName(project=null){
    editingProject=project;
    find('#conversation-project-heading').textContent=project?'Rename project':'New project';
    projectNameInput.value=project?.name??'';
    projectNameInput.setCustomValidity('');
    projectNameDialog.showModal();
    projectNameInput.select();
  }

  find('[data-add-project]').onclick=()=>openProjectName();
  find('[data-cancel-project]').onclick=()=>projectNameDialog.close();
  projectNameInput.oninput=()=>projectNameInput.setCustomValidity('');
  projectNameForm.onsubmit=event=>{
    event.preventDefault();
    const name=projectNameInput.value.trim();
    if(!name){
      projectNameInput.setCustomValidity('Enter a project name.');
      projectNameInput.reportValidity();
      return;
    }
    if(projects.some(project=>project!==editingProject&&project.name.toLowerCase()===name.toLowerCase())){
      projectNameInput.setCustomValidity('A project already uses this name.');
      projectNameInput.reportValidity();
      return;
    }
    const project=editingProject??{id:newId()};
    project.name=name;
    if(!editingProject)projects.push(project);
    project.collapsed=false;
    saveConversationProjects();
    projectNameDialog.close();
    conversationSearch.value='';
    renderConversations();
    find('[data-project-summary="'+CSS.escape(project.id)+'"]')?.focus();
  };

  function canDropConversation(event,projectId){
    const group=draggedGroup.length?draggedGroup:[draggedConversation];
    return draggedConversation&&group.some(item=>chats.includes(item)&&item.projectId!==projectId)&&
      Array.from(event.dataTransfer?.types??[]).includes(conversationDragType);
  }

  // One conversation or a group; one save for all of them.
  function assignConversationProject(items,projectId){
    for(const item of [items].flat())item.projectId=projectId||null;
    saveWorkspace(true);
  }

  const moveHeading=find('#conversation-project-move-heading');
  function moveConversation(items){
    items=[items].flat().filter(item=>chats.includes(item));
    if(!items.length)return;
    movingConversation=items;
    moveHeading.textContent=items.length>1?'Move '+items.length+' conversations to project':'Move to project';
    projectSelect.replaceChildren(new Option('No project',''),
      ...projects.map(project=>new Option(project.name,project.id)));
    // Their project when they share one; else the first project, never a
    // silent "No project" for a mixed group.
    const shared=items.every(item=>item.projectId===items[0].projectId)?items[0].projectId:projects[0]?.id;
    projectSelect.value=projects.some(project=>project.id===shared)?shared:'';
    refreshDropdown(projectSelect);
    moveDialog.showModal();
  }

  moveDialog.addEventListener('close',()=>{if(menuOrigin?.closest('dialog')===moveDialog)closeMenu();});
  find('[data-cancel-move]').onclick=()=>moveDialog.close();
  moveForm.onsubmit=event=>{
    event.preventDefault();
    moveDialog.close();
    const items=(movingConversation??[]).filter(item=>chats.includes(item));
    if(!items.length)return;
    assignConversationProject(items,projectSelect.value);
    revealConversation(items[0],true);
  };

  const sectionToggles=[...all('[data-conversation-section]')];
  function setConversationSection(button,expanded){
    button.setAttribute('aria-expanded',String(expanded));
    find('#'+button.getAttribute('aria-controls')).hidden=!expanded;
    paintConversationSelection();
  }
  sectionToggles.forEach(button=>button.onclick=()=>{
    setConversationSection(button,button.getAttribute('aria-expanded')!=='true');
  });

  function revealConversation(item,focus=false){
    conversationSearch.value='';
    const project=projects.find(project=>project.id===item.projectId);
    const list=project?projectList:ungroupedList;
    setConversationSection(sectionToggles.find(button=>button.getAttribute('aria-controls')===list.id),true);
    if(project){
      project.collapsed=false;
      saveConversationProjects();
    }
    renderConversations();
    const row=conversationList.querySelector('[data-conversation-scene="'+CSS.escape(item.sceneId)+'"]');
    row?.scrollIntoView({block:'nearest'});
    if(focus)row?.focus({preventScroll:true});
  }

  conversationSearch.addEventListener('input',()=>{
    if(conversationSearch.value.trim())sectionToggles.forEach(button=>setConversationSection(button,true));
    conversationList.scrollTop=0;
    renderConversations();
  });

  // The header's output-token figure and its hover breakdown (by agent and
  // model, runs and paid generations).
  function renderConversationUsage(){
    const target=chat();
    const figure=find('[data-conversation-usage]');
    const popover=find('[data-usage-popover]');
    if(!target||target.detailLoaded===false){figure.hidden=true;popover.hidden=true;return}
    const view=FabricConversationUsage.breakdown(target.usage,FabricChatTimeline.paidGenerations(target.messages));
    figure.hidden=!view.recorded;
    figure.textContent=view.recorded?FabricConversationUsage.figure(target.usage):'';
    figure.setAttribute('aria-label',view.lines.join('. '));
    popover.replaceChildren();
    const head=document.createElement('div');
    head.className='usage-head';
    head.textContent=view.lines[0];
    popover.append(head);
    if(view.recorded){
      const line=(name,value)=>{
        const row=document.createElement('div');
        row.className='usage-line';
        const label=document.createElement('span');
        label.textContent=name;
        const amount=document.createElement('span');
        amount.textContent=value;
        row.append(label,amount);
        popover.append(row);
      };
      line('Total',FabricConversationUsage.compact(view.total));
      for(const agent of view.byAgent)line('@'+agent.name,FabricConversationUsage.compact(agent.out));
      for(const model of view.byModel)line(model.name,FabricConversationUsage.compact(model.out));
      line('Runs',String(view.runs));
      line('Paid generations',String(view.paid));
    }
  }
  {
    const figure=find('[data-conversation-usage]');
    const popover=find('[data-usage-popover]');
    const show=()=>{popover.hidden=figure.hidden};
    const hide=()=>{popover.hidden=true};
    figure.addEventListener('mouseenter',show);
    figure.addEventListener('mouseleave',hide);
    figure.addEventListener('focus',show);
    figure.addEventListener('blur',hide);
    figure.addEventListener('keydown',event=>{if(event.key==='Escape')hide()});
  }

  // Configuration > Usage: one row per conversation, sortable.
  let usageSort={key:'out',direction:'desc'};
  function renderUsageTable(){
    const body=find('[data-usage-rows]');
    const rows=FabricConversationUsage.sortRows(FabricConversationUsage.tableRows(chats,
      item=>FabricChatTimeline.paidGenerations(item.messages),item=>item.lastRun?.finished||FabricChatTimeline.lastActivityAt(item)),
      usageSort.key,usageSort.direction);
    body.replaceChildren(...rows.map(row=>{
      const tr=document.createElement('tr');
      const cells=[row.name,row.out==null?'not recorded':row.out.toLocaleString(),row.out==null&&!row.paid?'':String(row.paid),
        row.last?dateTime.format(row.last):''];
      cells.forEach((text,index)=>{
        const td=document.createElement('td');
        td.textContent=text;
        if(index===1&&row.out==null)td.className='usage-none';
        tr.append(td);
      });
      return tr;
    }));
    all('[data-usage-sort]').forEach(button=>{
      button.closest('th').setAttribute('aria-sort',button.dataset.usageSort===usageSort.key?(usageSort.direction==='asc'?'ascending':'descending'):'none');
    });
  }
  all('[data-usage-sort]').forEach(button=>button.onclick=()=>{
    const key=button.dataset.usageSort;
    usageSort=usageSort.key===key?{key,direction:usageSort.direction==='asc'?'desc':'asc'}:{key,direction:key==='name'?'asc':'desc'};
    renderUsageTable();
  });

  function listThumbKey(item){
    const shown=FabricChatTimeline.listThumb(item);
    return shown?(shown.thumb??shown.stale)?.key??(shown.thumb??shown.stale)?.base64?.length??'making':null;
  }
  function renderConversations(){
    if(draggedConversation)return;
    const scrollTop=conversationList.scrollTop;
    const focused=document.activeElement;
    const focusedScene=focused.dataset.conversationScene;
    const focusedProject=focused.dataset.projectSummary;
    const query=conversationSearch.value.trim().replace(/\s+/g,' ').toLowerCase();
    // Streaming chat updates should not replace open sidebar controls.
    const sidebarKey=JSON.stringify([query,selected,projects,
      chats.map(item=>[item.sceneId,item.title,item.projectId,item.createdAt,item.busy,
        item.job?['running',item.job.agent,!!item.job.providerPaused]:item.lastRun,
        FabricChatTimeline.conversationState(item).state,FabricChatTimeline.lastActivityAt(item),item.messages.length,item.detailLoaded,listThumbKey(item),item.usage?.out??item.summary?.out??null,
        query?item.messages:null]),Math.floor(Date.now()/60000)]);
    if(renderConversations.sidebarKey===sidebarKey)return;
    renderConversations.sidebarKey=sidebarKey;

    const ordered=chats.map((item,index)=>({item,index})).sort((a,b)=>
      (b.item.createdAt||0)-(a.item.createdAt||0)||b.index-a.index);
    const content=document.createDocumentFragment();
    const projectRows=new Map(projects.map(project=>[project.id,document.createDocumentFragment()]));
    const matchingProjects=new Set(projects.filter(project=>query&&project.name.toLowerCase().includes(query)).map(project=>project.id));
    let focusTarget;
    for(const {item,index} of ordered){
      const rows=projectRows.get(item.projectId);
      let snippet='';
      if(query&&!matchingProjects.has(item.projectId)&&!item.title.toLowerCase().includes(query)){
        for(const [sender,message] of item.messages){
          if(sender==='Usage'||typeof message!=='string')continue;
          const line=message.replace(/\s+/g,' ').trim();
          const match=line.toLowerCase().indexOf(query);
          if(match<0)continue;
          const start=Math.max(0,match-24);
          const end=match+query.length+40;
          snippet=(start?'…':'')+line.slice(start,end)+(end<line.length?'…':'');
          break;
        }
        if(!snippet)continue;
      }
      const button=document.createElement('button');
      button.type='button';
      // A row: the model's picture, the title, and one line of state (what
      // it is doing or how it ended, and when it was last touched).
      const glance=FabricChatTimeline.conversationState(item);
      const shownTitle=FabricChatTimeline.shownTitle(item,FabricWorkspace.titleFromPrompt);
      button.dataset.state=glance.state;
      const thumb=document.createElement('span');
      thumb.className='conversation-thumb';
      thumb.setAttribute('aria-hidden','true');
      const letter=(shownTitle.match(/[\p{L}\p{N}]/u)?.[0]??'').toUpperCase();
      const shownThumb=FabricChatTimeline.listThumb(item);
      if(shownThumb?.make)void makeListThumb(item,shownThumb);
      const small=shownThumb?.thumb??shownThumb?.stale;
      if(small){
        const image=document.createElement('img');
        image.alt='';
        // A picture that can't be shown becomes the letter, never a broken image.
        image.onerror=()=>{image.remove();thumb.textContent=letter};
        image.src=FabricChatTimeline.sourceOf(small);
        thumb.append(image);
      }else thumb.textContent=letter;
      const title=document.createElement('span');
      title.className='conversation-title';
      title.textContent=shownTitle;
      const label=document.createElement('span');
      label.className='conversation-label';
      const meta=document.createElement('small');
      meta.className='conversation-meta';
      const state=document.createElement('span');
      state.className='conversation-state';
      state.textContent=glance.label;
      const when=document.createElement('span');
      when.className='conversation-when';
      when.textContent=item.job||FabricStart.isUnsaved(item)?'':FabricChatTimeline.ago(FabricChatTimeline.lastActivityAt(item));
      when.title=FabricChatTimeline.lastActivityAt(item)?dateTime.format(FabricChatTimeline.lastActivityAt(item)):'';
      if(glance.label)meta.append(state);
      meta.append(when);
      label.append(title,meta);
      if(snippet){
        const preview=document.createElement('small');
        preview.className='conversation-snippet';
        preview.textContent=snippet;
        label.append(preview);
      }
      button.append(thumb,label);
      button.title=shownTitle;
      label.title=shownTitle+'\n'+(FabricConversationUsage.recorded(item.usage)||Number.isSafeInteger(item.summary?.out)
        ?FabricConversationUsage.compact(item.usage?.out??item.summary.out)+' output tokens':'Output tokens: not recorded');
      button.dataset.conversationScene=item.sceneId;
      button.draggable=projects.length>0;
      button.ondragstart=event=>{
        if(!event.dataTransfer||!button.draggable)return;
        // A selected row carries the whole selection with it.
        const group=conversationSelection.ids.has(item.sceneId)?selectedConversations():[];
        draggedGroup=group.length>1?group:[];
        event.dataTransfer.setData(conversationDragType,(draggedGroup.length?draggedGroup:[item]).map(entry=>entry.sceneId).join(','));
        event.dataTransfer.effectAllowed='move';
        draggedConversation=item;
      };
      button.ondragend=()=>{
        if(draggedConversation!==item)return;
        draggedConversation=null;
        draggedGroup=[];
        projectList.querySelector('[data-project-drop]')?.removeAttribute('data-project-drop');
        renderConversations();
      };
      if(focusedScene===item.sceneId)focusTarget=button;
      if(item.job){
        const running=document.createElement('span');
        running.className='conversation-running';
        const spinner=document.createElement('span');
        spinner.className='running-spinner';
        if(item.job.agent)spinner.dataset.agentColor=item.job.agent;
        spinner.classList.toggle('paused',!!item.job.providerPaused);
        spinner.setAttribute('aria-hidden','true');
        const timer=document.createElement('span');
        timer.dataset.conversationRuntime=index;
        const activity=item.job.providerPaused?'Waiting for provider':'Running';
        running.title=activity+' · Elapsed time';
        running.append(spinner,timer);
        meta.append(running);
        button.setAttribute('aria-label',shownTitle+' · '+activity);
      }
      else button.setAttribute('aria-label',[shownTitle,glance.detail??glance.label,when.textContent].filter(Boolean).join(' · '));
      if(index===selected)button.setAttribute('aria-current','true');
      // Ctrl/Cmd-click toggles, Shift-click selects the range from the anchor
      // (with Ctrl/Cmd it adds the range); a plain click opens the
      // conversation, clears the selection and sets the anchor.
      button.onclick=event=>{
        const mod=event.ctrlKey||event.metaKey;
        if(mod&&!event.shiftKey)FabricConversationSelection.toggle(conversationSelection,item.sceneId);
        else if(event.shiftKey)FabricConversationSelection.range(conversationSelection,visibleConversationOrder(),item.sceneId,
          {add:mod,fallback:chat()?.sceneId});
        if(mod||event.shiftKey){paintConversationSelection();return}
        FabricConversationSelection.clear(conversationSelection);
        conversationSelection.anchor=item.sceneId;
        paintConversationSelection();
        openConversation(item);
      };
      // Shift-click picks rows, not the text between them.
      button.onmousedown=event=>{if(event.shiftKey)event.preventDefault()};
      button.oncontextmenu=event=>conversationSelection.ids.has(item.sceneId)&&selectedConversations().length>1
        ?showContextMenu(event,groupMenu(selectedConversations()))
        :showContextMenu(event,[
        {label:'Rename conversation…',run:()=>renameConversation(item)},
        {label:'Move to project…',disabled:!projects.length,run:()=>moveConversation(item)},
        {label:item.busy?'Delete conversation (running)':'Delete conversation…',disabled:item.busy,run:()=>confirmDeleteConversation(item)}
      ]);
      button.onkeydown=event=>{
        if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))button.oncontextmenu(event);
      };
      if(rows)rows.append(button);
      else content.append(button);
    }
    const projectContent=document.createDocumentFragment();
    for(const project of projects){
      const rows=projectRows.get(project.id);
      if(query&&!rows.childElementCount&&!matchingProjects.has(project.id))continue;
      const entry=renderProject(project,rows,!!query);
      if(focusedProject===project.id)focusTarget=entry.querySelector('summary');
      projectContent.append(entry);
    }
    noConversationMatches.hidden=!query||!!(projectContent.childElementCount||content.childElementCount);
    projectList.replaceChildren(projectContent);
    ungroupedList.replaceChildren(content);
    conversationList.scrollTop=scrollTop;
    focusTarget?.focus({preventScroll:true});
    paintConversationSelection();
    refreshRuntime();
  }

  const transcriptPositions=new WeakMap();
  let transcriptTarget;
  let transcriptPinned=true;
  function rememberTranscriptScroll(target){
    const log=find('.transcript');
    if(transcriptTarget!==target||!log.clientHeight)return;
    // At the newest item until the user scrolls away: a picture loading or
    // the composer growing moves the content, not the user.
    const nearBottom=transcriptPinned||log.scrollHeight-log.clientHeight-log.scrollTop<24;
    transcriptPositions.set(target,nearBottom?null:log.scrollTop);
  }

  const legacyHandoff=sender=>/^@[\w-]+ → @[\w-]+$/.test(sender);
  const userVisibleTurn=([sender])=>!legacyHandoff(sender);
  // A specialist's report in the chat's work group is not sent back to the
  // agents: they had it already, and the run's answer carries what matters.
  const agentFacing=turn=>FabricChatTimeline.metaOf(turn)?.kind!=='report';

  // While a request runs, the chat ends with a pending turn: the working agent,
  // a spinner, its current step and the elapsed time. renderChat drops it when
  // the job ends, and the reply takes its place. Screen readers already hear
  // the same status from [data-work-status], so the turn is hidden from them.
  function pendingRow(){
    const row=document.createElement('div');
    row.className='chat-turn chat-pending';
    row.dataset.chatPending='';
    row.setAttribute('aria-hidden','true');
    const meta=document.createElement('div');
    meta.className='chat-turn-meta';
    meta.append(document.createElement('strong'));
    const line=document.createElement('div');
    line.className='chat-pending-line';
    const spinner=document.createElement('span');
    spinner.className='running-spinner';
    const step=document.createElement('span');
    step.className='chat-pending-step';
    const time=document.createElement('time');
    time.className='chat-pending-time';
    line.append(spinner,step,time);
    row.append(meta,line);
    return row;
  }
  cloudTaskRecovery=FabricCloudTaskRecovery.create({document,invoke,current:()=>chat(),
    enabled:target=>!!window.__fabricEmbedded&&!!target&&FabricAgentChoice.effective(target,defaultAgentChoice())?.backend==='fabric_cloud',
    resume:(target,task)=>buildScene(target,task.prompt||'Continue the saved task',[],{followup:true,retry:true,recoverCloud:true})});
  // The running turn's streamed words and steps, above the pending row.
  function syncStream(target,keepBottom=true){
    const log=find('.transcript');
    FabricStream.mount(log,target.job?.stream,{document,keepBottom,before:log.querySelector('[data-chat-pending]'),
      render:source=>FabricMarkdown.render(source,document,{breaks:true,cache:false,localFiles:true,text:value=>mentionNodes(value)}),
      // The chat speaks as Fabric; a specialist's words are a working line.
      label:node=>{node.textContent='Fabric'},specialist:agent=>agent!==agents.coordinator?.id&&agent!=='fabric'});
  }
  function syncPendingRow(keepBottom=true){
    const log=find('.transcript');
    const row=log.querySelector('[data-chat-pending]');
    const target=chat(), job=target.job;
    if(!row)return;
    if(!job){row.remove();return}
    // Pinned as the scroll listener last saw it: measuring here forced a layout of the whole page every
    // second of a run (Nov 26: 4.6 s of a heavy import). Only a change in the row's lines scrolls.
    const nearBottom=transcriptPinned&&transcriptPositions.get(target)==null;
    let changed=false;
    const now=performance.now();
    const turn=FabricChatPending.pendingTurn(job,target.status,agents.fallback(),now);
    const label=row.querySelector('.chat-turn-meta strong');
    const local=job.localBackend;
    row.classList.toggle('local-progress',!!local&&!job.stopping);
    if(local){
      const name=job.localName||'Local agent';
      if(label.textContent!==name)label.textContent=name;
    }else if(label.dataset.agent!==turn.agent){
      label.dataset.agent=turn.agent;
      // The chat speaks as Fabric; agent names stay internal.
      label.textContent='Fabric';
      changed=true;
    }
    const spinner=row.querySelector('.running-spinner');
    spinner.dataset.agentColor=agents.known(turn.agent)?turn.agent:agents.fallback();
    spinner.classList.toggle('paused',turn.paused);
    const step=row.querySelector('.chat-pending-step');
    // One live line, in plain words: the running step's own title when a
    // card is running, else the status without internal names.
    const running=[...(job.board?.cards?.values()??[])].findLast(card=>!FabricProgressCards.isFinal(card)&&card.state!=='planned'&&!card.batch);
    // A Blender step running long names itself with its live timer and limit
    // ("Running a Blender step · 45 s (stops at 2 min)"), ahead of any card.
    const longStep=!job.stopping&&!job.providerPaused?FabricChatPending.longBlenderStep(job,now):'';
    const shownStep=local&&!job.stopping&&!job.providerPaused&&!job.referencePending?(job.localAction||'Preparing inputs'):longStep||(!job.stopping&&!job.providerPaused&&running?FabricProgressCards.view(running,now).title:FabricProgressCards.chatText(turn.step));
    if(step.dataset.text!==shownStep){
      step.dataset.text=shownStep;
      if(local){
        const text=document.createElement('span');
        text.textContent=shownStep;
        step.replaceChildren(text);
        step.title=shownStep;
      }else step.textContent=shownStep;
      changed=true;
    }
    const time=row.querySelector('.chat-pending-time'),elapsed=formatRuntime(now-(turn.since??job.started));
    if(time.textContent!==elapsed)time.textContent=elapsed;
    if(syncCards(target))changed=true;
    if(keepBottom&&nearBottom&&changed)log.scrollTop=log.scrollHeight;
  }

  // Chat links open in the user's browser through the app (http and https
  // only, checked again by the native bridge); the webview never navigates. Code blocks
  // have a copy button.
  {
    const log=find('.transcript');
    const openLink=link=>{
      const local=link.dataset.localHtml;
      invoke(local?'open_local_html':'open_external_url',local?{path:local,sceneId:chat().sceneId}:{url:link.dataset.externalHref})
        .catch(error=>{chat().status='Could not open link: '+String(error.message||error);refreshRuntime();console.warn('Could not open link',error)});
    };
    log.addEventListener('click',async event=>{
      const copyLink=event.target.closest?.('[data-copy-link]');
      if(copyLink){
        event.preventDefault();
        try{await navigator.clipboard.writeText(copyLink.dataset.copyLink);copyLink.textContent='Copied';}
        catch{copyLink.textContent='Select the link to copy';}
        setTimeout(()=>{copyLink.textContent='Copy link'},1600);return;
      }
      const link=event.target.closest?.('[data-external-href],[data-local-html]');
      if(link){event.preventDefault();openLink(link);return}
      const copy=event.target.closest?.('[data-copy-code]');
      if(!copy)return;
      const code=copy.closest('.md-code')?.querySelector('pre code');
      if(!code)return;
      try{
        await navigator.clipboard.writeText(code.textContent);
        copy.textContent='Copied';
      }catch{
        getSelection()?.selectAllChildren(code);
        copy.textContent=macHost?'Press ⌘C':'Press Ctrl+C';
      }
      setTimeout(()=>{copy.textContent='Copy'},1600);
    });
    // A picture that loads after the chat was drawn must not push the newest
    // item out of view.
    log.addEventListener('scroll',()=>{
      transcriptPinned=log.scrollHeight-log.clientHeight-log.scrollTop<24;
    },{passive:true});
    log.addEventListener('load',()=>{
      if(transcriptPinned&&transcriptPositions.get(transcriptTarget)==null)log.scrollTop=log.scrollHeight;
    },true);
    // Nor may the composer growing (a reference chip, a second line) cover it.
    if(typeof ResizeObserver==='function')new ResizeObserver(()=>{
      if(transcriptPinned&&transcriptPositions.get(transcriptTarget)==null)log.scrollTop=log.scrollHeight;
    }).observe(log);
    log.addEventListener('keydown',event=>{
      const link=event.target.closest?.('[data-external-href],[data-local-html]');
      if(!link||(event.key!=='Enter'&&event.key!==' '))return;
      event.preventDefault();
      openLink(link);
    });
  }

  // The buttons on timeline items (ui/chat-timeline.js) act through these.
  const timelineOpen=new WeakMap();
  // The user's request a turn belongs to, as they typed it (without the
  // attached file names).
  function requestOf(target,turn){
    return FabricChatTimeline.requestOf(target.messages,turn,target.library??[]);
  }
  // "Restore to before this request" on each of the user's messages. This
  // one function is the whole affordance: it steps the scene's undo history
  // back to where it stood when the request was sent. Named restore points
  // replace its body when they land; the buttons stay as they are.
  function restoreBeforeRequest(target,turn){
    const depth=FabricChatTimeline.metaOf(turn)?.undoDepth;
    if(!Number.isInteger(depth)||target.busy||!target.sceneLoaded)return false;
    const steps=target.undo.length-depth;
    if(steps<=0||!traverseHistory(true,target,steps))return false;
    const said=String(turn[1]??'').split('\n')[0].slice(0,60);
    record(target,'Fabric 3D','Restored your scene to how it was before “'+said+(String(turn[1]??'').split('\n')[0].length>60?'…':'')+'”. Redo brings the changes back.');
    if(chat()===target)renderChat();
    return true;
  }
  const timelineActions={
    canRestore(turn){
      const depth=FabricChatTimeline.metaOf(turn)?.undoDepth,target=chat();
      return Number.isInteger(depth)&&target.undo.length>depth&&!target.busy&&target.sceneLoaded;
    },
    restore:turn=>restoreBeforeRequest(chat(),turn),
    canUndo(turn){
      const meta=FabricChatTimeline.metaOf(turn),target=chat();
      return !!meta&&meta.undoSteps>0&&meta.undoDepth===target.undo.length&&!target.busy&&target.sceneLoaded&&!meta.kept&&!meta.undone;
    },
    keep(turn){
      window.FabricAccount?.event(chat()?.sceneId,'accepted');
      FabricChatTimeline.setMeta(turn,{...(FabricChatTimeline.metaOf(turn)??{kind:'result',outcome:FabricChatTimeline.outcomeOf(turn)}),kept:true});
      saveWorkspace();
      renderChat();
    },
    undo(turn){
      const target=chat();
      if(!timelineActions.canUndo(turn))return;
      const meta=FabricChatTimeline.metaOf(turn);
      if(!traverseHistory(true,target,meta.undoSteps))return;
      FabricChatTimeline.setMeta(turn,{...meta,undone:true});
      saveWorkspace(true);
      renderChat();
    },
    retry(turn){
      const target=chat(),request=requestOf(target,turn);
      if(!request||target.busy)return;
      if(request.missing.length){
        target.draft=request.text;
        target.attachments=[...new Set([...target.attachments,...request.files])];
        target.status='Reattach '+request.missing.join(', ')+' and send this request again.';
        saveWorkspace();renderChat();return;
      }
      window.FabricAccount?.event(target.sceneId,'regenerated');
      buildScene(target,request.text,request.files);
    },
    // "Finish the rest": continue the unfinished part of that request from
    // the scene as it is, not resend the request (owner, Nov 24: it pasted the
    // last prompt back in and the agents started over). The agents read the
    // whole conversation, including that run's result and what it left undone.
    finish(turn){
      const target=chat(),request=requestOf(target,turn);
      if(!request||target.busy)return;
      const brief='Finish the rest of my last request. The scene already has what was done in that run; continue from it, do only what is still missing, and don\'t redo finished steps or start over. The request was: '+request.text;
      buildScene(target,'Finish the rest of my last request.',[],{buildBrief:brief,continuation:brief});
    },
    another(turn){
      const target=chat(),request=requestOf(target,turn);
      if(request&&!target.busy)buildScene(target,'The last attempt at this did not work. Do it a different way: '+request.text,[]);
    },
    details(){window.FabricLayout?.openDrawer()},
    // Retry and Continue are already offered above the composer (stopActions).
    offersContinue:()=>!!chat().pendingStop?.agent,
    // "Show <object>" on a message that talks about it: selected, and the
    // camera moves to it.
    focus(name){
      const target=chat();
      if(nativeOnly){void rigEditor.frameNamed([name]);return;}
      if(!displayedAsset(target)?.meshes?.some(mesh=>mesh.name===name))return;
      target.selection=[name];
      if(target.view!=='main')target.view='main';
      renderChat();
      rigEditor.frameNamed?.([name]);
    },
  };

  function makeTranscriptRow(role,message,stamp,image,skills,efforts,usedReferences,turn){
      if(role===FabricAgentChoice.SWITCH_SENDER){
        const note=document.createElement('p');
        note.className='chat-switch';
        note.textContent=String(message??'');
        if(Number.isFinite(stamp))note.title=dateTime.format(stamp);
        return note;
      }
      const row=document.createElement('div');
      row.className='chat-turn';
      const label=document.createElement('strong');
      markMentions(label,role,efforts);
      // Markdown, built as DOM nodes (never HTML), with @agent mentions marked
      // in its text and not in code. Single line breaks stay, as typed.
      const text=document.createElement('div');
      text.className='chat-markdown';
      text.append(FabricMarkdown.render(String(message??''),document,{breaks:true,localFiles:true,text:value=>mentionNodes(value),image:node=>remoteChatImage(chat(),node,turn)}));
      const meta=document.createElement('div');
      meta.className='chat-turn-meta';
      meta.append(label);
      if(Number.isFinite(stamp)){
        const time=document.createElement('time');
        time.dateTime=new Date(stamp).toISOString();
        time.textContent=clock.format(stamp);
        time.title=dateTime.format(stamp);
        meta.append(time);
      }
      row.append(meta,text);
      if(Array.isArray(usedReferences)&&usedReferences.length){
        // Which references went into a "Generate image" request.
        const list=document.createElement('ul');
        list.className='chat-skills chat-references';
        list.setAttribute('aria-label','References sent to the image generator');
        for(const label of usedReferences){
          const chip=document.createElement('li');
          chip.textContent=String(label);
          list.append(chip);
        }
        row.append(list);
      }
      if(skills?.length){
        const list=document.createElement('ul');
        list.className='chat-skills';
        list.setAttribute('aria-label','Skills loaded');
        for(const skill of skills){
          const chip=document.createElement('li');
          chip.textContent=skill.title;
          chip.title=skill.id;
          list.append(chip);
        }
        row.append(list);
      }
      if(image)appendChatImage(row,chat(),image);
      if(image?.review){
        // A review view: a thumbnail in a strip with its neighbours; a click
        // shows it full size with its actions, another click folds it again.
        row.classList.add('chat-render-compact');
        row.title=String(message??'');
        const thumb=row.querySelector('.chat-image');
        if(thumb){
          thumb.tabIndex=0;
          thumb.setAttribute('role','button');
          thumb.setAttribute('aria-expanded','false');
          const toggle=()=>thumb.setAttribute('aria-expanded',String(row.classList.toggle('expanded')));
          thumb.onclick=toggle;
          thumb.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle()}};
        }
      }
      return row;

  }

  // Thumbs up/down under an agent response (ui/feedback.js). Saved with the
  // conversation and logged to feedback.jsonl; never sent to the agents.
  // Builds with a feedback endpoint send ratings to the Fabric team only
  // after the user agrees (feedback.rs); the first vote asks once.
  let feedbackSettings=null,feedbackLogged=Promise.resolve();
  const feedbackReady=invoke('feedback_settings').then(settings=>{feedbackSettings=settings;syncFeedbackConfig()})
    .catch(error=>console.warn('Could not read feedback settings',error));
  function setFeedbackConsent(send,include=null){
    // After the vote's own line, so the shared vote is queued once.
    return feedbackLogged.then(()=>invoke('feedback_set_consent',{send,include})).then(settings=>{
      feedbackSettings=settings;
      syncFeedbackConfig();
    }).catch(error=>console.warn('Could not save the feedback choice',error));
  }
  function feedbackControls(target,turn){
    const id=FabricFeedback.messageId(turn,target.messages.indexOf(turn));
    const line=entry=>{
      const choice=FabricAgentChoice.effective(target,defaultAgentChoice());
      return FabricFeedback.logEntry({target,turn,id,entry,role:agents.get(String(turn[0]).slice(1))?.role,
        model:choice?[choice.backend,choice.model].filter(Boolean).join(' · '):null});
    };
    // A ticked transcript is built by Fabric in the background, redacted,
    // and sent only to the Fabric team with this rating (feedback_transcript.rs).
    const save=(entry,transcript=false)=>{
      saveWorkspace();
      if(entry?.vote)window.FabricAccount?.event(target.sceneId,entry.vote==='up'?'positive_feedback':'negative_feedback');
      feedbackLogged=invoke('feedback_append',{entry:line(entry),transcript:FabricFeedback.transcriptRequest(target,turn,id,transcript)})
        .catch(error=>console.warn('Could not log feedback',error));
      return entry;
    };
    return FabricFeedback.controls(document,{
      get:()=>FabricFeedback.get(target,id),
      onVote:value=>save(FabricFeedback.vote(target,id,value)),
      onDetails:details=>save(FabricFeedback.details(target,id,details),!!details.transcript),
      consent:{
        available:()=>!!feedbackSettings?.configured,
        sending:()=>feedbackSettings?.consent==='send',
        pending:()=>!!feedbackSettings?.configured&&feedbackSettings.consent==null,
        decide:send=>{
          const entry=FabricFeedback.get(target,id);
          void setFeedbackConsent(send,send&&entry?line(entry):null);
        },
      },
    });
  }
  // Settings: the same choice, and a quiet status of what is waiting.
  const feedbackSection=find('[data-feedback-config]');
  const feedbackChoice=find('[data-feedback-consent]');
  const feedbackStatus=find('[data-feedback-status]');
  function syncFeedbackConfig(){
    feedbackSection.hidden=!feedbackSettings?.configured;
    if(!feedbackSettings?.configured)return;
    feedbackChoice.value=feedbackSettings.consent==='send'?'send':'local';
    feedbackStatus.textContent=FabricFeedback.statusText(feedbackSettings,clock);
  }
  feedbackChoice.onchange=()=>void setFeedbackConsent(feedbackChoice.value==='send');
  async function refreshFeedbackConfig(){
    await feedbackReady;
    if(!feedbackSettings?.configured)return;
    try{feedbackSettings=await invoke('feedback_settings')}catch{}
    syncFeedbackConfig();
  }

  // Each conversation keeps its own Blender; the others close once away and synced (session_lifecycle.rs).
  let focusedScene;
  function reportFocus(){
    const target=chat(),id=target?.sceneId??null;
    if(id===focusedScene)return;
    focusedScene=id;
    invoke('scene_session_focus',{conversation:id}).catch(()=>{});
    if(target)offerDetachedBlender(target);
    // A conversation whose history predates the project log keeps it readable there, once.
    if(target&&!target.historyLogged&&target.undo?.length){
      target.historyLogged=true;
      const points=target.undo.map(entry=>entry.point).filter(Boolean).map(({id,label,agent,at,first})=>({id,label,agent,at,first}));
      invoke('history_record',{conversation:id,entry:{kind:'legacy',points}}).catch(()=>{});
    }
  }

  // Every undo step, undo and redo goes into the project's lifetime history (history.rs);
  // a restore point learns its position there.
  // Older undo steps keep their scene in the project history on disk (history.rs), not in memory.
  FabricSceneActions.store=(target,asset)=>target?.sceneId&&asset
    ?invoke('history_snapshot',{conversation:target.sceneId,asset}):null;
  // A step kept as a version (`tree:`) opens from the scene next to it (`base`); an older one is a snapshot.
  FabricSceneActions.load=(target,key,base)=>invoke('history_scene',{conversation:target.sceneId,key,
    base:String(key).startsWith('tree:')&&base?.native?{native:base.native,historyTree:base.historyTree??null}:null})
    .then(asset=>{
      const loaded=asset?centerAsset(asset):null;
      if(loaded&&asset.historyTree)loaded.historyTree=asset.historyTree;
      return loaded;
    });

  FabricSceneActions.onHistory=(target,entry)=>{
    if(!target?.sceneId)return;
    target.historyLogged=true;
    invoke('history_record',{conversation:target.sceneId,entry:JSON.parse(JSON.stringify(entry))})
      .then(version=>{if(entry.point&&Number.isFinite(version))entry.point.version=version})
      .catch(()=>{});
  };

  function renderChat(){
    syncAccess();
    window.FabricCloudQuestions?.select(chat()?.sceneId);
    scheduleKeyHints();
    reportFocus();
    saveWorkspace();
    renderConversations();
    const log=find('.transcript');
    rememberTranscriptScroll(chat());
    transcriptTarget=chat();
    for(const child of [...log.children])if(!child.dataset.chatMessage)child.remove();
    const visibleTurns=chat().messages.filter(userVisibleTurn);
    const liveBoard=chat().job?.cardTurns?chat().job.board:null;
    // Each turn as a timeline item (ui/chat-timeline.js): its kind decides
    // how its row is drawn and how the rows of a run are grouped.
    const timeline=FabricChatTimeline.plan(visibleTurns,{busy:!!chat().job,pendingClarification:chat().pendingClarification,
      pendingReference:chat().pendingReference,library:chat().library,meshNames:(chat().asset?.meshes??[]).map(mesh=>mesh.name)});
    const itemOf=new Map(timeline.map(item=>[item.turn,item]));
    const actionState=[chat().busy,chat().undo.length,chat().sceneLoaded].join();
    transcriptRows.update(log,chat(),visibleTurns,
      turn=>FabricProgressCards.isCardTurn(turn)
        // A running card's row stays while the card updates inside it (syncCards).
        ?['card',turn[7].key,liveBoard&&chat().job.cardTurns.get(turn[7].key)===turn&&FabricProgressCards.liveKey(liveBoard,turn[7].key)?'live':JSON.stringify(turn[7])]
        :[JSON.stringify([turn[0],turn[1],turn[2],turn[4],turn[5],turn[6]]),turn[3],agents,FabricChatTimeline.signature(itemOf.get(turn)),
          ['user','result','problem'].includes(itemOf.get(turn).kind)?actionState:''],
      turn=>{
        if(FabricProgressCards.isCardTurn(turn))return cardTurnRow(turn);
        const [role,message,stamp,image,skills,efforts,usedReferences]=turn;
        if(!FabricTranscript.knownSender(role)){
          const note=document.createElement('p');
          note.className='chat-switch';
          note.dataset.chatMessage='';
          note.textContent=FabricTranscript.noteText(message);
          if(Number.isFinite(stamp))note.title=dateTime.format(stamp);
          return note;
        }
        const item=itemOf.get(turn);
        const row=makeTranscriptRow(role,FabricChatTimeline.displayText(turn,item),stamp,image,skills,efforts,usedReferences,turn);
        row.dataset.chatMessage='';
        FabricChatTimeline.decorate(document,row,item,timelineActions);
        // Ratings are for the run's end only (its result or answer).
        if(FabricFeedback.eligible(turn)&&FabricChatTimeline.rated(item)){
          row.feedback=feedbackControls(chat(),turn);
          row.append(row.feedback);
        }
        return row;
      },row=>{if(row.chatImageUrl)URL.revokeObjectURL(row.chatImageUrl);for(const preview of row.querySelectorAll('[data-remote-image]'))if(preview.chatImageUrl)URL.revokeObjectURL(preview.chatImageUrl);row.feedback?.dispose()});
    FabricChatTimeline.arrange(document,log,timeline,turn=>transcriptRows.entries.get(turn)?.row,timelineOpen);
    for(const review of chat().job?.imageReviews?.values()??[]){
      review.turns.forEach((turn,i)=>{
        const row=transcriptRows.entries.get(turn)?.row;
        if(!row)return;
        row.append(review.controls[i]);
        const details=row.closest('details');
        if(details)details.open=true;
      });
    }
    if(!visibleTurns.length){
      const hint=document.createElement('p');
      hint.className='hint';
      hint.textContent='Describe what you want to make, or attach an image or 3D file.';
      log.append(hint);
    }
    if(switchNotes.get(chat())&&!chat().job){
      const note=document.createElement('p');
      note.className='chat-switch';
      note.dataset.switchNote='';
      note.setAttribute('role','status');
      note.textContent=switchNotes.get(chat());
      log.append(note);
    }
    if(chat().job){
      log.append(pendingRow());
      syncStream(chat(),false);
      // The reference card's buttons sit in its row (syncCards); until the
      // card appears they wait under the running turn.
      if(!referenceCardRow(log,chat().job)){
        const generating=referencePendingActions(chat());
        if(generating)log.append(generating);
      }
    }
    syncPendingRow(false);
    // What waits for the user is the newest item in the chat (it scrolls with
    // the conversation instead of squeezing it from below) until answered.
    for(const control of log.querySelectorAll('.inline-review[data-proposal]'))control.remove();
    let review=referenceReviewActions(chat());
    if(review){
      const pending=chat().pendingReference;
      const rows=pending.candidates.map(candidate=>transcriptRows.entries.get(
        chat().messages.findLast(turn=>turn[3]?.file===candidate.image?.file||turn[3]?.file===candidate.reference))?.row);
      if(rows.every(Boolean)){
        const target=chat();
        const controls=FabricCloudQuestions.reviewControls({images:pending.candidates,options:['Approve reference','Reject reference']},async(_,decision)=>{
          const picks=decision.referenceDecisions.flatMap((yes,i)=>yes?[i]:[]);
          if(picks.length)queueApproval(target,pending,picks);
          else rejectReferenceSet(target,pending);
        });
        if(!pending.inlineControls)Object.defineProperty(pending,'inlineControls',{value:controls});
        for(const group of pending.inlineControls)group.dataset.proposal='';
        rows.forEach((row,i)=>row.append(pending.inlineControls[i]));
        review=null;
      }
    }
    const stoppedActions=stopActions(chat());
    const asked=timeline.findLast(item=>item.kind==='decision'&&!item.turn[3]);
    FabricChatTimeline.renderDock(document,decisionDock,{question:asked?.turn??null,options:asked?.options??[],
      reply:text=>{if(chat().busy)return;input.value=text;composer.requestSubmit()},
      reference:chat().pendingReference,review,sketches:sketchCard(chat()),stopped:stoppedActions,stopReason:chat().pendingStop?.reason??'',
      choice:!chat().busy&&chat().pendingReference?.candidates?.length===0});
    log.append(decisionDock);
    const glance=FabricChatTimeline.conversationState(chat());
    const chatPanel=find('.chat');
    chatPanel.dataset.state=glance.state;
    find('[data-run-state]').textContent=glance.detail??glance.label;
    const paid=FabricChatTimeline.paidGenerations(chat().messages);
    const paidLabel=find('[data-paid-generations]');
    paidLabel.hidden=!paid;
    paidLabel.textContent=paid===1?'1 paid generation':paid+' paid generations';
    paidLabel.title='Paid 3D generations in this conversation';
    renderConversationUsage();
    log.scrollTop=transcriptPositions.get(chat())??log.scrollHeight;
    transcriptPinned=transcriptPositions.get(chat())==null;
    const job=chat().job;
    const draft=job?job.note:chat().draft;
    if(input.value!==draft){
      input.value=draft;
      closeMentions();
    }
    // Local messages steer a supported turn or queue behind the active scene writer.
    const blocked=FabricChatTimeline.composerBlocked(chat());
    input.readOnly=false;
    input.disabled=blocked;
    composer.toggleAttribute('data-blocked',blocked);
    find('[data-composer-blocked]').hidden=!blocked;
    input.placeholder=blocked?''
      :!job&&FabricReferences.iteratingSketch(chat().library)?'Say what to change in '+(FabricReferences.iteratingSketch(chat().library).sketch??'this sketch')+'…'
      :!job&&chat().rejectedNow?'Say what you want instead, or attach your own picture…'
      :!job?(chat().pendingReference?.candidates?.length?'Say what to change, or ask about the picture…':chat().pendingClarification?'Reply to Fabric’s question…':'Describe a scene or paste an image…')
      :job.localBackend?(job.localLive?'Send a follow-up…':'Queue a follow-up…')
      :'Ask a question or request a change while Fabric works…';
    resizePrompt();
    find('[data-attach]').disabled=!!job||blocked;
    renderAgentChoice();
    syncExportButton(chat());
    undoButton.disabled=chat().busy||chat().deleting||(!chat().undo.length&&moveQueue.idle(chat())&&!vertexSaving(chat()));
    redoButton.disabled=chat().busy||chat().deleting||!chat().redo.length;
    syncHistoryPanel();
    if(chat().asset&&!chat().job)scheduleHistoryThumb(chat());
    const {selection}=chat();
    find('[data-context]').textContent=selection.length
      ? (selection.length===1?'Selected object: ':'Selected objects: ')+selection.join(', ')
      : '';
    referenceChoice.hidden=chat().busy||chat().pendingReference?.candidates?.length!==0;
    find('[data-reference-drafts]').hidden=!draftsAvailable;
    markMentions(find('[data-work-status]'),chat().status);
    refreshRuntime();
    find('[data-open-activity-log]').hidden=!chat().status&&!job;
    const restoreParts=find('[data-restore-parts]');
    restoreParts.hidden=!chat().restorableParts||!!job;
    restoreParts.disabled=chat().busy||!chat().sceneLoaded;
    restoreParts.title=chat().restorableParts?'Import the '+chat().restorableParts.count+' generated parts kept from the last run':'';
    const retryProvider=find('[data-retry-provider]');
    retryProvider.hidden=!job?.providerPaused;
    retryProvider.disabled=!!(job?.retrySending||job?.stopping);
    find('[data-missing-images]').hidden=!!job||!chat().missingImageRecovery;
    find('[data-stop]').hidden=!chat().job;
    find('[data-stop]').disabled=!!chat().job?.stopping;
    renderAttachments();
    setView(chat().view);
    showPage(page);
  }
  function createConversation(project){
    // The empty, unsaved conversation is reused rather than adding another.
    const target=FabricStart.reusable(chats)??blankChat();
    target.projectId=project?.id??null;
    if(!chats.includes(target))chats.push(target);
    revealConversation(target);
    openConversation(target,true);
  }
  all('[data-new]').forEach(button=>button.onclick=()=>createConversation());
  find('[data-continue-without-images]').onclick=()=>{
    const target=chat(),recovery=target.missingImageRecovery;if(!recovery||target.busy)return;
    FabricFiles.discardMissingImages(target,recovery.missing);
    target.missingImageRecovery=null;
    const files=recovery.files.filter(file=>!recovery.missing.includes(file)&&!FabricFiles.isUnavailable(file));
    saveWorkspace(true);
    return buildScene(target,recovery.text,files,{declined:!target.references.length&&!files.some(isImage),retry:true});
  };


  all('[data-page]').forEach(button=>button.onclick=()=>showPage(button.dataset.page));
  all('[data-view]').forEach(button=>button.onclick=()=>setView(button.dataset.view));
  input.oninput=event=>{
    const target=chat();
    if(target.job)target.job.note=input.value;
    else target.draft=input.value;
    saveWorkspace();
    resizePrompt();
    renderComposerActions();
    if(!event.isComposing)suggestMentions();
  };
  find('[data-attach]').onclick=()=>{chat().attachOwn=null;fileInput.click()};
  async function prepareModelFiles(target,files){
    if(!window.__fabricEmbedded)return files;
    const result=[];
    for(const file of files){
      if(isModelFile(file)&&file.size>maxModelAttachmentBytes&&!FabricUploads.isLocal(file)){
        target.status='Attaching '+file.name+'…';if(chat()===target)renderChat();
        result.push(await FabricUploads.stage(file,target.sceneId,invoke));
      }else result.push(file);
    }
    return result;
  }
  async function addAttachments(files){
    const target=chat();
    if(target.busy)return;
    try{files=await prepareModelFiles(target,files)}catch(error){target.status=String(error.message??error);renderChat();return}
    if(target!==chat()||target.busy)return;
    const pending=[...target.attachments];
    let error='';
    for(const file of files){
      if(pending.some(existing=>fileIdentity(existing)===fileIdentity(file)))continue;
      const image=isImage(file);
      if(image&&file.size>50_000_000){
        error='Reference images must be 50 MB or smaller.';
        continue;
      }
      if(!isModelFile(file)&&file.size>maxModelAttachmentBytes){
        error=file.name+' exceeds 50 MB.';
        continue;
      }
      if(pending.length>=20||(image&&pending.filter(isImage).length>=6)){
        error='Attach up to six images and 20 files per request.';
        break;
      }
      pending.push(file);
    }
    target.attachments=pending;
    target.status=error;
    renderChat();
  }

  fileInput.onchange=async()=>{
    const target=chat(),own=target.attachOwn;
    target.attachOwn=null;
    // "Attach my own instead" while the reference is still generating.
    if(own?.generating){
      const picked=[...fileInput.files];
      fileInput.value='';
      if(own.generating===target.job)switchFromPendingReference(target,'attach',picked);
      else{
        // The proposal arrived while the dialog was open: the image replaces it.
        const proposal=target.pendingReference,request=proposal?.candidates?.length&&!target.busy?FabricReferences.attachOwnReference(proposal,picked):null;
        if(request){target.pendingReference=null;buildScene(target,request.text,request.files)}
      }
      return;
    }
    const picked=[...fileInput.files];
    fileInput.value='';
    await addAttachments(picked);
    // "Attach my own" on a proposed reference: the picked image replaces it.
    const request=own&&own===target.pendingReference&&!target.busy&&!target.status
      ?FabricReferences.attachOwnReference(own,target.attachments):null;
    if(request)buildScene(target,request.text,request.files);
  };

  async function imageAttachment(file,index){
    if(isImage(file))return file;
    const extension={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[file.type];
    const name='Reference-'+Date.now()+'-'+(index+1)+'.'+(extension||'png');
    if(extension)return new File([file],name,{type:file.type,lastModified:Date.now()});
    const url=URL.createObjectURL(file);
    try{
      const image=new Image();
      image.src=url;
      await image.decode();
      const thumbnail=document.createElement('canvas');
      const scale=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight));
      thumbnail.width=Math.max(1,Math.round(image.naturalWidth*scale));
      thumbnail.height=Math.max(1,Math.round(image.naturalHeight*scale));
      thumbnail.getContext('2d').drawImage(image,0,0,thumbnail.width,thumbnail.height);
      const blob=await new Promise(resolve=>thumbnail.toBlob(resolve,'image/png'));
      if(!blob)throw new Error('Could not convert image.');
      return new File([blob],name,{type:blob.type,lastModified:Date.now()});
    }finally{URL.revokeObjectURL(url)}
  }

  function restoreReferences(project){
    const references=Array.isArray(project.references)?project.references.filter(item=>item?.file instanceof Blob)
      :project.approvedReference instanceof Blob?[{file:project.approvedReference,source:null}]:[];
    let pending=project.pendingReference??null;
    if(pending?.image&&!pending.candidates)pending={...pending,candidates:[{image:pending.image,reference:pending.reference}],generated:true};
    // Conversations saved before the image library get one built from their messages.
    const saved=Array.isArray(project.library)?project.library.filter(entry=>(entry?.file instanceof Blob||FabricUploads.isLocal(entry?.file))&&typeof entry.id==='string'):null;
    const rebuilt=saved?null:FabricReferences.buildLibrary(project.messages,references,pending);
    const library=saved??rebuilt.library;
    // Pictures the library missed (renders, check views) are added, the
    // same way on every load, so ids never change.
    const libraryNext=FabricReferences.syncLibrary(library,saved?Math.max(project.libraryNext|0,1+Math.max(0,...saved.map(entry=>Number(entry.id.slice(3))||0))):rebuilt.next,
      project.messages,references,pending);
    return {library,libraryNext,references,pendingReference:pending,rejectedReferences:Number.isSafeInteger(project.rejectedReferences)?project.rejectedReferences:0,approvedReference:undefined};
  }

  async function fitReference(file){
    if(file.size<=50_000_000)return file;
    const url=URL.createObjectURL(file);
    try{
      const image=new Image();
      image.src=url;
      await image.decode();
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,1024/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob||blob.size>50_000_000)throw new Error('Could not resize the reference to 50 MB.');
      return new File([blob],file.name.replace(/\.[^.]+$/,'.png'),{type:'image/png',lastModified:file.lastModified});
    }finally{URL.revokeObjectURL(url)}
  }

  async function receiveFiles(files, imagesOnly){
    if(page!=='scene'||!files.length)return;
    const target=chat();
    if(target.busy)return;
    const candidates=imagesOnly?files.filter(file=>file.type.startsWith('image/')||isImage(file)):files;
    const converted=await Promise.allSettled(candidates.map((file,index)=>
      file.type.startsWith('image/')||isImage(file)?imageAttachment(file,index):file
    ));
    if(target!==chat()||page!=='scene'||target.busy)return;
    const ready=converted.filter(item=>item.status==='fulfilled').map(item=>item.value);
    await addAttachments(ready);
    if(!ready.length||ready.length!==converted.length){
      target.status='Some files could not be used. Try a PNG, JPEG, or WebP image.';
      renderChat();
    }
  }

  const fileDrag=event=>Array.from(event.dataTransfer?.types??[]).includes('Files');
  // Where a file drop goes (drop-import.js): the 3D viewport imports into the scene, the
  // Other drops attach to the chat. The highlight says which.
  const dropZone=event=>FabricDropImport.zone(event.target,{page,view:chat().view});
  const showDropZone=where=>{
    if(where)root.setAttribute('data-drop-zone',where);else root.removeAttribute('data-drop-zone');
    const hint=FabricDropImport.hint(where);
    if(hint)root.style.setProperty('--drop-hint',JSON.stringify(hint));else root.style.removeProperty('--drop-hint');
  };
  root.addEventListener('dragover',event=>{
    if(!fileDrag(event))return;
    event.preventDefault();
    const where=page==='scene'?dropZone(event):null;
    // The viewport says why it will not import (busy, Edit Mode) when the files land.
    const canDrop=page==='scene'&&(where==='viewport'||!chat().busy);
    event.dataTransfer.dropEffect=canDrop?'copy':'none';
    root.toggleAttribute('data-drag-files',canDrop);
    showDropZone(canDrop?where:null);
  });
  root.addEventListener('dragleave',event=>{
    if(!root.contains(event.relatedTarget)){root.removeAttribute('data-drag-files');showDropZone(null)}
  });
  root.addEventListener('drop',event=>{
    if(!fileDrag(event))return;
    event.preventDefault();
    root.removeAttribute('data-drag-files');
    showDropZone(null);
    const files=[...event.dataTransfer.files];
    const where=dropZone(event);
    if(where==='viewport')dropIntoScene(files,event.clientX,event.clientY);
    else receiveFiles(files,false);
  });
  // Files dropped on the viewport: imported where they land, as one undo step.
  function dropIntoScene(files,clientX,clientY){
    if(page!=='scene'||!files.length)return;
    const target=chat();
    const decision=FabricDropImport.plan(files,{busy:!!target.busy,editing:!!rigEditor.editMode?.active,sceneLoaded:!!target.sceneLoaded});
    if(decision.action!=='import'){
      if(decision.reason){target.status=decision.reason;renderChat()}
      return null;
    }
    const placement=FabricDropImport.placement(dropSpot(target,clientX,clientY));
    return buildScene(target,'',[...decision.models,...decision.images],
      {drop:{placement,images:new Set(decision.images),label:decision.label}});
  }
  // The drop point in Blender coordinates, with the view's direction and up.
  function dropSpot(target,clientX,clientY){
    if(!rigLayer.hidden){
      const spot=rigEditor.dropAt(clientX,clientY);
      if(spot)return spot;
    }
    // The flat preview: the ground under the middle of the view, seen from its camera.
    const spec=legacyViewSpec(target);
    const toBlender=FabricPointing.toBlender;
    if(spec){
      const [x,,z]=spec.target;
      const view=spec.target.map((value,i)=>value-spec.position[i]);
      return {location:toBlender([x,0,z]),view:toBlender(view),up:toBlender(spec.up)};
    }
    return {location:[0,0,0],view:[0,1,0],up:[0,0,1]};
  }
  let nativePastePending=false;
  window.__fabricPasteClipboard=()=>{
    if(!window.__fabricEmbedded||page!=='scene'||nameDialog.open||document.activeElement!==input)return false;
    if(nativePastePending)return true;
    const target=chat();
    nativePastePending=true;
    invoke('fabric_clipboard_read').then(async result=>{
      if(target!==chat()||page!=='scene'||document.activeElement!==input)return;
      if(result.images?.length){
        const files=result.images.map(image=>new File([FabricRigGLB.decode(image.data)],image.name,{type:image.mime,lastModified:Date.now()}));
        await receiveFiles(files,true);
      }else if(result.text){
        document.execCommand('insertText',false,result.text);
      }
    }).catch(error=>{if(target===chat()){target.status='Could not paste: '+String(error?.message??error);renderChat()}})
      .finally(()=>{nativePastePending=false});
    return true;
  };
  input.addEventListener('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='v'&&window.__fabricPasteClipboard())event.preventDefault();
  });
  input.addEventListener('paste',event=>{
    if(page!=='scene'||nameDialog.open)return;
    const clipboard=event.clipboardData;
    const files=Array.from(clipboard?.items??[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/'))
      .map(item=>item.getAsFile()).filter(Boolean);
    const images=files.length?files:Array.from(clipboard?.files??[]).filter(file=>file.type.startsWith('image/'));
    if(!images.length)return;
    event.preventDefault();
    receiveFiles(images,true);
  });

  class MissingImageError extends Error{
    constructor(file){super('Reference image unavailable: '+file.name);this.files=[file]}
  }
  async function readFile(file,limit=maxModelAttachmentBytes){
    if(FabricUploads.isLocal(file))return {...file};
    const meta=FabricFiles.info(file);
    if(meta.size>limit)throw new Error(file.name+' exceeds '+limit/1_000_000+' MB.');
    const cached=FabricFiles.bytes(file);
    if(cached)return {name:file.name,data:FabricRigGLB.encode(new Uint8Array(cached))};
    try{
      if(FabricFiles.isUnavailable(file))throw new Error('Unavailable file');
      return await new Promise((resolve,reject)=>{
        const reader=new FileReader();reader.onload=()=>resolve({name:file.name,data:String(reader.result).split(',')[1]});
        reader.onerror=()=>reject(new Error('Could not read '+file.name));reader.readAsDataURL(file);
      });
    }catch(error){
      if(!isImage(file))throw error;
      if(window.__fabricEmbedded){
        try{
          const result=await invoke('fabric_recover_image',{...meta,sceneId:chat().sceneId});
          if(result?.base64){
            const bytes=FabricRigGLB.decode(result.base64);
            FabricFiles.remember(file,bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
            return {name:file.name,data:result.base64};
          }
        }catch(recoveryError){console.warn('Saved image recovery unavailable',recoveryError)}
      }
      FabricFiles.markUnavailable(file);throw new MissingImageError(file);
    }
  }

  // While an agent reasons before its next visible step, the status shows a
  // running clock (and Claude's thinking-token estimate) so it never looks stalled.
  function showThinking(target,job){
    const thinking=job.thinking;
    if(target.job!==job||!thinking)return;
    const tokens=thinking.tokens>=1000?'~'+(thinking.tokens/1000).toFixed(1)+'k thinking tokens'
      :thinking.tokens>0?'~'+thinking.tokens+' thinking tokens':'';
    target.status=['@'+thinking.agent+' is thinking',formatRuntime(performance.now()-thinking.since),tokens].filter(Boolean).join(' · ');
    if(chat()===target){markMentions(find('[data-work-status]'),target.status);syncPendingRow()}
  }

  // Progress cards for long hosted jobs (ui/progress-cards.js): the
  // component events below still drive each part, and `hosted_job` events add
  // the queue, GPU warm-up, stage, steps and ETA. Each card is a chat turn
  // placed when its job started (placeCardTurns); while the job runs the
  // live card fills that turn's row, and afterwards the row shows the saved
  // snapshot.
  function cardTurnRow(turn){
    const row=document.createElement('div');
    row.className='chat-turn chat-cards';
    row.dataset.chatMessage='';
    row.dataset.cardTurn=turn[7].key;
    const job=chat().job;
    if(!(job?.cardTurns?.get(turn[7].key)===turn&&FabricProgressCards.liveKey(job.board,turn[7].key)))
      row.append(FabricProgressCards.renderSaved(document,turn[7]));
    return row;
  }
  function cardRows(log){
    return new Map([...log.querySelectorAll('[data-card-turn]')].map(row=>[row.dataset.cardTurn,row]));
  }
  function referenceCardRow(log,job){
    return job?.referencePending&&job.referenceCardKey?cardRows(log).get(job.referenceCardKey)??null:null;
  }
  // New cards become turns at the end of the chat, and every placed turn
  // follows its card. Returns whether a turn was added (the chat re-renders).
  function placeCardTurns(target,job){
    if(!job.board)return false;
    const placed=job.cardTurns??=new Map();
    const now=performance.now();
    let added=false, changed=false;
    for(const key of FabricProgressCards.newTurnKeys(job.board,placed)){
      const turn=FabricProgressCards.cardTurn(job.board,key,now,Date.now());
      target.messages.push(turn);
      placed.set(key,turn);
      added=true;
      if(job.referencePending&&!job.referenceCardKey&&job.board.cards.get(key)?.tool==='image')job.referenceCardKey=key;
    }
    for(const turn of placed.values()){
      if(FabricProgressCards.updateTurn(turn,job.board,now))changed=true;
      if(turn[7].final){keepCardPictures(target,job,turn);void addCardThumb(target,job,turn)}
    }
    if(added||changed)saveWorkspace();
    return added;
  }
  // A finished card's full picture (its result, else its input) is kept in
  // the conversation's pictures, labelled by what it was for, and the card
  // remembers its id: the viewer opens it after a reload, not the preview.
  function keepCardPictures(target,job,turn){
    const snap=turn[7];
    const keep=found=>{
      const picture=FabricProgressCards.livePicture(found);
      if(!picture)return null;
      // Already in the conversation (the proposal message shows the same
      // picture): the card points at that entry.
      const bytes=Math.floor(picture.base64.length*3/4)-(picture.base64.endsWith('==')?2:picture.base64.endsWith('=')?1:0);
      const same=target.library?.find(entry=>entry.file instanceof Blob&&entry.file.size===bytes&&entry.file.type===picture.mime);
      if(same)return same.id;
      return picture?libraryAddView(target,picture,{title:FabricProgressCards.pictureLabel(found),origin:'working_picture'})?.id??null:null;
    };
    let changed=false;
    if(snap.kind==='card'&&!snap.picture){
      const id=keep(job.board?.cards.get(snap.key));
      if(id){snap.picture=id;changed=true}
    }else if(snap.kind==='batch'){
      for(const found of job.board?.cards.values()??[]){
        if(!found.part||!found.batch)continue;
        const part=snap.parts?.find(item=>item.title===FabricProgressCards.view(found,0).title);
        if(!part||part.picture)continue;
        const id=keep(found);
        if(id){part.picture=id;changed=true}
      }
    }
    if(changed)saveWorkspace();
  }
  // A finished card keeps a small copy of its picture (its result, else its
  // input), so it reads the same after a reload.
  async function addCardThumb(target,job,turn){
    if(turn[7].thumb||turn[7].kind!=='card'||job.thumbing?.has(turn))return;
    const found=job.board?.cards.get(turn[7].key);
    const source=found?.result??found?.thumbnail;
    if(!source?.base64)return;
    (job.thumbing??=new Set()).add(turn);
    try{
      const bitmap=await createImageBitmap(new Blob([FabricRigGLB.decode(source.base64)],{type:source.mime}));
      const scale=Math.min(1,192/Math.max(bitmap.width,bitmap.height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
      bitmap.close?.();
      const url=canvas.toDataURL('image/webp',.8);
      const [head,data]=url.split(',');
      const mime=/image\/webp/.test(head)?'image/webp':'image/png';
      turn[7]={...turn[7],thumb:{mime,base64:data}};
      saveWorkspace();
      if(chat()===target&&target.job!==job)renderChat();
    }catch(error){console.warn('Could not keep the card picture',error)}
  }
  function syncCards(target){
    if(chat()!==target)return;
    const log=find('.transcript');
    const job=target.job;
    if(!job?.board||!job.cardTurns)return false;
    const now=performance.now();
    const rows=cardRows(log);
    // Whether a card's content changed (its row can grow): the chat then keeps the newest in view.
    let moved=false;
    job.turnNodes??=new Map();
    for(const [key,turn] of job.cardTurns){
      const row=rows.get(key);
      if(!row||!FabricProgressCards.liveKey(job.board,key)||target.messages.indexOf(turn)<0)continue;
      // renderChat rebuilds the log often: a card built for this board
      // version moves into the new row, so thumbnails are not decoded again.
      let built=job.turnNodes.get(key);
      if(built?.version!==job.board.version){
        built={version:job.board.version,node:FabricProgressCards.renderLive(document,job.board,key,now,job.placeholders??=new Map())};
        job.turnNodes.set(key,built);
      }
      if(built.node.parentNode!==row){row.replaceChildren(built.node);moved=true}
    }
    // "Attach my own instead" and "Build without reference" stay with the
    // reference card, and leave it once the proposal replaces them.
    const referenceRow=referenceCardRow(log,job);
    for(const [,row] of rows){
      const actions=row.querySelector('.reference-pending-actions');
      if(actions&&row!==referenceRow)actions.remove();
      else if(actions)for(const button of actions.querySelectorAll('button'))button.disabled=!!job.stopping;
    }
    if(referenceRow&&!referenceRow.querySelector('.reference-pending-actions')){
      const actions=referencePendingActions(target);
      if(actions){referenceRow.append(actions);moved=true}
    }
    // Between events only the clocks and the batch line change.
    for(const time of log.querySelectorAll('[data-card-time]')){
      const card=job.board.cards.get(time.dataset.cardTime);
      if(card)time.textContent=FabricProgressCards.view(card,now).time;
    }
    for(const eta of log.querySelectorAll('[data-card-eta]')){
      const card=job.board.cards.get(eta.dataset.cardEta);
      if(card)eta.textContent=FabricProgressCards.view(card,now).eta;
    }
    const line=rows.get(FabricProgressCards.batchKey(job.board))?.querySelector('[data-batch-line]');
    if(line)line.textContent=FabricProgressCards.narrate(job.board,now);
    return moved;
  }
  function boardFor(job){
    job.board??=FabricProgressCards.createBoard();
    job.board.version=(job.board.version|0)+1;
    return job.board;
  }
  // A finished card leaves one line in the chat history ("Pirate_Head on
  // TRELLIS · done in 41 s"); a component batch leaves one line for all its
  // parts. A long job that finished in the background notifies.
  // Returns whether it added a line.
  function settleCard(target,job,card){
    if(!card||card.recorded||!FabricProgressCards.isFinal(card))return false;
    card.recorded=true;
    const now=performance.now();
    const notify=name=>invoke('notify_model_ready',{name:name.slice(0,96),
      duration:FabricProgressCards.formatDuration(FabricProgressCards.elapsedNow(card,now))})
      .catch(error=>console.warn('Model notification unavailable',error));
    if(!card.batch){
      if(FabricProgressCards.notifies(card,document.hasFocus()))notify(card.part??card.title??'Your model');
      // The card's own turn now shows how it ended (placeCardTurns).
      return placeCardTurns(target,job);
    }
    // A batch notifies once, when its last part settles.
    const parts=[...job.board.cards.values()].filter(item=>item.batch);
    if(job.board.batch&&!job.board.batch.recorded&&parts.every(item=>FabricProgressCards.isFinal(item)||item.state==='planned')){
      job.board.batch.finished=now;
      job.board.batch.recorded=true;
      if(!document.hasFocus()&&now-job.board.batch.started>60_000&&parts.some(item=>item.state==='done')){
        invoke('notify_model_ready',{name:'Components',
          duration:FabricProgressCards.formatDuration((now-job.board.batch.started)/1000)})
          .catch(error=>console.warn('Model notification unavailable',error));
      }
      return placeCardTurns(target,job);
    }
    return false;
  }
  // At the end of a job, whatever still ran is stopped and summarised.
  function closeCards(target,job){
    if(!job.board)return;
    const now=performance.now();
    FabricProgressCards.stopAll(job.board,now);
    for(const card of job.board.cards.values())if(!card.batch)settleCard(target,job,card);
    if(job.board.batch)job.board.batch.recorded=true;
    placeCardTurns(target,job);
  }
  // A note's chat label follows it: waiting, then read once an agent took it
  // (`notes_taken`), or sent after the run when the run ended first.
  function markNotes(target,job,ids,state){
    for(const id of ids){
      const message=job.notes?.get(id);
      // Read before its id came back to the app: marked when it does.
      if(!message){if(state==='read')(job.readEarly??=new Set()).add(id);continue}
      message[0]=FabricChatPending.noteLabel(state);
      job.notes.delete(id);
    }
    saveWorkspace();
  }
  {
    const log=find('.transcript');
    log.addEventListener('click',async event=>{
      const target=chat(), job=target.job;
      const cancel=event.target.closest?.('[data-card-cancel]');
      const choice=event.target.closest?.('[data-card-choice]');
      if(!job||(!cancel&&!choice))return;
      const button=cancel??choice;
      button.disabled=true;
      try{
        if(cancel)await invoke('cancel_hosted_job',{jobId:job.id,card:cancel.dataset.cardCancel});
        else await invoke('decide_scene_component',{jobId:job.id,name:choice.dataset.cardPart,retry:choice.dataset.cardChoice==='retry'});
      }catch(error){
        button.disabled=false;
        target.status=String(error);
        markMentions(find('[data-work-status]'),target.status);
      }
    });
    // A card's picture opens full size, with the run's other pictures.
    const openCardPicture=event=>{
      const key=FabricProgressCards.pictureKeyOf(event);
      const row=key&&event.target.closest?.('[data-card-turn]');
      if(!row)return;
      const target=chat(), job=target.job;
      const at=target.messages.findIndex(turn=>FabricProgressCards.isCardTurn(turn)&&turn[7].key===row.dataset.cardTurn);
      if(at<0)return;
      const {pictures,index}=FabricProgressCards.runPictures(target.messages,at,key,{board:job?.board,library:target.library});
      if(!pictures.length)return;
      // A picture still held only by the running job joins the conversation's
      // pictures now, so Save and Export work on the full picture.
      for(const shown of pictures){
        if(shown.entry||shown.note||!shown.picture?.base64)continue;
        const entry=libraryAddView(target,shown.picture,{title:shown.label,origin:'working_picture'});
        if(entry){shown.entry=entry;shown.picture={file:entry.file}}
      }
      FabricChatTimeline.openPictures(document,pictures,index,{actions:shown=>{
        const file=shown.entry?.file??(shown.picture?.base64?new File([FabricRigGLB.decode(shown.picture.base64)],'picture.'+(shown.picture.mime==='image/webp'?'webp':shown.picture.mime==='image/jpeg'?'jpg':'png'),{type:shown.picture.mime}):null);
        return file?[chatImageActions(target,{file,prompt:shown.label??'Picture'})]:[];
      }});
    };
    log.addEventListener('click',openCardPicture);
    log.addEventListener('keydown',openCardPicture);
  }

  async function retainRuntimeImage(target,job,image){
    if(!image?.base64||!image.mime)return null;
    const key=FabricReferences.contentKey(image.base64);
    const decoded=await decodeChatImage(image,image.name||'Generated image');
    const entry=libraryAddView(target,image,{title:image.name||'Generated image',origin:image.reference?(image.source?'fetched':'generated_reference'):'generated_image',source:image.source??null,sourcePage:image.sourcePage??null,approved:false});
    if(!entry)return null;
    job.imageArtifactKeys??=new Set();
    if(!job.imageArtifactKeys.has(key)&&!target.messages.some(turn=>turn[3]?.file===entry.file)){
      job.imageArtifactKeys.add(key);
      record(target,'@'+job.agent,image.reference?'Reference ready for review':image.name||'Image ready',
        {...decoded,file:entry.file,prompt:image.name||'Image',source:image.source??null,sourcePage:image.sourcePage??null});
    }
    saveWorkspace(true);
    if(chat()===target)renderChat();
    return entry;
  }
  function queueRuntimeImages(target,job,images,after){
    job.imageArtifactQueue=(job.imageArtifactQueue??Promise.resolve()).then(async()=>{
      const entries=[];
      for(const image of images??[]){const entry=await retainRuntimeImage(target,job,image);if(entry)entries.push(entry);}
      if(after)await after(entries);
    }).catch(error=>{record(target,'Fabric 3D','Could not display image: '+String(error));if(chat()===target)renderChat();});
    return job.imageArtifactQueue;
  }
  function receiveProgress(target, job, event){
    if(event.kind==='cloud_questions_closed'){
      for(const review of job.imageReviews?.values()??[])for(const group of review.controls)group.remove();
      job.imageReviews?.clear();FabricCloudQuestions.close(job.id);return;
    }
    if(!FabricRenderImages.active(job,target.job))return;
    if(event.kind==='local_activity'){
      job.localName=event.backend||'Local agent';
      if(typeof event.live==='boolean')job.localLive=event.live;
      job.action=job.localAction=String(event.message||'Thinking').slice(0,500);
      target.status=job.localAction;
      if(!event.partial)addActivityStep(job,job.agent,job.localAction);
      if(chat()===target){
        if(job.localBackend)input.placeholder=job.localLive?'Send a follow-up…':'Queue a follow-up…';
        markMentions(find('[data-work-status]'),target.status);
        renderComposerActions();
        syncPendingRow();
      }
      return;
    }
    if(job.localBackend&&['stage','activity','focus'].includes(event.kind)&&event.message)
      job.localAction=String(event.message).slice(0,500);
    if(event.kind==='cloud_task'){
      job.cloudTaskResult=event.task_id;job.cloudTaskStatus=event.state;
      target.status=event.message||'Working on your request';job.action=target.status;
      if(chat()===target){refreshRuntime();syncPendingRow();}return;
    }
    if(event.kind==='image_error'){record(target,'Fabric 3D','Could not display image: '+event.message);if(chat()===target)renderChat();return;}
    if(event.kind==='image_artifact'){queueRuntimeImages(target,job,[event.image]);return;}
    if(event.kind==='reference_approved'){
      queueRuntimeImages(target,job,event.images,entries=>{
        for(const entry of entries){entry.approved=true;entry.rejected=false;if(!target.references.some(ref=>ref.file===entry.file))target.references.push({file:entry.file,source:null});}
        saveWorkspace(true);if(chat()===target)renderChat();
      });return;
    }
    if(event.kind==='cloud_question'){
      if(FabricCloudQuestions.isReview(event)){
        queueRuntimeImages(target,job,event.images,entries=>{
          if(!FabricRenderImages.active(job,target.job))return;
          job.imageReviews??=new Map();
          if(job.imageReviews.has(event.id))return;
          const turns=entries.map(entry=>target.messages.findLast(turn=>turn[3]?.file===entry.file));
          if(turns.length!==event.images.length||turns.some(turn=>!turn))throw new Error('Reference image unavailable');
          const controls=FabricCloudQuestions.reviewControls(event,async(answer,decision)=>{
            await invoke('answer_scene_question',{jobId:job.id,id:event.id,answer,...decision});
            job.imageReviews.delete(event.id);
            entries.forEach((entry,i)=>{
              entry.approved=decision.referenceDecisions[i];entry.rejected=!entry.approved;
              if(entry.approved){
                if(!target.references.some(ref=>ref.file===entry.file))target.references.push({file:entry.file,source:entry.source??null});
              }else target.references=target.references.filter(ref=>ref.file!==entry.file);
            });
            saveWorkspace(true);if(chat()===target)renderChat();
          });
          job.imageReviews.set(event.id,{controls,turns});
          if(chat()===target){renderChat();controls[0].scrollIntoView?.({block:'nearest'})}
        });
        return;
      }
      queueRuntimeImages(target,job,event.images).then(()=>{
        if(!FabricRenderImages.active(job,target.job))return;
        FabricCloudQuestions.show(job.id,event,{
          answer:async(answer,decision={})=>{
            await invoke('answer_scene_question',{jobId:job.id,id:event.id,answer,...decision});
            if(decision.referenceApproved)await queueRuntimeImages(target,job,event.images,entries=>{
              for(const entry of entries){entry.approved=true;entry.rejected=false;if(!target.references.some(ref=>ref.file===entry.file))target.references.push({file:entry.file,source:null});}
              saveWorkspace(true);if(chat()===target)renderChat();
            });
          },
          preview:image=>{const key=FabricReferences.contentKey(image.base64);const entry=target.library?.find(entry=>entry.key===key);if(entry)previewFile(target,entry.file,image.name);},
          stop:()=>invoke('stop_scene',{jobId:job.id})
        },target.sceneId);
      });
      return;
    }
    if(event.kind==='generation_silhouette'){
      void showGenerationSilhouette(target,job,event);
      return;
    }
    const provider=FabricNetwork.providerFromEvent(network.provider,event);
    if(provider!==network.provider)setNetwork({provider});
    if(event.kind==='hosted_job'){
      const card=FabricProgressCards.applyHostedJob(boardFor(job),event,performance.now());
      const added=placeCardTurns(target,job)|settleCard(target,job,card);
      if(chat()===target){
        if(added)renderChat();
        else syncCards(target);
      }
      return;
    }
    if(['component_batch','component_progress','component_failed','component_mesh'].includes(event.kind)){
      const board=boardFor(job);
      if(event.kind==='component_batch')FabricProgressCards.startBatch(board,performance.now());
      else if((placeCardTurns(target,job)|settleCard(target,job,FabricProgressCards.applyComponent(board,event,performance.now())))&&chat()===target)renderChat();
      // The component panel and preview below carry on as before.
    }
    if(event.kind==='component_batch'){
      job.components=new Map();
      job.componentMeshes=new Map();
      job.componentViews=[];
      job.componentDraft=false;
      if(chat()===target)syncActivity(target);
      return;
    }
    if(['component_progress','component_failed','component_mesh'].includes(event.kind)){
      const name=event.name;
      job.components??=new Map();
      const previous=job.components.get(name)??{};
      const state=event.kind==='component_mesh'?'Mesh preview ready'
        :event.kind==='component_failed'?'Component failed · choose an option':event.state;
      // Component states arrive in tool terms (hosted_progress::user_text).
      const waiting=/^Waiting for (model_gen|TRELLIS)/.test(state);
      const isMask=event.image?.base64&&!waiting&&event.image.mime==='image/png';
      const mask=isMask?'data:image/png;base64,'+event.image.base64:previous.mask;
      if(event.kind==='component_failed'&&chat()===target)reviewComponents.open=true;
      job.components.set(name,{...previous,mask,state,
        error:event.kind==='component_failed'?String(event.error??'').slice(0,400):null});
      if(event.image?.base64&&['image/png','image/jpeg','image/webp'].includes(event.image.mime)){
        const label=name+' · '+(waiting?'3D model input':'segment mask');
        const views=[...(job.componentViews??[])];
        const current=views.findIndex(view=>view.name===label);
        if(current>=0)views[current]={...event.image,name:label};
        else if(views.length<16)views.push({...event.image,name:label});
        job.componentViews=views;
        libraryAddView(target,event.image,{title:label.replaceAll('_',' '),origin:waiting?'model_gen_input':'segment_mask'});
      }
      if(event.kind==='component_failed'||state!==previous.state) addActivityStep(job,event.agent,name+' · '+state);
      if(state==='Skipped · generation failed')record(target,'Fabric 3D',name.replaceAll('_',' ')+' was skipped after generation failed. Retry in a new request or supply a clearer reference.');
      if(event.kind==='component_mesh')previewComponent(target,job,event);
      job.action=name+' · '+state;
      if(chat()===target)syncActivity(target);
      return;
    }
    if(event.kind==='draft_image'){
      void showDraft(target,job,event);
      return;
    }
    // A reference generated without a model turn: say what is coming at once,
    // and hold its place with a clock, "Attach my own instead" and "Build
    // without reference" until the proposal replaces it.
    if(event.kind==='reference_pending'){
      if(!job.referencePending){
        job.referencePending={since:performance.now(),files:job.requestFiles??[]};
        job.referenceCardKey=[...(job.cardTurns?.keys()??[])].findLast(key=>{
          const card=job.board?.cards.get(key);
          return card?.tool==='image'&&!FabricProgressCards.isFinal(card);
        })??null;
        // Fabric's own fixed line, not something the agent wrote.
        if(typeof event.message==='string'&&event.message.trim())record(target,'Fabric 3D',event.message.trim());
      }
      if(chat()===target)renderChat();
      return;
    }
    if(event.kind==='rendered_images'){
      void appendRenderedImages(target,job,event.images).catch(error=>{record(target,'Fabric 3D','Could not attach the render: '+String(error));if(chat()===target)renderChat()});
      return;
    }
    // @all took the waiting notes at an agent turn (notes.rs): each note's
    // label says it was read, and when; its answer follows as @all's message.
    if(event.kind==='notes_taken'){
      markNotes(target,job,Array.isArray(event.ids)?event.ids:[],'read');
      if(chat()===target)renderChat();
      return;
    }
    // The agent that read a note answers it: one voice, "Fabric", marked as
    // the reply to that message.
    if(event.kind==='note_reply'){
      const agent=agents.known(event.agent)?event.agent:agents.fallback();
      if(typeof event.message==='string'&&event.message.trim()){
        record(target,'Fabric',FabricProgressCards.chatText(event.message.trim()));
        FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'note_reply',ids:Array.isArray(event.ids)?event.ids:[],agent});
      }
      addActivityStep(job,agent,event.failure?'Re-planned after a failed step':'Answered your message');
      if(chat()===target)renderChat();
      return;
    }
    if(event.kind==='image_views'){
      job.imageViews=Array.isArray(event.views)?event.views:[];
      for(const view of job.imageViews)libraryAddView(target,view,{title:view.name||'Check view',origin:'check_view'});
      if(chat()===target)syncImageViews(target);
      return;
    }
    if(event.kind==='thinking'){
      const agent=typeof event.agent==='string'&&event.agent?event.agent:job.agent??agents.fallback();
      if(job.thinking?.agent!==agent){
        job.statusBeforeThinking??=target.status;
        job.thinking={agent,since:performance.now(),tokens:0};
      }
      if(Number.isFinite(event.tokens))job.thinking.tokens=event.tokens;
      job.thinkingTimer??=setInterval(()=>showThinking(target,job),1000);
      showThinking(target,job);
      return;
    }
    if(job.thinking&&event.kind!=='usage'&&event.kind!=='skills'){
      // A visible step ends the think; later events set their own status.
      job.thinking=null;
      target.status=job.statusBeforeThinking??target.status;
      job.statusBeforeThinking=undefined;
      if(chat()===target)markMentions(find('[data-work-status]'),target.status);
    }
    // The turn as it is written: words and steps that update in place (ui/stream.js).
    if(FabricStream.handles(event.kind)){
      if(FabricStream.apply(job.stream??=FabricStream.create(),event,performance.now())&&chat()===target)syncStream(target);
      followStep(target,job,event);
      // A Blender step stopped at its time limit (step_limit.rs): one plain
      // line in Fabric's voice; the agent is told what to do instead.
      const stopped=FabricChatPending.stoppedLine(event);
      if(stopped){
        record(target,'Fabric 3D',stopped);
        if(chat()===target)renderChat();
      }
      // A step that changed nothing names the cards of the jobs it ran: their
      // saved turns read "No visible change" too (turn[7].changed).
      if(event.kind==='step-end'&&event.state==='no-change'&&job.board&&FabricProgressCards.markUnchanged(job.board,event.cards).length){
        job.board.version=(job.board.version|0)+1;
        if(placeCardTurns(target,job)&&chat()===target)renderChat();
        else syncCards(target);
      }
      return;
    }
    const handoff=event.kind==='handoff'||event.kind==='message'&&(event.to||event.internal);
    if(handoff){
      addActivityStep(job,event.agent,event.to?'→ @'+event.to+' · '+event.message:event.message,event.chat==='specialist_report');
    }else if(['activity','stage','message','agent_step'].includes(event.kind)){
      addActivityStep(job,event.agent,event.message,event.chat==='specialist_report');
    }else if(event.kind==='focus'){
      addActivityStep(job,event.agent,[event.message,event.name].filter(Boolean).join(' · '));
    }else if(event.kind==='sculpt_pass'){
      addActivityStep(job,sculptPassAgent(job,event),'Pass '+event.number+' · '+event.task);
    }else if(event.kind==='provider_paused'){
      addActivityStep(job,event.agent,'Waiting for provider · '+event.reason);
    }else if(event.kind==='provider_retry'){
      addActivityStep(job,event.agent,'Retrying the provider in '+event.seconds+'s');
    }else if(event.kind==='provider_resuming'){
      addActivityStep(job,event.agent,'Retrying the provider');
    }else if(event.kind==='retry'){
      addActivityStep(job,job.agent,typeof event.message==='string'&&event.message.trim()?FabricProgressCards.userText(event.message):'Revising the last step');
    }
    // A specialist's or the review's closing words: a report in the run's
    // work group (ui/chat-timeline.js), never sent back to the agents; the
    // full text is in the activity panel too.
    // Fabric marks it at the source (scene.rs: "chat":"specialist_report").
    const report=event.kind==='message'&&event.chat==='specialist_report'&&typeof event.message==='string'&&event.message.trim();
    if(report){
      FabricStream.settle(job.stream);
      record(target,'@'+event.agent,event.message.trim());
      FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'report',agent:String(event.agent??'')});
      if(chat()===target){syncActivity(target);renderChat()}
      return;
    }
    if(event.kind==='agent_step'||handoff){
      if(chat()===target)syncActivity(target);
      return;
    }
    if(event.kind==='usage'){
      job.sawUsage=true;
      showUsage(event.usage);
      // Output tokens only, once per provider turn, kept with the conversation.
      job.usageSeen??=new Set();
      if(FabricConversationUsage.add(target,event.usage,{seen:job.usageSeen,runKey:String(job.started)})){
        saveWorkspace();
        if(chat()===target)renderConversationUsage();
        if(page==='config')renderUsageTable();
      }
      return;
    }else if(event.kind==='skills'){
      const skills=event.skills;
      if(!Array.isArray(skills)||!skills.length)return;
      job.skillsByAgent??=new Map();
      const signature=skills.map(skill=>skill.id).join(',');
      if(job.skillsByAgent.get(event.agent)===signature)return;
      job.skillsByAgent.set(event.agent,signature);
      // Which skills an agent loaded is detail for the activity panel.
      addActivityStep(job,event.agent,'Skills: '+skills.map(skill=>skill.title??skill.id).join(', '));
      if(chat()===target)syncActivity(target);
      return;
    }else if(event.kind==='sculpt_pass'){
      job.stageBase=job.preview;
      job.shadedBase=job.shaded;
      job.agent=sculptPassAgent(job,event);
      job.focus=null;
      job.focusPoint=null;
      job.action='Pass '+event.number+' · '+event.task;
      target.status='@'+job.agent+' · '+job.action;
    }else if(event.kind==='stage'){
      job.stageBase=job.preview;
      job.shadedBase=job.shaded;
      job.canSteer=event.canSteer===true;
      job.agent=event.agent;
      job.focus=null;
      job.focusPoint=null;
      job.action=event.message;
      target.status=FabricSoloResult.who(event.agent)+' is working…';
    }else if(event.kind==='focus'){
      job.agent=event.agent||job.agent;
      job.focus=event.name;
      job.focusPoint=Array.isArray(event.point)&&event.point.length===3&&event.point.every(Number.isFinite)?event.point:null;
      job.action=event.message;
      target.status='@'+event.agent+' · '+event.message+' · '+event.name;
    }else if(event.kind==='retry'){
      job.preview=job.checkpoint??job.stageBase;
      job.shaded=job.checkpoint??job.shadedBase;
      job.focus=null;
      job.focusPoint=null;
      target.status=job.agent===agents.coordinator?.id?'@'+job.agent+' is revising the workflow…':'@'+job.agent+' is repairing the stage…';
    }else if(event.kind==='provider_retry'){
      job.providerPaused=false;
      target.status=`@${event.agent} · ${event.reason} · Retry ${event.attempt}/${event.total} in ${event.seconds}s`;
    }else if(event.kind==='provider_paused'){
      job.providerPaused=true;
      job.pausedReason=event.reason;
      target.status=FabricNetwork.pausedText(event)??`@${event.agent} · ${event.reason} · Waiting to retry. Scene progress is kept.`;
      record(target,'Fabric 3D',target.status);
    }else if(event.kind==='provider_resuming'){
      job.providerPaused=false;
      target.status='@'+event.agent+' is retrying the provider…';
    }else if(event.kind==='notice'){
      // From Fabric, not the agent: e.g. a text-only model skipped its images.
      record(target,'Fabric 3D',FabricProgressCards.chatText(event.message));
    }else if(event.kind==='briefing'){
      // @all's update at a moment that matters: a model made, a plan
      // changed, something that went wrong (an agent's `update`, the opening
      // plan, or a fact Fabric reports). The rest is in the activity panel.
      // It is the final form of the words streamed for the turn.
      FabricStream.settle(job.stream);
      record(target,event.agent==='fabric'?FabricSoloResult.SENDER:'@'+(agents.known(event.agent)?event.agent:agents.coordinator?.id??job.agent),FabricProgressCards.chatText(event.message));
      // @all routing work to a specialist after its opening (live.rs
      // `dispatch`): a working line in the run's work group.
      if(event.chat==='handoff')FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'handoff'});
    }else if(event.kind==='message'){
      // Only @all speaks in the chat; the others' reports are handled above.
      if(event.agent===agents.coordinator?.id)FabricStream.settle(job.stream);
      if(event.agent===agents.coordinator?.id)record(target,'@'+event.agent,FabricProgressCards.chatText(event.message));
    }else if(event.kind==='activity'){
      job.agent=event.agent;
      job.focus=null;
      job.focusPoint=null;
      job.action=event.message;
      target.status=FabricSoloResult.who(event.agent)+' · '+event.message;
    }else if(event.kind==='render_progress'){
      job.renderFrames=event.frames;
      target.status='@renderer · Rendering frames '+event.frames;
      if(chat()===target){
        markMentions(find('[data-work-status]'),target.status);
        renderStatus.textContent='Rendered '+event.frames;
      }
      return;
    }else if(event.kind==='live_base'){
      // The scene the job started from, as the backend sees it: updates name this revision as their base.
      job.baseRevision=typeof event.revision==='string'?event.revision:undefined;
      job.baseImages=Array.isArray(event.images)?event.images:null;
      rigEditor.tagAsset(target.asset,job.baseRevision,job.baseImages);
      return;
    }else if(event.kind==='scene_ops'){
      // Blender's edit as it runs (scene_ops.rs): applied in place on the scene on screen.
      const reverted=job.revertedCalls??=new Set();
      FabricSceneOps.decode(event).then(batch=>{
        if(target.job!==job)return;
        const current=shadedAsset(target),next=FabricSceneOps.withOps(current,batch,{reverted});
        if(!next||next===current)return;
        sameTag(next,current);
        job.shaded=next;
        followRenames(target,batch.ops);
        if(chat()===target&&target.view==='main'&&!showingDraft(target)){
          syncViewport();
          reportApplied(job,FabricLiveLog.batch(event,batch));
        }
      });
      return;
    }else if(event.kind==='op_sync'){
      // This run takes viewer edits while it works.
      job.opSync=event.enabled===true;
      if(chat()===target)syncViewport();
      return;
    }else if(event.kind==='user_ops_superseded'||event.kind==='user_ops_applied'){
      return;
    }else if(event.kind==='scene_ops_revert'){
      // That call's edit was not kept: what it streamed comes off the scene.
      (job.revertedCalls??=new Set()).add(event.call);
      const current=shadedAsset(target),next=FabricSceneOps.withoutCall(current,event.call);
      if(next!==current){
        sameTag(next,current);
        job.shaded=next;
        if(chat()===target&&target.view==='main'){
          syncViewport();
          reportApplied(job,FabricLiveLog.revert(event));
        }
      }
      return;
    }else if(event.kind==='scene_update'){
      job.componentDraft=false;
      const applied=receiveSceneUpdate(target,job,event);
      if(job.shaded?.meshes?.length)revealGeneratedMesh(job);
      if(chat()===target){
        markMentions(find('[data-work-status]'),target.status);
        if(target.view==='main'){
          syncViewport();
          if(applied)reportApplied(job,FabricLiveLog.update(event));
        }
        else syncActivity(target);
      }
      return;
    }else if(event.kind==='rollback'){
      // Fabric put the last good scene back (safety.rs): a later failure must
      // not adopt a checkpoint it dropped. The result says what is kept.
      const kept=event.rolled_back?.steps_kept|0;
      job.committed=(job.committed??[]).slice(0,kept);
      job.checkpoint=kept?job.committed.at(-1)?.asset??null:null;
      return;
    }else if(event.kind==='checkpoint'){
      // Numbered as Fabric's record of the run counts them (run_record.rs):
      // a stopped run says which of them the scene kept.
      job.checkpointCount=(job.checkpointCount|0)+1;
      let checkpoint=centerAsset(event.scene);
      if(checkpoint)checkpoint.runSeq=job.checkpointCount;
      if(checkpoint&&Array.isArray(event.scene.image_hashes))checkpoint.imageHashes=event.scene.image_hashes;
      // The checkpoint includes the operations streamed up to its version; newer ones stay on top.
      if(checkpoint)checkpoint=FabricSceneOps.carry(checkpoint,job.shaded,event.opVersion);
      // A checkpoint is the newest finished scene, with its GLB. When it is the scene the live updates
      // already show (same revision), the viewport keeps its objects and only swaps the asset.
      const shown=FabricLive.checkpointShown(job,checkpoint,job.baseRevision);
      job.checkpoint=checkpoint;
      // A committed agent edit is its own undo step, named by Fabric. Only
      // the newest scenes are held; older steps merge into the next.
      if(checkpoint&&event.step?.label){
        // `at`: when Fabric committed it (safety.rs), so a step from Blender made between two of the
        // run's steps goes between them (scene-actions.js placeStep).
        job.committed=[...(job.committed??[]),{asset:checkpoint,label:event.step.label,agent:event.step.agent,id:event.step.id,
          at:Number.isFinite(event.step.at)?event.step.at:Date.now(),
          ...(Array.isArray(event.step.changes)?{changes:event.step.changes}:{})}];
        // Older steps leave memory: kept on disk, each its own undo step (scene-actions.js keepAside).
        job.committed.slice(0,-4).forEach(step=>{if(step.asset&&!step.keptAside){step.keptAside=true;FabricSceneActions.keepAside(target,step)}});
      }
      if(checkpoint?.meshes?.length)revealGeneratedMesh(job);
      if(checkpoint&&shown){
        job.shaded=checkpoint;
        job.liveStale=false;
        if(chat()===target){
          syncViewport();
          reportApplied(job,FabricLiveLog.checkpoint(event,false));
        }
      }else if(checkpoint&&chat()===target){
        syncLive();
        reportApplied(job,FabricLiveLog.checkpoint(event,true));
      }
      if(job.steps?.length)target.lastActivity=job.steps.slice();
      if(chat()===target)syncExportButton(target);
      saveWorkspace(true);
      return;
    }else if(event.kind==='preview'){
      // Stage results carry their GLB; live drafts from a running script carry geometry only.
      if(event.component_draft)job.componentDraft=true;
      const glb=typeof event.glb==='string'?event.glb:undefined;
      job.preview=centerAsset({meshes:event.meshes,bones:event.bones,glb},!glb);
      if(job.preview?.meshes?.length)revealGeneratedMesh(job);
      if(job.preview?.glb)job.shaded=job.preview;
      if(job.preview&&job.previewAnchor){
        job.preview.center=job.previewAnchor.center;
        job.preview.extent=Math.max(job.preview.extent,job.previewAnchor.extent);
      }else if(job.preview){
        job.previewAnchor={center:job.preview.center,extent:job.preview.extent};
      }
      if(chat()===target&&target.view==='main'){
        syncViewport();
        return;
      }
    }
    if(chat()===target){
      if(event.kind==='focus'){
        markMentions(find('[data-work-status]'),target.status);
        syncActivity(target);
        draw();
      }else if(['activity','agent_step'].includes(event.kind)){
        markMentions(find('[data-work-status]'),target.status);
        syncActivity(target);
      }else{
        renderChat();
      }
    }else if(event.kind==='provider_paused'||event.kind==='provider_resuming'){
      renderConversations();
    }
  }

  find('[data-retry-provider]').onclick=async()=>{
    const target=chat(),job=target.job;
    if(!job?.providerPaused||job.retrySending||job.stopping)return;
    job.retrySending=true;
    renderChat();
    try{
      await invoke('retry_scene_provider',{jobId:job.id});
    }catch(error){
      if(target.job===job&&!job.stopping)target.status=String(error);
    }finally{
      job.retrySending=false;
      if(chat()===target&&target.job===job)renderChat();
    }
  };

  find('[data-stop]').onclick=async()=>{
    const target=chat(),job=target.job;
    if(!job||job.stopping)return;
    job.stopping=true;
    target.status=job.renderMode?'Stopping render…':'Stopping scene work…';
    renderChat();
    try{
      await invoke('stop_scene',{jobId:job.id});
    }catch(error){
      job.stopping=false;
      target.status=String(error);
      if(chat()===target)renderChat();
    }
  };

  const referenceChoice=find('[data-reference-choice]');
  find('[data-reference-attach]').onclick=()=>{
    const target=chat();
    target.draft=target.pendingReference?.text??target.draft;
    target.attachOwn=null;
    renderChat();
    fileInput.click();
  };
  find('[data-reference-generate]').onclick=()=>{
    const target=chat(),pending=target.pendingReference;
    if(target.busy||!pending||pending.candidates.length)return;
    target.pendingReference=null;
    buildScene(target,'Generate a reference for review. Use reference_image only. Subject: '+pending.text,
      pending.files,{approved:true,buildBrief:pending.text});
  };
  // Quick drafts come before the final reference: seconds each, nothing is
  // built until the user picks a draft or approves a reference made from one.
  find('[data-reference-drafts]').onclick=()=>{
    const target=chat(),pending=target.pendingReference;
    if(target.busy||!pending||pending.candidates.length||!draftsAvailable)return;
    target.pendingReference=null;
    const request=FabricReferences.sketchRequest(pending);
    buildScene(target,request.text,request.files,{approved:request.approved,buildBrief:request.buildBrief});
  };
  // A sketch's buttons: make the final reference from its pose (the reviewed
  // reference path, with its face close-up), or iterate on it in the composer.
  // A sketch is never built from directly.
  function draftBrief(entry){
    return entry.brief||entry.caption||'The subject of '+entry.id+'.';
  }
  // Iterate marks the sketch on its library entry (shown as a chip in the
  // composer); the next message picks it. Nothing is written into the text.
  function iterateOnDraft(target,entry){
    if(target.busy)return;
    FabricReferences.iterateOnSketch(target.library,entry);
    saveWorkspace(true);
    renderChat();
    renderAttachments();
    input.focus();
    input.setSelectionRange(input.value.length,input.value.length);
  }
  function finalReferenceFromDraft(target,entry){
    if(target.busy)return;
    const brief=draftBrief(entry);
    target.pendingReference=null;
    // Recorded before the request goes: only a picked sketch may guide a reference.
    FabricReferences.answerSketches(target.library,entry);
    record(target,'You','Use '+(entry.sketch??'this sketch')+' for the final reference');
    return buildScene(target,FabricReferences.finalReferencePrompt(entry.id,brief),[],{approved:true,buildBrief:brief});
  }
  function draftActions(target,entry){
    return FabricReferences.SKETCH_ACTIONS.map(label=>[label,label==='Iterate'?()=>iterateOnDraft(target,entry):()=>finalReferenceFromDraft(target,entry)])
      .map(([label,action])=>{
      const button=document.createElement('button');
      button.type='button';
      button.textContent=label;
      button.disabled=target.busy;
      button.onclick=action;
      return button;
    });
  }
  // A sketch returned by draft_image: shown as soon as it arrives (a live
  // event) or with the result, once, and added to the library as a draft. The
  // first of a set comes with a short note on what sketches are for.
  async function showDraft(target,job,item){
    const key=String(item?.key??'');
    job.draftKeys??=new Set();
    if(!key||job.draftKeys.has(key))return;
    job.draftKeys.add(key);
    const batch=key.replace(/-\d+$/,'');
    job.draftBatches??=new Set();
    if(!job.draftBatches.has(batch)){
      job.draftBatches.add(batch);
      record(target,'Fabric 3D',FabricReferences.SKETCH_HEADER);
    }
    try{
      const image=await decodeChatImage(item,String(item.prompt||job.buildBrief||''),'Sketch-'+key.replace(/[^\w-]/g,''));
      const agent=agents.known(item.agent)?item.agent:job.agent;
      const source=target.library?.find(entry=>entry.id===item.from);
      record(target,'@'+agent,FabricReferences.draftLabel(item,source?.sketch),image);
      const message=target.messages.at(-1);
      const entry=libraryAdd(target,image.file,{title:'Sketch · Recraft',origin:'draft',caption:item.prompt||job.buildBrief});
      if(entry){
        entry.brief=source?.brief??job.buildBrief;
        entry.sketch=FabricReferences.sketchName(item);
        // Waits for the user's answer on the sketch card.
        if(!entry.picked&&!entry.rejected)entry.awaiting=true;
      }
      saveWorkspace();
      if(chat()===target)renderChat();
    }catch(error){record(target,'Fabric 3D',String(error))}
  }
  find('[data-reference-decline]').onclick=()=>{
    const target=chat(),pending=target.pendingReference;
    if(target.busy||!pending||pending.candidates.length)return;
    target.pendingReference=null;
    buildScene(target,pending.text,pending.files,{approved:true,declined:true});
  };

  // The sketch card, the newest item in the chat once the sketches are in:
  // use one (the final reference is made from its pose), chat about them,
  // or reject them all. Once answered it is gone.
  function sketchCard(target){
    if(target.busy||target.job||target.pendingReference?.candidates?.length)return null;
    const waiting=FabricReferences.awaitingSketches(target.library);
    if(!waiting.length)return null;
    return {items:waiting.map(entry=>({picture:{file:entry.file,name:entry.name},label:entry.sketch??'Sketch'})),
      use:index=>finalReferenceFromDraft(target,waiting[index]),
      discuss:()=>discussSketchSet(target),reject:()=>rejectSketchSet(target)};
  }
  function discussSketchSet(target){
    if(target.busy)return;
    const ids=FabricReferences.discussSketches(target.library);
    if(!ids.length)return;
    target.messages.push(FabricChatTimeline.sketchDecisionTurn('discussing',ids));
    saveWorkspace(true);
    if(chat()===target){renderChat();input.focus()}
  }
  function rejectSketchSet(target){
    if(target.busy)return;
    const ids=FabricReferences.answerSketches(target.library,null);
    if(!ids.length)return;
    target.messages.push(FabricChatTimeline.sketchDecisionTurn('rejected',ids));
    target.rejectedNow=true;
    saveWorkspace(true);
    if(chat()===target){renderChat();input.focus()}
  }
  // A message sent while sketches are open answers them by structure, never
  // by its words: the sketch marked by Iterate is picked, else none is.
  function answerSketchesOnSend(target){
    const iterating=FabricReferences.iteratingSketch(target.library);
    if(!iterating&&!FabricReferences.openSketches(target.library).length)return;
    FabricReferences.answerSketches(target.library,iterating);
  }

  function rejectReferenceSet(target,proposal){
    if(target.busy||target.pendingReference!==proposal)return;
    target.pendingReference=null;
    if(proposal.generated)target.rejectedReferences=(target.rejectedReferences|0)+1;
    target.status='';
    // A structured entry, and the pictures marked: nothing is built from them.
    const ids=referenceIds(target,proposal);
    for(const candidate of proposal.candidates){
      const entry=target.library?.find(item=>item.file===candidate.reference);
      if(entry){entry.rejected=true;entry.approved=false}
    }
    target.messages.push(FabricChatTimeline.referenceDecisionTurn('rejected',ids));
    target.rejectedNow=true;
    saveWorkspace(true);
    if(chat()===target){renderChat();input.focus()}
  }
  const referenceIds=(target,proposal)=>proposal.candidates.map(candidate=>
    target.library?.find(entry=>entry.file===candidate.reference)?.id??candidate.reference?.name??'reference');
  // "Chat about it": the composer opens with the picture attached; it stays
  // pending and nothing is approved.
  function discussReferenceSet(target,proposal){
    if(target.busy||target.pendingReference!==proposal||proposal.discussing)return;
    proposal.discussing=true;
    target.status='';
    target.messages.push(FabricChatTimeline.referenceDecisionTurn('discussing',referenceIds(target,proposal)));
    saveWorkspace(true);
    if(chat()===target){renderChat();renderAttachments();input.focus()}
  }

  function dropCandidate(target,proposal,candidate){
    if(target.busy||target.pendingReference!==proposal)return;
    const left=FabricReferences.dropCandidate(proposal,proposal.candidates.indexOf(candidate));
    if(!left)return rejectReferenceSet(target,proposal);
    target.status=left===1?'Approve the remaining reference, or reject it.':'Approve the remaining '+left+' references together, or reject more.';
    saveWorkspace(true);
    if(chat()===target)renderChat();
  }

  function referenceReviewActions(target){
    const pending=target.pendingReference;
    // Once the user has answered (approve, reject or chat about it) the card
    // is gone; a new proposal brings a new card.
    if(!pending?.candidates?.length||pending.discussing||target.queuedApproval?.proposal===pending)return null;
    const actions=document.createElement('div');
    actions.className='reference-review-actions';
    actions.setAttribute('role','group');
    actions.setAttribute('aria-label','Reference review');
    // Exactly three answers. Only the first approves; nothing typed ever does.
    for(const [label,title,decision,action] of [
      ['Approve and build','Build the 3D model from this picture','approve',()=>queueApproval(target,pending,pending.candidates.map((_,index)=>index))],
      ['Chat about it','Ask for changes or ask a question; the picture stays attached and nothing is approved','discuss',()=>discussReferenceSet(target,pending)],
      ['Reject','Drop this picture and say what you want instead','reject',()=>rejectReferenceSet(target,pending)]
    ]){
      const button=document.createElement('button');
      button.type='button';
      // Approve may be pressed during a running turn: the build waits for it (queueApproval).
      button.disabled=decision==='approve'?false:target.busy||(decision==='discuss'&&!!pending.discussing);
      button.title=title;
      button.dataset.referenceDecision=decision;
      button.textContent=label;
      button.onclick=action;
      actions.append(button);
    }
    return actions;
  }

  // "Attach my own" on a proposal: the file dialog opens, and the images the
  // user picks are sent with the brief in place of the proposal
  // (fileInput.onchange). Cancelling the dialog leaves the proposal open.
  function attachOwnInstead(target,proposal){
    if(target.busy||target.pendingReference!==proposal)return;
    target.attachOwn=proposal;
    fileInput.click();
  }

  // "Quick pose sketches" on a proposal: the same sketches as from the
  // reference choice, of the proposal's brief. The proposal is dropped; the
  // sketch the user picks becomes the basis of the final reference.
  function sketchesInstead(target,proposal){
    if(target.busy||target.pendingReference!==proposal||!FabricReferences.offersSketches(proposal,draftsAvailable))return;
    const request=FabricReferences.sketchRequest(proposal);
    target.pendingReference=null;
    record(target,'You',FabricReferences.PROPOSAL_SKETCHES);
    return buildScene(target,request.text,request.files,{approved:request.approved,buildBrief:request.buildBrief});
  }

  // "Build without reference" on a proposal: the brief again, from the text alone.
  function buildWithoutProposal(target,proposal){
    if(target.busy||target.pendingReference!==proposal)return;
    const request=FabricReferences.buildWithoutReference(proposal);
    target.pendingReference=null;
    record(target,'You',FabricReferences.PROPOSAL_ACTIONS[1]);
    return buildScene(target,request.text,request.files,{approved:request.approved,declined:request.declined});
  }

  // The reference placeholder's buttons, under the running turn's clock.
  function referencePendingActions(target){
    const job=target.job;
    if(!job?.referencePending)return null;
    const actions=document.createElement('div');
    actions.className='reference-review-actions reference-pending-actions';
    actions.setAttribute('role','group');
    actions.setAttribute('aria-label','Reference being generated');
    const [attachLabel,declineLabel]=FabricReferences.REFERENCE_PENDING_ACTIONS;
    for(const [text,act] of [[attachLabel,()=>attachOwnWhileGenerating(target)],[declineLabel,()=>switchFromPendingReference(target,'decline')]]){
      const button=document.createElement('button');
      button.type='button';
      button.className='reference-alt-action';
      button.disabled=job.stopping;
      button.textContent=text;
      button.onclick=act;
      actions.append(button);
    }
    return actions;
  }

  // "Attach my own instead": the file dialog opens while the reference keeps
  // generating; picking an image stops it (fileInput.onchange), cancelling
  // leaves it running.
  function attachOwnWhileGenerating(target){
    const job=target.job;
    if(!job?.referencePending||job.stopping)return;
    target.attachOwn={generating:job};
    fileInput.click();
  }

  // Stops the reference still generating; when the turn has ended, the
  // user's own image or the text alone goes as it would from the proposal.
  async function switchFromPendingReference(target,kind,picked){
    const job=target.job;
    const request=FabricReferences.pendingReferenceSwitch(job,kind,picked);
    if(!request)return;
    job.switchTo=request;
    job.stopping=true;
    target.status='';
    if(chat()===target)renderChat();
    try{
      await invoke('stop_scene',{jobId:job.id});
    }catch(error){
      job.switchTo=null;
      job.stopping=false;
      target.status=String(error);
      if(chat()===target)renderChat();
    }
  }

  // An agent that stopped with a report (it asked nothing): Retry runs its
  // task again; Continue asks it to go on, fixing what it can and handing the
  // rest to its owner. (Remaining workflow stages already ran on their own.)
  function stopActions(target){
    const stop=target.pendingStop;
    if(!stop?.agent||target.job)return null;
    const actions=document.createElement('div');
    actions.className='reference-review-actions stop-actions';
    actions.setAttribute('role','group');
    actions.setAttribute('aria-label','Stopped: '+stop.reason);
    for(const [label,prompt] of [
      ['Retry','@'+stop.agent+' '+stop.task],
      ['Continue','@'+stop.agent+' Continue: fix what you can with your own tools, hand work another agent owns to them with follow_up, and finish the task.'+(stop.task?' Task: '+stop.task:'')]
    ]){
      const button=document.createElement('button');
      button.type='button';
      button.className='stop-action';
      button.disabled=target.busy;
      button.textContent=label;
      button.onclick=()=>{
        if(target.busy)return;
        target.pendingStop=null;
        buildScene(target,prompt,[]);
      };
      actions.append(button);
    }
    return actions;
  }

  function runQueuedApproval(target,outcome){
    const queued=target.queuedApproval;
    target.queuedApproval=null;
    if(queued&&outcome!=='Stopped'&&target.pendingReference===queued.proposal){
      queueMicrotask(()=>approveReferenceSet(target,queued.proposal,queued.indices));
    }
  }

  // Approves now, or when the running turn ends if the chat is busy.
  function queueApproval(target,proposal,indices){
    if(target.pendingReference!==proposal)return;
    if(!target.busy)return approveReferenceSet(target,proposal,indices);
    target.queuedApproval={proposal,indices};
    target.status=indices.length>1?'Using these references when the current step finishes.':'Using this reference when the current step finishes.';
    if(chat()===target)renderChat();
  }

  function approveReferenceSet(target,proposal,indices){
    if(target.busy||target.pendingReference!==proposal||!indices.length)return;
    const candidates=indices.map(index=>proposal.candidates[index]);
    if(candidates.some(candidate=>!candidate))return;
    target.references=candidates.map(candidate=>({file:candidate.reference,source:candidate.image.source??null}));
    for(const candidate of candidates)libraryApprove(target,candidate.reference);
    target.rejectedReferences=0;
    target.pendingReference=null;
    // The click is part of the conversation: which pictures, and when.
    target.messages.push(FabricChatTimeline.approvalTurn(candidates.map(candidate=>
      target.library?.find(entry=>entry.file===candidate.reference)?.id??candidate.reference?.name??'reference')));
    saveWorkspace(true);
    return buildScene(target,proposal.text,proposal.files.filter(file=>!isImage(file)),{approved:true});
  }

  // `approved` reruns a request after the user decided on a proposed reference;
  // `declined` tells the agents the user chose to build without one.
  const isModelFile=FabricDropImport.isModel;
  // Notes no agent read before the run ended go out as one follow-up request.
  // A question there is a question, not an editor command (the fish run of
  // Nov 20 answered one with "Applying the requested scene command.").
  const FOLLOWUP_NOTE='The user wrote the notes below while the last request was finishing, and no agent read them. Answer a question in words. Change the scene only if a note asks for a change.';
  async function buildScene(target, text, files, {approved=false,declined=false,buildBrief=text,followup=false,continuation=null,drop=null,retry=false,recoverCloud=false}={}){
    if(target.deleting)await deletionWork.get(target)?.catch(()=>{});
    if(!target.sceneLoaded||target.busy)return;
    try{files=await prepareModelFiles(target,files)}catch(error){target.status=String(error.message??error);if(chat()===target)renderChat();return}
    // The agents start from the scene with every gizmo move in it.
    await moveQueue.settle(target);
    if(!target.sceneLoaded||target.busy)return;
    if(target.deletedObjects?.length){
      try{await finishDeletions(target)}catch(error){target.status=String(error);renderChat();return}
    }
    // The agents work on the scene as the user sees it: what is hidden is hidden there too.
    try{await commitVisibility(target)}catch(error){target.status=String(error?.message??error);renderChat();return}
    if(!await diskAllows()||!target.sceneLoaded||target.busy)return;
    // `drop`: files dropped on the viewport, with where they land and which images become planes.
    const planes=drop?.images??new Set();
    const importing=!text&&(files.some(isModelFile)||files.some(file=>planes.has(file)));
    if(!agentsLoaded){
      await agentsReady;
      if(target.busy)return;
    }
    // Disabled agents never receive work; a message addressed only to them is not sent.
    const question=!importing&&!approved&&target.pendingClarification?.question
      ?target.pendingClarification:null;
    // The paid-generation question: Stop here keeps the scene and ends there;
    // Continue resumes the held generation (renderView.continue_generation).
    const generation=FabricChatPending.generationAnswer(question,text);
    if(generation==='stop'){
      record(target,'You',text);
      record(target,'Fabric 3D','Stopped here. Everything made so far is kept.');
      target.pendingClarification=null;
      saveWorkspace(true);
      if(chat()===target)renderChat();
      return;
    }
    // The selected agent interprets the complete request. A source image and
    // separate assets do not turn a scene request into image-only generation.
    const routed=FabricAgents.route(text,agents,{resume:question?.agent});
    if(!routed.handle&&!importing){
      target.status=routed.error;
      if(chat()===target)renderChat();
      return;
    }
    const handle=routed.handle??agents.enabled[0]?.id??agents.fallback();
    const designAgent=!importing&&agents.isDesign(handle);
    const pending=!importing&&!designAgent&&!approved&&!files.some(isImage)?target.pendingReference:null;
    const reviewing=!!pending?.candidates.length;
    if(reviewing){
      // A typed reply is never an approval by its wording ("Yes" may answer
      // @all's own question): it goes to @all with the proposal and the
      // conversation. Only the buttons approve or reject at once.
      buildBrief=pending.text;
    }

    const job={started:performance.now(),id:crypto.getRandomValues(new Uint32Array(4)).join('-'),agent:handle,focus:null,stopping:false,canSteer:false,note:'',sending:false,buildBrief,requestFiles:[...files],
      localBackend:!importing&&['codex','claude','gemini','custom_local'].includes(FabricAgentChoice.effective(target,defaultAgentChoice())?.backend),
      // The conversation's effort beats each agent's Config effort (agent-choice.js).
      efforts:!importing?FabricAgentChoice.requestEfforts(agentEfforts,FabricAgentChoice.effective(target,defaultAgentChoice()),agents.agents.map(agent=>agent.id)):undefined,
      action:'Preparing inputs',previewAnchor:target.asset?{center:target.asset.center,extent:target.asset.extent}:null};
    const progress=Channel?new Channel(event=>receiveProgress(target,job,event)):null;
    let titleWait=null;
    if(!approved&&!target.customTitle&&target.title==='Untitled scene'){
      const title=FabricWorkspace.titleFromPrompt(text);
      if(title){
        target.title=title;
        target.promptTitle=true;
        // The quick title is a placeholder until a small model names the
        // request, from the first attached image as attached, or, for a vague
        // message with none, from @all's first reply as well (record).
        const titleRequest={prompt:text,attachments:files.filter(isImage).map(file=>file.name),
          backend:FabricAgentChoice.effective(target,defaultAgentChoice())?.backend,imageFile:files.find(isImage)??null};
        if(FabricWorkspace.titleWaitsForReply(text,!!titleRequest.imageFile))titleWait=titleRequest;
        else requestAiTitle(target,titleRequest);
      }
    }
    const before=snapshot(target);
    job.startUndo=target.undo;
    // Only an explicit decline counts as a rejected reference: the Decline
    // button, or a typed reply the agents judge to turn the proposal down.
    const conversation=agentTranscript(target);
    target.job=job;
    switchNotes.delete(target);
    job.titleWait=titleWait;
    target.busy=true;
    target.pendingStop=null;
    target.status=importing?'Importing assets…':'Preparing scene request…';
    // A follow-up of notes is already in the chat as the user's own messages.
    if(!approved&&!followup&&!retry)record(target,'You',[text,files.map(file=>file.name).join(', '),
      ''].filter(Boolean).join('\n'));
    // The user's pins go with this request and are cleared; the message shows them.
    const sentPoints=!approved&&!followup&&!importing&&!designAgent?[...(target.points??[])]:[];
    // What the user has selected goes with every request: Edit Mode's vertices, else the objects (selection.rs).
    const sentSelection=!importing&&!designAgent?userSelection(target):null;
    // Where the undo history stood when the request was sent (restoreBeforeRequest).
    if(!approved&&!followup)FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'request',undoDepth:target.undo.length,
      ...(sentPoints.length?{points:sentPoints.map((point,index)=>FabricPointing.label(point,index,FabricRunSummary.displayName))}:{}),
      // Sent with the proposed reference attached ("Chat about it").
      ...(reviewing&&pending.discussing?{attached:referenceIds(target,pending)}:{})});
    if(sentPoints.length){
      target.points=[];
      setPointMode(false);
      pointsChanged(target);
    }
    target.rejectedNow=false;
    const requestEntries=new Map();
    if(!approved)for(const file of files.filter(file=>isImage(file)&&!planes.has(file)))requestEntries.set(file,libraryAdd(target,file,{title:'Attached · '+file.name,origin:'attached',approved:true}));
    if(!approved)for(const file of files.filter(file=>!isImage(file)))requestEntries.set(file,libraryAdd(target,file,{title:'Attached · '+file.name,origin:'attached',kind:'model'}));
    if(!approved&&!followup&&!retry){
      const requestTurn=target.messages.at(-1);
      FabricChatTimeline.setMeta(requestTurn,{...FabricChatTimeline.metaOf(requestTurn),request:{text,files:files.map(file=>{
        const entry=requestEntries.get(file)??target.library?.find(item=>item.file===file);
        return {id:entry?.id??null,name:file.name};
      })}});
    }
    if(chat()===target)renderChat();
    let outcome='Finished';
    try{
      const sendFiles=reviewing?pending.candidates.map(candidate=>candidate.reference):[...files];
      // The conversation's active reference: the newest images the user attached,
      // or the reference they approved. It is sent with every scene request, and
      // so reaches every specialist, until the user removes or replaces it.
      const standing=!importing&&!designAgent;
      const attachedImages=standing?files.filter(isImage):[];
      if(standing&&!declined&&!sendFiles.some(isImage))sendFiles.push(...target.references.map(reference=>reference.file));
      if(attachedImages.length)target.pendingReference=null;
      if(!importing&&sendFiles.filter(isImage).length>6)throw new Error('Use up to six images per request.');
      if(sendFiles.length>20)throw new Error('Use up to 20 files per request.');
      if(attachedImages.length){
        target.references=attachedImages.map(file=>({file,source:null}));
        target.rejectedReferences=0;
        target.attachments=target.attachments.filter(file=>!attachedImages.includes(file));
        saveWorkspace(true);
      }
      const attachmentResults=await Promise.allSettled(sendFiles.map(async file=>{
        const item=await readFile(file);
        // A dropped image is imported as a plane, not sent as a reference (scene.rs IMAGE_PLANE).
        if(planes.has(file))return {...item,origin:'image_plane'};
        if(reviewing&&pending.candidates.some(candidate=>candidate.reference===file)){
          return {...item,origin:'pending_reference'};
        }
        const reference=target.references.find(entry=>entry.file===file);
        return reference?{...item,origin:'active_reference',approved:!declined,source:reference.source??null}:item;
      }));
      const failures=attachmentResults.filter(item=>item.status==='rejected').map(item=>item.reason);
      const missing=failures.filter(error=>error instanceof MissingImageError).flatMap(error=>error.files);
      if(missing.length){const error=new MissingImageError(missing[0]);error.files=missing;throw error}
      if(failures.length)throw failures[0];
      const attachments=attachmentResults.map(item=>item.value);
      if(window.__fabricEmbedded&&!declined&&target.references.some(ref=>target.library?.some(item=>item.file===ref.file&&item.approved&&!item.rejected)))approved=true;
      const imageLibrary=await libraryPayload(target);
      const resumed=question?[
        'Continue the scene request below. The user’s reply may answer the question, revise the request, or replace it with a new instruction; a new instruction wins.',
        'Original request: '+question.brief,
        ...(question.answers??[]).flatMap(([q,a])=>['Earlier question: '+q,'Earlier answer: '+a]),
        'Latest question: '+question.question,'User reply: '+text
      ].join('\n'):(continuation??text);
      const prompt=[target.unavailableImageNames?.length?'Earlier image files are unavailable: '+target.unavailableImageNames.join(', ')+'. Work from the current scene; request a replacement only if necessary.':null,followup&&!job.localBackend?FOLLOWUP_NOTE:null,resumed].filter(Boolean).join('\n\n');
      if(job.stopping)throw new Error('Scene request stopped.');
      await backendReady;
      const choice=FabricAgentChoice.pin(target,defaultAgentChoice());
      const unavailable=FabricAgentChoice.unavailableReason(choice,agentContext());
      if(unavailable)throw new Error(unavailable);
      job.localBackend=['codex','claude','gemini','custom_local'].includes(choice.backend);
      const backendFields=FabricAgentChoice.requestFields(choice);
      const result=await invoke('generate_scene',{
        jobId:job.id,sceneId:target.sceneId,progress,agent:handle,prompt,attachments,...(recoverCloud?{resumeCloudTask:true}:{}),scene:window.__fabricEmbedded||designAgent?null:sceneData(target),
        native:window.__fabricEmbedded||designAgent?null:target.asset?.native??null,
        selection:before.selection,
        // The selected vertices' world box, for the tools that take a region (capture_view's focus, the facts).
        selectedRegions:sentSelection?.mode==='edit'?[{object:sentSelection.object,min:sentSelection.min,max:sentSelection.max}]:[],
        tools:target.tools,conversation,imageSize:'auto',
        renderView:{clip:target.animationClip==='Scene animation'?null:target.animationClip,camera:selectedCamera(target),
        ...(sentPoints.length?{user_points:FabricPointing.payload(sentPoints)}:{}),
        ...(sentSelection?{user_selection:sentSelection}:{}),
        // What the user deleted, renamed or hid since the last request (scene-actions.js).
        ...(target.userChanges?.length?{user_scene_changes:FabricSceneActions.takeUserChanges(target)}:{}),
        ...(generation==='continue'?{continue_generation:true}:{}),
        ...(importing&&drop?.placement?{drop_import:drop.placement}:{}),
        editor_state:{undo:target.undo.length,redo:target.redo.length,clipboard:meshClipboard?.names??[],
          restore_points:FabricSceneActions.points(target)}},
        agentBudgets,
        agentEfforts:job.efforts,...backendFields,remoteCodex:choice.backend==='fabric_cloud'?
          {...serverConfig(),id:newId()}:null,referenceFeedback:reviewing,fullAccess:fullAccessChats.has(target),referenceApproval:fullAccessChats.has(target)?'never':referenceApproval.value,
        // This run follows the user's approval of its reference: with "First
        // reference only", nothing else in the request asks again.
        referenceApproved:approved&&!declined,referenceDeclined:declined,rejectedReferences:target.rejectedReferences|0,
        // Agent tools (reference images, model_gen) call the Fabric server from any backend.
        fabricServer:serverConfig(),
        imageLibrary,
        turnTimeS:chosenTurnTime(),
        stepTimeS:chosenStepTime(),
        harness:soloMode.checked?'solo':'team',reviewer:reviewer.checked,
        conversationId:target.sceneId
      });
      if(result.task_id){job.cloudTaskResult=result.task_id;job.cloudTaskStatus=result.task_status;job.taskPaused=!['complete','cancelled'].includes(result.task_status);}
      await job.renderedImageQueue?.catch(()=>{});
      await job.imageArtifactQueue?.catch(()=>{});
      if(result.pending_guidance?.length)job.pendingGuidance=[...(job.pendingGuidance??[]),...result.pending_guidance];
      clearInterval(job.thinkingTimer);
      job.thinking=null;
      if(result.question_id)nativeQuestion=result.question_id;
      if(job.undoRequest||job.stopping&&!result.stopped)throw new Error('Scene request stopped.');
      if(Array.isArray(result.shading_presets)&&result.shading_presets.length){
        const preset=addShadingPresets(result.shading_presets);
        if(preset){
          localStorage.setItem(shadingStorage,JSON.stringify([...shadingPresets.values()]));
          target.shading=preset;
        }else record(target,'Fabric 3D','The viewport preset library is full.');
      }
      if(Array.isArray(result.tools))target.tools=result.tools;
      if(result.editor_action)job.editorAction=result.editor_action;
      if(!result.messageOnly){
        const previousClips=new Map((before.asset?.animation??[]).map(clip=>[clip.name,JSON.stringify(clip)]));
        const changedClip=result.animation?.find(clip=>previousClips.get(clip.name)!==JSON.stringify(clip));
        if(changedClip&&!result.imported){
          target.view='animation';
          target.animationClip=changedClip.name;
        }
        target.asset=centerAsset(result);
        // An agent's set_visibility is the user's Hide too.
        followSceneVisibility(target);
        // Each committed edit of the run is its own named undo step; after a
        // rollback only the steps Fabric kept.
        let kept=result.rolled_back?(job.committed??[]).slice(0,result.rolled_back.steps_kept|0):job.committed;
        // An import is one step named by what came in: "Imported chair.glb".
        if(result.imported&&!kept?.length)kept=[{label:drop?.label??FabricDropImport.label(files.filter(file=>isModelFile(file)||planes.has(file)))}];
        FabricSceneActions.commitRun(target,before,kept,job.id);
        // The window opened mid-run may show the scene from before it: it shows the run's result.
        if(job.windowOpened)historyToBlender(target,'result');
        job.checkpoint=null;
        const cameraSetup=result.garment?.length && result.garment.every(report=>report.kind==='camera_setup');
        target.pose=result.imported||cameraSetup||result.mesh_program_report?.changed?.length
          ?FabricRigGLB.transferPose(before.asset?.glb,target.asset?.glb,before.pose):{};
        if(!target.customTitle&&!target.promptTitle&&!result.keep_title&&typeof result.title==='string')target.title=result.title;
        pruneSelection(target);
      }
      // A specialist that needs the user (an image, an answer) ends the turn with its own message.
      const speaker=typeof result.message_agent==='string'&&agents.known(result.message_agent)?result.message_agent:handle;
      // A build ends with @all's briefing (FabricRunSummary), after
      // everything else this run shows; answers, questions and proposals are
      // their own message.
      // Fabric rolled the run back itself: its one plain message is the run's end.
      const rolledBack=!!result.rolled_back;
      if(rolledBack){job.checkpoint=null;job.committed=[]}
      const built=!rolledBack&&!result.messageOnly&&!result.imported&&!result.reference_request&&!result.reference_choice&&!result.ask_user&&!result.draft_images;
      // A question for the user is in the chat whole, with every option.
      // The single assistant's result: Fabric's own statement of what was
      // measured (result.outcome), in one voice, with the before/after picture.
      const solo=FabricSoloResult.read(result);
      // The user pressed Stop and Fabric kept what was finished: one
      // "Stopped by you" card with Fabric's record of the run.
      const stoppedHere=job.stopping&&result.stopped===true&&!job.switchTo;
      if(stoppedHere){
        const keptSteps=rolledBack?(job.committed??[]).slice(0,result.rolled_back.steps_kept|0):null;
        const keptSeq=keptSteps?keptSteps.at(-1)?.asset?.runSeq??0:result.messageOnly?job.checkpoint?.runSeq??0:job.checkpointCount|0;
        const stoppedRun=await stoppedRunRecord(target,job,before.asset,keptSeq,false);
        record(target,'@'+(agents.coordinator?.id??handle),FabricRunSummary.compose({outcome:'stopped',asset:target.asset,before:before.asset,
          kept:keptSeq>0,board:job.board,stopped:stoppedRun?.chat}));
        job.resultTurn=target.messages.at(-1);
        job.resultMeta=stoppedMeta(stoppedRun,job.resultMeta);
        // Marked at once, so a save before the run's end keeps the record.
        FabricChatTimeline.setMeta(job.resultTurn,{kind:'result',outcome:'stopped',...(job.resultMeta??{})});
      }
      else if(rolledBack){
        // The run's end, as a closing card: what Fabric put back and why.
        record(target,FabricSoloResult.SENDER,FabricProgressCards.chatText(result.summary));
        job.resultTurn=FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'result',outcome:(result.rolled_back.steps_kept|0)>0?'partial':'failed'});
      }
      else if(solo){
        record(target,solo.sender,solo.text);
        outcome=solo.label;
        // The result card's facts come from Fabric's record, not the text:
        // how it ended, whether anything visibly changed, the proof pictures.
        if(solo.meta){job.resultTurn=target.messages.at(-1);job.resultMeta=solo.meta}
      }else if(!built){
        // A team run that answered (measured, explained) ends on its answer,
        // which Fabric marks (scene.rs `run_answer`: result.answer).
        const answer=!result.imported&&!result.ask_user&&typeof result.answer?.text==='string'&&result.answer.text.trim()?result.answer.text:null;
        record(target,result.imported?'Fabric 3D':'@'+speaker,result.imported?result.summary:result.ask_user?FabricRunSummary.questionText(result.summary):FabricProgressCards.chatText(answer??result.summary));
        if(answer)FabricChatTimeline.setMeta(target.messages.at(-1),{kind:'answer',changed:false});
      }
      if(result.renders?.length){
        for(const video of result.renders)storeVideo(target,video,target.asset);
        target.view='animation';
      }
      await appendRenderedImages(target,job,result.rendered_images);
      const imageStamp=Date.now();
      for(const [index,output] of (result.generated_images??[]).entries()){
        try{
          const image=await decodeChatImage(output,output.prompt||text,'Concept-'+imageStamp+'-'+(index+1));
          const label=output.part_name||'Generated image';
          record(target,'@'+output.agent,output.part_name?label+' · '+imageResultMessage(image):imageResultMessage(image),image);
          libraryAdd(target,image.file,{title:label,origin:'generated_image',caption:output.prompt||text});
        }catch(error){record(target,'Fabric 3D',String(error))}
      }
      // model_gen generated its reference from a prompt and built the mesh from
      // it in the same step: show it beside the mesh, approved, as the active
      // reference for later turns (the user's own images are never replaced).
      for(const [index,output] of (result.generated_references??[]).entries()){
        try{
          const image=await decodeChatImage(output,output.prompt||text,'Reference-'+imageStamp+'-'+(index+1));
          const reference=await fitReference(image.file);
          // A view made from an image the user approved inherits that approval.
          const derived=typeof output.derived_from==='string'?output.derived_from:null;
          record(target,'@'+(agents.known(output.agent)?output.agent:handle),FabricReferences.inheritedMessage(output),image);
          libraryAdd(target,reference,{title:derived?'Derived from '+derived:'Generated reference',origin:'generated_reference',caption:output.prompt||text,approved:true});
          // A derived view, or one object's view in a scene the user approved,
          // never replaces the approved reference.
          const scenePart=output.approval==='request'||output.approval==='scene';
          if(!derived&&!scenePart&&(!target.references.length||target.references.every(entry=>target.library?.some(item=>item.file===entry.file&&item.origin==='generated_reference'))))
            target.references=[{file:reference,source:null}];
        }catch(error){record(target,'Fabric 3D',String(error))}
      }
      // Every reference model_gen meshed (each component's isolated view too)
      // joins the image library, so a mesh defect can be traced to its picture.
      for(const [index,output] of (result.model_gen??[]).entries()){
        if(typeof output?.base64!=='string')continue;
        try{
          const part=typeof output.part==='string'?output.part:'whole subject';
          const image=await decodeChatImage(output,'3D model input · '+part,'model-input-'+imageStamp+'-'+(index+1));
          const check=output.reference_check;
          const issues=Array.isArray(check?.first?.issues)&&check.first.issues.length?' · check found '+check.first.issues.join(', ').replaceAll('_',' '):'';
          const actions=Array.isArray(check?.actions)&&check.actions.length?' · '+check.actions.join(', ').replaceAll('_',' '):'';
          libraryAdd(target,image.file,{title:'3D model input · '+part,origin:'model_gen_input',caption:'Image the 3D model of '+part+' was made from'+issues+actions});
        }catch(error){record(target,'Fabric 3D',String(error))}
      }
      // A view Fabric drew for a 3D model (a back view) joins the image library
      // with the caption Fabric gave it. That caption is how Fabric finds the
      // view when the same front picture is built again, instead of drawing
      // (and paying for) it a second time.
      for(const [index,output] of (result.model_gen_views??[]).entries()){
        if(typeof output?.base64!=='string'||typeof output.caption!=='string')continue;
        try{
          const title=typeof output.label==='string'?output.label:'Drawn view';
          const image=await decodeChatImage(output,title,'model-view-'+imageStamp+'-'+(index+1));
          libraryAdd(target,image.file,{title,origin:'model_gen_view',approved:true,caption:output.caption});
        }catch(error){record(target,'Fabric 3D',String(error))}
      }
      // Quick drafts: most arrived as live events; show any that didn't. They
      // are not a reference proposal, so nothing is pending or rejected.
      const drafts=result.draft_images;
      if(drafts&&Array.isArray(drafts.images)){
        for(const item of drafts.images)await showDraft(target,job,{...item,agent:item.agent??result.message_agent??handle});
        if(Array.isArray(drafts.errors)&&drafts.errors.length)record(target,'Fabric 3D',drafts.errors.join(' '));
      }
      if(result.garment?.length){
        const moved=result.garment.flatMap(report=>Object.entries(report.moved_vertices??{}))
          .map(([name,count])=>name+' · '+count+' vertices');
        const reconstructed=result.garment.flatMap(report=>Object.entries(report.reconstructed_faces??{}))
          .map(([name,faces])=>name+' · '+faces.length+' reconstructed faces');
        const changes=[...moved,...reconstructed];
        if(changes.length)addActivityStep(job,job.agent,'Verified mesh repair. '+changes.join(', '));
      }
      if(!job.sawUsage)showUsage(result.usage);
      if(result.review?.score){
        const score=result.review.score;
        const parts=[];
        if(Number.isFinite(score.cosine_similarity))parts.push('Reference cosine '+score.cosine_similarity.toFixed(3));
        if(Number.isSafeInteger(score.vertices))parts.push(score.vertices.toLocaleString()+' vertices');
        if(Number.isFinite(score.objective))parts.push((score.objective_basis==='geometry_only'?'Geometry-only objective ':'Objective ')+score.objective.toFixed(3));
        if(!Number.isFinite(score.reported_api_cost_usd))parts.push('API spend unavailable');
        else if(score.objective_basis==='partial_spend_and_geometry')parts.push('Partial API spend');
        // Review scores are diagnostics, for the activity panel, not the chat.
        if(parts.length)addActivityStep(job,job.agent,parts.join(' · '));
      }
      if(result.stopped)outcome='Stopped · progress kept';
      if(result.workflowError){
        outcome='Stopped · progress kept';
        if(!built&&!stoppedHere)record(target,'Fabric 3D',FabricProgressCards.chatText(result.workflowError));
      }
      // Only a question waits for the user. An agent that stopped with a
      // report asked nothing: show "Stopped: <reason>" with Retry and Continue.
      const ending=FabricChatPending.turnEnd(result,speaker);
      target.status=ending.status;
      if(ending.outcome)outcome=ending.outcome;
      if(job.taskPaused){target.status=result.summary||'Cloud task saved';outcome=result.task_status==='awaiting_budget'?'Usage needed':'Needs input';}
      target.pendingStop=ending.kind==='stopped'?{agent:ending.agent,task:ending.task||text,reason:ending.reason}:null;

      if(result.draft_images&&!result.workflowError){
        target.status='Pick a sketch if one fits, or say what you want instead.';
        outcome='Sketches ready';
      }
      if(result.clarification&&result.ask_user&&!result.workflowError){
        target.pendingClarification={
          // Continue at the paid cap goes straight back to the agent that was
          // stopped, so nothing re-plans; other answers go to whoever was asked.
          agent:result.more_generations?speaker:handle,brief:question?.brief??(text||'Use the attached reference image.'),question:result.summary,
          answers:question?[...(question.answers??[]),[question.question,text]].slice(-6):[],
          // Fabric's question at the paid-generation cap: Continue / Stop here.
          more:!!result.more_generations
        };
        // "Needs you" follows this mark on the question's message, not its wording.
        const asked=target.messages.findLast(turn=>turn[1]===result.summary&&String(turn[0]).startsWith('@'));
        const offered=FabricChatPending.questionOptions(result);
        if(asked)FabricChatTimeline.setMeta(asked,{kind:'question',options:offered??FabricChatTimeline.parseOptions(result.summary),...(offered?{fixed:true}:{})});
      }else if(!result.workflowError&&!result.stopped&&!importing){
        target.pendingClarification=null;
      }
      // The agents used earlier conversation images the user referred to: they
      // become the active reference, and a proposal they came from is settled.
      const used=(Array.isArray(result.library_used)?result.library_used:[])
        .map(id=>target.library?.find(entry=>entry.id===id)).filter(Boolean);
      if(used.length){
        for(const entry of used)entry.approved=true;
        target.references=used.slice(0,6).map(entry=>({file:entry.file,source:entry.source??null}));
        target.rejectedReferences=0;
      }
      // The agents read the user's reply to the proposal as an approval or a
      // rejection: the approved views are the active references from now on.
      const decision=reviewing&&target.pendingReference===pending?result.reference_decision:null;
      // Approval comes only from the Approve button: an agent's reading of a
      // reply never approves. It may still drop a proposal the user turned down.
      if(decision?.decision==='rejected'){
        if(pending.generated)target.rejectedReferences=(target.rejectedReferences|0)+1;
        // Turned down in the user's own words: the pictures are marked as if
        // they pressed Reject, so no later request builds from them.
        for(const candidate of pending.candidates??[]){
          const entry=target.library?.find(item=>item.file===candidate.reference);
          if(entry){entry.rejected=true;entry.approved=false}
        }
        target.pendingReference=null;
      }
      if(result.reference_choice){
        target.pendingReference={text:buildBrief,files:[...files],candidates:[]};
        target.status=result.summary;
        outcome='Awaiting reference choice';
      }
      if(result.reference_request){
        // The agent proposed a reference before building: a generated image, or
        // up to four fetched from the web. Nothing is used until one is approved.
        const proposal=result.reference_request;
        const hasSet=Array.isArray(proposal.candidates);
        const fetched=hasSet&&proposal.generated!==true;
        const items=hasSet?proposal.candidates.slice(0,4):[proposal.image];
        const stamp=Date.now();
        const candidates=[];
        for(const [index,item] of items.entries()){
          const image=await decodeChatImage(item,proposal.prompt||text,(fetched?'Reference-':'Concept-')+stamp+(items.length>1?'-'+(index+1):''));
          if(fetched){image.source=validSource(item.source_url);image.sourcePage=validSource(item.source_page)}
          candidates.push({image,reference:await fitReference(image.file),caption:typeof item.caption==='string'?item.caption:null});
        }
        // Sources named by library id read as their labels ("Reference 1 of 4 · gamerant.com").
        const sourceName=name=>target.library?.find(entry=>entry.id===name)?.label.replace(/^img\d+ · /,'')??name;
        // A from entry is a name, or {image,use} when only its pose, composition or style guides an original design.
        const sources=(Array.isArray(proposal.from)?proposal.from:[]).map(item=>typeof item==='string'?{image:item,use:'identity'}:{image:String(item?.image??''),use:item?.use??'identity'});
        const kept=sources.filter(item=>item.use==='identity').map(item=>sourceName(item.image));
        // What the proposal was made from, in Fabric's words from its own record (not the agent's).
        const made=FabricReferences.sourcesLine(fetched?null:sources,target.library);
        const sketchOf=item=>target.library?.find(entry=>entry.id===item.image&&entry.origin==='draft');
        const guides=sources.filter(item=>item.use!=='identity'&&!sketchOf(item)).map(item=>item.use+' from '+sourceName(item.image));
        const from=[kept.length?'Clean view made from '+kept.join(', '):'',guides.length?'Original design taking '+guides.join(', '):''].filter(Boolean).join('. ');
        target.pendingReference={text:buildBrief,files:[...files],candidates,generated:!fetched,inPlaceOfChoice:proposal.in_place_of_choice===true,...(fetched?{}:{made})};
        const failed=proposal.view_error?FabricReferences.setFailure(proposal):fetched&&proposal.fetch_errors?.length?proposal.fetch_errors.length+' other '+(proposal.fetch_errors.length===1?'image':'images')+' could not be fetched':'';
        const keep=(candidate,title)=>libraryAdd(target,candidate.reference,{title,origin:fetched?'fetched':'generated_reference',
          source:candidate.image.source??null,sourcePage:candidate.image.sourcePage??null,caption:fetched?candidate.caption:proposal.prompt});
        if(candidates.length===1){
          record(target,'@'+handle,[fetched?'Proposed reference from the web':'Proposed reference',fetched?'':made.replace(/\.$/,''),proposal.reason,failed].filter(Boolean).join('. '),candidates[0].image);
          keep(candidates[0],fetched?'Reference from the web':from?'Generated reference · '+from:'Generated reference');
        }else{
          record(target,'@'+handle,[(fetched?'Found ':'Generated ')+candidates.length+' reference images',fetched?'':made.replace(/\.$/,''),proposal.reason,failed,'Review the reference set'].filter(Boolean).join('. '));
          candidates.forEach((candidate,index)=>{
            record(target,'@'+handle,'Reference '+(index+1)+' of '+candidates.length+(candidate.caption?' · '+candidate.caption:''),candidate.image);
            keep(candidate,'Reference '+(index+1)+' of '+candidates.length);
          });
        }
        target.status='Awaiting reference approval.';
        outcome='Awaiting approval';
      }
      if(built&&!solo&&!stoppedHere){
        // The closing agent's full report stays in the activity panel; the
        // chat gets its first lines in the briefing.
        addActivityStep(job,speaker,String(result.summary??''));
        const end=FabricChatPending.turnEnd(result,speaker);
        record(target,'@'+(agents.coordinator?.id??speaker),FabricRunSummary.compose({
          ...FabricRunSummary.outcomeOf(result,end),agentText:result.answer?.text??result.summary,asset:target.asset,before:before.asset,kept:true,board:job.board}));
        job.resultTurn=target.messages.at(-1);
      }
      if(!result.imported)target.draft='';
      target.attachments=target.attachments.filter(file=>!files.includes(file));
      target.missingImageRecovery=null;
    }catch(error){
      if(before){target.selection=before.selection;target.regionSelection=before.regionSelection;}
      if(error?.status===402){
        job.allowanceExhausted=true;job.pendingGuidance=[];
        target.draft=text;target.attachments=[...new Set([...target.attachments,...files])];
        window.FabricAccount?.exhausted(async()=>{
          if(target.busy)return;
          await openConversation(target);
          void buildScene(target,text,files,{approved,declined,buildBrief,followup,continuation,drop,retry:true});
        });
      }
      // Streamed edits of a step Stop cancelled are not in the kept scene:
      // the viewer drops them, so it shows exactly the committed checkpoint.
      const stripped=!!(job.stopping&&job.checkpoint?.ops?.length);
      if(stripped)job.checkpoint=FabricSceneOps.carry(job.checkpoint,null,job.checkpoint.opBase);
      if(job.checkpoint){
        target.asset=job.checkpoint;
        followSceneVisibility(target);
        FabricSceneActions.commitRun(target,before,job.committed,job.id);
        target.pose={};
        target.tools=job.checkpoint.tools??target.tools;
        if(!target.customTitle&&!target.promptTitle&&!job.checkpoint.keep_title&&job.checkpoint.title)target.title=job.checkpoint.title;
      }
      if(!job.stopping&&FabricNetwork.isNetworkError(error))console.warn('Scene request could not reach its server',error);
      const failure=job.switchTo?'':job.stopping?'Scene request stopped.':FabricNetwork.errorText(error,network)??FabricProgressCards.userText(String(error));
      if(error instanceof MissingImageError){
        target.missingImageRecovery={text,files,missing:error.files};
      }
      outcome=job.stopping?'Stopped':'Failed';
      // A reference stopped for the user's own image or the text alone says nothing: the new request follows.
      // The run's end, in @all's briefing: what failed, whether anything was
      // kept, and what the committed scene holds (FabricRunSummary).
      const stoppedRun=job.stopping&&!job.switchTo&&!job.undoRequest
        ?await stoppedRunRecord(target,job,before?.asset,job.checkpoint?.runSeq??0,stripped):null;
      if(!job.switchTo&&!job.undoRequest)record(target,'@'+(agents.coordinator?.id??handle),FabricRunSummary.compose({
        outcome:job.stopping?'stopped':'failed',reason:failure,asset:target.asset,before:before?.asset,kept:!!job.checkpoint,board:job.board,stopped:stoppedRun?.chat}));
      if(!job.switchTo&&!job.undoRequest)job.resultTurn=target.messages.at(-1);
      if(stoppedRun){
        job.resultMeta=stoppedMeta(stoppedRun,job.resultMeta);
        FabricChatTimeline.setMeta(job.resultTurn,{kind:'result',outcome:'stopped',...job.resultMeta});
      }
      // The reason is in the chat once; the line under the composer only
      // marks the outcome (and keeps Diagnostics in reach).
      target.status=target.missingImageRecovery?'A reference image is unavailable. Continue without it or attach a replacement.':job.switchTo?'':job.stopping?failure:'Request failed. The reason is in the chat.';
    }finally{
      clearInterval(job.thinkingTimer);
      job.thinking=null;
      // No reply came to title a vague message from: the message alone.
      if(job.titleWait){requestAiTitle(target,job.titleWait);job.titleWait=null}
      if(network.provider)setNetwork({provider:null},true);
      closeCards(target,job);
      pruneSelection(target);
      // Notes no agent read before the run ended go out as a follow-up
      // request (FOLLOWUP_NOTE); after Stop they go back to the composer.
      const unread=[...(job.notes?.values()??[])].map(message=>message[1]);
      if(job.notes?.size&&!job.stopping&&!job.allowanceExhausted&&!job.taskPaused){
        job.pendingGuidance=[...new Set([...(job.pendingGuidance??[]),...unread])];
        markNotes(target,job,[...job.notes.keys()],'after');
      }else if(job.notes?.size)markNotes(target,job,[...job.notes.keys()],'unread');
      const unsent=[...(job.stopping||job.allowanceExhausted||job.taskPaused?unread:[]),job.note.trim()].filter(Boolean);
      if(unsent.length)target.draft=[target.draft,...unsent].filter(Boolean).join('\n\n');
      if(job.steps?.length){
        addActivityStep(job,job.agent,outcome);
        target.lastActivity=job.steps;
      }
      target.lastRun={label:outcome,duration:performance.now()-job.started,finished:Date.now()};
      // The closing card's facts (ui/chat-timeline.js): how the run ended,
      // how long it took, what it cost and how many undo steps it added.
      if(job.resultTurn&&!job.undoRequest)FabricChatTimeline.setMeta(job.resultTurn,{kind:'result',outcome:FabricChatTimeline.outcomeOf(job.resultTurn),...(job.resultMeta??{}),
        duration:target.lastRun.duration,generations:FabricProgressCards.paidGenerations(job.board),
        undoSteps:Math.max(0,target.undo.length-(job.startUndo?.length??target.undo.length)),undoDepth:target.undo.length});
      if(!job.undoRequest){
        try{await finishDeletions(target)}
        catch(error){record(target,'Fabric 3D','Objects remain hidden. Could not finish saving their deletion: '+error)}
      }
      if(job.localBackend){
        job.finishing=true;
        job.localLive=false;
        while(job.delivery){
          const delivery=job.delivery;
          await delivery;
          if(job.delivery===delivery)break;
        }
        const canContinue=!job.stopping&&!job.allowanceExhausted&&!job.taskPaused&&!job.switchTo&&
          !job.undoRequest&&!target.pendingReference&&!['Failed','Stopped','Stopped · progress kept'].includes(outcome);
        const {next,drafts}=FabricChatPending.settleFollowups(job,canContinue);
        if(next.length)job.pendingGuidance=[...(job.pendingGuidance??[]),...next];
        if(drafts.length)target.draft=[target.draft,...drafts].filter(Boolean).join('\n\n');
      }
      target.job=null;
      target.busy=false;
      if(job.undoRequest){
        const current=snapshot(target);
        // Only the history entries made by this run go, then older steps are undone if requested;
        // a redo list there was stays as a branch, and the run's scene is the one step to redo.
        FabricSceneActions.branchOff(target);
        target.undo=job.startUndo;
        Object.assign(target,before);
        if(!FabricSceneActions.same(current,before)){
          target.pointNext=(target.pointNext|0)+1;
          const parent=FabricSceneActions.line(target).nodes.at(-1).id;
          target.redo=[{...current,point:{id:'r'+target.pointNext,at:Date.now(),parent,label:'What the stopped request made',request:job.id}}];
        }
        const extra=job.undoRequest-1;
        if(extra)FabricSceneActions.restore(target,'undo',Math.min(extra,target.undo.length));
        target.pendingClarification=null;
        target.pendingReference=null;
        target.queuedApproval=null;
        target.status='Restored the scene from before this request.';
        record(target,'Fabric 3D',target.status);
        layerPlacement=null;
      }
      const saved=saveWorkspace(true);
      if(saved&&job.cloudTaskResult&&['complete','cancelled'].includes(job.cloudTaskStatus)){
        saved.then(()=>invoke('cloud_task_ack',{sceneId:target.sceneId,id:job.cloudTaskResult})).catch(error=>console.warn('Cloud result acknowledgement failed',error));
      }
      if(job.cloudTaskResult)setTimeout(()=>void cloudTaskRecovery?.refresh(target),0);
      if(!job.undoRequest){
      if(['Failed','Stopped','Stopped · progress kept'].includes(outcome))offerGeneratedParts(target,job,outcome);
      runQueuedApproval(target,outcome);
      }

      if(job.switchTo){
        const request=job.switchTo;
        target.pendingReference=null;
        queueMicrotask(()=>{
          if(request.label)record(target,'You',request.label);
          buildScene(target,request.text,request.files,{approved:request.approved,declined:request.declined});
        });
      }
      if(outcome!=='Stopped'&&outcome!=='Awaiting approval'){
        invoke('notify_scene_result',{
          conversation:target.title,outcome,duration:formatRuntime(target.lastRun.duration)
        }).catch(error=>console.warn('Completion notification unavailable',error));
      }
      if(chat()===target)renderChat();
      else {renderConversations();saveAndUnloadInactive(target)}
      if(job.editorAction){
        // The run's own committed edits are steps too: an agent's "undo" or
        // "restore" of something it just did acts on them, not on whatever
        // the user had saved before the request.
        if(job.committed?.length&&job.checkpoint&&target.asset===before?.asset){
          target.asset=job.committed.at(-1).asset??job.checkpoint;
          FabricSceneActions.commitRun(target,before,job.committed,job.id);
          saveWorkspace(true);
        }
        await runSceneCommand(target,{...job.editorAction,fromAgent:true});
      }
      const followup=job.pendingGuidance?.join('\n\n');
      if(followup&&!job.stopping&&!job.allowanceExhausted&&!job.taskPaused)queueMicrotask(()=>buildScene(target,followup,[],{followup:true}));
    }
  }
  // Fabric's record of a run the user stopped (run_record.rs), settled with
  // what this scene kept: checkpoint `kept` of the `received` ones (0: the
  // scene from before the run). Its sentences go on the "Stopped by you"
  // card; its account goes to the agents with the conversation. Awaited
  // before the run lets go of the conversation, so no next request can
  // start without it. Null when there is none (an old backend, no record).
  async function stoppedRunRecord(target,job,beforeAsset,kept,stripped){
    if(!target.sceneId)return null;
    const names=asset=>[...new Set((asset?.meshes??[]).map(mesh=>String(mesh?.name??'')).filter(Boolean))];
    try{
      const settled=await invoke('stopped_run',{conversationId:target.sceneId,jobId:job.id,kept:{
        received:job.checkpointCount|0,kept:kept|0,before:names(beforeAsset),objects:names(target.asset),stripped:!!stripped}});
      return Array.isArray(settled?.chat)&&typeof settled?.agent==='string'?settled:null;
    }catch(error){console.warn('No record of the stopped run',error);return null}
  }
  const stoppedMeta=(stoppedRun,meta)=>stoppedRun?{...(meta??{}),agentText:stoppedRun.agent,stoppedFacts:FabricRunSummary.stoppedFacts(stoppedRun.chat)}:meta;

  // Generated parts are kept outside the request's workspace (parts_store):
  // after a failed or stopped run the user can import every part again.
  async function offerGeneratedParts(target,job,outcome){
    let kept=null;
    try{kept=await invoke('generated_parts',{conversationId:target.sceneId,jobId:job.id})}
    catch(error){console.warn('Kept parts unavailable',error);return}
    if(!kept?.count)return;
    target.restorableParts={jobId:job.id,count:kept.count};
    if(FabricSceneActions.autoRestoreParts({outcome,keptScene:!!job.checkpoint,count:kept.count})){
      // The failed assembly's parts go back in by themselves.
      await restoreGeneratedParts(target);
      return;
    }
    record(target,'Fabric 3D',kept.count+' generated '+(kept.count===1?'part is':'parts are')+' kept. Choose Restore generated parts to import '+(kept.count===1?'it':'them')+' again.');
    if(chat()===target)renderChat();
  }
  async function restoreGeneratedParts(target){
    const kept=target.restorableParts;
    if(!kept||target.busy||!target.sceneLoaded)return;
    const before=snapshot(target);
    target.busy=true;
    target.status='Restoring generated parts…';
    if(chat()===target)renderChat();
    try{
      const result=await invoke('restore_generated_parts',{conversationId:target.sceneId,jobId:kept.jobId});
      remember(target,before);
      target.asset=centerAsset(result);
      target.pose={};
      if(Array.isArray(result.tools))target.tools=result.tools;
      target.restorableParts=null;
      target.status='';
      record(target,'Fabric 3D',result.summary||'Restored the generated parts.');
    }catch(error){
      target.status=String(error);
      record(target,'Fabric 3D',target.status);
    }finally{
      target.busy=false;
      saveWorkspace(true);
      if(chat()===target)renderChat();
      else saveAndUnloadInactive(target);
    }
  }
  find('[data-restore-parts]').onclick=()=>restoreGeneratedParts(chat());
  const runningMessages=new WeakMap();
  // A message sent while a run goes on goes to the agent at work, which
  // reads it within seconds (its next tool result or turn), answers it in
  // the chat and goes on (notes.rs). Fabric sends no quick reply of its own.
  // The bubble shows "Waiting for Fabric to read this", then "Read"; only a
  // message no agent read before the run ended goes out as a follow-up
  // request ("Sent after the run").
  function sendRunningMessage(target,job,text){
    record(target,'You',text);
    job.note='';
    const message=target.messages.at(-1);
    if(job.localBackend){
      FabricChatPending.sendFollowup(job,message,body=>
        invoke('steer_scene',{jobId:job.id,followup:true,text:body})
      ).then(()=>{saveWorkspace(true);if(chat()===target)renderChat()});
      renderChat();
      return;
    }
    message[0]=FabricChatPending.NOTE_PENDING;
    const previous=runningMessages.get(target)??Promise.resolve();
    const next=previous.catch(()=>{}).then(async()=>{
      if(target.job===job&&!job.stopping){
        try{
          const id=await invoke('steer_scene',{jobId:job.id,note:text});
          if(Number.isSafeInteger(id)&&job.readEarly?.has(id))message[0]=FabricChatPending.noteLabel('read');
          else if(Number.isSafeInteger(id)){
            job.notes??=new Map();
            job.notes.set(id,message);
          }
        }catch(error){
          console.warn('Message not delivered to the run',error);
          if(target.job===job&&!job.stopping){
            // The run is ending: the message follows it as a new request.
            message[0]=FabricChatPending.noteLabel('after');
            job.pendingGuidance??=[];
            job.pendingGuidance.push(text);
          }else{
            message[0]=FabricChatPending.noteLabel('unread');
            target.draft=[target.draft,text].filter(Boolean).join('\n\n');
          }
        }
      }else if(!job.stopping&&!target.busy){
        message[0]=FabricChatPending.noteLabel('after');
        void buildScene(target,text,[],{followup:true});
      }else{
        message[0]=FabricChatPending.noteLabel('unread');
        target.draft=[target.draft,text].filter(Boolean).join('\n\n');
      }
      saveWorkspace(true);
      if(chat()===target)renderChat();
    });
    runningMessages.set(target,next);
    renderChat();
  }

  composer.onsubmit=event=>{
    event.preventDefault();
    const target=chat();
    // A proposed reference is answered with its buttons before anything is sent.
    if(FabricChatTimeline.composerBlocked(target))return;
    // Its saved messages first: a message never goes ahead of them.
    if(target.detailLoaded===false){
      if(!target.detailFailure)void ensureDetail(target).then(ok=>{if(ok&&chat()===target)composer.requestSubmit()});
      return;
    }
    const text=input.value.trim();
    const sceneCommand=target.view==='main'&&!target.attachments.length&&FabricSceneActions.command(text);
    if(sceneCommand){
      record(target,'You',text);
      target.draft='';
      if(target.job)target.job.note='';
      void runSceneCommand(target,sceneCommand);
      return;
    }
    if(target.job){
      const job=target.job;
      if(!text)return;
      // A running conversation never starts a second scene request: the
      // message goes to the agent at work, which answers it (no canned reply).
      if(FabricChatPending.messageRoute(job)==='reply')sendRunningMessage(target,job,text);
    }else if(text||target.attachments.length){
      // A message typed while the sketch card is open answers it: none is
      // picked (unless Iterate marked one), and the message goes on as usual.
      const start=()=>{answerSketchesOnSend(target);return buildScene(target,text,[...target.attachments])};
      const images=target.attachments.filter(isImage).length;
      const warning=FabricVision.attachmentWarning(conversationImages(),images);
      if(warning)confirmAgent(warning.heading,warning.detail,warning.label,start);
      else start();
    }
  };
  const exportDialog=find('.export-dialog');
  const exportForm=exportDialog.querySelector('form');
  if(window.__fabricEmbedded){exportForm.querySelector('.export-optimize').hidden=true;exportForm.querySelector('.export-topology').hidden=true;}
  function exportAsset(target){
    const visible=target.view==='main'?displayedAsset(target):target.asset;
    if(window.__fabricEmbedded&&root.dataset.hostView==='blender'&&visible?.deferredDisplay&&visible.native)return visible;
    return maskDeleted(target,FabricLive.exportableAsset(visible,target.job?.checkpoint));
  }

  // "Open in Blender" (window.rs): the conversation's own Blender, the one its agents work in, shown.
  // Only where Blender's window can be shown (Windows); elsewhere the button is hidden.
  const blenderButton=find('[data-open-blender]');
  if(blenderButton){
    blenderButton.hidden=true;
    invoke('blender_window_available').then(available=>{blenderButton.hidden=available!==true}).catch(()=>{});
  }
  function syncBlenderButton(target){
    if(!blenderButton)return;
    blenderButton.disabled=!target?.asset?.native||!!target.opening||target.busy&&!liveEditing(target)&&!target.inBlender;
    // An icon (the Blender logo with an "open outside" arrow): its name stays "Open in Blender";
    // a dot marks a scene that is open there, a pulse the few seconds Blender takes to open.
    blenderButton.toggleAttribute('data-in-blender',!!target?.inBlender);
    blenderButton.setAttribute('aria-busy',String(!!target?.opening));
    const tip=target?.opening?'Opening Blender…':target?.inBlender?'This scene is open in Blender; your changes there come back here'
      :'Open this scene in Blender; your changes there come back here';
    blenderButton.title=tip;
  }
  if(blenderButton)blenderButton.onclick=async()=>{
    const target=chat();
    if(!target.asset?.native||target.opening)return;
    target.opening=true;
    // The first open starts Blender with its window (a few seconds); after that it shows at once.
    target.status=target.inBlender?'Showing Blender…':'Opening Blender…';
    renderChat();
    try{
      await moveQueue.settle(target);
      const events=new Channel();
      events.onmessage=event=>windowEvent(target,event);
      // A window opened now shows this scene: the window's older steps arriving later are shown again over it.
      target.windowShownAt=Date.now();
      if(target.job)target.job.windowOpened=true;
      await invoke('show_in_blender',{conversation:target.sceneId,native:target.asset.native,title:target.title,events});
      target.inBlender=true;
      target.status='Open in Blender: what you change there comes back here.';
    }catch(error){
      // A Blender Fabric left open for this scene still runs: reconnect it, never a second one.
      if(String(error?.message??error)==='detached'){
        detachedOffers.forget(target.sceneId);
        target.status='';
        offerDetachedBlender(target);
      }else target.status=String(error?.message??error);
    }finally{
      target.opening=false;
      if(chat()===target)renderChat();
    }
  };

  // A Blender Fabric left open when it closed (blender_detach.rs): offered once per app session.
  const detachedOffers=new FabricBlenderDetached.Offers();
  const detachedDialog=find('.blender-detached');
  let detachedChoice=null;
  async function offerDetachedBlender(target){
    const id=target?.sceneId;
    if(!blenderButton||blenderButton.hidden||!detachedOffers.shouldAsk(id)||detachedDialog.open)return;
    detachedOffers.markAsked(id);
    let status;
    try{status=await invoke('blender_detached_status',{conversation:id})}catch{return}
    if(status?.state==='busy'){detachedOffers.forget(id);return}
    const offer=FabricBlenderDetached.offer(status);
    if(!offer||chat()!==target||detachedDialog.open)return;
    detachedDialog.querySelector('h2').textContent=offer.heading;
    detachedDialog.querySelector('p').textContent=offer.detail;
    detachedDialog.querySelector('[type=submit]').textContent=offer.primary;
    detachedDialog.querySelector('[data-blender-detached-cancel]').textContent=offer.cancel;
    const secondary=detachedDialog.querySelector('[data-blender-detached-secondary]');
    secondary.hidden=!offer.secondary;
    if(offer.secondary)secondary.textContent=offer.secondary;
    detachedChoice={target,offer};
    detachedDialog.showModal();
  }
  detachedDialog.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const choice=detachedChoice;
    detachedChoice=null;
    detachedDialog.close();
    if(!choice)return;
    if(choice.offer.kind==='running')await reconnectBlender(choice.target);
    else await bringInBlenderChanges(choice.target);
  };
  detachedDialog.querySelector('[data-blender-detached-secondary]').onclick=async()=>{
    const choice=detachedChoice;
    detachedChoice=null;
    detachedDialog.close();
    if(!choice)return;
    try{
      await invoke('detached_blender_resolve',{conversation:choice.target.sceneId});
      choice.target.status='Discarded the changes made in Blender.';
    }catch(error){choice.target.status=String(error?.message??error)}
    if(chat()===choice.target)renderChat();
  };
  detachedDialog.querySelector('[data-blender-detached-cancel]').onclick=()=>{detachedChoice=null;detachedDialog.close()};
  async function reconnectBlender(target){
    if(!target.asset?.native||target.opening)return;
    target.opening=true;
    target.status='Reconnecting Blender…';
    renderChat();
    try{
      await moveQueue.settle(target);
      const events=new Channel();
      events.onmessage=event=>windowEvent(target,event);
      const answer=await invoke('reconnect_blender',{conversation:target.sceneId,native:target.asset.native,title:target.title,events});
      target.inBlender=true;
      target.status=answer?.result==='reconnected-changed'?'Reconnected Blender; bringing in what changed there…':'Reconnected Blender: it is synced again.';
    }catch(error){
      target.status=String(error?.message??error);
      detachedOffers.forget(target.sceneId);
    }finally{
      target.opening=false;
      if(chat()===target)renderChat();
    }
  }
  async function bringInBlenderChanges(target){
    try{
      const native=await invoke('detached_blender_changes',{conversation:target.sceneId});
      const result=await invoke('edit_scene',{data:'',native,edits:[],title:target.title});
      const asset=centerAsset(result);
      if(!asset)throw new Error('Blender\'s scene could not be read.');
      Object.assign(asset,{center:target.asset?.center,extent:target.asset?.extent});
      const before=snapshot(target);
      target.asset=maskDeleted(target,asset);
      FabricSceneActions.remember(target,before,true,{label:'Changes made in Blender'});
      saveWorkspace(true);
      // Only once the step is in the history does Fabric drop Blender's copy.
      await invoke('detached_blender_resolve',{conversation:target.sceneId}).catch(()=>{});
      target.status='Brought in the changes you made in Blender (Undo takes them back).';
      if(chat()===target)syncViewport();
    }catch(error){
      target.status='Could not bring in the changes from Blender: '+String(error?.message??error);
      detachedOffers.forget(target.sceneId);
    }finally{
      if(chat()===target)renderChat();
    }
  }

  // The conversation's own Blender window: the user's changes there arrive as operations, then as the
  // scene Fabric took (one undo step each); changes kept before Fabric moved the scene become a redo.
  function windowEvent(target,event){
    target.windowReceived=(target.windowReceived|0)+1;
    if(event.kind==='blender_commit'||event.kind==='blender_history')target.windowFresh=0;
    if(event.kind==='blender_ops'){
      if(!event.undo&&!event.redo)followRenames(target,event.ops);
      // The tree follows Blender's outliner at once; the scene itself when Fabric takes it.
      const outline=(event.ops??[]).filter(op=>op?.op==='outline'||op?.op==='outline_delta');
      if(outline.length){
        if(target.windowOutline?.asset!==target.asset)target.windowOutline={asset:target.asset,batches:[]};
        target.windowOutline.batches.push({version:event.version,call:'window',ops:outline});
        // A long session folds what it holds into one whole outline.
        if(target.windowOutline.batches.length>64){
          const folded=FabricOutliner.foldOutline(null,target.windowOutline.batches);
          if(folded.outline&&!folded.stale)target.windowOutline.batches=[{version:event.version,call:'window',ops:[{op:'outline',outline:folded.outline,hash:folded.hash}]}];
        }
        if(chat()===target)renderObjects();
      }
      target.status=event.undo?'Undo in Blender…':event.redo?'Redo in Blender…':'Changed in Blender…';
    }else if(event.kind==='blender_commit'||event.kind==='blender_history'){
      // Steps and moves from the window, in the order they happened (window.rs sends them so).
      (target.windowQueue??=[]).push(event);
      takeWindowScene(target);
    }else if(event.kind==='blender_kept'){
      keepWindowChanges(target,event.native);
    }else if(event.kind==='blender_hidden'){
      target.inBlender=false;
      target.status='Blender is hidden; it keeps working. Open it again any time.';
    }else if(event.kind==='blender_opening'){
      if(target.opening)target.status=String(event.message??'Opening Blender…');
    }else if(event.kind==='blender_closed'){
      target.inBlender=false;
      target.status=event.crashed?String(event.message??'Blender crashed. The scene is here in Fabric.'):'Blender closed. The scene is here in Fabric.';
    }else if(event.kind==='blender_error'){
      target.status=String(event.message??'Blender reported a problem.');
    }
    if(chat()===target)renderChat();
  }
  // The window's steps, each its own undo step (named for the action, made by Blender), and its
  // Undo and Redo, which move this history one step as Fabric's own do (and show that version in
  // the window): one timeline for both. A step from before an agent's newer step goes where it
  // happened (scene-actions.js placeStep).
  function takeWindowScene(target){
    clearTimeout(target.windowTimer);
    const {waiting,status}=FabricSceneActions.windowEvents(target,target.windowQueue??=[],{
      // A run's own result comes first; a move also waits for anything still saving here.
      busy:event=>!!target.job||!!target.loadingHistory||event.kind==='blender_history'&&(!moveQueue.idle(target)||vertexSaving(target)||target.busy),
      asset:event=>{
        const asset=event.scene?centerAsset(event.scene):null;
        if(asset)Object.assign(asset,{center:target.asset?.center,extent:target.asset?.extent});
        return asset?maskDeleted(target,asset):null;
      },
      traverse:undo=>traverseHistory(undo,target,null,true),
      show:()=>historyToBlender(target,'show'),
    });
    if(waiting)target.windowTimer=setTimeout(()=>takeWindowScene(target),500);
    if(status)target.status=status;
    saveWorkspace(true);
    if(chat()===target){syncViewport();renderChat()}
  }
  async function keepWindowChanges(target,native){
    // The scene and step the app held when Blender's changes came: they join the redo list only
    // if nothing moved since (a new edit cleared redo; they must not come back into it).
    const base=target.asset,mark=target.pointNext|0;
    try{
      const result=await invoke('edit_scene',{data:'',native,edits:[],title:target.title});
      const asset=centerAsset(result);
      if(!asset)return;
      if(!FabricSceneActions.offerRedo(target,base,mark,asset,'Your changes in Blender')){
        target.status='Your earlier changes in Blender were not added as a Redo: the scene changed since.';
        return;
      }
      target.status='Your unsaved changes in Blender are kept: Redo brings them back.';
      saveWorkspace(true);
    }catch(error){
      target.status='Could not keep your Blender changes: '+String(error?.message??error);
    }finally{
      if(chat()===target)renderChat();
    }
  }

  function syncExportButton(target){
    syncBlenderButton(target);
  }

  find('[data-cancel-export]').onclick=()=>exportDialog.close();
  exportForm.onsubmit=async event=>{
    event.preventDefault();
    const format=exportForm.elements.format.value;
    const target=chat();
    exportDialog.close();
    if(!target.busy)await moveQueue.settle(target);
    let asset=exportAsset(target);
    if(!format||(!nativeOnly&&!asset)||target.exporting)return;
    if(!await diskAllows())return;
    target.exporting=true;
    syncExportButton(target);
    let status='';
    try{
      if(nativeOnly){
        const optimize=exportForm.elements.optimize.checked?{...deliveryOptions(),topology:exportForm.elements.topology.value}:null;
        const saved=await invoke('export_scene',{format,optimize,sceneId:target.sceneId,title:target.title,fromNativeView:true});
        if(saved){status='Export saved.';window.FabricAccount?.event(target.sceneId,'exported');}
        return;
      }
      let exportPose=asset===target.asset||asset.native===target.asset?.native?target.pose:{};
      if(target.deletedObjects?.length){
        const previous=asset;
        asset=await commitDeletions(asset,[...target.deletedObjects],target.title,target.sceneId);
        exportPose=FabricRigGLB.transferPose(previous.glb,asset?.glb,exportPose);
      }
      if(!asset)throw new Error('The scene is empty after deletion.');
      const posed=Object.keys(exportPose).length;
      const optimize=exportForm.elements.optimize.checked?{...deliveryOptions(),topology:exportForm.elements.topology.value}:null;
      // Optimizing works on the native scene (any format) when the pose is the rest pose.
      const native=(optimize||format!=='glb')&&(format==='blend'||!posed)?asset.native??null:null;
      const data=posed?FabricRigGLB.encode(FabricRigGLB.withPose(FabricRigGLB.decode(asset.glb),exportPose)):asset.glb;
      const saved=await invoke('export_scene',{data,native,format,optimize,sceneId:target.sceneId,title:target.title,posed:!!posed,fromNativeView:root.dataset.hostView==='blender'});
      if(saved){status='Export saved.';window.FabricAccount?.event(target.sceneId,'exported');}
    }catch(error){status=String(error)}
    finally{
      target.exporting=false;
      if(target.busy){
        if(status)record(target,'Fabric 3D',status);
      }else{
        target.status=status;
      }
      if(chat()===target)renderChat();
    }
  };

  find('[data-place-layer]').onclick=()=>{
    const target=chat(),asset=target.asset;
    if(!asset||target.busy)return;
    const names=new Set(target.selection);
    const minimum=[Infinity,Infinity,Infinity],maximum=minimum.map(()=>-Infinity);
    for(const mesh of asset.meshes){
      if(!names.has(mesh.name))continue;
      for(const vertex of mesh.vertices)vertex.forEach((value,i)=>{
        minimum[i]=Math.min(minimum[i],value);
        maximum[i]=Math.max(maximum[i],value);
      });
    }
    if(!minimum.every(Number.isFinite))return;
    const pivot=minimum.map((value,i)=>(value+maximum[i])/2);
    layerPlacement={target,asset,names,pivot,delta:[0,0,0],rotation:[0,0,0],scale:1};
    setPlacementMode('move');
    setBoxMode(false);
    syncViewport();
  };
  function setPlacementMode(mode){
    layerPlacement.mode=mode;
    for(const button of all('[data-place-mode]')){
      button.setAttribute('aria-pressed',String(button.dataset.placeMode===mode));
    }
  }
  for(const button of all('[data-place-mode]')){
    button.onclick=()=>{if(activePlacement(chat()))setPlacementMode(button.dataset.placeMode)};
  }
  find('[data-place-cancel]').onclick=()=>{
    layerPlacement=null;
    syncViewport();
  };
  find('[data-place-save]').onclick=async()=>{
    const target=chat(),placement=activePlacement(target);
    if(!placement)return;
    const {pivot,delta,rotation,scale,names}=placement;
    layerPlacement=null;
    if(scale===1&&delta.every(value=>!value)&&rotation.every(value=>!value)){
      syncViewport();
      return;
    }
    const error=await applySceneEdits(target,target.asset.meshes.filter(mesh=>names.has(mesh.name))
      .map(({name})=>({name,action:'place_layer',pivot,delta,rotation,scale})));
    if(error&&target.asset===placement.asset&&chat()===target){
      layerPlacement=placement;
      syncViewport();
    }
  };
  function dragPlacement(placement,initial,x,y){
    const target=placement.target;
    if(placement.mode==='scale'){
      placement.scale=Math.min(100,Math.max(.01,initial.scale*Math.exp((x-y)/180)));
    }else if(placement.mode==='rotate'){
      const round=2*Math.PI;
      const axis=['x','y','z'].indexOf(target.axis);
      placement.rotation=axis>=0
        ?initial.rotation.map((value,i)=>i===axis?(value+x/110)%round:value)
        :[(initial.rotation[0]+y/110)%round,initial.rotation[1],(initial.rotation[2]+x/110)%round];
    }else{
      const spec=legacyViewSpec(target);
      if(!spec)return;
      const fromThree=([a,b,c])=>[a,-c,b];
      const up=fromThree(spec.up);
      const depth=fromThree(spec.position.map((value,i)=>(value-spec.target[i])/(placement.asset.extent*4)));
      let right=[up[1]*depth[2]-up[2]*depth[1],up[2]*depth[0]-up[0]*depth[2],up[0]*depth[1]-up[1]*depth[0]];
      if(!target.axis)right=right.map(value=>-value);
      const units=spec.orthoHeight/canvas.clientHeight;
      placement.delta=initial.delta.map((value,i)=>value+units*(right[i]*x-up[i]*y));
    }
    draw();
  }

  // A change the user made to the scene themselves: the next request tells the
  // agents (FabricSceneActions.userChange), and after Fabric's last message the
  // chat says so, with Undo (owner, Nov 26: the Haori deleted 4 s after a run).
  function noteUserChange(target,action,objects,source,from=null){
    const note=FabricSceneActions.userChange(target,{action,objects,source,from});
    if(note)target.messages.push(['Fabric 3D',note,Date.now(),null,null,null,null,null,
      {kind:'user_change',undoSteps:1,undoDepth:target.undo.length}]);
  }
  async function editSelection(operation,source='viewer'){
    const target=chat();
    if(!target.selection.length)return;
    if(operation.action==='delete'){
      const before=snapshot(target),names=[...target.selection];
      target.deletedObjects=[...new Set([...(target.deletedObjects??[]),...names])];
      target.deleteSource=source;
      moveQueue.forget(target,names);
      target.asset=maskDeleted(target,target.asset);
      target.selection=[];target.regionSelection=null;
      FabricSceneActions.remember(target,before,true,{label:'Deleted '+names.map(FabricRunSummary.displayName).join(', ')});
      noteUserChange(target,'deleted',names,source);
      saveWorkspace(true);renderChat();
      if(target.job){
        void invoke('steer_scene',{jobId:target.job.id,note:'The user deleted these exact objects. Do not recreate them: '+names.join(', ')}).catch(()=>{});
      }else if(!target.deleting){
        target.deleting=true;
        const work=finishDeletions(target);deletionWork.set(target,work);
        try{await work}
        catch(error){record(target,'Fabric 3D','Objects remain hidden. Could not save deletion: '+error)}
        finally{target.deleting=false;saveWorkspace(true);if(chat()===target)renderChat()}
      }
      return;
    }
    await applySceneEdits(target,target.selection.map(name=>({...operation,name})));
  }

  async function applySceneEdits(target,edits){
    if(target.deleting)await deletionWork.get(target)?.catch(()=>{});
    if(!target.busy)await moveQueue.settle(target);
    if(!target.sceneLoaded||!target.asset||target.busy)return 'The scene is busy.';
    const before=snapshot(target);
    target.busy=true;
    target.status='Updating scene…';
    renderChat();
    try{
      const result=await invoke('edit_scene',{sceneId:target.sceneId,data:before.asset.glb,native:before.asset.native??null,title:target.title,
        edits});
      const asset=centerAsset(result);
      const pose=FabricRigGLB.transferPose(before.asset.glb,asset?.glb,before.pose);
      if(asset)Object.assign(asset,{center:before.asset.center,extent:before.asset.extent});
      remember(target,before);
      target.asset=asset;
      target.pose=pose;
      saveWorkspace(true);
      pruneSelection(target);
      target.status='';
    }catch(error){target.status=String(error);return target.status}
    finally{target.busy=false;if(chat()===target)renderChat();else saveAndUnloadInactive(target)}
  }
  function handleViewportKey(event){
    if(activePlacement(chat()))return;
    if(chat().view==='main'&&['Backspace','Delete'].includes(event.key)&&chat().selection.length){
      event.preventDefault();editSelection({action:'delete'},'key '+event.key);
    }
  };
  canvas.onkeydown=rigEditor.canvas.onkeydown=handleViewportKey;
  find('[data-display]').onchange=event=>{chat().display=event.target.value;syncViewport()};

  // Agents page. The registry lives in the backend (agents_list, agents_save…); effort and
  // time budgets stay per agent in localStorage, as before.
  const agentList=find('.agent-list');
  const agentsStatus=find('[data-agents-status]');
  const restoreAgents=find('[data-restore-agents]');
  const agentDialog=find('.agent-editor');
  const agentForm=agentDialog.querySelector('form');
  const agentError=agentDialog.querySelector('[data-agent-error]');
  const confirmDialog=find('.agent-confirm');
  let agentsLoaded=false, agentDraft=null, idEdited=false, confirmAction=null;
  let agentsRefresh=null;
  function refreshCloudAgents(){
    if(agentsRefresh)return agentsRefresh;
    agentsRefresh=invoke('agents_list').then(applyAgents).catch(error=>{
      applyAgents({agents:[],error:'Could not load cloud agents. '+error});
    }).finally(()=>{agentsRefresh=null;syncMentionHint();});
    return agentsRefresh;
  }
  const agentsReady=refreshCloudAgents();

  function applyAgents(view){
    agents=FabricAgents.registry(view);
    agentsLoaded=true;
    agentColors.textContent=FabricAgents.colorRules(agents.agents);
    agentsStatus.textContent=view?.error??'';
    renderAgentList();
    renderChat();
  }

  // Runs an agents_* command and shows the new registry. Returns the error text, if any.
  async function changeAgents(command,args){
    try{
      applyAgents(await invoke(command,args));
      return '';
    }catch(error){
      agentsStatus.textContent=String(error);
      return String(error);
    }
  }

  // Sculpt passes belong to the agent with Sculptor's role that is running.
  function sculptPassAgent(job,event){
    if(typeof event.agent==='string'&&event.agent)return event.agent;
    if(agents.get(job.agent)?.role==='sculptor')return job.agent;
    return agents.withRole('sculptor')?.id??'sculptor';
  }

  function renderAgent(){
    return agents.withRole('renderer')?.id??agents.agents.find(agent=>agent.role==='renderer')?.id??'renderer';
  }

  function roleLabel(role){
    if(role==='coordinator')return 'Coordinator';
    return agents.view?.roles?.find(entry=>entry.id===role)?.label??role;
  }

  function badge(text,kind){
    const span=document.createElement('span');
    span.className='agent-badge'+(kind?' '+kind:'');
    span.textContent=text;
    return span;
  }

  function actionButton(label,onclick,title){
    const button=document.createElement('button');
    button.type='button';
    button.textContent=label;
    if(title)button.title=title;
    button.onclick=onclick;
    return button;
  }

  function agentControls(handle){
    const budget=document.createElement('label');
    budget.className='agent-budget';
    const minutes=document.createElement('input');
    minutes.type='number';minutes.min='1';minutes.max='1440';minutes.step='1';
    minutes.placeholder='None';minutes.value=agentBudgets[handle]??'';
    minutes.setAttribute('aria-label','Time budget for @'+handle+' in minutes');
    minutes.onchange=()=>{
      if(!minutes.validity.valid){minutes.reportValidity();minutes.value=agentBudgets[handle]??'';return}
      if(minutes.value==='')delete agentBudgets[handle];
      else agentBudgets[handle]=minutes.valueAsNumber;
      try{localStorage.setItem('fabric-agent-budgets',JSON.stringify(agentBudgets))}catch{}
    };
    budget.append('Max',minutes,'minutes');
    const effort=document.createElement('div');
    effort.className='agent-effort';
    const effortLabel=document.createElement('span');
    effortLabel.textContent='Effort';
    const select=document.createElement('select');
    select.setAttribute('aria-label','Reasoning effort for @'+handle);
    for(const [value,label] of Object.entries(effortOptions))select.add(new Option(label,value));
    select.value=agentEfforts[handle]??'';
    select.onchange=()=>{
      if(select.value)agentEfforts[handle]=select.value;
      else delete agentEfforts[handle];
      try{localStorage.setItem('fabric-agent-efforts',JSON.stringify(agentEfforts))}catch{}
    };
    effort.append(effortLabel,select);
    mountDropdown(select);
    const controls=document.createElement('div');
    controls.className='agent-controls';
    controls.append(effort,budget);
    return controls;
  }

  function forgetAgentSettings(id){
    delete agentBudgets[id];
    delete agentEfforts[id];
    try{
      localStorage.setItem('fabric-agent-budgets',JSON.stringify(agentBudgets));
      localStorage.setItem('fabric-agent-efforts',JSON.stringify(agentEfforts));
    }catch{}
  }

  function renderAgentList(){
    agentList.replaceChildren();
    for(const agent of agents.visible){
      const handle=agent.id;
      const row=document.createElement('div');
      row.className='agent-row';
      row.classList.toggle('agent-off',!agent.enabled);
      const toggle=document.createElement('label');
      toggle.className='agent-switch';
      toggle.title=agent.enabled?'Enabled · Click to disable':'Disabled · Click to enable';
      const box=document.createElement('input');
      box.type='checkbox';
      box.setAttribute('role','switch');
      box.checked=agent.enabled;
      box.setAttribute('aria-label','Enable @'+handle);
      box.onchange=async()=>{
        box.disabled=true;
        if(await changeAgents('agents_set_enabled',{id:handle,enabled:box.checked}))box.checked=!box.checked;
        box.disabled=false;
      };
      const track=document.createElement('span');
      track.setAttribute('aria-hidden','true');
      toggle.append(box,track);
      const details=document.createElement('div');
      details.className='agent-details';
      const heading=document.createElement('div');
      heading.className='agent-heading';
      const title=document.createElement('strong');
      title.textContent='@'+handle;
      title.dataset.agentColor=handle;
      heading.append(title);
      if(agent.name&&agent.name.toLowerCase().replace(/\s+/g,'-')!==handle){
        const name=document.createElement('span');
        name.className='agent-name';
        name.textContent=agent.name;
        heading.append(name);
      }
      if(agent.coordinator)heading.append(badge('Coordinator'));
      if(agent.working_solo)heading.append(badge('Does the work itself'));
      heading.append(agent.builtin?badge('Built-in'):badge('Custom','custom'));
      if(!agent.builtin)heading.append(badge(roleLabel(agent.role)));
      if(agent.edited)heading.append(badge('Edited','edited'));
      if(!agent.enabled)heading.append(badge('Disabled','off'));
      const hint=document.createElement('p');
      hint.className='hint';
      hint.textContent=agent.description||'No description.';
      const actions=document.createElement('div');
      actions.className='agent-actions';
      actions.append(actionButton('Edit',()=>openAgentEditor(agent)));
      actions.append(actionButton('Duplicate',()=>openAgentEditor(FabricAgents.duplicate(agent,agents),true),
        agent.builtin?'Make a custom agent from @'+handle:'Copy @'+handle));
      if(agent.builtin&&agent.edited){
        actions.append(actionButton('Reset to default',()=>confirmAgent('Reset @'+handle+' to default?',
          'Its name, description, instructions, tools and skills return to the built-in version.','Reset',
          ()=>changeAgents('agents_reset',{id:handle})),'Restore the built-in definition'));
      }
      if(!agent.coordinator){
        if(agent.builtin){
          actions.append(actionButton('Remove',()=>confirmAgent('Remove @'+handle+'?',
            'It is disabled and hidden. Restore built-in agents brings it back.','Remove',
            ()=>changeAgents('agents_remove',{id:handle}))));
        }else{
          actions.append(actionButton('Delete',()=>confirmAgent('Delete @'+handle+'?',
            'This custom agent and its instructions are deleted. This cannot be undone.','Delete',
            async()=>{if(!await changeAgents('agents_remove',{id:handle}))forgetAgentSettings(handle)})));
        }
      }
      details.append(heading,hint,actions);
      row.append(toggle,details,agentControls(handle));
      agentList.append(row);
    }
    const hidden=agents.agents.filter(agent=>agent.hidden);
    restoreAgents.hidden=!hidden.length;
    restoreAgents.title=hidden.length?'Bring back '+hidden.map(agent=>'@'+agent.id).join(', '):'';
    const coordinator=agents.coordinator;
    find('[data-coordinator-note]').textContent=FabricAgents.coordinatorNote(agents);
  }

  function confirmAgent(heading,detail,label,action){
    confirmDialog.querySelector('h2').textContent=heading;
    confirmDialog.querySelector('p').textContent=detail;
    confirmDialog.querySelector('[type=submit]').textContent=label;
    confirmAction=action;
    confirmDialog.showModal();
  }
  confirmDialog.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const action=confirmAction;
    confirmAction=null;
    confirmDialog.close();
    agentsStatus.textContent='';
    if(action)await action();
  };
  confirmDialog.querySelector('[data-cancel-confirm]').onclick=()=>{confirmAction=null;confirmDialog.close()};

  find('[data-add-agent]').onclick=()=>{
    const role=agents.view?.roles?.[0]?.id??'general';
    openAgentEditor({id:'',name:'',description:'',role,enabled:true,instructions:'',tools:[],skills:[]},true);
  };
  restoreAgents.onclick=()=>{agentsStatus.textContent='';changeAgents('agents_restore')};

  function checkboxes(holder,items,selected){
    holder.replaceChildren();
    for(const item of items){
      const option=document.createElement('label');
      option.className='agent-check';
      if(item.summary)option.title=item.summary;
      const box=document.createElement('input');
      box.type='checkbox';
      box.value=item.value;
      box.checked=selected.includes(item.value);
      const text=document.createElement('span');
      if(item.code){
        const name=document.createElement('code');
        name.textContent=item.label;
        text.append(name);
      }else text.textContent=item.label;
      if(item.edit){
        const tag=document.createElement('small');
        tag.className='agent-tag';
        tag.textContent='edits scene';
        text.append(' ',tag);
      }
      option.append(box,text);
      holder.append(option);
    }
  }

  function syncInstructionCount(){
    const field=agentForm.elements.instructions;
    const limit=agents.view?.limits?.instructions;
    const count=agentDialog.querySelector('[data-instructions-count]');
    count.textContent=field.value.length.toLocaleString('en-US')+(limit?' / '+limit.toLocaleString('en-US'):'');
    count.classList.toggle('over',!!limit&&field.value.length>limit);
  }

  function openAgentEditor(agent,creating=false){
    agentDraft={...agent,creating};
    idEdited=false;
    const form=agentForm.elements;
    agentDialog.querySelector('h2').textContent=creating?(agent.id?'Duplicate agent':'Add agent'):'Edit @'+agent.id;
    form.name.value=agent.name??'';
    form.id.value=agent.id??'';
    form.id.readOnly=!creating;
    form.description.value=agent.description??'';
    const limits=agents.view?.limits??{};
    if(limits.name)form.name.maxLength=limits.name;
    if(limits.description)form.description.maxLength=limits.description;
    const roles=agents.view?.roles??[];
    const custom=creating||!agent.builtin;
    form.role.replaceChildren(...(custom?roles:[{id:agent.role,label:roleLabel(agent.role)}]).map(role=>new Option(role.label,role.id)));
    form.role.value=agent.role;
    form.role.disabled=!custom;
    agentDialog.querySelector('[data-role-note]').textContent=custom
      ?'A role keeps a built-in specialist’s special steps, such as Sculptor’s passes or Critic’s review. General agents have none.'
      :agent.coordinator?'The coordinator plans the stages and hands work to the enabled agents, or does the work itself with its own tools.'
      :'Built-in roles are fixed. Duplicate the agent to make a custom one with another role.';
    const solo=agentDialog.querySelector('[data-solo-field]');
    solo.hidden=!agent.coordinator||creating;
    form.solo.value=FabricAgents.soloValue(agent);
    form.instructions.value=agent.instructions??'';
    syncInstructionCount();
    agentDialog.querySelector('[data-instructions-note]').textContent=!creating&&agent.builtin
      ?(agent.edited?'Edited. Reset to default restores the instructions that ship with Fabric.'
        :'These instructions ship with Fabric. Saving a change keeps it as your edit; Reset to default restores them.')
      :'Markdown. Fabric adds its shared rules and the guides for the tools you choose.';
    const tools=agents.view?.tools??{};
    checkboxes(agentDialog.querySelector('[data-agent-tools=fabric]'),
      (tools.fabric??[]).map(tool=>({value:tool.name,label:tool.name,code:true,summary:tool.summary})),agent.tools??[]);
    checkboxes(agentDialog.querySelector('[data-agent-tools=blender]'),
      (tools.blender??[]).map(tool=>({value:tool.name,label:tool.name,code:true,summary:tool.summary,edit:tool.edit})),agent.tools??[]);
    checkboxes(agentDialog.querySelector('[data-agent-skills]'),
      (agents.view?.skills??[]).map(skill=>({value:skill.id,label:skill.title,summary:skill.id})),agent.skills??[]);
    agentDialog.querySelector('[data-reset-agent]').hidden=creating||!agent.builtin||!agent.edited;
    agentError.textContent='';
    agentDialog.showModal();
    form.instructions.scrollTop=0;
    (creating?form.name:form.description).focus();
  }

  agentForm.elements.name.oninput=()=>{
    if(agentDraft?.creating&&!idEdited){
      const taken=agents.agents.map(agent=>agent.id);
      agentForm.elements.id.value=agentForm.elements.name.value.trim()?FabricAgents.uniqueId(agentForm.elements.name.value,taken):'';
    }
  };
  agentForm.elements.id.oninput=()=>{idEdited=true};
  agentForm.elements.instructions.oninput=syncInstructionCount;
  agentDialog.querySelector('[data-cancel-agent]').onclick=()=>agentDialog.close();
  agentDialog.querySelector('[data-reset-agent]').onclick=async()=>{
    const id=agentDraft?.id;
    if(!id)return;
    const error=await changeAgents('agents_reset',{id});
    if(error){agentError.textContent=error;return}
    agentDialog.close();
  };
  agentForm.onsubmit=async event=>{
    event.preventDefault();
    if(!agentDraft)return;
    const form=agentForm.elements;
    const checked=selector=>[...agentDialog.querySelectorAll(selector+' input:checked')].map(box=>box.value);
    const agent={
      id:form.id.value.trim(),
      name:form.name.value.trim(),
      description:form.description.value.trim(),
      role:form.role.value,
      enabled:agentDraft.creating?true:!!agentDraft.enabled,
      instructions:form.instructions.value,
      tools:[...checked('[data-agent-tools=fabric]'),...checked('[data-agent-tools=blender]')],
      skills:checked('[data-agent-skills]'),
      solo:agentDraft.coordinator&&!agentDraft.creating?FabricAgents.soloSetting(form.solo.value):null,
    };
    const problem=FabricAgents.validate(agent,agents,{creating:agentDraft.creating});
    if(problem){agentError.textContent=problem;return}
    // An image role for a text-only Custom API model asks first.
    const newRole=agentDraft.creating||agentDraft.role!==agent.role;
    const warning=newRole&&FabricVision.roleWarning(conversationImages(),agent.role);
    if(warning)confirmAgent(warning.heading,warning.detail,warning.label,()=>saveAgent(agent));
    else await saveAgent(agent);
  };
  async function saveAgent(agent){
    const save=agentForm.querySelector('[type=submit]');
    save.disabled=true;
    try{
      applyAgents(await invoke('agents_save',{agent}));
      agentDialog.close();
    }catch(error){
      agentError.textContent=String(error);
    }finally{save.disabled=false}
  }
  agentDialog.addEventListener('close',()=>{agentDraft=null});

  // A message that names a disabled agent says so before it is sent.
  function syncMentionHint(){
    const hint=find('[data-mention-hint]');
    const named=FabricAgents.mentions(input.value,agents);
    hint.textContent=window.__fabricEmbedded&&/@[\w-]*/.test(input.value)&&!agents.agents.length
      ?agents.view?.error||'Connecting to cloud agents…'
      :FabricAgents.disabledHint(named.filter(id=>!agents.isEnabled(id)));
    hint.hidden=!hint.textContent;
  }

  // Settings popup (title bar gear): appearance and paper color, saved as before.
  const appearanceChoice=find('[data-appearance-choice]');
  const paperChoice=find('[data-paper-choice]');
  const papers=Object.keys(themes);
  const savedPaper=localStorage.getItem('fabric3d-paper');
  const savedAppearance=localStorage.getItem('fabric3d-appearance');
  let paperIndex=Math.max(0,papers.indexOf(savedPaper));
  let appearance=savedAppearance==='light'||savedAppearance==='dark'?savedAppearance:'auto';
  for(const [index,paper] of papers.entries()){
    const label=document.createElement('label');
    const radio=document.createElement('input');
    radio.type='radio';radio.name='fabric-paper';radio.value=paper;
    radio.setAttribute('aria-label',paper);
    const swatch=document.createElement('span');
    swatch.className='paper-swatch';
    const colors=themes[paper];
    if(colors)swatch.style.setProperty('--swatch','light-dark('+colors[0]+','+colors[5]+')'),swatch.style.setProperty('--swatch-ink','light-dark('+colors[2]+','+colors[7]+')');
    label.title=paper;
    label.append(radio,swatch);
    radio.onchange=()=>{if(radio.checked){paperIndex=index;localStorage.setItem('fabric3d-paper',paper);applyPaper();draw()}};
    paperChoice.append(label);
  }

  function applyPaper(){
    const paper=papers[paperIndex];
    const colors=themes[paper];
    ['--paper','--secondary','--accent','--ink','--muted'].forEach((key,i)=>{
      if(colors)root.style.setProperty(key,'light-dark('+colors[i]+','+colors[i+5]+')');
      else root.style.removeProperty(key);
    });
    for(const radio of paperChoice.querySelectorAll('input'))radio.checked=radio.value===paper;
    syncHostTheme();
  }

  let receivingHostTheme=false;
  const themeSync=FabricThemeSync.create({send:theme=>invoke('fabric_theme',theme)});
  function syncHostTheme(){
    if(receivingHostTheme)return;
    if(!window.__fabricEmbedded)return;
    const mode=appearance;
    themeSync.request({paper:papers[paperIndex],dark:mode==='dark'||mode==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches})
      .then(theme=>{if(theme)window.__fabricHostTheme(theme,true)}).catch(console.warn);
  }
  function applyAppearance(){
    const mode=appearance;
    document.documentElement.style.colorScheme=mode==='auto'?'light dark':mode;
    root.style.colorScheme=document.documentElement.style.colorScheme;
    for(const radio of appearanceChoice.querySelectorAll('input'))radio.checked=radio.value===mode;
    const dark=mode==='dark'||mode==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches;
    const toggle=find('[data-theme-toggle]');
    toggle.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');
    toggle.title=toggle.getAttribute('aria-label');toggle.dataset.tip=toggle.title;
    for(const glyph of toggle.querySelectorAll('[data-theme-glyph]'))glyph.toggleAttribute('hidden',glyph.dataset.themeGlyph!==(dark?'sun':'moon'));
    syncHostTheme();
  }

  let hostThemeKey=null;
  window.__fabricHostTheme=(theme,fromRequest=false)=>{
    if(!fromRequest&&!themeSync.accepts(theme))return;
    const key=JSON.stringify({paper:theme.paper,dark:!!theme.dark});
    if(hostThemeKey===key)return;
    hostThemeKey=key;
    const index=papers.indexOf(theme.paper);
    if(index<0)return;
    receivingHostTheme=true;
    try{
      paperIndex=index;appearance=fromRequest&&appearance==='auto'?'auto':theme.dark?'dark':'light';
      localStorage.setItem('fabric3d-paper',theme.paper);
      localStorage.setItem('fabric3d-appearance',appearance);
      applyPaper();applyAppearance();afterStartup(draw);
    }finally{receivingHostTheme=false;}
  };
  if(window.__fabricTheme)window.__fabricHostTheme(window.__fabricTheme);
  else{applyPaper();applyAppearance();}
  find('[data-theme-toggle]').onclick=()=>{
    const dark=appearance==='dark'||appearance==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches;
    appearance=dark?'light':'dark';localStorage.setItem('fabric3d-appearance',appearance);
    applyAppearance();draw();
  };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(appearance==='auto'){applyAppearance();draw()}});
  for(const radio of appearanceChoice.querySelectorAll('input'))radio.onchange=()=>{
    if(!radio.checked)return;
    appearance=radio.value;
    localStorage.setItem('fabric3d-appearance',appearance);
    applyAppearance();
    draw();
  };
  find('[data-open-config]').onclick=()=>{closeAppMenus();showPage('config')};

  // Title bar settings menus: open below their button, close on a press outside, on
  // Escape (focus back to the button), on Tab out, or once an item is chosen. Arrow keys,
  // Home and End move through a menu's items.
  const appMenuButtons=[...all('[data-settings],[data-paper-menu]')];
  function closeAppMenus(except,restoreFocus=false){
    for(const button of appMenuButtons){
      const popup=document.getElementById(button.getAttribute('aria-controls'));
      if(popup===except||popup.hidden)continue;
      popup.hidden=true;
      button.setAttribute('aria-expanded','false');
      if(restoreFocus&&popup.contains(document.activeElement))button.focus();
    }
  }
  const menuItems=popup=>[...popup.querySelectorAll('button:not(:disabled):not([hidden]),input:not(:disabled)')]
    .filter(item=>item.type!=='radio'||item.checked||!popup.querySelector('input[name="'+item.name+'"]:checked'));
  function openAppMenu(button,focusFirst){
    const popup=document.getElementById(button.getAttribute('aria-controls'));
    closeAppMenus(popup);
    popup.hidden=false;
    button.setAttribute('aria-expanded','true');
    if(focusFirst)menuItems(popup)[0]?.focus();
  }
  for(const button of appMenuButtons){
    const popup=document.getElementById(button.getAttribute('aria-controls'));
    button.addEventListener('click',event=>{
      if(button.matches('[data-settings]')&&window.__fabricEmbedded){
        closeAppMenus();invoke('open_preferences').catch(console.error);return;
      }
      if(popup.hidden)openAppMenu(button,event.detail===0);
      else closeAppMenus();
    });
    button.addEventListener('keydown',event=>{
      if(event.key==='ArrowDown'||(event.key==='Enter'||event.key===' ')&&popup.hidden){event.preventDefault();openAppMenu(button,true)}
    });
    popup.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeAppMenus(undefined,true);return}
      if(event.key==='Tab'&&popup.getAttribute('role')==='menu'){closeAppMenus();return}
      if(popup.getAttribute('role')!=='menu')return;
      const items=menuItems(popup),index=items.indexOf(document.activeElement);
      const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:items.length-1}[event.key];
      if(next!==undefined&&items.length){event.preventDefault();items[(next+items.length)%items.length].focus()}
    });
    // Choosing a File item runs it (its own handler) and closes the menu.
    if(popup.getAttribute('role')==='menu')popup.addEventListener('click',event=>{if(event.target.closest('button:enabled'))closeAppMenus()});
    popup.addEventListener('focusout',event=>{
      if(!popup.hidden&&event.relatedTarget&&!popup.contains(event.relatedTarget)&&event.relatedTarget!==button)closeAppMenus();
    });
  }
  document.addEventListener('pointerdown',event=>{
    if(!event.target.closest?.('.app-menu-anchor'))closeAppMenus();
  },true);
  window.addEventListener('blur',()=>closeAppMenus());

  // Native scene activation preserves this conversation, its draft and active job.
  function showMaterialBake(status){
    const notice=find('[data-material-bake]');
    if(!notice)return;
    const state=status?.state;
    notice.hidden=!(state==='baking'||state==='failed'||status?.warnings?.length);
    const progress=Number.isFinite(status?.progress)?' · '+Math.round(status.progress*100)+'%':'';
    notice.textContent=state==='baking'?(status.message||'Preparing materials…')+progress
      :state==='failed'?'Material preview incomplete · '+status.message
      :status?.warnings?.length?'Some materials could not be baked.':'';
    notice.title=(status?.warnings??[]).join('\n');
  }
  let nativeViewNonce=null,nativeViewReceiving=false,nativeViewPending=false;
  async function receiveNativeView(){
    if(!workspaceReady||nativeViewReceiving){nativeViewPending=true;return;}
    nativeViewPending=false;nativeViewReceiving=true;
    try{
      const result=await invoke('workspace_view_result');
      if(!result||result.nonce===nativeViewNonce)return;
      if(!conversationNavigation.accepts(result)){nativeViewNonce=result.nonce;return;}
      let target=chats.find(item=>item.sceneId===result.sceneId);
      const created=!target;
      if(!target){target=newChat();target.sceneId=result.sceneId;chats.push(target)}
      // Native switching already validates active runs/questions. A retained
      // job in this renderer must not block opening its native conversation.
      if(target.busy&&!target.job)target.busy=false;
      if(window.__fabricEmbedded&&await FabricWorkspace.isDeleted(result.sceneId)){
        const recovered=await invoke('workspace_recover_conversation',{sceneId:result.sceneId});
        FabricWorkspace.reidentify(target,recovered.sceneId);
        result.sceneId=recovered.sceneId;
      }
      // Hydrate saved turns before merging native text. Otherwise the detail
      // loader appends its saved transcript to the freshly merged native turns.
      await ensureDetail(target);
      if(!conversationNavigation.accepts(result))return;
      if(!result.selectionToken)conversationNavigation.nativeChanged();
      const count=result.originalMessageCount??0;
      FabricWorkspace.mergeNativeMessages(target,result.messages??[],count);
      target.title=result.title||target.title;
      target.view='main';
      target.status=result.status??'';
      if(!window.__fabricEmbedded||created)target.draft=result.draft??target.draft;
      if(!result.metadataOnly)target.asset=result.asset?centerAsset(result.asset):null;
      if(result.revision)target.nativeRevision=result.revision;
      showMaterialBake(result.asset?.materialBake);
      target.sceneLoaded=true;
      if(chat()!==target||!result.metadataOnly)openConversation(target,false,{fromNative:true});
      else renderChat();
      await saveWorkspace(true);
      nativeViewNonce=result.nonce;
    }catch(error){console.warn('Native view handoff failed',error)}
    finally{nativeViewReceiving=false;if(nativeViewPending)setTimeout(receiveNativeView,0);}
  }
  window.__fabricConversationChanged=receiveNativeView;
  window.addEventListener('focus',receiveNativeView);
  setTimeout(receiveNativeView,1000);
  let nativeSnapshot=null,nativeStatusPending=false,nativeQuestion=null,nativeStatusSignature=null;
  async function syncNativeStatus(){
    if(!workspaceReady||nativeStatusPending||document.hidden)return;
    nativeStatusPending=true;
    try{
      if(window.__fabricEmbedded){
        const changes=await invoke('workspace_conversation_changes');
        let renamed=false;
        for(const item of changes.titles??[]){
          let target=chats.find(chat=>chat.sceneId===item.sceneId);
          if(!target&&!changes.deleted.includes(item.sceneId)){
            target=Object.assign(newChat(),{sceneId:item.sceneId,title:item.title,sceneLoaded:false,detailLoaded:false});
            chats.push(target);renamed=true;
          }
          if(target&&target.title!==item.title){target.title=item.title;target.customTitle=true;renamed=true;}
        }
        if(renamed){renderChat();await saveWorkspace(true);}
        const removed=chats.filter(item=>changes.deleted.includes(item.sceneId));
        if(removed.length){
          const active=chat();
          for(const item of removed){FabricWorkspace.forget(item.sceneId);conversationSelection.ids.delete(item.sceneId);chats.splice(chats.indexOf(item),1);}
          const next=chats.includes(active)?active:chats[0]??blankChat();
          if(!chats.includes(next))chats.push(next);
          if(chats.includes(active))selected=chats.indexOf(active);
          else openConversation(next,false,{fromNative:true});
          renderConversations();
          await saveWorkspace(true);
          await receiveNativeView();
        }
      }
      const state=await invoke('workspace_view_status',{snapshot:nativeSnapshot});
      if(!state||Date.now()/1000-state.time>10)return;
      const target=chats.find(item=>item.sceneId===state.sceneId);
      if(!target)return;
      if(target.job&&!target.job.nativeExternal){
        if(state.session)target.nativeRendererSession=state.session;
        return;
      }
      if(window.__fabricEmbedded&&target.nativeRendererSession===state.session&&!target.job)return;
      if(window.__fabricEmbedded&&!target.job&&(!state.busy||state.question?.id===nativeQuestion))return;
      const signature=JSON.stringify([state.sceneId,state.busy,state.status,state.snapshot,state.question?.id,state.steps,state.messages?.map(message=>message.id)]);
      if(signature===nativeStatusSignature)return;
      nativeStatusSignature=signature;
      if(state.busy&&!state.question&&!target.job){
        target.busy=true;
        target.job={id:state.session,nativeExternal:true,agent:state.agent,started:performance.now(),
          stopping:false,canSteer:true,note:'',sending:false,action:state.status,
          previewAnchor:target.asset?{center:target.asset.center,extent:target.asset.extent}:null};
      }
      const steps=(state.steps??[]).map(step=>({agent:step.agent??state.agent,message:step.text,elapsed:step.time&&target.job?Math.max(0,step.time*1000-(Date.now()-performance.now()+target.job.started))/1000:0}));
      if(target.job?.nativeExternal){
        target.job.steps=steps;target.job.focus=state.focus;target.job.focusPoint=state.focusPoint;
        target.job.action=state.status;target.status=state.status;
      }
      if(Object.hasOwn(state,'asset')){
        nativeSnapshot=state.snapshot;
        if(state.asset&&target.job)receiveProgress(target,target.job,{kind:'checkpoint',scene:state.asset});
        else target.asset=state.asset?centerAsset(state.asset):null;
      }
      for(const message of (window.__fabricEmbedded&&state.renderer_owned?[]:state.messages??[])){
        const stamp=(message.time??0)*1000;
        if(!target.messages.some(([role,text,time])=>text===message.text&&Math.abs(time-stamp)<1))
          target.messages.push([message.role,message.text,stamp]);
      }
      if((!state.busy||state.question)&&target.job?.nativeExternal){
        target.lastActivity=steps;
        target.asset=target.job.checkpoint??target.asset;
        target.job=null;target.busy=false;target.status=state.status;
      }
      if(state.question&&nativeQuestion!==state.question.id){
          nativeQuestion=state.question.id;
          if(state.question.images?.length){
            const candidates=[];
            for(const [index,item] of state.question.images.entries()){
              const image=await decodeChatImage(item,state.question.question,'Reference-'+Date.now()+'-'+index);
              candidates.push({image,reference:await fitReference(image.file)});
              record(target,'@'+state.agent,'Proposed reference',image);
            }
            target.pendingReference={text:[...target.messages].reverse().find(([role])=>role==='You')?.[1]??target.title,files:[],candidates,generated:true};
          }else target.pendingClarification={agent:state.agent,brief:state.question.question,question:state.question.question,answers:[]};
      }
      if(target===chat())renderChat();
    }catch(error){console.warn('Native activity update failed',error)}
    finally{nativeStatusPending=false}
  }
  const nativeSync=FabricNativeSync.start({run:syncNativeStatus,simple:()=>false,active:()=>chats.some(item=>item.busy)});
  window.__fabricConversationsChanged=()=>nativeSync.wake();
  document.addEventListener('visibilitychange',()=>nativeSync.wake());
  window.addEventListener('focus',()=>{nativeSync.wake();void cloudTaskRecovery?.refresh()});
  window.__fabricModeChanged=()=>{reviewGallery.collapse();showPage('scene');nativeSync.wake()};
  window.__fabricCloseFailed=error=>{window.__fabricClosing=false;find('.shell').inert=false;chat().status='Could not save before closing · '+error;renderChat()};
  window.__fabricPrepareClose=async()=>{
    window.__fabricClosing=true;find('.shell').inert=true;
    try{
      for(const target of chats){if(!await moveQueue.settle(target))throw new Error('Finish the active edit before closing.');await finishDeletions(target)}
      clearTimeout(workspaceTimer);
      await writeWorkspace();
      await invoke('workspace_close_ready');
    }catch(error){
      await invoke('workspace_close_ready',{error:String(error)});
      window.__fabricCloseFailed(String(error));
    }
  };

  all('[data-window]').forEach(button=>button.onclick=async()=>{
    const action=button.dataset.window;
    if(action==='close')await saveWorkspace(true);
    await invoke('window_action',{action});
  });
  // F11 toggles full screen (⌃⌘F on a Mac, where F11 shows the desktop); the title bar button
  // maximizes and restores.
  document.addEventListener('keydown',event=>{
    const macFull=macHost&&event.ctrlKey&&event.metaKey&&!event.altKey&&event.key.toLowerCase()==='f';
    if(!(event.key==='F11'||macFull)||event.repeat)return;
    event.preventDefault();
    invoke('window_action',{action:'fullscreen'});
  });
  // The title bar drags the window and a double-click maximizes it, except on its buttons and menus.
  find('.titlebar').addEventListener('mousedown',event=>{
    if(event.button!==0||event.target.closest('button,input,label,.app-menu'))return;
    invoke('window_action',{action:event.detail===2?'maximize':'drag'});
  });

  function setAxis(axis){
    chat().axis=axis;
    all('[data-axis]').forEach(button=>button.setAttribute('aria-pressed',button.dataset.axis===axis));
    const label=axis?axis.toUpperCase()+' orthographic · Locked':'Perspective';
    canvas.setAttribute('aria-label',(displayedAsset(chat())?'3D scene':'Empty 3D scene')+', '+label);
    syncViewport();
  }
  all('[data-axis]').forEach(button=>{
    button.onclick=()=>setAxis(chat().axis===button.dataset.axis?null:button.dataset.axis);
  });
  canvas.onpointerdown=event=>{
    if(event.button!==0)return;
    canvas.setPointerCapture(event.pointerId);
    const target=chat(),placement=activePlacement(target);
    drag={x:event.clientX,y:event.clientY,angle:target.angle,tilt:target.tilt,
      placement,initial:placement?{delta:placement.delta,scale:placement.scale,rotation:placement.rotation}:null};
  };
  canvas.onpointermove=event=>{
    if(!drag)return;
    if(drag.placement){
      if(drag.placement===activePlacement(chat())){
        dragPlacement(drag.placement,drag.initial,event.clientX-drag.x,event.clientY-drag.y);
      }
      return;
    }
    if(chat().axis)return;
    chat().angle=drag.angle+(event.clientX-drag.x)/110;
    chat().tilt=Math.min(.92,Math.max(.13,drag.tilt+(event.clientY-drag.y)/220));
    draw();
  };
  function meshAt(clientX,clientY){
    const rect=canvas.getBoundingClientRect(),x=clientX-rect.left,y=clientY-rect.top;
    const edge=(a,b)=>(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]);
    const face=hitFaces.slice().reverse().find(({a,b,c})=>{
      const edges=[edge(a,b),edge(b,c),edge(c,a)];
      return edges.every(value=>value>=0)||edges.every(value=>value<=0);
    });
    return face?.name??null;
  }

  // ---- Selecting in the viewport -------------------------------------------
  // As in Blender: B then drag selects with a box, C paints with a circle (wheel sizes it), Shift
  // adds, Ctrl subtracts, Esc or right-click cancels. Object mode selects the objects the camera
  // sees in the shape (rig-editor.js `objectsIn`, an id buffer on the GPU); Edit Mode does the
  // same for vertices, edges or faces (edit-mode.js), which takes the keys while it is on. Alt+Z
  // or the X-ray button lets both reach through the surface. The box tool keeps every drag a box.
  function setBoxMode(active){
    boxButton.setAttribute('aria-pressed',String(active));
    selectToolButton.setAttribute('aria-pressed',String(!active));
    stage.toggleAttribute('data-box-mode',active);
    if(rigEditor.editMode)rigEditor.editMode.boxTool=!!active;
    syncEditTools();
    scheduleKeyHints();
  }

  // ---- Key hints -------------------------------------------------------------
  // The left of the bar under the viewport says what the keys and the mouse do now, like
  // Blender's status bar. The state is read from the fields the handlers themselves use (Edit
  // Mode's modal and picking, the gizmo's key transform and drag, B/C here); key-hints.js maps it
  // to the hints. It is read again a frame after any key, press, wheel or focus change.
  function keyHintState(){
    const target=chat(),edit=rigEditor.editMode,gizmo=rigEditor.gizmo,editing=!!edit?.active;
    const scene=page==='scene'&&target?.view==='main'&&!root.querySelector('dialog[open]');
    let transform=null;
    if(gizmo?.modal)transform={kind:'key',axis:gizmo.modal.axis,space:gizmo.modal.space,edit:false};
    else if(gizmo?.drag)transform={kind:'handle',edit:false};
    else if(editing&&edit.modal)transform={kind:edit.modal.handleStart?'handle':'key',axis:edit.modal.axis,edit:true,proportional:!!edit.proportional?.on};
    const picking=editing?edit.picking?.kind??(edit.press?.own&&edit.press.dragged?'box':null):objectPick?.kind??(boxDrag?'box':null);
    return {
      context:scene?'scene':'none',
      // The same test the key handlers make: keys typed into a field are the field's.
      typing:!!document.activeElement?.closest?.('textarea,input,select,[contenteditable]'),
      mode:editing?'edit':'object',transform,picking,
      boxTool:boxButton.getAttribute('aria-pressed')==='true',
      point:pointMode,placement:!!activePlacement(target),
      selected:target?.selection?.length??0,
      canTransform:!!gizmo?.controls?.object&&!gizmo.blocked&&!rigLayer.hidden,
      canEdit:!editing&&!!editTools.mode&&!editTools.mode.disabled,
      proportional:!!edit?.proportional?.on,
    };
  }
  function renderKeyHints(){
    scheduleKeyHints.frame=0;
    const element=find('[data-key-hints]');
    if(!element)return;
    const state=keyHintState();
    FabricKeyHints.render(element,FabricKeyHints.hints(state),{context:FabricKeyHints.context(state)});
  }
  function scheduleKeyHints(){
    if(scheduleKeyHints.frame)return;
    scheduleKeyHints.frame=requestAnimationFrame(renderKeyHints);
  }
  for(const type of ['keydown','keyup','pointerdown','pointerup','click','focusin','focusout','wheel'])
    window.addEventListener(type,scheduleKeyHints,{capture:true,passive:true});
  // Hints also follow buttons the app enables later (Edit Mode once a mesh can be edited,
  // the transform tools once an object is selected), not only the user's own input.
  if(window.MutationObserver){
    const watch=new MutationObserver(scheduleKeyHints);
    for(const node of [editTools.mode,find('[data-transform-tools]'),boxButton].filter(Boolean))
      watch.observe(node,{attributes:true,attributeFilter:['disabled','hidden','aria-pressed']});
  }
  if(window.ResizeObserver)new ResizeObserver(()=>{const element=find('[data-key-hints]');if(element)FabricKeyHints.fit(element)}).observe(find('[data-key-hints]'));
  // The middle button orbits the 3D view, or erases while a circle is on: no autoscroll, no paste.
  stage.addEventListener('mousedown',event=>{
    if(event.button===1&&(event.target===rigEditor.canvas||objectPick?.kind==='circle'||rigEditor.editMode?.picking?.kind==='circle'))event.preventDefault();
  },true);
  // Alt+left drag orbits. In the Windows app a lone Alt press and release would focus the window's
  // menu and eat the next key or click; nothing in the app uses a lone Alt, and Alt with a key or a
  // click (Alt+Z, Alt+A, Alt+click in the outliner) reads altKey on that event, which this keeps.
  for(const type of ['keydown','keyup'])window.addEventListener(type,event=>{if(event.key==='Alt')event.preventDefault()},true);

  boxButton.onclick=()=>{setBoxMode(boxButton.getAttribute('aria-pressed')!=='true');backToView()};
  selectToolButton.onclick=()=>{setBoxMode(false);backToView()};
  if(xrayButton)xrayButton.onclick=()=>{rigEditor.toggleXray();backToView()};
  function syncXray(on){
    xrayButton?.setAttribute('aria-pressed',String(on));
    stage.toggleAttribute('data-xray',on);
    draw();
  }

  // The box or circle over the viewport, or nothing.
  function showShape(shape){
    marquee.hidden=!shape;
    marquee.toggleAttribute('data-circle',shape?.kind==='circle');
    if(!shape)return;
    const box=FabricSelection.bounds(shape);
    Object.assign(marquee.style,{left:box.left+'px',top:box.top+'px',width:(box.right-box.left)+'px',height:(box.bottom-box.top)+'px'});
  }

  // What B and C take is shown in the key hints under the viewport (key-hints.js), not the chat.
  // B and C light up their strip button while the one box or circle lasts (owner, Nov 26).
  const circleButton=find('button[data-circle-select]');
  function showPickButtons(kind){
    boxButton.toggleAttribute('data-picking-now',kind==='box');
    circleButton?.toggleAttribute('data-picking-now',kind==='circle');
  }
  if(circleButton)circleButton.onclick=()=>{
    if(objectPick?.kind==='circle')stopObjectPick();
    else{setBoxMode(false);startObjectPick('circle')}
    backToView();
  };
  function stopObjectPick(){
    objectPick=null;
    showShape(null);
    stage.removeAttribute('data-picking');
    showPickButtons(null);
  }

  function startObjectPick(kind){
    if(page!=='scene'||chat().view!=='main'||activePlacement(chat()))return;
    objectPick={kind,painting:null};
    stage.setAttribute('data-picking',kind);
    showPickButtons(kind);
    scheduleKeyHints();
  }

  function cancelBox(){
    const current=boxDrag;
    boxDrag=null;
    showShape(null);
    stage.removeAttribute('data-box-dragging');
    if(current?.canvas.hasPointerCapture(current.id))current.canvas.releasePointerCapture(current.id);
  }

  function boxFor(event){
    const rect=boxDrag.canvas.getBoundingClientRect();
    const x=Math.max(0,Math.min(rect.width,event.clientX-rect.left));
    const y=Math.max(0,Math.min(rect.height,event.clientY-rect.top));
    const {startX,startY}=boxDrag;
    return {left:Math.min(startX,x),top:Math.min(startY,y),
      right:Math.max(startX,x),bottom:Math.max(startY,y)};
  }

  // The objects inside a shape on a viewer surface, only those the camera sees unless X-ray.
  function objectsIn(surface,shape){
    if(surface===rigEditor.canvas)return rigEditor.objectsIn(shape);
    // The flat viewer: its faces as drawn (hitFaces, nearest last), rasterized where the shape is.
    const names=new Set();
    if(rigEditor.xray){
      for(const {a,b,c,name} of hitFaces)if([a,b,c].some(([x,y])=>FabricSelection.inside(shape,x,y)))names.add(name);
      return names;
    }
    const screen=new Float32Array(hitFaces.length*6),depth=new Float32Array(hitFaces.length*3);
    hitFaces.forEach(({a,b,c},i)=>[a,b,c].forEach(([x,y,d],k)=>{screen[(i*3+k)*2]=x;screen[(i*3+k)*2+1]=y;depth[i*3+k]=-d}));
    const triangles=Uint32Array.from({length:hitFaces.length*3},(_,i)=>i);
    const drawn=FabricSelection.raster(screen,depth,triangles,canvas.clientWidth,canvas.clientHeight,{clip:FabricSelection.bounds(shape),ids:true});
    for(const id of FabricSelection.idsInside(drawn,shape))names.add(hitFaces[id].name);
    return names;
  }

  const pickSurface=event=>(event.target===canvas||event.target===rigEditor.canvas)?event.target:null;
  const canvasPoint=(surface,event)=>{const rect=surface.getBoundingClientRect();return {x:event.clientX-rect.left,y:event.clientY-rect.top}};
  function circleAt(surface,event){
    const {x,y}=canvasPoint(surface,event);
    return {kind:'circle',x,y,radius:circleRadius};
  }

  stage.addEventListener('pointerdown',event=>{
    if(page!=='scene'||chat().view!=='main'||activePlacement(chat())||rigEditor.editMode?.active)return;
    const surface=pickSurface(event);
    if(!surface)return;
    // A Mac's Control+click is a right click (keys.js); subtracting uses ⌘ there.
    const button=FabricKeys.contextClick(event)?2:event.button;
    // A right-click cancels a box and puts the circle away.
    if(button===2&&(objectPick||boxDrag)){
      event.preventDefault();event.stopImmediatePropagation();
      quietMenu=true;
      if(boxDrag)cancelBox();
      stopObjectPick();renderChat();
      return;
    }
    // Circle, as in Blender: a left drag paints, a Shift or middle drag erases (Ctrl too); the
    // middle button is the circle's while it is on, so it does not move the camera.
    if(objectPick?.kind==='circle'&&(button===0||button===1)){
      event.preventDefault();event.stopImmediatePropagation();
      objectPick.painting=button===1||event.shiftKey||event.ctrlKey||event.metaKey?'subtract':'add';
      objectPick.surface=surface;
      surface.setPointerCapture(event.pointerId);
      const shape=circleAt(surface,event);
      showShape(shape);
      selectObjects(objectsIn(surface,shape),objectPick.painting);
      return;
    }
    // An Alt drag orbits, also with the box tool or B (owner, Nov 26); an Alt click still selects.
    if(button!==0||event.altKey)return;
    const op=FabricSelection.operation(event);
    if(objectPick?.kind!=='box'&&op==='set'&&boxButton.getAttribute('aria-pressed')!=='true')return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if(boxDrag)return;
    const rect=surface.getBoundingClientRect();
    boxDrag={id:event.pointerId,canvas:surface,chat:chat(),op,
      startX:event.clientX-rect.left,startY:event.clientY-rect.top};
    surface.focus();
    surface.setPointerCapture(event.pointerId);
    stage.setAttribute('data-box-dragging','');
  },true);

  stage.addEventListener('contextmenu',event=>{
    if(!quietMenu)return;
    quietMenu=false;
    event.preventDefault();event.stopImmediatePropagation();
  },true);

  stage.addEventListener('pointermove',event=>{
    if(objectPick?.kind==='circle'){
      const surface=objectPick.surface??pickSurface(event);
      if(!surface)return;
      const shape=circleAt(surface,event);
      showShape(shape);
      if(objectPick.painting){
        event.stopImmediatePropagation();
        selectObjects(objectsIn(surface,shape),objectPick.painting);
      }
      return;
    }
    if(boxDrag?.id!==event.pointerId)return;
    event.stopImmediatePropagation();
    const box=boxFor(event);
    showShape(Math.hypot(box.right-box.left,box.bottom-box.top)<5?null:{kind:'box',...box});
  },true);

  stage.addEventListener('pointerup',event=>{
    if(objectPick?.kind==='circle'&&objectPick.painting){
      event.stopImmediatePropagation();
      if(objectPick.surface?.hasPointerCapture(event.pointerId))objectPick.surface.releasePointerCapture(event.pointerId);
      objectPick.painting=null;objectPick.surface=null;
      return;
    }
    if(boxDrag?.id!==event.pointerId)return;
    event.stopImmediatePropagation();
    const box=boxFor(event);
    const {canvas:surface}=boxDrag;
    // Modifiers held at the press or at the release decide.
    const op=boxDrag.op==='set'?FabricSelection.operation(event):boxDrag.op;
    cancelBox();
    if(objectPick?.kind==='box')stopObjectPick();
    if(surface===rigEditor.canvas)rigEditor.selected=null;
    if(Math.hypot(box.right-box.left,box.bottom-box.top)<5){
      const name=surface===canvas?meshAt(event.clientX,event.clientY):rigEditor.pick(event.clientX,event.clientY);
      if(op==='subtract'){if(name)selectObjects(new Set([name]),'subtract')}
      else selectMesh(name,op==='add');
      return;
    }
    selectObjects(objectsIn(surface,box),op);
  },true);

  stage.addEventListener('wheel',event=>{
    if(objectPick?.kind!=='circle'||!pickSurface(event))return;
    event.preventDefault();event.stopImmediatePropagation();
    circleRadius=Math.max(4,Math.min(400,circleRadius*(event.deltaY<0?1.15:1/1.15)));
    showShape(circleAt(pickSurface(event),event));
  },{capture:true,passive:false});

  for(const type of ['lostpointercapture','pointercancel']){
    stage.addEventListener(type,event=>{if(boxDrag?.id===event.pointerId)cancelBox()},true);
  }

  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||page!=='scene'||chat().view!=='main'||
       root.querySelector('dialog[open]')||!menu.hidden||
       event.target.closest?.('textarea,input,select,[contenteditable]'))return;
    // Option+Z types "Ω" on a Mac: FabricKeys.letter reads the key itself (keys.js).
    const key=FabricKeys.letter(event),plain=!event.ctrlKey&&!event.metaKey&&!event.altKey;
    if(event.key==='Escape'&&pointMode){
      event.preventDefault();
      setPointMode(false);
    }else if(event.key==='Escape'&&activePlacement(chat())){
      event.preventDefault();
      layerPlacement=null;
      syncViewport();
    }else if((event.key==='Escape'||event.key==='Enter')&&(boxDrag||objectPick)){
      event.preventDefault();
      if(boxDrag)cancelBox();
      stopObjectPick();renderChat();
    }else if(event.key==='Escape'&&boxButton.getAttribute('aria-pressed')==='true'){
      event.preventDefault();
      setBoxMode(false);
    }else if(key==='z'&&event.altKey&&!event.ctrlKey&&!event.metaKey){
      event.preventDefault();
      rigEditor.toggleXray();
    }else if(plain&&(key==='b'||key==='c')&&!event.repeat&&!activePlacement(chat())){
      event.preventDefault();
      if(boxDrag)cancelBox();
      startObjectPick(key==='b'?'box':'circle');
    }else if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&!event.altKey&&key==='a'){
      event.preventDefault();
      selectParts((displayedAsset(chat())?.meshes??[]).map(mesh=>mesh.name));
    }
  });

  // ---- Hiding objects -------------------------------------------------------
  // Hidden is a property of the scene: the saved scene's own set_visibility
  // (scene_primitives.py), the same operation an agent calls, read back as
  // each object's viewport_visible, which is how the agents' scene facts list
  // it as hidden. A Hide or Show is an undo step. setObjectVisibility is the
  // one place that changes the hidden list: the viewers follow it at once,
  // and Fabric saves it into the scene before an agent works on it
  // (commitVisibility), straight away when an object Blender hid is shown.
  const sceneHidden=asset=>(asset?.objects??[]).filter(object=>object?.viewport_visible===false).map(object=>object.name);
  // Every object of the scene: those drawn, then those the saved scene hides
  // (the viewers' copy leaves those out).
  const objectNames=target=>{
    const drawn=(displayedAsset(target)?.meshes??[]).map(mesh=>mesh.name);
    return [...drawn,...sceneHidden(target.asset).filter(name=>!drawn.includes(name))];
  };
  function setObjectVisibility(target,names,visible,{fromScene=false,source='viewer'}={}){
    const all=objectNames(target);
    const before=target.hiddenObjects??[];
    const next=FabricVisibility.change(before,names,visible,all);
    if(next.length===before.length&&next.every((name,index)=>name===before[index]))return false;
    const step=fromScene?null:snapshot(target);
    target.hiddenObjects=next;
    // A hidden object cannot stay selected: nothing would show what is selected.
    target.selection=target.selection.filter(name=>!next.includes(name));
    if(step){
      FabricSceneActions.remember(target,step,true,{label:FabricVisibility.stepLabel(names,visible,FabricRunSummary.displayName)});
      const changed=visible?before.filter(name=>!next.includes(name)):next.filter(name=>!before.includes(name));
      noteUserChange(target,visible?'shown':'hidden',changed,source);
    }
    saveWorkspace(true);
    if(chat()===target){syncViewport();renderChat();renderObjects()}
    // An object the saved scene hides is drawn again once the scene shows it.
    if(!fromScene&&visible&&names.some(name=>sceneHidden(target.asset).includes(name))&&!target.busy)
      void commitVisibility(target).catch(error=>{target.status=String(error?.message??error);if(chat()===target)renderChat()});
    return true;
  }
  // The scene Fabric just saved (an agent's result, a restored checkpoint)
  // says what is hidden: the list follows it.
  function followSceneVisibility(target){
    const hidden=sceneHidden(target.asset);
    setObjectVisibility(target,(target.hiddenObjects??[]).filter(name=>!hidden.includes(name)),true,{fromScene:true});
    setObjectVisibility(target,hidden,false,{fromScene:true});
  }
  // Saves the hidden list into the scene, one direction at a time, until the
  // scene agrees with it. Never hides the last visible object in the saved
  // scene (the viewers still hide it).
  const visibilityWork=new WeakMap();
  function commitVisibility(target){
    const running=visibilityWork.get(target);
    if(running)return running.then(()=>commitVisibility(target));
    const work=(async()=>{
      for(let round=0;round<4;round++){
        await moveQueue.settle(target);
        const asset=target.asset;
        if(!asset?.glb)return;
        const known=new Set((asset.objects??[]).map(object=>object.name));
        const wanted=new Set(target.hiddenObjects??[]),saved=sceneHidden(asset);
        const show=saved.filter(name=>!wanted.has(name));
        const hide=[...wanted].filter(name=>known.has(name)&&!saved.includes(name));
        const left=(asset.objects??[]).filter(object=>object.viewport_visible!==false&&!wanted.has(object.name)).length;
        const [names,visible]=show.length?[show,true]:hide.length&&left?[hide,false]:[[],null];
        if(!names.length)return;
        const result=await invoke('scene_user_ops',{data:asset.glb,native:asset.native??null,title:target.title,
          conversation:target.sceneId,edits:names.map(name=>({name,action:'visibility',visible})),
          ops:names.map(name=>({op:'visible',name,visible})),source:'saving hidden list'});
        const next=centerAsset(result);
        if(!next)throw new Error('The scene could not be loaded after changing what is hidden.');
        if(target.asset!==asset)continue;
        Object.assign(next,{center:asset.center,extent:asset.extent});
        target.pose=FabricRigGLB.transferPose(asset.glb,next.glb,target.pose);
        target.asset=next;
        saveWorkspace(true);
        if(chat()===target){syncViewport();renderObjects()}
      }
    })().finally(()=>visibilityWork.delete(target));
    visibilityWork.set(target,work);
    return work;
  }
  function changeVisibility(target,action,names,source='viewport menu'){
    if(target.busy)return;
    if(action==='show-all')setObjectVisibility(target,target.hiddenObjects??[],true,{source});
    else setObjectVisibility(target,names,false,{source});
  }
  // ---- The object tree (outliner.js) ---------------------------------------
  // A notch on the viewport's right edge (owner, Nov 25), replacing the Objects
  // list: the scene's parenting, an eye per row, the Edit Mode object marked.
  // It reads what the viewport shows and acts through the viewport's own paths
  // (selection, setObjectVisibility, the viewport menu, scene_user_ops).
  const outlinerCache=new Map();
  // Made on first use: the viewport syncs before this point of startup runs.
  let outlinerView=null;
  const outlinerPanel=()=>outlinerView??=new FabricOutliner.Outliner(find('[data-outliner]'),{displayName:FabricRunSummary.displayName,storage:(()=>{try{return localStorage}catch{return null}})(),
    on:{
      select:names=>selectParts(names),
      toggle:(names,visible)=>{const target=chat();if(!target.busy)setObjectVisibility(target,names,visible,{source:'outliner eye'})},
      rename:(from,to)=>renameObject(chat(),from,to),
      menu:(event,name,key)=>viewportMenu(event,null,{clicked:name,rowKey:key}),
      notice:text=>{const target=chat();target.status=text;renderChat()},
      done:()=>(rigLayer.hidden?canvas:rigEditor.canvas).focus?.(),
    }});
  function renderObjects(){
    const target=chat(),showing=page==='scene'&&target.view==='main';
    const shown=showing?displayedAsset(target):null;
    const selectable=showing?objectNames(target):[];
    // Blender's own outliner (the GLB's, then what streams above it; a window's changes until Fabric takes them).
    // A scene masked for a delete not committed yet: its outline is the scene's own, those objects gone.
    const mask=FabricSceneActions.maskOf(shown);
    const outlined=mask?Object.create(shown,{glb:{value:mask.from,enumerable:true},maskRemoved:{value:mask.names}}):shown;
    const tree=FabricOutliner.sceneTree(outlined,{documentOf:FabricRigGLB.documentOf,cache:outlinerCache,viewNames:selectable,
      extra:target.windowOutline?.asset===target.asset?target.windowOutline.batches:[]});
    outlinerPanel().update({visible:showing&&!!shown,tree,selection:target.selection,hidden:target.hiddenObjects??[],
      selectable,busy:!!target.busy,editing:rigEditor.editMode?.active?.name??null});
    // A delta that did not fit what the tree holds: Blender sends its outline whole again.
    if(tree.stale&&!target.outlineResync){
      target.outlineResync=true;
      invoke('scene_outline_resync',{conversation:target.sceneId}).catch(()=>{}).finally(()=>setTimeout(()=>{target.outlineResync=false},2000));
    }
  }
  // An object renamed by an agent (scene_ops), in Blender (blender_ops) or here: the selection,
  // the hidden list and the tree's open branches follow the new name.
  function followRenames(target,ops){
    const renames=FabricOutliner.renamesIn(ops);
    if(!renames.length)return;
    for(const [from,to] of renames){
      target.selection=FabricOutliner.renameIn(target.selection??[],from,to);
      // The hidden list changes in one place: a hidden object stays hidden under its new name.
      if(target.hiddenObjects?.includes(from))setObjectVisibility(target,[to],false,{fromScene:true});
      if(chat()===target)outlinerPanel().renamed(from,to);
    }
  }
  // Renaming from the tree: one versioned viewer edit, as a move or a delete is (user_ops.rs), so
  // the conversation's Blender and the project history take it and it is an undo step. Not while
  // an agent works (a run takes only moves and deletions). Resolves to '' or why it failed.
  const renameWork=new WeakMap();
  function renameObject(target,from,to){
    const run=(renameWork.get(target)??Promise.resolve()).catch(()=>{}).then(async()=>{
      if(target.busy||target.job)return 'Renaming waits until Fabric finishes';
      if(target.deleting)await deletionWork.get(target)?.catch(()=>{});
      await moveQueue.settle(target);
      await vertexWork.get(target)?.catch(()=>{});
      for(let round=0;round<4;round++){
        const asset=target.asset;
        if(!asset?.glb)return 'The scene is still loading';
        const names=objectNames(target);
        if(names.includes(to)&&!names.includes(from))return '';
        if(!names.includes(from))return FabricRunSummary.displayName(from)+' is no longer in the scene';
        const problem=FabricOutliner.nameProblem(to,{from,existing:names});
        if(problem)return problem;
        const before=snapshot(target);
        let result;
        try{
          result=await invoke('scene_user_ops',{data:asset.glb,native:asset.native??null,title:target.title,conversation:target.sceneId,
            edits:[{name:from,action:'rename',to}],ops:[{op:'rename',from,to}],source:'outliner rename'});
        }catch(error){return 'Could not rename '+FabricRunSummary.displayName(from)+': '+String(error?.message??error)}
        const next=result&&centerAsset(result);
        if(!next)return 'Could not rename '+FabricRunSummary.displayName(from)+': Blender returned no scene';
        // The scene changed meanwhile (an agent, Blender): never put the older one back; try again on the new one.
        if(target.asset!==asset)continue;
        Object.assign(next,{center:asset.center,extent:asset.extent});
        target.pose=FabricRigGLB.transferPose(asset.glb,next.glb,target.pose);
        target.asset=maskDeleted(target,next);
        followRenames(target,[{op:'rename',from,to}]);
        if(rigEditor.editMode?.active?.name===from)rigEditor.renamed?.(from,to);
        FabricSceneActions.remember(target,before,true,{label:'Renamed '+FabricRunSummary.displayName(from)+' to '+FabricRunSummary.displayName(to)});
        noteUserChange(target,'renamed',[to],'outliner rename',from);
        saveWorkspace(true);
        if(chat()===target){syncViewport();renderChat()}
        return '';
      }
      return 'The scene kept changing; try the rename again';
    });
    renameWork.set(target,run);
    return run;
  }
  // Shift+T opens or closes the object tree (no other viewport key uses T).
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||page!=='scene'||chat().view!=='main'||root.querySelector('dialog[open]')||!menu.hidden||FabricVisibility.typing(event.target))return;
    if(event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&event.key.toLowerCase()==='t'&&!event.repeat&&!outlinerPanel().element.hidden){
      event.preventDefault();
      outlinerPanel().toggle({focus:!outlinerPanel().open});
    }
  });
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||page!=='scene'||chat().view!=='main'||root.querySelector('dialog[open]')||!menu.hidden||FabricVisibility.typing(event.target))return;
    const action=FabricVisibility.shortcut(event);
    if(!action)return;
    const target=chat();
    const item=FabricVisibility.menuItems({selection:target.selection,all:objectNames(target),hidden:target.hiddenObjects??[],busy:target.busy}).find(entry=>entry.id===action);
    if(!item||item.disabled)return;
    event.preventDefault();
    changeVisibility(target,action,item.names,'key '+event.key);
  });

  // `pick` finds the mesh under the pointer; from the object tree, `clicked` names the row instead.
  function viewportMenu(event,pick,{clicked:row=null,rowKey=null}={}){
    const target=chat();
    const fromTree=!pick;
    const clicked=fromTree?(objectNames(target).includes(row)?row:null):pick(event.clientX,event.clientY);
    if(clicked&&!target.selection.includes(clicked)&&!(target.hiddenObjects??[]).includes(clicked))selectMesh(clicked,false);
    // Every greyed entry carries its reason.
    const working='Fabric is working',pickFirst='Select a mesh first';
    const why=(...reasons)=>reasons.find(Boolean)||'';
    const needsSelection=!target.selection.length&&pickFirst;
    const busy=target.busy&&working;
    const visibility=FabricVisibility.menuItems({selection:target.selection,clicked,all:objectNames(target),hidden:target.hiddenObjects??[],
      busy:target.busy,displayName:FabricRunSummary.displayName});
    // The spot under the pointer, on the mesh as the shaded view draws it.
    const spot=fromTree||pick===meshAt?null:rigEditor.pointAt(event.clientX,event.clientY);
    const full=(target.points?.length??0)>=FabricPointing.MAX;
    const treeItems=fromTree?[
      {label:'Rename',shortcut:'F2',disabled:!!target.busy,title:why(busy),run:()=>outlinerPanel().startRename(rowKey??row)},
      {label:'Frame in view',disabled:!target.selection.length,title:why(needsSelection),run:()=>rigEditor.frameNamed?.(target.selection)},
    ]:[];
    showContextMenu(event,[
      ...treeItems,
      {label:'Point at this',disabled:!spot||full,title:why(pick===meshAt&&'Wait for the shaded view to load',!spot&&'Right-click on the model',full&&'Up to '+FabricPointing.MAX+' points per message'),hidden:fromTree,
        run:()=>{if(addPoint(target,spot))setPointMode(true)}},
      {label:'Copy',disabled:!target.selection.length||target.busy,title:why(busy,needsSelection),run:()=>runSceneCommand(target,{action:'copy'})},
      {label:'Cut',disabled:!target.selection.length||target.busy,title:why(busy,needsSelection),run:()=>runSceneCommand(target,{action:'cut'})},
      {label:'Paste',disabled:!meshClipboard||target.busy,title:why(busy,!meshClipboard&&'Copy or cut a mesh first'),run:()=>runSceneCommand(target,{action:'paste'})},
      ...visibility.map(item=>({label:item.label,shortcut:item.shortcut,disabled:item.disabled,title:item.title,run:()=>changeVisibility(target,item.id,item.names,fromTree?'outliner menu':'viewport menu')})),
      // The object as an earlier step left it (history.rs restore_objects), as a new step.
      {label:'Restore '+(clicked?FabricRunSummary.displayName(clicked):'object')+' from an earlier step…',hidden:!clicked,
        disabled:!clicked||target.busy||!FabricSceneActions.stepsChanging(target,clicked).length,
        title:why(busy,clicked&&!FabricSceneActions.stepsChanging(target,clicked).length&&'No earlier step changed it'),
        run:()=>showMenu(canvas,FabricSceneActions.stepsChanging(target,clicked).map(node=>({
          label:(node.point.label||'Changed the scene')+(Number.isFinite(node.point.at)?'  ·  '+clock.format(node.point.at):''),
          run:()=>restoreObjectFrom(target,node.id,clicked)})),{x:event.clientX,y:event.clientY,label:'Restore from'})},
      {label:'Restore to before the last request',disabled:!target.undo.length||target.busy,title:why(busy,!target.undo.length&&'Nothing has changed yet'),run:()=>restoreScene(target,null)},
      {label:'Undo',disabled:!target.undo.length||target.busy,title:why(busy,!target.undo.length&&'Nothing to undo'),run:()=>traverseHistory(true,target)},
      {label:'Redo',disabled:!target.redo.length||target.busy,title:why(busy,!target.redo.length&&'Nothing to redo'),run:()=>traverseHistory(false,target)},
      {label:'Reset view',run:resetView},
      {label:'Delete selected meshes',disabled:!target.selection.length,title:why(needsSelection),
        run:()=>editSelection({action:'delete'},fromTree?'outliner menu':'viewport menu')}
    ].filter(item=>!item.hidden));
  }
  canvas.oncontextmenu=event=>viewportMenu(event,meshAt);
  rigEditor.canvas.addEventListener('pointerdown',event=>{pointPress=pointMode&&event.button===0?{x:event.clientX,y:event.clientY}:null});
  rigEditor.canvas.addEventListener('pointerup',event=>{
    const press=pointPress;
    pointPress=null;
    if(!pointMode||!press||Math.hypot(event.clientX-press.x,event.clientY-press.y)>4)return;
    addPoint(chat(),rigEditor.pointAt(event.clientX,event.clientY));
  });
  rigEditor.canvas.oncontextmenu=event=>viewportMenu(event,(x,y)=>rigEditor.pick(x,y));
  canvas.onpointerup=event=>{
    if(!drag||drag.placement||Math.hypot(event.clientX-drag.x,event.clientY-drag.y)>4)return;
    selectMesh(meshAt(event.clientX,event.clientY),event.shiftKey);
    canvas.focus();
  };
  canvas.onlostpointercapture=()=>{drag=null};
  canvas.addEventListener('wheel',event=>{
    if(!event.shiftKey&&!event.ctrlKey&&!event.metaKey)return;
    event.preventDefault();
    const target=chat();
    if(event.shiftKey){
      const [x,y]=fabricPanDelta(event,canvas.clientHeight);
      target.panX+=x;
      target.panY+=y;
    }else{
      target.zoom=Math.min(3,Math.max(.4,target.zoom*Math.exp(-event.deltaY/500)));
    }
    draw();
  },{passive:false});
  function resetView(){
    Object.assign(chat(),{angle:.68,tilt:.42,zoom:1,panX:0,panY:0});
    setAxis(null);
    if(!rigLayer.hidden)rigEditor.resetView();
  }
  new ResizeObserver(draw).observe(canvas);
  // The shared menu is reparented into a modal and promoted to the top layer when needed.
  all('select:not([data-native-select])').forEach(mountDropdown);
  // Until the list is ready only the title bar answers (move, minimize, close).
  const shell=find('.shell');
  shell.inert=true;
  window.FabricSplash?.status('Loading your conversations…');
  // Whether this page replaces one whose content process died (renderer_watch.rs), and which
  // scenes brought the window down twice while opening (not opened by themselves again).
  const recovery=invoke('renderer_started').catch(()=>null);
  Promise.all([FabricWorkspace.load(),service,recovery]).then(async ([saved,status,recovered])=>{
    restoreConversationProjects(saved?.groups);
    if(saved?.notice)chat().status=saved.notice;
    if(Array.isArray(saved?.projects)&&saved.projects.length){
      // Fabric opens to the new, empty conversation; every saved one is
      // listed and loads its scene only when the user selects it.
      const start=FabricStart.launch(chat(),saved.projects.map(project=>({
        ...newChat(),...project,...restoreReferences(project),createdAt:project.createdAt??null,regionSelection:null,sceneLoaded:false,shading:project.shading==='cycles'?'studio':availableShading(project.shading),
        ...(status.clear_models?{selection:[],pose:{},animationClip:null,animationRendered:false}:{}),
      })));
      chats.splice(0,chats.length,...start.chats);
      selected=start.selected;
      // A restart or reload opens the conversation that was open (splash.js).
      let view=null;
      try{view=JSON.parse(localStorage.getItem('fabric-last-view')??'null')}catch{}
      const avoid=new Set(recovered?.avoid??[]);
      let back=FabricStart.reopen(chats,view,!!window.FabricSplash?.state.restarted||!!recovered?.recovered);
      if(back&&avoid.has(chats[back.index]?.sceneId)){
        // The same scene closed the window twice as it opened: Fabric waits for the user to choose it.
        chats[back.index].status='Fabric did not reopen this scene by itself: it ran out of memory twice while opening it. Select it to try again.';
        back=null;
      }
      if(back){selected=back.index;startup.scroll=back}
      if(recovered?.recovered)chat().status=recovered.reason==='out of memory'
        ?'Fabric recovered after running low on memory; nothing was lost.'
        :'Fabric recovered after its window stopped; nothing was lost.';
      if(status.clear_models)await writeWorkspace(true);
    }
    workspaceReady=true;
  }).catch(error=>{
    chat().status='Could not restore the saved workspace.';
    console.error('Could not restore workspace',error);
  }).finally(async()=>{
    shell.inert=false;
    if(workspaceReady){
      if(window.__fabricEmbedded)await receiveNativeView();
      openConversation(chat(),false,{fromNative:!!window.__fabricEmbedded});
    }else renderChat();
    renderConversations();
    startup.interactive=true;
    window.FabricSplash?.done();
    void startupMark('interactive',chats.length+' conversations');
    for(const run of startup.queue.splice(0))setTimeout(run,0);
    void loadSummaryPictures();
    const opened=chat();
    Promise.allSettled([ensureDetail(opened)])
      .then(()=>{
        // Its scroll position, once its messages are on screen.
        const back=startup.scroll;
        startup.scroll=null;
        if(back?.scroll!=null&&chat()===opened){
          const log=find('.transcript');
          log.scrollTop=back.scroll;
          transcriptPositions.set(opened,back.scroll);
          transcriptPinned=false;
        }
      })
      .then(()=>startupMark('open_ready'))
      .then(()=>workspaceReady?loadDetailsInBackground():0)
      .then(loaded=>startupMark('background_done',loaded+' conversations loaded'))
      .catch(error=>console.warn('Background loading stopped',error));
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='hidden'){rememberView();saveWorkspace(true)}
  });
  // Where the window was, for a restart or reload (a per-window convenience,
  // not project data): the open conversation and its scroll position.
  function rememberView(){
    if(!startup.interactive)return;
    try{
      rememberTranscriptScroll(chat());
      const view=FabricStart.lastView(chat(),transcriptPositions.get(chat()));
      if(view)localStorage.setItem('fabric-last-view',JSON.stringify(view));
      else localStorage.removeItem('fabric-last-view');
    }catch{}
  }
  window.addEventListener('pagehide',rememberView);
  // What the page shows and holds, for renderer_watch.rs: the conversation, whether its scene is
  // still opening, the JS heap. A page that dies is then logged with these and restored where it was.
  let heartbeatTimer=null,lastBeat='';
  function heartbeat(){
    clearTimeout(heartbeatTimer);
    const target=chat(),memory=performance.memory;
    const opening=!!target?.sceneId&&page==='scene'&&(!target.sceneLoaded||!!rigEditor.loading||!!rigEditor.busy);
    const beat={conversation:target?.sceneId??null,opening,
      heapMb:memory?Math.round(memory.usedJSHeapSize/1e6):null,heapLimitMb:memory?Math.round(memory.jsHeapSizeLimit/1e6):null};
    const key=JSON.stringify(beat);
    if(key!==lastBeat){lastBeat=key;void invoke('renderer_heartbeat',beat).catch(()=>{})}
    if(opening)rememberView();
    heartbeatTimer=setTimeout(heartbeat,opening?1000:5000);
  }
  setTimeout(heartbeat,0);
  window.addEventListener('pagehide',()=>{void invoke('renderer_closing').catch(()=>{})});
  // A restart Fabric makes itself (after an update or a setting that needs
  // one): saved first, then reopened where it was, without the splash.
  window.fabricRelaunch=async()=>{
    rememberView();
    await saveWorkspace(true)?.catch(()=>{});
    await invoke('relaunch_app');
  };
})();
