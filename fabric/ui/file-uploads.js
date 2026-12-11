/* Large models stay on disk: no whole-file base64 strings or workspace copies. */
(root=>{
  const IMAGE_BYTES=50_000_000, CHUNK_BYTES=1024*1024;
  const isLocal=file=>!!file?.local_file;
  const transfers=new WeakMap();
  async function stage(file,sceneId,invoke){
    if(isLocal(file))return file;
    if(transfers.has(file))return transfers.get(file);
    const work=(async()=>{
      const saved=await invoke('local_attachment_begin',{sceneId,name:file.name,size:file.size,type:file.type,lastModified:file.lastModified});
      try{
        for(let offset=0;offset<file.size;offset+=CHUNK_BYTES){
          const bytes=new Uint8Array(await file.slice(offset,offset+CHUNK_BYTES).arrayBuffer());
          let binary='';for(let start=0;start<bytes.length;start+=8192)binary+=String.fromCharCode(...bytes.subarray(start,start+8192));
          await invoke('local_attachment_append',{sceneId,local_file:saved.local_file,offset,data:btoa(binary)});
        }
        return await invoke('local_attachment_finish',{sceneId,local_file:saved.local_file});
      }catch(error){await invoke('local_attachment_abort',{sceneId,local_file:saved.local_file}).catch(()=>{});throw error}
    })();
    transfers.set(file,work);
    try{return await work}catch(error){transfers.delete(file);throw error}
  }
  const api={IMAGE_BYTES,CHUNK_BYTES,isLocal,stage};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.FabricUploads=api;
})(globalThis);
