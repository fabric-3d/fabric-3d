const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Uploads=require('../ui/file-uploads.js');
test('large scene transfer reads only bounded slices and returns metadata',async()=>{
  const size=50_000_001;let offset=0,max=0;
  const file={name:'huge.glb',size,type:'model/gltf-binary',lastModified:1,
    arrayBuffer(){throw Error('whole file read');},
    slice(start,end){max=Math.max(max,end-start);return {async arrayBuffer(){return new ArrayBuffer(Math.min(size,end)-start)}}}};
  const invoke=async(command,args)=>{
    if(command==='local_attachment_begin')return {local_file:'1'.repeat(32),...args};
    if(command==='local_attachment_append'){assert.equal(args.offset,offset);offset+=Buffer.from(args.data,'base64').length;return {offset}};
    if(command==='local_attachment_finish')return {name:file.name,size,local_file:'1'.repeat(32),sceneId:'chat'};
    throw Error(command);
  };
  const result=await Uploads.stage(file,'chat',invoke);
  assert.equal(offset,size);assert.ok(max<=Uploads.CHUNK_BYTES);assert.ok(Uploads.isLocal(result));
  assert.ok(JSON.stringify(result).length<300);
});
test('real attachment picker accepts 50 MB images, rejects larger images and accepts very large scenes',async()=>{
  const source=fs.readFileSync(require.resolve('../ui/app.js'),'utf8');
  const body=source.slice(source.indexOf('  async function addAttachments('),source.indexOf('  fileInput.onchange='));
  const target={attachments:[],busy:false};
  const add=vm.runInNewContext(body+';addAttachments',{
    chat:()=>target,prepareModelFiles:async(t,files)=>files,renderChat(){},fileIdentity:f=>f.name,
    isImage:f=>/\.png$/.test(f.name),isModelFile:f=>/\.glb$/.test(f.name),maxModelAttachmentBytes:50_000_000
  });
  await add([{name:'reference.png',size:50_000_000},{name:'too-large.png',size:50_000_001},{name:'scene.glb',size:12_000_000_000,local_file:'1'.repeat(32)}]);
  assert.deepEqual(Array.from(target.attachments,f=>f.name),['reference.png','scene.glb']);
  assert.match(target.status,/50 MB/);
});
test('Storyboard has no loaded module, controls, native menu or routing',()=>{
  for(const name of ['app.js','index.html','native-bridge.js','drop-import.js']){
    const source=fs.readFileSync(require.resolve('../ui/'+name),'utf8');
    assert.doesNotMatch(source,/FabricStoryboard|data-view-storyboard|data-ask-board-agent|storyboardRequested|openNativeStoryboard/);
  }
  const native=fs.readFileSync(require('node:path').join(__dirname,'../../scripts/startup/fabric_ui/__init__.py'),'utf8');
  assert.doesNotMatch(native,/class FABRIC_OT_storyboard|operator\('fabric.storyboard'/);
});
