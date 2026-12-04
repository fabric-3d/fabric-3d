/* Questions stay attached to their cloud run until answered or explicitly stopped. */
(()=>{
 const waiting=[];
 let active=null;
 function next(){
  if(active||!waiting.length)return;
  active=waiting.shift();
  const entry=active,dialog=document.createElement('dialog');
  dialog.dataset.cloudQuestion=entry.event.id;
  const title=document.createElement('h2');title.textContent='@'+(entry.event.agent||'Fabric');
  const text=document.createElement('p');text.textContent=entry.event.question;
  const pictures=document.createElement('div');pictures.className='cloud-question-images';
  for(const image of entry.event.images??[]){
   if(!['image/png','image/jpeg','image/webp'].includes(image.mime)||typeof image.base64!=='string')continue;
   const button=document.createElement('button');button.type='button';button.setAttribute('aria-label','Preview '+(image.name||'reference'));
   const img=document.createElement('img');img.src='data:'+image.mime+';base64,'+image.base64;img.alt=image.name||'Reference for review';button.append(img);button.onclick=()=>entry.handlers.preview?.(image);pictures.append(button);
  }
  const input=document.createElement('textarea');input.placeholder='Or type a reply…';input.setAttribute('aria-label','Reply to cloud agent');
  const error=document.createElement('p');error.setAttribute('role','alert');
  const buttons=document.createElement('div');buttons.className='cloud-question-options';
  async function send(answer,decision={}){
   for(const button of dialog.querySelectorAll('button'))button.disabled=true;
   error.textContent='';
   try{await entry.handlers.answer(answer,decision);finish(entry);}
   catch(reason){error.textContent=String(reason);for(const button of dialog.querySelectorAll('button'))button.disabled=false;}
  }
  for(const option of entry.event.options??[]){
   const button=document.createElement('button');button.textContent=String(option);button.onclick=()=>void send(String(option),{
    referenceApproved:!!entry.event.images?.some(image=>image.reference)&&/^(use (?:as )?reference|approve(?: reference)?|use these references)$/i.test(String(option)),
    referenceDeclined:!!entry.event.images?.some(image=>image.reference)&&/^(build without reference|reject(?: reference)?)$/i.test(String(option))
   });buttons.append(button);
  }
  const reply=document.createElement('button');reply.textContent='Send reply';reply.onclick=()=>{if(input.value.trim())void send(input.value.trim());};
  const stop=document.createElement('button');stop.textContent='Stop request';
  stop.onclick=()=>{stop.disabled=true;Promise.resolve(entry.handlers.stop()).then(()=>finish(entry)).catch(reason=>{error.textContent=String(reason);stop.disabled=false;});};
  dialog.addEventListener('cancel',event=>event.preventDefault());
  dialog.append(title,text,pictures,buttons,input,reply,stop,error);
  document.getElementById('fabric-review').append(dialog);
  entry.dialog=dialog;
  dialog.showModal();
 }
 function finish(entry){if(active!==entry)return;if(active){active.dialog?.close();active.dialog?.remove();active=null;}next();}
 window.FabricCloudQuestions={
  show(job,event,handlers){
   if(active?.job===job&&active.event.id===event.id||waiting.some(e=>e.job===job&&e.event.id===event.id))return;
   waiting.push({job,event,handlers});next();
  },
  close(job){for(let i=waiting.length-1;i>=0;i--)if(waiting[i].job===job)waiting.splice(i,1);if(active?.job===job)finish(active);}
 };
})();
