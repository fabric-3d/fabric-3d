// What each top-level object of a GLB is made of, as one signature per object (its "unit", keyed as
// rig-editor.js `tagNodes` keys them): its nodes (names, transforms, extras), their meshes'
// accessor bytes, materials and the images those use. Two versions of a scene whose object has the
// same signature draw that object the same way, so the viewer keeps it when it moves between them
// (undo, redo, a step of the History panel) and swaps only the objects that changed.
(function (root) {
  // Two independent 32-bit hashes over the bytes (as words, then the tail): 64 bits per buffer.
  function hashBytes(bytes) {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    const words = Math.floor(bytes.byteLength / 4);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < words; i++) {
      const word = view.getUint32(i * 4, true);
      a = Math.imul(a ^ word, 0x01000193) >>> 0;
      b = Math.imul((b + word) >>> 0 ^ (b >>> 15), 0x85ebca6b) >>> 0;
    }
    for (let i = words * 4; i < bytes.byteLength; i++) {
      a = Math.imul(a ^ bytes[i], 0x01000193) >>> 0;
      b = Math.imul((b + bytes[i]) >>> 0 ^ (b >>> 13), 0xc2b2ae35) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') + ':' + bytes.byteLength;
  }

  // The GLB's binary chunk (null for a .gltf without one).
  function binChunk(buffer) {
    const view = new DataView(buffer);
    if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return null;
    let offset = 12;
    while (offset + 8 <= buffer.byteLength) {
      const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
      if (type === 0x004e4942) return new Uint8Array(buffer, offset + 8, length);
      offset += 8 + length;
    }
    return null;
  }

  // Map unit key -> signature, for the scene's top-level nodes.
  function unitSignatures(json, buffer) {
    const bin = buffer ? binChunk(buffer) : null;
    const views = new Map();
    const viewHash = index => {
      if (index == null) return null;
      if (!views.has(index)) {
        const view = json.bufferViews?.[index];
        views.set(index, view && bin ? hashBytes(bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)) : 'view' + index);
      }
      return views.get(index);
    };
    const accessor = index => {
      const item = json.accessors?.[index];
      if (!item) return null;
      return [item.type, item.componentType, item.count, item.byteOffset ?? 0, item.normalized ?? false, viewHash(item.bufferView),
        item.sparse ? JSON.stringify(item.sparse.indices) + viewHash(item.sparse.indices?.bufferView) + viewHash(item.sparse.values?.bufferView) : null];
    };
    const image = index => {
      const item = json.images?.[index];
      return item ? [item.mimeType ?? null, item.uri ?? null, viewHash(item.bufferView)] : null;
    };
    const texture = info => {
      if (!info || typeof info !== 'object') return info;
      const item = json.textures?.[info.index];
      const source = item?.source ?? item?.extensions?.EXT_texture_webp?.source;
      return {...info, index:undefined, image:image(source), sampler:json.samplers?.[item?.sampler] ?? null};
    };
    const material = index => {
      const item = json.materials?.[index];
      if (!item) return null;
      // Every texture reference becomes the image it shows.
      return JSON.stringify(item, (key, value) => value && typeof value === 'object' && 'index' in value && /Texture$/.test(key) ? texture(value) : value);
    };
    const mesh = index => {
      const item = json.meshes?.[index];
      if (!item) return null;
      return [item.name ?? null, item.weights ?? null, (item.primitives ?? []).map(primitive => [primitive.mode ?? 4,
        Object.keys(primitive.attributes ?? {}).sort().map(name => [name, accessor(primitive.attributes[name])]),
        accessor(primitive.indices), material(primitive.material),
        (primitive.targets ?? []).map(target => Object.keys(target).sort().map(name => [name, accessor(target[name])]))])];
    };
    // A camera or light is signed by its settings (lens, clipping, colour, power), not its index:
    // a lens change keeps the index, and the object drawn with the old lens must not be kept.
    const camera = index => index == null ? null : json.cameras?.[index] ?? 'camera' + index;
    const lights = json.extensions?.KHR_lights_punctual?.lights;
    const extensions = item => {
      const light = item.extensions?.KHR_lights_punctual?.light;
      return light == null ? item.extensions ?? null : {...item.extensions, KHR_lights_punctual:{...item.extensions.KHR_lights_punctual, settings:lights?.[light] ?? null}};
    };
    const node = (index, seen) => {
      const item = json.nodes?.[index];
      if (!item || seen.has(index)) return null;
      seen.add(index);
      return [item.name ?? null, item.matrix ?? null, item.translation ?? null, item.rotation ?? null, item.scale ?? null,
        item.extras ?? null, camera(item.camera), item.skin ?? null, extensions(item),
        item.mesh == null ? null : mesh(item.mesh), (item.children ?? []).map(child => node(child, seen))];
    };
    const scene = json.scenes?.[json.scene ?? 0];
    const counts = new Map(), out = new Map();
    for (const index of scene?.nodes ?? []) {
      const base = json.nodes?.[index]?.name || 'node ' + index;
      const seen = (counts.get(base) ?? 0) + 1;
      counts.set(base, seen);
      const key = seen === 1 ? base : base + '#' + seen;
      const text = JSON.stringify(node(index, new Set()));
      out.set(key, hashBytes(new TextEncoder().encode(text)));
    }
    return out;
  }

  const api = {unitSignatures, hashBytes, binChunk};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricGlbUnits = api;
})(globalThis);
