// The saved workspace: the conversation list, conversation projects and each
// conversation's scene. Everything is kept in files in Fabric's app data
// folder (workspace_store.rs), read and written only through Tauri commands.
// Browser storage is never written: WebView2 deletes it when the disk fills.
//
// Earlier versions kept the workspace in IndexedDB ('fabric-workspace'; the
// app identifier is unchanged, so the same web profile still holds it). The
// first launch of this version copies it to files, has Fabric verify every
// file, and only then records the migration. IndexedDB is never written or
// deleted: a scene missing from files is still read from it.
//
// Values are JSON with tagged types for what JSON lacks: Blob/File (stored
// once per content hash as an image file), Map, Set, Date and byte arrays.
// Large scene values are stored out of line in content-addressed pieces
// (see Encoding).
const FabricWorkspace = (() => {
  const LEGACY_DB = 'fabric-workspace';
  const LEGACY_VERSION = 3;
  const GROUPS_KEY = 'fabric-conversation-projects';
  // `offline`: the history's branches (scene-actions.js), saved with the undo history.
  const sceneFields = ['asset', 'undo', 'redo', 'renders', 'offline'];
  // A conversation's detail: kept in its own file (scenes/<id>/conversation.json,
  // workspace_store.rs DETAIL), read when it opens or while the app is idle,
  // so startup reads only the small list. `detailLoaded: false` marks a
  // conversation whose detail is not read yet: it is never written, and the
  // list shows its saved `summary` (date, state, picture) instead.
  const detailFields = ['messages', 'library', 'lastActivity', 'board', 'usage'];

  let env = null;
  function environment() {
    if (!env) {
      const scope = typeof window === 'undefined' ? globalThis : window;
      env = {
        invoke: (...args) => scope.__TAURI__.core.invoke(...args),
        indexedDB: scope.indexedDB,
        localStorage: (() => { try { return scope.localStorage; } catch { return undefined; } })(),
        storage: scope.navigator?.storage,
      };
    }
    return env;
  }

  const saved = new WeakMap();
  const identities = new WeakMap();
  const blobHashes = new WeakMap();
  // Scene IDs the user deleted, sent with the next index save.
  const forgotten = new Set();
  // Conversations whose undo history could not be read: never overwritten
  // in this session, so a passing read error can't cost the saved history.
  const keepHistory = new WeakSet();
  let nextIdentity = 0;
  let legacyAvailable = false;
  let ready = null;

  function identity(value) {
    if (!value) return 0;
    if (!identities.has(value)) identities.set(value, ++nextIdentity);
    return identities.get(value);
  }

  function split(project, sceneLoaded) {
    const {regionSelection, ...metadata} = project;
    if (regionSelection?.asset === project.asset && regionSelection?.pose === project.pose && regionSelection?.regions) {
      metadata.selectedRegions = regionSelection.regions;
    } else if (sceneLoaded) {
      delete metadata.selectedRegions;
    }
    const scene = {};
    for (const field of sceneFields) {
      scene[field] = metadata[field];
      delete metadata[field];
    }
    return {metadata, scene};
  }

  // ---- Encoding ----------------------------------------------------------
  //
  // A scene file never holds a large value inline: a scene with several
  // models, their .blend copies and an undo history is far larger than the
  // longest string a web engine can build (about 512 MB in V8, less in
  // WebKit), and JSON.stringify of it fails with "Invalid string length".
  // Strings and byte arrays of LARGE or more, and arrays or objects that push
  // their container past SPLIT, are stored out of line instead, in pieces of
  // at most PIECE bytes (one Tauri call each), content-addressed like images:
  //   {$f: 'Stored', c: 'String' | 'Json' | 'ArrayBuffer' | <typed array>, n: bytes, h: [sha256, ...]}
  // 'Json' pieces hold the JSON of an array or object (which may itself name
  // stored pieces). The pieces are written before the scene file that names
  // them, and workspace_store.rs never collects a piece a scene file names.
  // Earlier saves kept byte arrays inline ({$f: 'Bytes', v: base64}) and
  // still load.
  const LARGE = 64 * 1024;
  const SPLIT = 1024 * 1024;
  const PIECE = 8 * 1024 * 1024;
  // Stored strings by the object and key that hold them, so an unchanged
  // model is not sent again at every save: {value, tag, lost}.
  const storedTexts = new WeakMap();

  function base64(bytes) {
    let text = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      text += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return btoa(text);
  }

  function unbase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  const isBlob = value => typeof Blob !== 'undefined' && value instanceof Blob;
  const isFile = value => typeof File !== 'undefined' && value instanceof File;

  function storeBlob(blob) {
    if (!blobHashes.has(blob)) {
      const upload = Promise.resolve().then(async()=>{
          if(typeof FabricFiles!=='undefined'&&FabricFiles.isUnavailable(blob))return null;
          try{return await blob.arrayBuffer()}
          catch(error){
            if(typeof FabricFiles==='undefined')throw error;
            FabricFiles.markUnavailable(blob);return null;
          }
        })
        .then(buffer => buffer===null?null:environment().invoke('workspace_put_blob', new Uint8Array(buffer)))
        .catch(error => {
          blobHashes.delete(blob);
          throw error;
        });
      blobHashes.set(blob, upload);
    }
    return blobHashes.get(blob);
  }

  function rememberText(holder, key, entry) {
    if (!holder || typeof holder !== 'object') return;
    if (!storedTexts.has(holder)) storedTexts.set(holder, new Map());
    storedTexts.get(holder).set(key, entry);
  }

  // The pieces of a stored value: a string is encoded a piece at a time, so
  // its UTF-8 copy is never made whole.
  function* piecesOf(source) {
    if (typeof source === 'string') {
      const encoder = new TextEncoder();
      for (let position = 0; position < source.length;) {
        const piece = new Uint8Array(PIECE);
        // Never cut between the two halves of a surrogate pair.
        let end = Math.min(source.length, position + PIECE);
        if (end < source.length && end - position > 1 && /[\ud800-\udbff]/.test(source[end - 1])) end--;
        const {read, written} = encoder.encodeInto(source.slice(position, end), piece);
        position += read;
        yield piece.subarray(0, written);
      }
      return;
    }
    for (let offset = 0; offset < source.byteLength; offset += PIECE) yield source.subarray(offset, offset + PIECE);
  }

  // Writes the pieces of `stored` (one at a time, to bound what is in
  // flight), in order: a stored array or object (`json`) is encoded only
  // now, after the stored values inside it have their hashes. A value an
  // earlier save stored is only renewed, and sent again if its pieces are
  // gone.
  async function writePieces(stored) {
    const {invoke} = environment();
    const known = stored.filter(entry => entry.known);
    const missing = known.length
      ? new Set(await invoke('workspace_keep_blobs', {hashes: [...new Set(known.flatMap(entry => entry.tag.h))]}))
      : new Set();
    for (const entry of stored) {
      if (entry.known && (entry.lost || !entry.tag.h.some(hash => missing.has(hash)))) continue;
      const hashes = [];
      let length = 0;
      const source = entry.json ? new TextEncoder().encode(JSON.stringify(entry.json)) : entry.source;
      for (const piece of piecesOf(source)) {
        hashes.push(await invoke('workspace_put_blob', piece));
        length += piece.byteLength;
      }
      entry.tag.h = hashes;
      entry.tag.n = length;
    }
  }

  const keepsShape = node => Array.isArray(node) || !Object.hasOwn(node, '$f') || ['Map', 'Set', 'Object'].includes(node.$f);

  // A JSON-ready tree of `value`, built synchronously (so it is a snapshot),
  // plus the uploads it waits for. With `external`, large values are stored
  // out of line (see above): no string near the size of the whole value is
  // ever built, here or when it is written.
  function toTree(value, {external = false} = {}) {
    const uploads = [];
    const stored = [];
    const remembered = [];
    // Within this snapshot: each object walked once, each large string and
    // each externalized node stored once.
    const seen = new Map();
    const texts = new Map();
    const externalized = new Map();
    const sizes = new WeakMap();

    // Roughly how long the node's JSON is.
    function sizeOf(node) {
      switch (typeof node) {
        case 'string': return node.length + 2;
        case 'number': return 12;
        case 'boolean': return 5;
        case 'object': return node === null ? 4 : sizes.get(node) ?? 64;
        default: return 4;
      }
    }

    function storedTag(c, source, n = null) {
      const tag = {$f: 'Stored', c, n, h: null};
      stored.push({tag, source});
      return tag;
    }

    function storeText(text) {
      if (!texts.has(text)) texts.set(text, storedTag('String', text));
      return texts.get(text);
    }

    function storeJson(node) {
      if (!externalized.has(node)) {
        const tag = {$f: 'Stored', c: 'Json', n: null, h: null};
        stored.push({tag, json: node});
        externalized.set(node, tag);
      }
      return externalized.get(node);
    }

    // An array still past SPLIT (many small members, such as a mesh's
    // vertices) is stored in slices: {$f: 'Parts', v: [stored slice, ...]}.
    function slices(nodes) {
      const parts = [];
      let start = 0, size = 0;
      for (let index = 0; index < nodes.length; index++) {
        size += sizeOf(nodes[index]) + 1;
        if (size >= SPLIT / 2 || index === nodes.length - 1) {
          parts.push(storeJson(nodes.slice(start, index + 1)));
          start = index + 1;
          size = 0;
        }
      }
      const tag = {$f: 'Parts', v: parts};
      sizes.set(tag, parts.length * 120 + 32);
      return tag;
    }

    // Sizes a finished array or object, and past SPLIT stores its largest
    // members out of line until it fits.
    function finish(out, keys, total) {
      if (external && total > SPLIT) {
        const large = keys.filter(key => {
          const node = out[key];
          return sizeOf(node) >= LARGE / 16 && (typeof node === 'string' || (node && typeof node === 'object' && keepsShape(node)));
        }).sort((a, b) => sizeOf(out[b]) - sizeOf(out[a]));
        for (const key of large) {
          if (total <= SPLIT) break;
          total -= sizeOf(out[key]);
          out[key] = typeof out[key] === 'string' ? storeText(out[key]) : storeJson(out[key]);
          total += 120;
        }
      }
      sizes.set(out, total);
      return external && Array.isArray(out) && total > SPLIT ? slices(out) : out;
    }

    function list(nodes) {
      let total = 2;
      const large = [];
      for (let index = 0; index < nodes.length; index++) {
        const size = sizeOf(nodes[index]);
        total += size + 1;
        if (size >= LARGE / 16) large.push(index);
      }
      return finish(nodes, large, total);
    }

    function tagged(kind, inner) {
      const tag = {$f: kind, v: inner};
      sizes.set(tag, sizeOf(inner) + 16);
      return tag;
    }

    function text(item, holder, key) {
      if (!external) return item;
      const previous = holder && storedTexts.get(holder)?.get(key);
      if (previous && previous.value === item) {
        const tag = {...previous.tag, h: [...previous.tag.h]};
        stored.push({tag, source: item, known: true, lost: previous.lost});
        remembered.push([holder, key, item, tag, previous.lost]);
        return tag;
      }
      if (item.length < LARGE) return item;
      const tag = storeText(item);
      if (holder) remembered.push([holder, key, item, tag, false]);
      return tag;
    }

    function walk(item, holder, key) {
      if (item === null || item === undefined) return item;
      if (typeof item === 'function' || typeof item === 'symbol') return undefined;
      if (typeof item === 'bigint') return {$f: 'BigInt', v: String(item)};
      if (typeof item === 'number' && !Number.isFinite(item)) return {$f: 'Number', v: String(item)};
      if (typeof item === 'string') return text(item, holder, key);
      if (typeof item !== 'object') return item;
      if (isBlob(item)) {
        const metadata=typeof FabricFiles!=='undefined'?FabricFiles.info(item):item;
        const tag = {$f: 'Blob', h: null, t: item.type, s:metadata.size};
        if (isFile(item)) Object.assign(tag, {n: item.name, m: item.lastModified});
        uploads.push(storeBlob(item).then(hash => {
          tag.h = hash;
          if(hash===null||(typeof FabricFiles!=='undefined'&&FabricFiles.isUnavailable(item)))tag.$f='MissingBlob';
        }));
        return tag;
      }
      if (item instanceof Date) return {$f: 'Date', v: item.getTime()};
      if (seen.has(item)) return seen.get(item);
      let node;
      if (item instanceof ArrayBuffer || ArrayBuffer.isView(item)) {
        const c = item instanceof ArrayBuffer ? 'ArrayBuffer' : item.constructor.name;
        const bytes = item instanceof ArrayBuffer ? new Uint8Array(item) : new Uint8Array(item.buffer, item.byteOffset, item.byteLength);
        if (external && bytes.byteLength >= LARGE) {
          // A copy: the array may change before the upload reads it.
          node = storedTag(c, bytes.slice(), bytes.byteLength);
        } else {
          node = {$f: 'Bytes', c, v: base64(bytes)};
          sizes.set(node, node.v.length + 32);
        }
      } else if (item instanceof Map) {
        node = tagged('Map', list([...item].map(([entryKey, entry]) => list([walk(entryKey) ?? null, walk(entry) ?? null]))));
      } else if (item instanceof Set) {
        node = tagged('Set', list([...item].map(entry => walk(entry) ?? null)));
      } else if (Array.isArray(item)) {
        node = list(item.map((entry, index) => walk(entry, item, index) ?? null));
      } else {
        const out = {};
        const large = [];
        let total = 2;
        for (const [name, entry] of Object.entries(item)) {
          const encoded = walk(entry, item, name);
          if (encoded === undefined) continue;
          out[name] = encoded;
          const size = sizeOf(encoded);
          total += name.length + 4 + size;
          if (size >= LARGE / 16) large.push(name);
        }
        node = finish(out, large, total);
        if (Object.hasOwn(item, '$f')) node = tagged('Object', node);
      }
      seen.set(item, node);
      return node;
    }
    const tree = walk(value);
    // Images first: a stored array or object may name one.
    const done = Promise.all(uploads).then(() => writePieces(stored)).then(() => {
      for (const [holder, key, item, tag, lost] of remembered) rememberText(holder, key, {value: item, tag, lost});
    });
    return {tree, done};
  }

  async function encode(value, options = {external: true}) {
    const {tree, done} = toTree(value, options);
    await done;
    return JSON.stringify(tree);
  }

  function bytesOf(text) {
    return new TextEncoder().encode(text);
  }

  function bytesFrom(response) {
    return response instanceof ArrayBuffer ? new Uint8Array(response)
      : ArrayBuffer.isView(response) ? new Uint8Array(response.buffer, response.byteOffset, response.byteLength)
      : Uint8Array.from(response ?? []);
  }

  function textOf(response) {
    if (typeof response === 'string') return response;
    return new TextDecoder().decode(bytesFrom(response));
  }

  const storedKey = tag => tag.c + ':' + tag.h.join(',');
  const isStored = item => item?.$f === 'Stored' && Array.isArray(item.h) && item.h.every(hash => typeof hash === 'string');

  // Counts the reads a scene load makes (its files, stored pieces and
  // images) for the viewport's progress (scene-loading.js). The total grows
  // as stored arrays and objects name more pieces.
  function tracker(onProgress) {
    const state = {done: 0, total: 0};
    const report = () => {
      try { onProgress?.({...state}); } catch (error) { console.warn('Could not report scene progress', error); }
    };
    return {
      add(count) { if (count > 0) { state.total += count; report(); } },
      tick() { state.done++; report(); },
    };
  }
  const untracked = tracker(null);

  // A stored value's bytes, read piece by piece into one buffer.
  async function readStored(tag, track = untracked) {
    const bytes = new Uint8Array(tag.n);
    let offset = 0;
    for (const hash of tag.h) {
      const piece = bytesFrom(await environment().invoke('workspace_read_blob', {hash}));
      track.tick();
      if (offset + piece.byteLength > bytes.byteLength) throw new Error('A stored piece is longer than recorded.');
      bytes.set(piece, offset);
      offset += piece.byteLength;
    }
    if (offset !== bytes.byteLength) throw new Error('A stored value is shorter than recorded.');
    return bytes;
  }

  function viewOf(c, bytes) {
    if (c === 'ArrayBuffer') return bytes.buffer;
    if (c === 'DataView') return new DataView(bytes.buffer);
    const View = globalThis[c];
    return typeof View === 'function' && View.BYTES_PER_ELEMENT
      ? new View(bytes.buffer, 0, bytes.byteLength / View.BYTES_PER_ELEMENT) : bytes;
  }

  // Scenes saved before polygons came on demand (Nov 26) can hold a 400 MB preview: every mesh's
  // full vertex, face and normal lists. Parsed whole, that took the window down. A stored value this
  // large is read from its bytes instead, leaving out those lists (and `base`, a second copy):
  // the meshes keep their names and counts, and with no `edge_masks` the app asks Blender for a
  // fresh preview once the scene is open (app.js refreshTopology).
  const SLIM_FROM = 64e6, SLIM_KEYS = new Set(['vertices', 'faces', 'edge_masks', 'normals', 'base']);
  function slimParse(bytes, {from = SLIM_FROM, keep = 4096} = {}) {
    if (bytes.length < from) return JSON.parse(new TextDecoder().decode(bytes));
    let at = 0;
    const space = () => { while (at < bytes.length && (bytes[at] === 32 || bytes[at] === 10 || bytes[at] === 13 || bytes[at] === 9)) at++; };
    // The end of the value at `at`, without building it.
    const skip = () => {
      space();
      let depth = 0;
      do {
        const c = bytes[at];
        if (c === 34) { at++; while (bytes[at] !== 34) at += bytes[at] === 92 ? 2 : 1; at++; }
        else if (c === 91 || c === 123) { depth++; at++; }
        else if (c === 93 || c === 125) { depth--; at++; }
        else if (depth === 0) { while (at < bytes.length && !',]}: \n\r\t'.includes(String.fromCharCode(bytes[at]))) at++; }
        else at++;
        if (at > bytes.length) throw new SyntaxError('Unexpected end of a saved scene.');
      } while (depth > 0);
    };
    const text = (start, end) => JSON.parse(new TextDecoder().decode(bytes.subarray(start, end)));
    const value = () => {
      space();
      const c = bytes[at];
      if (c === 123) {
        const out = {};
        at++; space();
        if (bytes[at] === 125) { at++; return out; }
        for (;;) {
          space();
          const keyStart = at; skip();
          const key = text(keyStart, at);
          space();
          if (bytes[at++] !== 58) throw new SyntaxError('Expected a colon in a saved scene.');
          space();
          const start = at;
          if (SLIM_KEYS.has(key)) {
            skip();
            if (at - start <= keep) out[key] = text(start, at);
            else if (key !== 'edge_masks' && key !== 'base') out[key] = [];
          } else out[key] = value();
          space();
          if (bytes[at] === 44) { at++; continue; }
          if (bytes[at++] !== 125) throw new SyntaxError('Expected the end of an object in a saved scene.');
          return out;
        }
      }
      if (c === 91) {
        const out = [];
        at++; space();
        if (bytes[at] === 93) { at++; return out; }
        for (;;) {
          out.push(value());
          space();
          if (bytes[at] === 44) { at++; continue; }
          if (bytes[at++] !== 93) throw new SyntaxError('Expected the end of a list in a saved scene.');
          return out;
        }
      }
      const start = at; skip();
      return text(start, at);
    };
    const result = value();
    space();
    if (at !== bytes.length) throw new SyntaxError('Unexpected text after a saved scene value.');
    return result;
  }

  // Missing images become empty placeholders that keep their hash, so a
  // later save still names the original file and never replaces it. Missing
  // stored values are counted (`lost`): a scene with one doesn't open (see
  // readFile), so it is never saved over.
  async function decode(text, track = untracked) {
    const tree = typeof text === 'string' ? JSON.parse(text) : text;
    const hashes = new Set();
    const values = new Map();
    let pending = [];
    function collect(item) {
      if (!item || typeof item !== 'object') return;
      if (Array.isArray(item)) return item.forEach(collect);
      if ((item.$f === 'Blob'||item.$f === 'MissingBlob') && typeof item.h === 'string') return hashes.add(item.h);
      if (isStored(item)) {
        const key = storedKey(item);
        if (!values.has(key)) {
          values.set(key, null);
          pending.push(item);
          track.add(item.h.length);
        }
        return;
      }
      for (const value of Object.values(item.$f === 'Object' ? item.v : item)) collect(value);
    }
    collect(tree);
    // Stored values, a few at a time; a stored array or object may name more.
    while (pending.length) {
      const batch = pending;
      pending = [];
      for (let start = 0; start < batch.length; start += 4) {
        await Promise.all(batch.slice(start, start + 4).map(async tag => {
          const key = storedKey(tag);
          try {
            const bytes = await readStored(tag, track);
            if (tag.c === 'Json') {
              const parsed = slimParse(bytes);
              collect(parsed);
              values.set(key, {parsed});
            } else if (tag.c === 'String') {
              values.set(key, {text: new TextDecoder().decode(bytes)});
            } else {
              values.set(key, {bytes, used: false});
            }
          } catch (error) {
            values.set(key, {lost: true});
            console.warn('A stored part of a saved scene could not be read', tag.h, error);
          }
        }));
      }
    }
    const contents = new Map();
    let missing = 0, lost = 0;
    track.add(hashes.size);
    await Promise.all([...hashes].map(async hash => {
      try {
        contents.set(hash, await environment().invoke('workspace_read_blob', {hash}));
      } catch (error) {
        missing++;
        console.warn('A saved image could not be read', hash, error);
      }
      track.tick();
    }));
    const restored = new Map();
    // A restored stored string is remembered with its holder, so the next
    // save names the same pieces instead of sending it again.
    function member(holder, key, item) {
      const value = walk(item);
      if (isStored(item) && item.c === 'String') {
        rememberText(holder, key, {value, tag: {$f: 'Stored', c: 'String', n: item.n, h: [...item.h]}, lost: !!values.get(storedKey(item))?.lost});
      }
      return value;
    }
    function walk(item) {
      if (!item || typeof item !== 'object') return item;
      if (Array.isArray(item)) {
        const out = new Array(item.length);
        for (let index = 0; index < item.length; index++) out[index] = member(out, index, item[index]);
        return out;
      }
      switch (item.$f) {
        case 'MissingBlob':
        case 'Blob': {
          const key = item.h + '\u0000' + (item.n ?? '') + '\u0000' + (item.t ?? '');
          if (restored.has(key)) return restored.get(key);
          const bytes = contents.get(item.h);
          const parts = bytes ? [bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes) ? bytes : Uint8Array.from(bytes)] : [];
          const blob = typeof item.n === 'string' && typeof File !== 'undefined'
            ? new File(parts, item.n, {type: item.t ?? '', lastModified: item.m})
            : new Blob(parts, {type: item.t ?? ''});
          if(!bytes&&typeof FabricFiles!=='undefined'){
            FabricFiles.markUnavailable(blob,{name:item.n??'image',type:item.t??'',size:item.s??blob.size,lastModified:item.m});
          }
          if (typeof item.h === 'string') blobHashes.set(blob, Promise.resolve(item.h));
          restored.set(key, blob);
          return blob;
        }
        case 'Stored': {
          if (!isStored(item)) break;
          const entry = values.get(storedKey(item));
          if (!entry || entry.lost) {
            lost++;
            return item.c === 'String' ? '' : item.c === 'Json' ? null : viewOf(item.c, new Uint8Array(0));
          }
          if (item.c === 'Json') return walk(entry.parsed);
          if (item.c === 'String') return entry.text;
          // Each occurrence gets its own buffer, as an inline copy did.
          const bytes = entry.used ? entry.bytes.slice() : entry.bytes;
          entry.used = true;
          return viewOf(item.c, bytes);
        }
        case 'Parts': {
          if (!Array.isArray(item.v)) break;
          const out = [];
          for (const part of item.v) {
            const slice = walk(part);
            if (Array.isArray(slice)) for (const entry of slice) out.push(entry);
          }
          return out;
        }
        // Walked as arrays: a large entry may be stored out of line.
        case 'Map': return new Map(walk(item.v));
        case 'Set': return new Set(walk(item.v));
        case 'Date': return new Date(item.v);
        case 'BigInt': return BigInt(item.v);
        case 'Number': return Number(item.v);
        case 'Bytes': {
          // Saves before stored pieces: base64 inline.
          const bytes = unbase64(item.v);
          if (item.c === 'ArrayBuffer') return bytes.buffer;
          const View = globalThis[item.c];
          return typeof View === 'function' && View.BYTES_PER_ELEMENT
            ? new View(bytes.buffer, 0, bytes.byteLength / View.BYTES_PER_ELEMENT) : bytes;
        }
        case 'Object': {
          // A plain object that has its own `$f` key: not a tag.
          const out = {};
          for (const [key, value] of Object.entries(item.v)) out[key] = member(out, key, value);
          return out;
        }
      }
      const out = {};
      for (const [key, value] of Object.entries(item)) out[key] = member(out, key, value);
      return out;
    }
    const value = walk(tree);
    return {value, missing, lost};
  }

  // ---- Files ---------------------------------------------------------------

  function readError(error) {
    const text = String(error?.message ?? error ?? '');
    return text === 'missing' ? 'missing' : 'unreadable';
  }

  // The file's decoded value, `undefined` when it is not on disk, or an error.
  async function readFile(id, kind, track = untracked, raw = null) {
    let response;
    track.add(1);
    try {
      response = await environment().invoke('workspace_read_scene', {id, kind});
    } catch (error) {
      if (readError(error) === 'missing') return undefined;
      const failure = new Error(String(error?.message ?? error));
      failure.unreadable = true;
      throw failure;
    } finally {
      track.tick();
    }
    const text = textOf(response);
    if (raw) raw.text = text;
    const {value, lost} = await decode(text, track);
    if (lost) {
      // Opened without its model data, a later save would replace the file.
      const failure = new Error(lost === 1 ? 'a stored part of it is missing' : lost + ' stored parts of it are missing');
      failure.unreadable = true;
      throw failure;
    }
    return value;
  }

  // The stored pieces are written first (encode waits for them), then the
  // scene file that names them.
  async function writeFile(id, kind, value) {
    const text = await encode(value, {external: true});
    return environment().invoke('workspace_write_scene', bytesOf(text), {headers: {'fabric-scene': id, 'fabric-kind': kind}});
  }

  // ---- IndexedDB (read only) -----------------------------------------------

  let legacyConnection;
  function openLegacy() {
    const indexedDB = environment().indexedDB;
    if (!indexedDB) return Promise.reject(new Error('IndexedDB is unavailable.'));
    if (!legacyConnection) {
      legacyConnection = new Promise((resolve, reject) => {
        const request = indexedDB.open(LEGACY_DB, LEGACY_VERSION);
        // The upgrades of earlier versions, so an older database still opens.
        request.onupgradeneeded = event => {
          const database = request.result;
          if (!database.objectStoreNames.contains('assets')) database.createObjectStore('assets');
          if (!database.objectStoreNames.contains('history')) database.createObjectStore('history');
          if (event.oldVersion >= 2) return;
          const scenes = database.createObjectStore('scenes');
          if (!event.oldVersion) {
            database.createObjectStore('workspace');
            return;
          }
          const workspace = request.transaction.objectStore('workspace');
          const previous = workspace.get('current');
          previous.onsuccess = () => {
            if (!previous.result) return;
            const {projects, selected} = previous.result;
            const metadata = projects.map((project, index) => {
              const sceneId = 'legacy-' + index;
              const entry = split({...project, sceneId});
              scenes.put(entry.scene, sceneId);
              return entry.metadata;
            });
            workspace.put({projects: metadata, selected}, 'current');
          };
        };
        request.onsuccess = () => {
          request.result.onversionchange = () => {
            request.result.close();
            legacyConnection = null;
          };
          resolve(request.result);
        };
        request.onerror = () => {
          legacyConnection = null;
          reject(request.error);
        };
      });
    }
    return legacyConnection;
  }

  async function legacyRequest(store, method, key) {
    const database = await openLegacy();
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store)[method](key);
      request.onsuccess = () => resolve(typeof FabricFiles!=='undefined'?FabricFiles.decode(request.result):request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function legacyScene(id) {
    if (!legacyAvailable) return undefined;
    try {
      const asset = await legacyRequest('assets', 'get', id);
      if (asset) return {...asset, ...await legacyRequest('history', 'get', id)};
      return (await legacyRequest('scenes', 'get', id)) ?? undefined;
    } catch (error) {
      console.warn('Could not read the earlier browser copy of a scene', error);
      return undefined;
    }
  }

  function legacyGroups() {
    try {
      const groups = JSON.parse(environment().localStorage?.getItem(GROUPS_KEY) ?? 'null');
      return Array.isArray(groups) ? groups : null;
    } catch {
      return null;
    }
  }

  const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);

  // Copies everything IndexedDB holds to files and has Fabric verify them:
  // the conversation list (every conversation, in order, with the selection),
  // each scene from the 'assets', 'history' and older 'scenes' stores (undo
  // history and renders included) and the conversation projects. IndexedDB
  // is only read, never cleared: it stays as the fallback.
  //
  // Idempotent and resumable: an interrupted run is simply run again. Files
  // are written atomically and each is checked by its SHA-256 when read back
  // (workspace_finish_migration), with the count of expected files. A scene
  // already on disk for a conversation that is already in the saved list is
  // newer work and is kept (only checked that it reads). A conversation is
  // added to the list once, by its ID. One item that fails doesn't stop the
  // rest; the migration then counts as unfinished and the next launch retries.
  async function migrate(opened) {
    const {invoke} = environment();
    const log = entry => invoke('workspace_log_migration', {entry}).catch(error => console.warn('Could not write the migration log', error));
    const database = await openLegacy();
    const stores = ['workspace', 'assets', 'history', 'scenes'];
    if (!stores.every(store => database.objectStoreNames.contains(store))) throw new Error('The earlier workspace database is incomplete.');
    legacyAvailable = true;
    const current = await legacyRequest('workspace', 'get', 'current');
    const conversations = (current?.projects ?? []).filter(project => typeof project?.sceneId === 'string');
    const keys = new Set();
    for (const store of ['assets', 'history', 'scenes']) {
      for (const key of await legacyRequest(store, 'getAllKeys')) if (validId(key)) keys.add(key);
    }
    for (const project of conversations) if (validId(project.sceneId)) keys.add(project.sceneId);
    const groups = legacyGroups();
    const fileIndex = opened.index ? JSON.parse(opened.index) : null;
    const listed = new Set((fileIndex?.projects ?? []).map(project => project.sceneId));
    const existing = new Map((opened.scenes ?? []).map(scene => [scene.id, new Set(scene.kinds)]));
    const files = [];
    const failures = [];
    const found = new Map();
    let kept = 0, expected = 0;
    for (const id of keys) {
      const kinds = new Set();
      found.set(id, kinds);
      for (const [store, kind] of [['assets', 'asset'], ['history', 'history'], ['scenes', 'legacy']]) {
        try {
          const value = await legacyRequest(store, 'get', id);
          if (value === undefined) continue;
          if (listed.has(id) && existing.get(id)?.has(kind)) {
            // Newer work saved since: keep it, but only if it reads.
            await readFile(id, kind);
            kinds.add(kind);
            kept++;
            continue;
          }
          expected++;
          files.push({id, kind, sha256: await writeFile(id, kind, value)});
          kinds.add(kind);
        } catch (error) {
          failures.push({id, kind, error: String(error?.message ?? error)});
        }
      }
    }
    // Every conversation in the old list, even one whose scene data is gone
    // (the browser evicted it): it is kept and its scene flagged as missing.
    const missingScenes = [];
    const fresh = conversations.filter(project => !listed.has(project.sceneId)).map(project => {
      const kinds = found.get(project.sceneId) ?? new Set();
      const entry = {...project, sceneFiles: {asset: kinds.has('asset'), history: kinds.has('history'), legacy: kinds.has('legacy')}};
      if (!kinds.size && !failures.some(failure => failure.id === project.sceneId)) {
        entry.sceneMissing = true;
        missingScenes.push(project.sceneId);
      }
      return entry;
    });
    const report = {source: 'indexeddb', conversations: conversations.length, added: fresh.length,
      already_listed: conversations.length - fresh.length, scenes: keys.size, files_written: files.length,
      files_kept: kept, missing_scenes: missingScenes, failed: failures, groups: groups?.length ?? 0};
    if (fresh.length || (!fileIndex && (current || groups))) {
      const {tree, done} = toTree({projects: fresh, selected: current?.selected ?? 0, groups: groups ?? []});
      await done;
      const index = fileIndex
        ? {...fileIndex, projects: [...fileIndex.projects, ...tree.projects], groups: fileIndex.groups?.length ? fileIndex.groups : tree.groups}
        : tree;
      await invoke('workspace_save_index', bytesOf(JSON.stringify(index)), {headers: {'fabric-deleted': ''}});
    }
    // Every conversation must be in the saved list before the move counts.
    const check = await invoke('workspace_open');
    const saved = new Set((check.index ? JSON.parse(check.index).projects : []).map(project => project.sceneId));
    const lost = conversations.filter(project => !saved.has(project.sceneId));
    if (lost.length) {
      await log({event: 'incomplete', ...report, unlisted: lost.map(project => project.sceneId)});
      throw new Error(lost.length + ' conversation(s) are missing from the saved list');
    }
    if (failures.length) {
      await log({event: 'incomplete', ...report});
      throw new Error(failures.length + ' item(s) could not be copied: ' + failures[0].error);
    }
    await log({event: 'copied', ...report});
    await invoke('workspace_finish_migration', {files, report: {...report, projects: conversations.length, expected_files: expected}});
    return report;
  }

  // ---- Public API ------------------------------------------------------------

  // The saved workspace ({projects, selected, groups, notice}) or null, after
  // the one-time move out of IndexedDB.
  async function load() {
    const {invoke, storage} = environment();
    let opened = await invoke('workspace_open');
    const notices = [];
    if (!opened.migration) {
      // A stopgap while the browser copy still matters: ask the engine not to
      // evict it before it is moved.
      try { await storage?.persist?.(); } catch {}
      try {
        await migrate(opened);
      } catch (error) {
        console.error('Could not move the workspace out of browser storage', error);
        notices.push('Fabric could not move every saved conversation into its projects folder yet (' + String(error?.message ?? error)
          + '). Nothing was deleted; Fabric tries again at the next launch.');
      }
      opened = await invoke('workspace_open');
    } else {
      // The old copy is never deleted: it stays as a read-only fallback.
      legacyAvailable = !!environment().indexedDB;
    }
    if (opened.notice) notices.push(opened.notice);
    if (!opened.index) return notices.length ? {projects: [], selected: 0, notice: notices.join(' ')} : null;
    // Summaries stay as saved: their pictures are read after the list shows
    // (summaryPicture), and a conversation not read yet saves them unchanged.
    const tree = JSON.parse(opened.index);
    const summaries = (tree.projects ?? []).map(project => {
      const summary = project && typeof project === 'object' ? project.summary : undefined;
      if (summary !== undefined) delete project.summary;
      return summary;
    });
    const {value, missing} = await decode(tree);
    if (missing) notices.push(missing === 1 ? 'One saved image is missing from disk.' : missing + ' saved images are missing from disk.');
    for (const [index, project] of (value.projects ?? []).entries()) {
      if (project && typeof project === 'object') {
        delete project.exporting; // A save dialog cannot survive an app restart.
        if (!project.sceneFiles) project.sceneFiles = {};
        const summary = summaries[index];
        if (summary && typeof summary === 'object') {
          rawSummaries.add(summary);
          project.summary = summary;
        }
        // Detail still in the list (a conversation another Fabric held when
        // the list was split, or an ID that can't name a file) is loaded.
        project.detailLoaded = detailFields.some(field => project[field] !== undefined) || !validId(project.sceneId);
      }
    }
    return {...value, notice: notices.join(' ') || null};
  }

  // The last conversation file read or written, per conversation: a save
  // writes the file only when its text would change.
  const savedDetail = new WeakMap();
  // Summaries read from the list are kept in their saved (encoded) form.
  const rawSummaries = new WeakSet();

  // A conversation's detail ({messages, library, lastActivity, board}), read
  // from its file. A conversation that never had one has none: {}. A file
  // the list says exists but is missing (and not in a kept list either), or
  // can't be read, is an error: nothing is overwritten.
  async function loadDetail(chat, {onProgress} = {}) {
    const raw = {};
    let detail;
    try {
      detail = await readFile(chat.sceneId, 'conversation', tracker(onProgress), raw);
    } catch (error) {
      const failure = new Error('The messages of “' + sceneTitle(chat) + '” could not be read from disk (' + error.message + '). Select the conversation to retry.');
      failure.detailFile = 'unreadable';
      throw failure;
    }
    if (detail === undefined) {
      if (chat.sceneFiles?.conversation) {
        const failure = new Error('The messages of “' + sceneTitle(chat) + '” are missing from disk. Select the conversation to retry.');
        failure.detailFile = 'missing';
        throw failure;
      }
      return {};
    }
    if (!detail || typeof detail !== 'object') return {};
    savedDetail.set(chat, raw.text);
    const out = {};
    for (const field of detailFields) if (detail[field] !== undefined) out[field] = detail[field];
    return out;
  }

  // The picture a saved summary names: {base64, mime} as it is, or {file}
  // read from its stored image. Null when there is none or it can't be read.
  async function summaryPicture(summary) {
    const picture = summary?.picture;
    if (!picture || typeof picture !== 'object') return null;
    if (typeof picture.base64 === 'string') return picture;
    try {
      const {value, missing} = await decode(JSON.stringify(picture));
      return missing || !value?.file ? null : value;
    } catch {
      return null;
    }
  }

  // A stored picture read from disk again (the list's retry when its first
  // read failed and left an empty placeholder). Null when it can't be read.
  async function rereadPicture(file) {
    const hash = file && typeof file === 'object' ? await blobHashes.get(file)?.catch(() => null) : null;
    if (typeof hash !== 'string') return null;
    try {
      const bytes = bytesFrom(await environment().invoke('workspace_read_blob', {hash}));
      if (!bytes.byteLength) return null;
      return typeof File !== 'undefined' && typeof file.name === 'string'
        ? new File([bytes], file.name, {type: file.type, lastModified: file.lastModified})
        : new Blob([bytes], {type: file.type});
    } catch {
      return null;
    }
  }

  function titleFromPrompt(text) {
    const subject = text.trim()
      .replace(/^(?:(?:@[\w-]+[,:]?|please|can you|could you|would you|i want you to|i'd like you to)\s+)*/i, '')
      .replace(/^(?:make|create|generate|build|model|sculpt|render|design|draw)\s+(?:(?:me|please)\s+)*/i, '')
      .replace(/^(?:(?:a|an|the)\s+)?(?:(?:3d\s+)?model|scene|reference image|image|render)\s+of\s+/i, '')
      .replace(/^(?:a|an|the)\s+/i, '')
      .split(/[.!?](?:\s|$)|[\r\n]/, 1)[0]
      .replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(subject)) return '';
    const words = subject.split(' ');
    let title = words.slice(0, 10)
      .map(word => word.replace(/^\p{L}/u, initial => initial.toUpperCase()))
      .join(' ');
    if (title.length > 72) title = title.slice(0, 72).replace(/\s+\S*$/, '') || title.slice(0, 72);
    return title + (title.length < subject.length ? '…' : '');
  }

  // Words that point at a subject without naming it ("can you make her?",
  // "do this again").
  const VAGUE_WORDS = new Set(['her', 'him', 'it', 'this', 'that', 'them', 'these', 'those', 'one', 'ones', 'he', 'she', 'they',
    'his', 'hers', 'its', 'their', 'something', 'anything', 'thing', 'stuff', 'same', 'again', 'please', 'now', 'for', 'me', 'us',
    'you', 'do', 'can', 'could', 'would', 'to', 'like', 'want', 'a', 'an', 'the', 'of', 'like', 'here', 'there', 'pls', 'thanks']);

  // A message that names nothing by itself: after the lead-in ("can you
  // make"), only pronouns and filler are left.
  function vaguePrompt(text) {
    const words = String(text ?? '').toLowerCase()
      .replace(/^(?:(?:@[\w-]+[,:]?|please|can you|could you|would you|i want you to|i'd like you to)\s+)*/i, '')
      .replace(/^(?:make|create|generate|build|model|sculpt|render|design|draw|do)\s+/i, '')
      .split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean);
    return words.every(word => VAGUE_WORDS.has(word));
  }

  // Whether the title waits for @all's first reply: a vague message with no
  // image to show the subject. With an image, the title model sees it.
  function titleWaitsForReply(text, hasImage) {
    return !hasImage && vaguePrompt(text);
  }

  // Fabric's own line before a reference (scene.rs REFERENCE_INTRO) names
  // no subject, so it does not count as the reply a title waits for.
  function titleReply(sender, message) {
    const text = typeof message === 'string' ? message.trim() : '';
    if (!/^@[\w-]+$/.test(String(sender ?? '')) || !text) return null;
    if (/^First I'll make a reference image so/.test(text)) return null;
    return text.slice(0, 1200);
  }

  // Replaces the quick title from titleFromPrompt with one a small model
  // writes from the first message (conversation_title in Rust). `ask` sends
  // the request; it rejects when no title model is available or the call
  // fails, and the quick title stays (the reason is in Diagnostics). A title
  // the user typed, or one this already wrote, is never replaced, and the
  // agent's own result.title no longer applies once this one has (promptTitle).
  //
  // `image` is the first attached image ({data}, base64), sent as the user
  // attached it; `reply` is @all's first message when the prompt was vague.
  async function aiTitle(chat, chats, {prompt, attachments = [], backend, ask, image = null, reply = null}) {
    if (!chat || chat.customTitle || chat.aiTitle || !String(prompt ?? '').trim()) return false;
    const placeholder = chat.title;
    const taken = [...new Set(chats.filter(other => other !== chat).map(sceneTitle))]
      .filter(title => title !== 'Untitled scene').slice(-50);
    let title;
    try {
      title = await ask({prompt: String(prompt).slice(0, 2000), backend: backend ?? null, attachments: attachments.slice(0, 3), taken,
        reply: typeof reply === 'string' && reply.trim() ? reply.slice(0, 1200) : null,
        image: typeof image?.data === 'string' && image.data ? {data: image.data} : null});
    } catch (error) {
      return false;
    }
    // Renamed, or retitled some other way, while the model was writing.
    if (chat.customTitle || chat.aiTitle || chat.title !== placeholder) return false;
    // null: the message names nothing ("can you do it"), so the agent's own
    // scene title may replace the placeholder once the run ends.
    if (title === null) {
      chat.promptTitle = false;
      return false;
    }
    title = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    if (!title) return false;
    chat.title = title;
    chat.promptTitle = true;
    chat.aiTitle = true;
    return true;
  }

  function sceneState(scene) {
    return {asset: identity(scene.asset), history: [scene.undo, scene.redo, scene.renders, scene.offline].map(identity).join('/')};
  }

  function sceneTitle(chat) {
    return String(chat?.title || 'Untitled scene');
  }

  // Thrown when a conversation's scene can't be opened; `message` is what
  // the app shows.
  function sceneError(chat, unreadable, reason) {
    const error = new Error(unreadable
      ? 'The saved scene for “' + sceneTitle(chat) + '” could not be read from disk (' + reason + '). Select the conversation to retry.'
      : 'The saved scene for “' + sceneTitle(chat) + '” is missing from disk.');
    error.sceneFile = unreadable ? 'unreadable' : 'missing';
    return error;
  }

  // `onAsset(asset)` sees the model as soon as it is read and returns
  // whether the scene is still wanted; `onProgress({done, total})` counts
  // the reads (see tracker).
  async function loadScene(chat, onAsset, {onProgress} = {}) {
    const id = chat.sceneId;
    const expected = chat.sceneFiles ?? {};
    const track = tracker(onProgress);
    let current;
    try {
      current = await readFile(id, 'asset', track);
    } catch (error) {
      throw sceneError(chat, true, error.message);
    }
    if (current === undefined) {
      let legacy;
      try {
        legacy = await readFile(id, 'legacy', track);
      } catch (error) {
        throw sceneError(chat, true, error.message);
      }
      // Not moved to files yet (or lost there): the earlier browser copy.
      // The next save writes it to files; nothing is written back.
      if (legacy === undefined) legacy = await legacyScene(id);
      if (!onAsset(legacy?.asset)) return undefined;
      if (legacy === undefined && (expected.asset || expected.legacy || chat.sceneMissing)) throw sceneError(chat, false);
      return legacy ?? null;
    }
    if (!onAsset(current?.asset)) return undefined;
    let history;
    try {
      history = await readFile(id, 'history', track);
    } catch (error) {
      history = undefined;
      keepHistory.add(chat);
      console.warn('Could not read the scene history', error);
    }
    const scene = {...current, ...history};
    if (keepHistory.has(chat)) {
      scene.notice = 'The saved undo history and renders for “' + sceneTitle(chat) + '” could not be read; the scene itself opened, and Fabric leaves the saved history untouched.';
    } else if (history === undefined && expected.history) {
      scene.notice = 'The saved undo history and renders for “' + sceneTitle(chat) + '” are missing from disk; the scene itself opened.';
    }
    saved.set(chat, {...sceneState(scene), ...(history === undefined ? {history: null} : {})});
    return scene;
  }

  async function loadHistory(chat){
    keepHistory.add(chat);
    try{
      const history=await readFile(chat.sceneId,'history');
      if(history===undefined&&chat.sceneFiles?.history)throw new Error('Saved undo history is missing');
      keepHistory.delete(chat);
      return history??null;
    }catch(error){throw error}
  }

  async function loadRenders(id) {
    try {
      return ((await readFile(id, 'history')) ?? (await readFile(id, 'legacy')) ?? (await legacyScene(id)))?.renders;
    } catch (error) {
      console.warn('Could not read saved renders', error);
      return undefined;
    }
  }

  // The user deleted this conversation: the next save moves its scene to
  // Fabric's trash. Nothing else ever removes a saved conversation.
  // Native .blend files can still refer to a conversation the user trashed.
  // Recover their live contents under a new identity, keeping Trash untouched.
  async function isDeleted(sceneId) {
    if (forgotten.has(sceneId)) return true;
    return (await environment().invoke('workspace_open')).deleted?.includes(sceneId) ?? false;
  }

  function mergeNativeMessages(chat, incoming, count = 0) {
    const key = (role, text) => JSON.stringify([String(role).startsWith('You') ? 'You' : 'Fabric', text]);
    const known = new Map();
    for (const [role, text] of chat.messages) {
      const identity = key(role, text);
      known.set(identity, (known.get(identity) ?? 0) + 1);
    }
    // Match occurrences, so repeated user messages remain separate turns.
    // The handoff's old prefix has already been excluded from incoming edits.
    for (const item of incoming.slice(0, count)) {
      const identity = key(item.role, item.text);
      known.set(identity, Math.max(0, (known.get(identity) ?? 0) - 1));
    }
    for (const item of incoming.slice(count)) {
      const identity = key(item.role, item.text);
      const remaining = known.get(identity) ?? 0;
      if (remaining) { known.set(identity, remaining - 1); continue; }
      chat.messages.push([item.role, item.text, (item.time ?? Date.now() / 1000) * 1000]);
    }
  }

  function reidentify(chat, sceneId) {
    if (!validId(sceneId) || sceneId === chat.sceneId) throw new Error('A new conversation identity is required.');
    saved.delete(chat);
    chat.sceneId = sceneId;
    chat.sceneFiles = {};
  }

  function forget(sceneId) {
    if (validId(sceneId)) forgotten.add(sceneId);
  }

  // Writes changed scenes, then the conversation list. A failed write (disk
  // full or any error) leaves the previous files as they were; the error is
  // thrown after the rest is saved, and the next save tries again.
  async function save(chats, selected, options = {}) {
    const {clearModels = false, groups, summarize, nativeOnly = false} = typeof options === 'boolean' ? {clearModels: options} : options;
    const {invoke} = environment();
    if (clearModels) {
      await invoke('workspace_clear_scenes');
      for (const chat of chats) {
        saved.delete(chat);
        chat.sceneFiles = {};
      }
    }
    // Snapshot everything first: the conversations keep changing while files are written.
    const list = [...chats];
    const writes = [];
    const details = [];
    const summaries = [];
    const projects = list.map(chat => {
      // Live state of this session only: a run, Blender's window (window.rs, bridge.rs), history loading.
      let {job, busy, status, exporting, sceneLoaded, unsaved, inBlender, opening, bridgeQueue, bridgeTimer, bridgeWork,
        blenderWindow, windowQueue, windowTimer, windowReceived, windowFresh, windowShownAt, restoringObject, loadingHistory, detailLoaded, detailFailure, summary, summaryPicture, listThumb, listThumbFailed, ...project} = chat;
      if (job?.checkpoint) {
        const checkpoint = job.checkpoint;
        const title = project.customTitle || project.promptTitle || checkpoint.keep_title ? project.title : checkpoint.title;
        project = {...project, asset: checkpoint, title, tools: checkpoint.tools ?? project.tools, pose: {}};
      }
      if (job?.note) project.draft = [project.draft, job.note].filter(Boolean).join('\n\n');
      const {metadata, scene} = split(project, sceneLoaded);
      if (clearModels) delete metadata.selectedRegions;
      if (sceneLoaded && !clearModels && validId(metadata.sceneId)) {
        const {asset, ...extras} = scene;
        const state = sceneState(scene);
        const previous = saved.get(chat);
        // Opening native chat metadata must not replace an older Simple-only
        // scene with null before it has been imported into Blender.
        if (state.asset !== previous?.asset && (!nativeOnly || asset?.native)) writes.push({chat, kind: 'asset', state: state.asset, ...toTree({asset}, {external: true})});
        if (state.history !== previous?.history && !keepHistory.has(chat)) writes.push({chat, kind: 'history', state: state.history, ...toTree(extras, {external: true})});
      }
      // The conversation's detail goes to its own file; the list keeps a
      // summary. Detail not read yet is never written, and its saved
      // summary goes back unchanged.
      const detail = {};
      for (const field of detailFields) {
        if (metadata[field] !== undefined) detail[field] = metadata[field];
        delete metadata[field];
      }
      const loaded = detailLoaded !== false;
      if (loaded && !validId(metadata.sceneId)) {
        Object.assign(metadata, detail);
      } else if (loaded) {
        const empty = detailFields.every(field => detail[field] === undefined || (Array.isArray(detail[field]) && !detail[field].length));
        if (!empty || chat.sceneFiles?.conversation || savedDetail.has(chat)) details.push({chat, ...toTree(detail, {external: true})});
      }
      summaries.push(loaded && summarize ? summarize(chat) : summary);
      return metadata;
    });
    const deleted = [...forgotten];
    let failure = null;
    // Each conversation file before the list that says it exists.
    for (const write of details) {
      try {
        await write.done;
        const text = JSON.stringify(write.tree);
        if (savedDetail.get(write.chat) === text) continue;
        await invoke('workspace_write_scene', bytesOf(text), {headers: {'fabric-scene': write.chat.sceneId, 'fabric-kind': 'conversation'}});
        savedDetail.set(write.chat, text);
        write.chat.sceneFiles = {...write.chat.sceneFiles, conversation: true};
      } catch (error) {
        failure ??= error;
      }
    }
    for (const write of writes) {
      const id = write.chat.sceneId;
      try {
        // Its stored pieces first: the scene file never names a missing one.
        await write.done;
        await invoke('workspace_write_scene', bytesOf(JSON.stringify(write.tree)), {headers: {'fabric-scene': id, 'fabric-kind': write.kind}});
        saved.set(write.chat, {...saved.get(write.chat), [write.kind]: write.state});
        write.chat.sceneFiles = {...write.chat.sceneFiles, [write.kind]: true};
      } catch (error) {
        failure ??= error;
      }
    }
    for (const [index, chat] of list.entries()) projects[index].sceneFiles = {...chat.sceneFiles};
    const {tree, done} = toTree({projects, selected, groups: groups ?? []});
    // A summary the app made is encoded (its picture stored as an image); a
    // saved one goes back as it was read.
    const made = summaries.map(entry => entry && typeof entry === 'object' && !rawSummaries.has(entry) ? toTree(entry) : null);
    try {
      await Promise.all(made.map(entry => entry?.done));
      for (const [index, entry] of summaries.entries()) {
        if (entry && typeof entry === 'object') tree.projects[index].summary = made[index] ? made[index].tree : entry;
      }
      await done;
      await invoke('workspace_save_index', bytesOf(JSON.stringify(tree)), {headers: {'fabric-deleted': deleted.join(',')}});
      for (const id of deleted) forgotten.delete(id);
    } catch (error) {
      failure ??= error;
    }
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  }

  return {
    titleFromPrompt,
    aiTitle,
    vaguePrompt,
    titleWaitsForReply,
    titleReply,
    load,
    loadDetail,
    summaryPicture,
    rereadPicture,
    detailFields,
    loadScene,
    loadHistory,
    deferHistory:chat=>keepHistory.add(chat),
    loadRenders,
    save,
    forget,
    isDeleted,
    reidentify,
    mergeNativeMessages,
    // Tests: the Tauri invoke, IndexedDB and localStorage to use.
    configure(options) {
      env = {...environment(), ...options};
      legacyConnection = null;
    },
    encode,
    decode,
    slimParse,
  };
})();

if (typeof module === 'object' && module.exports) module.exports = FabricWorkspace;
