// A delayed native handoff must not replace a more recent sidebar selection.
(root=>{
 function create(now=()=>Date.now()){
  let sequence=0,pending=null;
  return {
   begin(sceneId){pending={sceneId,token:String(++sequence),at:now()};return {...pending}},
   current(request){return pending?.token===request.token&&pending.sceneId===request.sceneId},
   accepts(result){
    if(result.selectionToken)return !!pending&&result.selectionToken===pending.token&&result.sceneId===pending.sceneId;
    return !pending||!result.createdAt||result.createdAt*1000>=pending.at;
   },
   nativeChanged(){pending=null;sequence++},
   selected(){return pending?.sceneId},
  };
 }
 if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricConversationNavigation={create};
})(typeof window==='undefined'?globalThis:window);
