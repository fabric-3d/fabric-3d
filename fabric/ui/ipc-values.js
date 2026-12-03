// Lossless values across WKWebView -> native JSON files -> hidden Tauri worker.
// Filesystem storage uses binary IPC bodies and headers; plain JSON loses both.
(root=>{
  function encode(value){
    if(value instanceof ArrayBuffer||ArrayBuffer.isView(value)){
      const bytes=value instanceof ArrayBuffer?new Uint8Array(value):new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
      let binary='';
      for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
      return {__fabric_binary__:btoa(binary)};
    }
    if(value&&typeof value.toJSON==='function')return encode(value.toJSON());
    if(Array.isArray(value))return value.map(encode);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v)]));
    return value;
  }
  function decode(value,binaryBody=false){
    if(value&&typeof value.__fabric_binary__==='string'){
      const binary=atob(value.__fabric_binary__),bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
      return binaryBody?bytes:bytes.buffer;
    }
    if(Array.isArray(value))return value.map(v=>decode(v,binaryBody));
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,decode(v,binaryBody)]));
    return value;
  }
  const api={encode,decode};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FabricIPC=api;
})(globalThis);
