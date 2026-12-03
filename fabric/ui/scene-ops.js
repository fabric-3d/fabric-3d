// Versioned scene operations (scene_ops.rs, scene_feed.py): what Blender changes while an edit runs
// reaches the viewer as small operations instead of a new scene GLB.
//
// An asset the app holds can carry `ops`: the batches streamed since its scene (newest last, each
// with its project version) and `opBase`, the newest version its scene already includes. The
// viewer shows the scene, then applies the batches in place (an overlay). A commit that includes
// version V replaces the scene and keeps only the batches above V, so a slower result never puts
// back an older state; a call whose edit was not kept drops its batches.
//
// Plain functions, so Node tests can load them; `Overlay` applies batches to a Three.js viewer
// (rig-editor.js) and keeps what it needs to take each batch back.
(root => {
  const SKIP_TRANSFORM = new Set(['CAMERA', 'LIGHT', 'LIGHT_PROBE', 'SPEAKER']);

  function base64Bytes(text) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(text, 'base64'));
    const binary = atob(text), bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function inflate(text) {
    const stream = new Blob([base64Bytes(text)]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // `z:` zlib data or `r:` raw bytes, base64 either way (scene_feed.py `pack`).
  async function typed(text, Type) {
    if (typeof text !== 'string') return null;
    const raw = text.startsWith('r:'), body = text.startsWith('z:') || raw ? text.slice(2) : text;
    const bytes = raw ? base64Bytes(body) : await inflate(body);
    return new Type(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / Type.BYTES_PER_ELEMENT));
  }

  // Inflates a mesh payload into typed arrays; one that cannot be read becomes stale.
  async function decodeMesh(mesh) {
    if (!mesh || mesh.stale || !mesh.triangles) return mesh ?? null;
    try {
      const [positions, normals, uvs, colors, indices] = await Promise.all([
        typed(mesh.positions, Float32Array), typed(mesh.normals, Float32Array), typed(mesh.uvs, Float32Array),
        typed(mesh.colors, Float32Array), typed(mesh.indices, Uint32Array),
      ]);
      if (!positions || !indices || positions.length !== mesh.vertices * 3) return {hash:mesh.hash, stale:'unreadable'};
      return {hash:mesh.hash, vertices:mesh.vertices, triangles:mesh.triangles, groups:mesh.groups ?? [],
        positions, normals, uvs, colors, indices, decoded:true};
    } catch (error) {
      return {hash:mesh.hash, stale:'unreadable'};
    }
  }

  // The event as the app keeps it: mesh data decoded once, off the viewer's path.
  async function decode(event) {
    const ops = Array.isArray(event?.ops) ? event.ops : [];
    const decoded = await Promise.all(ops.map(async op => {
      if (!op || typeof op !== 'object') return null;
      if ((op.op === 'add' || op.op === 'mesh') && op.mesh) return {...op, mesh:await decodeMesh(op.mesh)};
      return op;
    }));
    return {version:event.version, call:event.call, agent:event.agent, at:event.at, sentAt:event.sentAt,
      receivedAt:Date.now(), ops:decoded.filter(Boolean)};
  }

  // `asset` with one more batch, or as it was when the batch is old (its scene has it) or was taken back.
  function withOps(asset, batch, {reverted} = {}) {
    if (!batch || !Number.isFinite(batch.version)) return asset;
    if (reverted?.has?.(batch.call)) return asset;
    const base = asset ?? {live:true, root:null, rootRevision:null, rootImages:null, updates:[], revision:null,
      meshes:[], bones:[]};
    if (batch.version <= (base.opBase ?? 0)) return asset;
    // The same batch again (a duplicate delivery) replaces itself; another call's batch that shares
    // the version (a version reused after a crash) is kept beside it (SA-J5).
    const ops = (base.ops ?? []).filter(kept => !(kept.version === batch.version && kept.call === batch.call));
    ops.push(batch);
    ops.sort((a, b) => a.version - b.version);
    return {...base, ops};
  }

  // The batches still above a scene that includes `version`.
  function opsAbove(ops, version) {
    const above = (ops ?? []).filter(batch => batch.version > (version ?? 0));
    return above.length ? above : undefined;
  }

  // A scene that includes `version` takes over the batches of `previous` that are newer.
  function carry(next, previous, version) {
    if (!next || typeof next !== 'object') return next;
    const opBase = Math.max(version ?? 0, next.opBase ?? 0);
    const ops = opsAbove(previous?.ops, opBase);
    const result = {...next, opBase};
    if (ops) result.ops = ops; else delete result.ops;
    return result;
  }

  // `asset` without one call's batches (its edit was not kept).
  function withoutCall(asset, call) {
    if (!asset?.ops?.some(batch => batch.call === call)) return asset;
    const ops = asset.ops.filter(batch => batch.call !== call);
    const result = {...asset};
    if (ops.length) result.ops = ops; else delete result.ops;
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // The viewer overlay

  class Overlay {
    // `view`: THREE, model, prepareMeshes(root), meshes (the viewer's prepared-mesh registry).
    constructor(view) {
      this.view = view;
      this.applied = [];
      this.materials = new Map();
    }

    // The model was replaced: nothing applied is left to take back.
    forget() {
      this.applied = [];
      this.materials.clear();
    }

    // Takes back every applied batch, newest first (before a commit changes the scene under them).
    revertAll() {
      while (this.applied.length) this.revert(this.applied.pop());
    }

    // Brings the applied batches to `wanted` (sorted by version): takes back what differs, applies the rest.
    // Returns the objects that changed.
    reconcile(wanted) {
      wanted = Array.isArray(wanted) ? wanted : [];
      let same = 0;
      while (same < this.applied.length && same < wanted.length && this.applied[same].batch === wanted[same]) same++;
      while (this.applied.length > same) this.revert(this.applied.pop());
      const changed = [];
      for (const batch of wanted.slice(same)) changed.push(...this.apply(batch));
      return changed;
    }

    version() {
      return this.applied.at(-1)?.batch.version ?? null;
    }

    revert(entry) {
      for (const undo of entry.undo.reverse()) {
        try { undo(); } catch (error) { console.warn('Could not take back a scene operation', error); }
      }
    }

    index() {
      const nodes = new Map();
      this.view.model?.traverse(object => {
        const name = object.userData.fabricNode;
        if (name && !nodes.has(name)) nodes.set(name, object);
      });
      return nodes;
    }

    apply(batch) {
      const started = performance.now();
      const undo = [], changed = [];
      if (!this.view.model) {
        this.applied.push({batch, undo});
        return changed;
      }
      const nodes = this.index();
      for (const op of batch.ops ?? []) {
        try {
          const object = this.applyOne(op, nodes, undo);
          if (object) changed.push(object);
        } catch (error) {
          console.warn('Scene operation skipped', op?.op, op?.name, error);
        }
      }
      this.applied.push({batch, undo});
      const appliedAt = Date.now();
      const log = root.__fabricOpTimes ??= [];
      log.push({version:batch.version, ops:batch.ops?.length ?? 0, at:batch.at, sentAt:batch.sentAt,
        receivedAt:batch.receivedAt, appliedAt, applyMs:performance.now() - started,
        latencyMs:Number.isFinite(batch.at) ? appliedAt - batch.at : null});
      if (log.length > 400) log.shift();
      return changed;
    }

    applyOne(op, nodes, undo) {
      const {THREE} = this.view;
      const node = op.name ? nodes.get(op.name) : null;
      // The mesh being edited vertex by vertex is replaced or removed: the change waits until Edit
      // Mode ends (rig-editor.js `holdOp`), and Edit Mode stays. Without a viewer that holds, it ends.
      if (node && (op.op === 'mesh' || op.op === 'remove') && this.view.editMode?.active) {
        let inside = false;
        node.traverse?.(object => { if (object === this.view.editMode.active.node) inside = true; });
        if (inside) {
          if (this.view.holdOp?.(node, op)) return null;
          if (!this.view.holdOp) this.view.editMode.leave();
        }
      }
      switch (op.op) {
        case 'transform': {
          if (!node || SKIP_TRANSFORM.has(op.type) || !Array.isArray(op.matrix)) return null;
          const before = [node.position.clone(), node.quaternion.clone(), node.scale.clone()];
          new THREE.Matrix4().fromArray(op.matrix).decompose(node.position, node.quaternion, node.scale);
          node.updateMatrixWorld(true);
          undo.push(() => {
            node.position.copy(before[0]); node.quaternion.copy(before[1]); node.scale.copy(before[2]);
            node.updateMatrixWorld(true);
          });
          return node;
        }
        case 'visible': {
          if (!node) return null;
          const before = [node.visible, node.userData.fabricOpHidden];
          node.visible = !!op.visible;
          node.userData.fabricOpHidden = !op.visible;
          undo.push(() => { node.visible = before[0]; node.userData.fabricOpHidden = before[1]; });
          return node;
        }
        case 'rename': {
          const target = nodes.get(op.from);
          if (!target || typeof op.to !== 'string') return null;
          this.rename(target, op.from, op.to, nodes);
          this.view.renamed?.(op.from, op.to);
          undo.push(() => { this.rename(target, op.to, op.from, new Map()); this.view.renamed?.(op.to, op.from); });
          return target;
        }
        case 'remove': {
          if (!node?.parent) return null;
          const parent = node.parent, entries = this.unregister(node);
          parent.remove(node);
          nodes.delete(op.name);
          undo.push(() => { parent.add(node); this.view.meshes?.push(...entries); });
          return null;
        }
        case 'parent': {
          if (!node) return null;
          const parent = (op.parent && nodes.get(op.parent)) || this.view.model;
          const before = {parent:node.parent, unit:node.userData.fabricUnit, position:node.position.clone(),
            quaternion:node.quaternion.clone(), scale:node.scale.clone()};
          parent.add(node);
          if (Array.isArray(op.matrix)) new THREE.Matrix4().fromArray(op.matrix).decompose(node.position, node.quaternion, node.scale);
          if (parent === this.view.model) node.userData.fabricUnit = op.name; else delete node.userData.fabricUnit;
          node.updateMatrixWorld(true);
          undo.push(() => {
            before.parent?.add(node);
            node.position.copy(before.position); node.quaternion.copy(before.quaternion); node.scale.copy(before.scale);
            if (before.unit === undefined) delete node.userData.fabricUnit; else node.userData.fabricUnit = before.unit;
            node.updateMatrixWorld(true);
          });
          return node;
        }
        case 'add': return this.add(op, nodes, undo);
        case 'mesh': return this.replaceMesh(node, op, undo);
        case 'material': this.setMaterial(op, undo); return null;
        case 'materials':
        case 'modifiers':
        case 'stale': {
          if (!node) return null;
          const key = {materials:'fabricSlots', modifiers:'fabricModifiers', stale:'fabricStale'}[op.op];
          const before = node.userData[key];
          node.userData[key] = op[op.op] ?? op.reason ?? true;
          undo.push(() => { if (before === undefined) delete node.userData[key]; else node.userData[key] = before; });
          return null;
        }
        default: return null;
      }
    }

    rename(node, from, to, nodes) {
      node.userData.fabricNode = to;
      node.name = to;
      if (node.userData.fabricUnit === from) node.userData.fabricUnit = to;
      node.traverse(object => { if (object.userData.fabricName === from) object.userData.fabricName = to; });
      nodes.delete(from);
      nodes.set(to, node);
    }

    // The viewer's prepared entries for meshes under `node`, taken out of its registry.
    unregister(node) {
      const registry = this.view.meshes;
      if (!Array.isArray(registry)) return [];
      const inside = new Set();
      node.traverse(object => inside.add(object));
      const taken = registry.filter(entry => inside.has(entry.mesh));
      if (taken.length) this.view.meshes = registry.filter(entry => !inside.has(entry.mesh));
      return taken;
    }

    // The material for one slot: a material the scene shows by that name, one an operation made, or new.
    material(name, params) {
      if (name) {
        let found = null;
        for (const entry of this.view.meshes ?? []) {
          found = entry.source?.find(material => material?.name === name);
          if (found) break;
        }
        if (found) return found;
        if (this.materials.has(name)) return this.materials.get(name);
      }
      const made = new this.view.THREE.MeshStandardMaterial({color:0xb8b8b8, roughness:.6});
      made.name = name ?? '';
      if (params) this.paint(made, params);
      if (name) this.materials.set(name, made);
      return made;
    }

    paint(material, params) {
      if (Array.isArray(params.color) && !params.textured && material.color) {
        material.color.setRGB(params.color[0] ?? 1, params.color[1] ?? 1, params.color[2] ?? 1);
      }
      if (Number.isFinite(params.metallic) && 'metalness' in material) material.metalness = params.metallic;
      if (Number.isFinite(params.roughness) && 'roughness' in material) material.roughness = params.roughness;
      if (Number.isFinite(params.alpha)) {
        material.opacity = params.alpha;
        material.transparent = params.alpha < 1;
      }
      material.needsUpdate = true;
    }

    geometry(mesh) {
      const {THREE} = this.view;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      if (mesh.normals?.length === mesh.positions.length) geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
      else geometry.computeVertexNormals();
      if (mesh.uvs?.length === mesh.vertices * 2) geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
      if (mesh.colors?.length === mesh.vertices * 4) geometry.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 4));
      geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      for (const group of mesh.groups ?? []) geometry.addGroup(group.start, group.count, group.slot ?? 0);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      return geometry;
    }

    // One material per slot the groups use, indexed by slot.
    slotMaterials(mesh, slots, previous) {
      const used = new Set((mesh.groups ?? []).map(group => group.slot ?? 0));
      const byName = new Map();
      for (const material of previous) if (material?.name) byName.set(material.name, material);
      const count = Math.max(1, ...[...used].map(slot => slot + 1));
      return Array.from({length:count}, (_, slot) => {
        const name = slots?.[slot] ?? null;
        return (name && byName.get(name)) || this.material(name);
      });
    }

    add(op, nodes, undo) {
      const {THREE} = this.view;
      if (nodes.has(op.name)) return null;
      let node;
      if (op.mesh?.decoded) {
        const materials = this.slotMaterials(op.mesh, op.materials, []);
        node = new THREE.Mesh(this.geometry(op.mesh), materials.length === 1 ? materials[0] : materials);
        node.userData.fabricMeshNode = true;
      } else {
        node = new THREE.Group();
        if (op.mesh) node.userData.fabricStale = op.mesh.stale ?? 'pending';
      }
      node.name = op.name;
      node.userData.fabricNode = op.name;
      node.userData.fabricAdded = true;
      if (Array.isArray(op.matrix)) new THREE.Matrix4().fromArray(op.matrix).decompose(node.position, node.quaternion, node.scale);
      node.visible = op.visible !== false;
      node.userData.fabricOpHidden = op.visible === false;
      const parent = (op.parent && nodes.get(op.parent)) || this.view.model;
      if (parent === this.view.model) node.userData.fabricUnit = op.name;
      parent.add(node);
      node.updateMatrixWorld(true);
      this.view.prepareMeshes?.(node);
      nodes.set(op.name, node);
      undo.push(() => {
        this.unregister(node);
        node.parent?.remove(node);
        node.traverse(object => object.geometry?.dispose?.());
      });
      return node;
    }

    replaceMesh(node, op, undo) {
      const {THREE} = this.view;
      const mesh = op.mesh;
      if (!node || !mesh?.decoded) {
        if (node) {
          const before = node.userData.fabricStale;
          node.userData.fabricStale = mesh?.stale ?? 'pending';
          undo.push(() => { node.userData.fabricStale = before; });
        }
        return null;
      }
      if (node.isSkinnedMesh) return null;
      const primitives = node.isMesh ? [node] : node.children.filter(child => child.isMesh && !child.userData.fabricNode);
      const previous = [];
      for (const entry of this.view.meshes ?? []) if (primitives.includes(entry.mesh)) previous.push(...(entry.source ?? []));
      for (const primitive of primitives) {
        for (const material of [primitive.material].flat()) if (material && !previous.includes(material)) previous.push(material);
      }
      const slots = node.userData.fabricSlots ?? [...new Set(previous.map(material => material?.name))];
      const geometry = this.geometry(mesh);
      const materials = this.slotMaterials(mesh, slots, previous);
      if (node.isMesh) {
        const taken = this.unregister(node);
        const before = {geometry:node.geometry, material:node.material, prepared:node.userData.fabricPrepared};
        node.geometry = geometry;
        node.material = materials.length === 1 ? materials[0] : materials;
        delete node.userData.fabricPrepared;
        this.view.prepareMeshes?.(node);
        undo.push(() => {
          this.unregister(node);
          node.geometry = before.geometry;
          node.material = before.material;
          node.userData.fabricPrepared = before.prepared;
          this.view.meshes?.push(...taken);
          geometry.dispose();
        });
      } else {
        const taken = primitives.flatMap(primitive => this.unregister(primitive));
        for (const primitive of primitives) node.remove(primitive);
        const replacement = new THREE.Mesh(geometry, materials.length === 1 ? materials[0] : materials);
        node.add(replacement);
        this.view.prepareMeshes?.(replacement);
        undo.push(() => {
          this.unregister(replacement);
          node.remove(replacement);
          for (const primitive of primitives) node.add(primitive);
          this.view.meshes?.push(...taken);
          geometry.dispose();
        });
      }
      return node;
    }

    setMaterial(op, undo) {
      if (!op.material || !op.params) return;
      const touched = new Set();
      const keep = material => {
        if (!material || touched.has(material)) return;
        touched.add(material);
      };
      for (const entry of this.view.meshes ?? []) {
        (entry.source ?? []).forEach((source, index) => {
          if (source?.name !== op.material) return;
          keep(source);
          for (const variant of ['materials', 'unlit', 'toon']) keep(entry[variant]?.[index]);
        });
      }
      if (this.materials.has(op.material)) keep(this.materials.get(op.material));
      for (const material of touched) {
        const before = {color:material.color?.clone(), metalness:material.metalness, roughness:material.roughness,
          opacity:material.opacity, transparent:material.transparent};
        this.paint(material, op.params);
        undo.push(() => {
          if (before.color) material.color.copy(before.color);
          if (before.metalness !== undefined) material.metalness = before.metalness;
          if (before.roughness !== undefined) material.roughness = before.roughness;
          material.opacity = before.opacity;
          material.transparent = before.transparent;
          material.needsUpdate = true;
        });
      }
    }
  }

  const api = {decode, decodeMesh, withOps, withoutCall, carry, opsAbove, Overlay};
  root.FabricSceneOps = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
