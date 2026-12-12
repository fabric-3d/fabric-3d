/* A lightweight conversation-tree entry asks for download confirmation inside chat. */
(()=>{
 if(!window.__TAURI__)return;
 const {invoke,Channel}=window.__TAURI__.core;
 const size=bytes=>`${(bytes/1048576).toFixed(1)} MiB`;
 async function open(request){
  const {key,sceneId}=typeof request==='string'?{key:request,sceneId:window.__fabricSceneId}:request;
  const item=(await invoke('examples_list')).find(item=>item.key===key);if(!item)return;
  const job='example:'+sceneId;
  const cancel=()=>invoke('examples_cancel',{key,sceneId});
  FabricCloudQuestions.show(job,{id:key,agent:'Fabric',allowFreeText:false,stopLabel:'Cancel',
   title:item.cached?'Open '+item.title:'Download '+item.title+'?',
   question:item.description+'\n\n'+(item.cached?`${size(item.unpacked_bytes)} on disk · available offline`:`${size(item.bytes)} download · includes scene and available chat history`),
   options:[item.cached?'Open example':'Download & open']},
   {answer:async()=>{
    FabricCloudQuestions.update(job,{status:item.cached?'Opening example…':'Downloading…'});
    const progress=new Channel(event=>FabricCloudQuestions.update(job,{...event,status:event.received===event.total?'Verifying and opening…':`Downloading ${Math.round(event.received/event.total*100)}% · ${size(event.received)} / ${size(event.total)}`}));
    await invoke('examples_load',{key,sceneId,sha256:item.sha256,progress});
   },stop:cancel},sceneId);
 }
 window.FabricExamples={open};
 if(window.__fabricPendingExample){void open(window.__fabricPendingExample);delete window.__fabricPendingExample}
})();
