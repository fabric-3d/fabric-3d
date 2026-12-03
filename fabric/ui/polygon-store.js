// Blender's polygons for the Mesh display and Edit Mode, fetched when a view needs them instead of
// arriving with every scene result. A scene preview names each mesh's version (`topology.key`,
// scene_worker.py `topology_key`); the viewer asks for the keys it has not got, and one Blender run
// (scene.rs `mesh_polygons`) answers every mesh asked in the same tick, as typed arrays. Kept by key,
// so an edit (a new key) fetches again and an undo (an old key) finds its polygons still here.
// Plain functions, so Node tests can load them.
(root => {
  const MAGIC = 'FABPOLY1';

  function bytesOf(response) {
    if (response instanceof ArrayBuffer) return new Uint8Array(response);
    if (ArrayBuffer.isView(response)) return new Uint8Array(response.buffer, response.byteOffset, response.byteLength);
    return Uint8Array.from(response ?? []);
  }

  // The worker's file (scene_worker.py `polygon_topology_file`): MAGIC, a little-endian u32 header
  // length, the JSON header, then per described mesh its positions (float32), triangles (uint32)
  // and masks (uint8), and with `local` its own-space positions (float32), each block padded to 4 bytes. [{name, key, positions, triangles, masks,
  // counts, polygon_arities, bytes} or {name, key, skipped}].
  function parsePolygons(response) {
    let bytes = bytesOf(response);
    if (bytes.byteOffset % 4) bytes = bytes.slice();
    if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) throw new Error('Not a polygon description.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(8, true);
    if (12 + length > bytes.length) throw new Error('The polygon description is cut short.');
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
    if (!Array.isArray(header)) throw new Error('The polygon description has no meshes.');
    let at = 12 + length + (-length & 3);
    const take = (Type, count) => {
      const size = count * Type.BYTES_PER_ELEMENT;
      if (!Number.isInteger(count) || count < 0 || at + size > bytes.length) throw new Error('The polygon description is cut short.');
      const array = new Type(bytes.buffer, bytes.byteOffset + at, count);
      at += size + (-size & 3);
      return array;
    };
    return header.map(entry => {
      if (entry.skipped) return {name:entry.name, key:entry.key, skipped:entry.skipped};
      const start = at;
      const positions = take(Float32Array, entry.vertices * 3), triangles = take(Uint32Array, entry.triangles * 3);
      const masks = take(Uint8Array, entry.triangles);
      // An object whose world matrix the GLB cannot hold exactly (shear): its own-space positions too.
      const local = entry.local ? take(Float32Array, entry.vertices * 3) : null;
      return {name:entry.name, key:entry.key, positions, triangles, masks, local, counts:entry.counts,
        polygon_arities:entry.polygon_arities, bytes:at - start};
    });
  }

  // `fetch(names)` resolves to the worker's file for those meshes. `limit`: bytes kept (oldest use
  // first out). A failed fetch is not retried for `retry` ms, so a view does not ask in a loop.
  function createPolygonStore({fetch, limit = 384e6, retry = 30000, batch = 512, now = () => Date.now()} = {}) {
    const ready = new Map(), waiting = new Map(), failed = new Map();
    let queue = [], scheduled = null, bytes = 0;
    const listeners = new Set();

    function put(key, source) {
      if (ready.has(key)) bytes -= ready.get(key).bytes ?? 0;
      ready.delete(key);
      ready.set(key, source);
      bytes += source.bytes ?? 0;
      for (const [old, kept] of ready) {
        if (bytes <= limit || old === key) break;
        ready.delete(old);
        bytes -= kept.bytes ?? 0;
      }
    }

    // The polygons for `key`: a source (positions, triangles, masks, counts), {skipped} (too large
    // to send: views draw triangles), or null (not here: `request` it).
    function get(key) {
      const found = ready.get(key);
      if (!found) return null;
      ready.delete(key);
      ready.set(key, found);
      return found;
    }

    async function flush() {
      scheduled = null;
      const asked = queue;
      queue = [];
      for (let i = 0; i < asked.length; i += batch) {
        const part = asked.slice(i, i + batch);
        try {
          const answered = parsePolygons(await fetch(part.map(item => item.name)));
          for (const source of answered) if (source.key) put(source.key, source);
          for (const item of part) if (!ready.has(item.key)) failed.set(item.key, now());
        } catch (error) {
          for (const item of part) failed.set(item.key, now());
          console.warn?.('Could not load polygons', error);
        }
        for (const item of part) {
          const settle = waiting.get(item.key);
          waiting.delete(item.key);
          settle?.(ready.get(item.key) ?? null);
        }
        for (const listener of listeners) listener(part.map(item => item.key));
      }
    }

    // Asks for the polygons of mesh `name` at version `key`; requests made in the same tick go to
    // Blender together. Resolves to what `get` then returns.
    function request(name, key) {
      if (!key || typeof name !== 'string') return Promise.resolve(null);
      if (ready.has(key)) return Promise.resolve(get(key));
      if (waiting.has(key)) return waiting.get(key).promise;
      const when = failed.get(key);
      if (when !== undefined && now() - when < retry) return Promise.resolve(null);
      failed.delete(key);
      let settle;
      const promise = new Promise(resolve => { settle = resolve; });
      settle.promise = promise;
      waiting.set(key, settle);
      queue.push({name, key});
      scheduled ??= Promise.resolve().then(flush);
      return promise;
    }

    return {
      get, request,
      pending: key => waiting.has(key),
      // Called with the keys of every answered batch.
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      stats: () => ({meshes:ready.size, bytes, waiting:waiting.size}),
    };
  }

  const api = {parsePolygons, createPolygonStore};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricPolygonStore = api;
})(typeof window === 'undefined' ? globalThis : window);
