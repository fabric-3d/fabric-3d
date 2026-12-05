// Ignore stale native echoes while the user's newest theme is being committed.
(root=>{
  const key=theme=>JSON.stringify([theme.paper,!!theme.dark]);
  function create({send}){
    let serial=0,pending=null;
    return {
      accepts(theme){return !pending||key(theme)===pending.key},
      async request(theme){
        const id=++serial;pending={id,key:key(theme)};
        try{const result=await send(theme);return id===serial?result:null}
        finally{if(id===serial)pending=null}
      },
    };
  }
  if(typeof module==='object'&&module.exports)module.exports={create};else root.FabricThemeSync={create};
})(typeof window==='undefined'?globalThis:window);
