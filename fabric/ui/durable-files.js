/* Store image bytes instead of WebKit file handles that can expire between launches. */
const FabricFiles=(()=>{
 const cache=new WeakMap(),missing=new WeakMap();
 const info=file=>missing.get(file)??{name:file.name??'image',type:file.type,size:file.size,lastModified:file.lastModified};
 function remember(file,bytes){
  const meta=info(file);missing.delete(file);
  cache.set(file,{__fabricFile:1,...meta,bytes,kind:typeof File!=='undefined'&&file instanceof File?'file':'blob'});
 }
 function markUnavailable(file,metadata=info(file)){missing.set(file,metadata);cache.delete(file)}
 async function encode(value,seen=new Map()){
  if(!value||typeof value!=='object')return value;
  if(seen.has(value))return seen.get(value);
  if(value instanceof Blob){
   let entry=cache.get(value);
   if(!entry){
    const meta=info(value);
    try{
     if(missing.has(value))throw new Error('Unavailable file');
     entry={__fabricFile:1,...meta,kind:typeof File!=='undefined'&&value instanceof File?'file':'blob',bytes:await value.arrayBuffer()};
    }catch{missing.set(value,meta);entry={__fabricMissingFile:1,...meta}}
    cache.set(value,entry);
   }
   seen.set(value,entry);return entry;
  }
  if(value instanceof ArrayBuffer||ArrayBuffer.isView(value)||value instanceof Date)return value;
  const result=value instanceof Map?new Map():value instanceof Set?new Set():Array.isArray(value)?[]:{};
  seen.set(value,result);
  if(value instanceof Map){for(const [key,item] of value)result.set(await encode(key,seen),await encode(item,seen))}
  else if(value instanceof Set){for(const item of value)result.add(await encode(item,seen))}
  else for(const [key,item] of Object.entries(value))result[key]=await encode(item,seen);
  return result;
 }
 function decode(value,seen=new Map()){
  if(!value||typeof value!=='object')return value;
  if(seen.has(value))return seen.get(value);
  if(value.__fabricFile===1||value.__fabricMissingFile===1){
   const bytes=value.bytes??new ArrayBuffer(0);
   const file=value.kind==='blob'?new Blob([bytes],{type:value.type}):new File([bytes],value.name,{type:value.type,lastModified:value.lastModified});
   seen.set(value,file);
   if(value.__fabricMissingFile)missing.set(file,{name:value.name,type:value.type,size:value.size,lastModified:value.lastModified});
   else cache.set(file,value);
   return file;
  }
  if(value instanceof Blob||value instanceof ArrayBuffer||ArrayBuffer.isView(value)||value instanceof Date)return value;
  const result=value instanceof Map?new Map():value instanceof Set?new Set():Array.isArray(value)?[]:{};seen.set(value,result);
  if(value instanceof Map){for(const [key,item] of value)result.set(decode(key,seen),decode(item,seen))}
  else if(value instanceof Set){for(const item of value)result.add(decode(item,seen))}
  else for(const [key,item] of Object.entries(value))result[key]=decode(item,seen);
  return result;
 }
 function discardMissingImages(target,files){
  const bad=new Set(files),drop=file=>bad.has(file)||(/\.(png|jpe?g|webp)$/i.test(file?.name??'')&&missing.has(file));
  target.references=(target.references??[]).filter(entry=>!drop(entry.file));
  target.library=(target.library??[]).filter(entry=>!drop(entry.file));
  target.attachments=(target.attachments??[]).filter(file=>!drop(file));
  if(target.pendingReference?.candidates?.length){
   target.pendingReference.candidates=target.pendingReference.candidates.filter(item=>!drop(item.reference)&&!drop(item.image?.file));
   if(!target.pendingReference.candidates.length)target.pendingReference=null;
  }
 }
 return {discardMissingImages,encode,decode,info,remember,markUnavailable,isUnavailable:file=>missing.has(file),bytes:file=>cache.get(file)?.bytes};
})();
if(typeof module==='object'&&module.exports)module.exports=FabricFiles;
