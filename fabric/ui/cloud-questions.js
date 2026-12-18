/* Input requests stay in their conversation, without modal windows or focus stealing. */
(()=>{
 const entries=new Map();let selected=null,host=null;
 function mount(){
  if(host?.isConnected)return host;
  const composer=document.querySelector('#fabric-review .composer');if(!composer)return null;
  host=document.createElement('section');host.className='chat-input-prompts';host.setAttribute('aria-label','Input requests');host.hidden=true;composer.before(host);return host;
 }
 function select(sceneId){
  selected=sceneId;const container=mount();if(!container)return;
  let visible=0;
  for(const entry of entries.values()){
   if(entry.node.parentElement!==container)container.append(entry.node);
   entry.node.hidden=!!entry.sceneId&&entry.sceneId!==selected;
   if(!entry.node.hidden)visible++;
  }
  container.hidden=!visible;
 }
 function finish(entry){entries.delete(entry.key);entry.node.remove();select(selected)}
 function show(job,event,handlers,sceneId){
  const key=job+':'+event.id;if(entries.has(key))return;
  const entry={key,job,event,handlers,sceneId:sceneId||window.__fabricSceneId};
  const node=document.createElement('article');node.className='chat-input-request';node.dataset.cloudQuestion=event.id;entry.node=node;
  const title=document.createElement('strong');title.textContent=event.title||'Needs input · @'+(event.agent||'Fabric');
  const text=document.createElement('p');text.textContent=event.question;
  const pictures=document.createElement('div');pictures.className='cloud-question-images';
  for(const image of event.images??[]){
   if(!['image/png','image/jpeg','image/webp'].includes(image.mime)||typeof image.base64!=='string')continue;
   const button=document.createElement('button');button.type='button';button.setAttribute('aria-label','Preview '+(image.name||'reference'));
   const img=document.createElement('img');img.src='data:'+image.mime+';base64,'+image.base64;img.alt=image.name||'Reference for review';button.append(img);button.onclick=()=>handlers.preview?.(image);pictures.append(button);
  }
  const input=document.createElement('textarea');input.placeholder='Or type a reply…';input.setAttribute('aria-label','Reply to agent');input.hidden=event.allowFreeText===false;
  const error=document.createElement('p');error.setAttribute('role','alert');
  const status=document.createElement('p');status.setAttribute('role','status');status.dataset.inputStatus='';entry.status=status;
  const progress=document.createElement('progress');progress.max=1;progress.hidden=true;entry.progress=progress;
  const buttons=document.createElement('div');buttons.className='cloud-question-options chat-request-actions';buttons.setAttribute('role','group');buttons.setAttribute('aria-label','Answer this request');
  async function send(answer,decision={}){
   for(const button of node.querySelectorAll('button'))if(button!==stop)button.disabled=true;input.disabled=true;error.textContent='';
   try{await handlers.answer(answer,decision);finish(entry)}
   catch(reason){error.textContent=reason.message||String(reason);for(const button of node.querySelectorAll('button'))button.disabled=false;input.disabled=false;progress.hidden=true}
  }
  for(const option of event.options??[]){
   const button=document.createElement('button');button.type='button';button.textContent=String(option);button.onclick=()=>void send(String(option),{
    referenceApproved:!!event.images?.some(image=>image.reference)&&/^(use (?:as )?reference|approve(?: reference)?|use these references)$/i.test(String(option)),
    referenceDeclined:!!event.images?.some(image=>image.reference)&&/^(build without reference|reject(?: reference)?)$/i.test(String(option))
   });buttons.append(button);
  }
  const reply=document.createElement('button');reply.type='button';reply.textContent='Send reply';reply.hidden=event.allowFreeText===false;reply.onclick=()=>{if(input.value.trim())void send(input.value.trim())};
  const stop=document.createElement('button');stop.type='button';stop.textContent=event.stopLabel||'Stop request';
  stop.onclick=()=>{stop.disabled=true;Promise.resolve(handlers.stop()).then(()=>finish(entry)).catch(reason=>{error.textContent=reason.message||String(reason);stop.disabled=false})};
  buttons.append(reply,stop);
  node.append(title,text,pictures,input,buttons,progress,status,error);entries.set(key,entry);select(selected||window.__fabricSceneId);
 }
 function isReview(event){
  const [yes,...other]=event.options??[];
  return !!event.images?.length&&event.images.every(image=>image.reference)&&
    /^(approve(?: reference| these (?:two|three|four))?|use (?:as |this )?reference|use these references)$/i.test(yes)&&
    other.every(option=>/^(?:reject(?: reference)?|stop|cancel|build without reference)$/i.test(option));
 }
 function reviewControls(event,respond){
  const decisions=Array(event.images.length).fill(null);
  let sending=false;
  const controls=event.images.map((image,index)=>{
   const group=document.createElement('div');
   group.className='inline-review';group.setAttribute('role','group');
   group.setAttribute('aria-label','Review '+(image.name||'reference '+(index+1)));
   if(index===0&&event.question){
    const note=document.createElement('small');note.textContent=event.question;group.append(note);
   }
   for(const accept of [true,false]){
    const button=document.createElement('button');
    button.type='button';button.textContent=accept?'✓':'×';button.dataset.accept=String(accept);
    button.title=accept?'Approve reference':'Reject reference';
    button.setAttribute('aria-label',button.title);button.setAttribute('aria-pressed','false');
    button.onclick=async()=>{
     if(sending)return;
     decisions[index]=accept;
     for(const b of group.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===button));
     if(decisions.includes(null))return;
     sending=true;
     for(const g of controls)for(const b of g.querySelectorAll('button'))b.disabled=true;
     try{
      const yes=decisions.every(Boolean),no=decisions.every(v=>!v);
      await respond(yes?event.options[0]:no?(event.options[1]||'Reject reference'):
        decisions.map((v,i)=>(i+1)+(v?' approved':' rejected')).join(', '),
        {referenceApproved:yes,referenceDeclined:no,referenceDecisions:[...decisions]});
      for(const g of controls)g.remove();
     }catch(error){
      sending=false;
      for(const g of controls)for(const b of g.querySelectorAll('button'))b.disabled=false;
      let alert=group.querySelector('[role=alert]');
      if(!alert){alert=document.createElement('small');alert.setAttribute('role','alert');group.append(alert)}
      alert.textContent=error.message||String(error);
     }
    };
    group.append(button);
   }
   return group;
  });
  return controls;
 }
 window.FabricCloudQuestions={show,select,isReview,reviewControls,
  close(job){for(const entry of [...entries.values()])if(entry.job===job)finish(entry)},
  update(job,{received,total,status}={}){for(const entry of entries.values())if(entry.job===job){if(total){entry.progress.hidden=false;entry.progress.value=received/total}if(status)entry.status.textContent=status}},
 };
})();
