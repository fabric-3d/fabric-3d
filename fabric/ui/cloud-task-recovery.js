// Public task status and reattachment only. Planning and continuation live on Cloud.
(root=>{
  function create({document,invoke,current,enabled,resume}){
    let node=null,busy=false,last=null,generation=0,queued=null;
    const attached=new Set();
    function clear(){generation++;node?.remove();node=null;last=null;queued=null;}
    async function refresh(target=current()){
      if(!target||target.busy||!target.sceneLoaded||!enabled(target)){clear();return;}
      if(busy){queued=target;generation++;return;}
      busy=true;const epoch=++generation;
      try{
        const task=await invoke('cloud_task_pending',{sceneId:target.sceneId});
        if(epoch!==generation||current()!==target||target.busy)return;
        node?.remove();node=null;last=task;
        if(!task)return;
        const attachment=target.sceneId+':'+task.id+':'+task.state;
        if(task.auto_attach&&!task.connected_elsewhere&&!attached.has(attachment)){
          attached.add(attachment);await resume(target,task);queued=current();return;
        }
        const composer=document.querySelector('#fabric-review .composer');if(!composer)return;
        node=document.createElement('article');node.className='chat-input-request cloud-task-recovery';node.dataset.cloudTaskRecovery='';
        const title=document.createElement('strong');title.textContent=task.connected_elsewhere?'Cloud task connected in another window':task.label||'Cloud task saved';
        const actions=document.createElement('div');actions.className='reference-review-actions';
        const start=document.createElement('button');start.type='button';start.textContent=task.auto_attach?'Reconnect task':'Resume task';start.disabled=task.connected_elsewhere||!(task.can_resume||task.auto_attach);
        start.onclick=async()=>{start.disabled=true;node?.remove();node=null;try{await resume(target,task)}finally{await refresh(target)}};
        const stop=document.createElement('button');stop.type='button';stop.textContent=task.state==='stop_pending'?'Retry Stop':'Stop task';
        stop.onclick=async()=>{stop.disabled=true;try{await invoke('cloud_task_stop',{sceneId:target.sceneId});await refresh(target)}finally{stop.disabled=false}};
        actions.append(start,stop);node.append(title,actions);composer.before(node);
      }catch(error){console.warn('Cloud task recovery is unavailable',error)}
      finally{busy=false;if(queued){const next=queued;queued=null;queueMicrotask(()=>refresh(next));}}
    }
    return {refresh,clear,state:()=>last};
  }
  if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricCloudTaskRecovery={create};
})(typeof window==='undefined'?globalThis:window);
