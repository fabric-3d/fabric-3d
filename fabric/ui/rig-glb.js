(() => {
  const JSON_CHUNK = 0x4e4f534a;
  const BIN_CHUNK = 0x004e4942;
  const GLB_MAGIC = 0x46546c67;
  const align = length => Math.ceil(length / 4) * 4;

  function decode(value) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // The JSON chunk of a base64 GLB, decoding only the bytes it needs.
  function documentOf(value) {
    const head = decode(value.slice(0, 28));
    const view = new DataView(head.buffer);
    if (head.length < 20 || view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(16, true) !== JSON_CHUNK) {
      throw new Error('Invalid GLB scene.');
    }
    const end = 20 + view.getUint32(12, true);
    const bytes = decode(value.slice(0, Math.ceil(end / 3) * 4)).subarray(20, end);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function encode(bytes) {
    // Native where the engine has it: a 17 MB scene took 2.8 s through btoa, a delete's whole wait.
    if (bytes.toBase64) return bytes.toBase64();
    const pieces = [];
    for (let offset = 0; offset < bytes.length; offset += 32768) {
      pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
    }
    return btoa(pieces.join(''));
  }

  function parse(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || view.getUint32(0, true) !== GLB_MAGIC ||
        view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) {
      throw new Error('Invalid GLB scene.');
    }
    const chunks = [];
    for (let offset = 12; offset < bytes.length;) {
      if (offset + 8 > bytes.length) throw new Error('Truncated GLB chunk.');
      const size = view.getUint32(offset, true);
      const kind = view.getUint32(offset + 4, true);
      const start = offset + 8;
      if (size % 4 !== 0 || start + size > bytes.length) throw new Error('Invalid GLB chunk size.');
      chunks.push({kind, data:bytes.subarray(start, start + size)});
      offset = start + size;
    }
    if (chunks[0]?.kind !== JSON_CHUNK) throw new Error('The scene has no GLB JSON chunk.');
    return {
      document:JSON.parse(new TextDecoder().decode(chunks[0].data)),
      bin:chunks[1]?.kind === BIN_CHUNK ? chunks[1].data : new Uint8Array(),
      extra:chunks.slice(chunks[1]?.kind === BIN_CHUNK ? 2 : 1),
    };
  }

  function jointPaths(document) {
    const parents = new Map();
    document.nodes?.forEach((node,index)=>{
      for (const child of node.children || []) parents.set(child,index);
    });
    const paths = new Map();
    for (const id of new Set((document.skins || []).flatMap(skin=>skin.joints))) {
      const names = [];
      const visited = new Set();
      for (let index=id; index!=null && !visited.has(index); index=parents.get(index)) {
        visited.add(index);
        const node = document.nodes[index];
        if (node.name || index===id) names.unshift(node.name || '#'+index);
      }
      const path = JSON.stringify(names);
      // Never reuse a pose across ambiguous names.
      paths.set(path,paths.has(path)?null:id);
    }
    return paths;
  }

  function transferPose(source, destination, pose) {
    if (!Object.keys(pose).length || !destination) return {};
    const from = jointPaths(parse(decode(source)).document);
    const to = jointPaths(parse(decode(destination)).document);
    const result = {};
    for (const [path,id] of from) {
      const next = to.get(path);
      if (id != null && next != null && pose[id]) result[next] = pose[id];
    }
    return result;
  }

  function withPose(bytes, pose) {
    const {document,bin,extra} = parse(bytes);
    const joints = new Set((document.skins || []).flatMap(skin => skin.joints));
    for (const [key,transform] of Object.entries(pose)) {
      const index = Number(key);
      const node = document.nodes?.[index];
      if (!node || !joints.has(index) ||
          transform.translation?.length !== 3 || transform.rotation?.length !== 4 ||
          ![...transform.translation,...transform.rotation].every(Number.isFinite)) {
        throw new Error('The pose targets an invalid joint.');
      }
      delete node.matrix;
      node.translation = transform.translation;
      node.rotation = transform.rotation;
      if (transform.scale) node.scale = transform.scale;
    }
    return pack(document,bin,extra);
  }

  // Keep node indices, joints, animations, child transforms and binary data
  // intact. Removing a mesh attachment does not delete its rig or children.
  function withoutObjects(value,names){
    const removed=new Set(names);
    const {document,bin,extra}=parse(decode(value));
    for(const node of document.nodes??[]){
      if(removed.has(node.name))delete node.mesh;
    }
    return encode(pack(document,bin,extra));
  }

  function pack(document,bin,extra){
    const json = new TextEncoder().encode(JSON.stringify(document));
    const jsonSize = align(json.length);
    const size = 20 + jsonSize + (bin.length ? 8 + bin.length : 0)
      + extra.reduce((sum,chunk)=>sum+8+chunk.data.length,0);
    if (size > 75_000_000) throw new Error('The posed scene exceeds 75 MB.');
    const output = new Uint8Array(size);
    const header = new DataView(output.buffer);
    header.setUint32(0,GLB_MAGIC,true);
    header.setUint32(4,2,true);
    header.setUint32(8,size,true);
    header.setUint32(12,jsonSize,true);
    header.setUint32(16,JSON_CHUNK,true);
    output.fill(0x20,20,20+jsonSize);
    output.set(json,20);
    let cursor = 20 + jsonSize;
    for (const {kind,data} of [...(bin.length ? [{kind:BIN_CHUNK,data:bin}] : []),...extra]) {
      header.setUint32(cursor,data.length,true);
      header.setUint32(cursor+4,kind,true);
      output.set(data,cursor+8);
      cursor += data.length+8;
    }
    return output;
  }

  globalThis.FabricRigGLB = {decode,documentOf,encode,parse,withPose,transferPose,withoutObjects};
})();
