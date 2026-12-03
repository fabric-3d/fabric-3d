// The outliner: the scene's objects as a tree (Blender's Outliner), in a notch on the right edge
// of the 3D view. Collapsed it is a thin "Objects · N" tab; open it is a panel over the viewport.
//
// The tree mirrors Blender's own outliner (scene_feed.py `outline`): the scene GLB of every commit
// carries it in its scene extras, and while an agent or the user works in Blender it streams as
// versioned operations (`outline` whole, then `outline_delta` chained by hash). Scene Collection →
// collections (in Blender's order) → objects (by Blender's natural name order) → their children,
// with Blender's exact names; objects the viewport does not draw (cameras, lights, excluded
// collections) are greyed with the reason. A row finds its viewport node by the object's stable
// `fabric_uid` (the GLB node's extras), so a rename in the export never loses it.
//
// A scene without an outline (saved before it existed) falls back to the GLB's node graph, the
// meshes added since, the streamed operations (add, remove, rename, parent), the objects the saved
// scene hides and the deletions not yet saved.
//
// Plain functions for that, so Node tests can load them, and `Outliner`, the panel: rows are keyed
// by their place in the tree and patched in place, and only the rows in view exist (a fixed row
// height), so a 1,000-object scene redraws in well under a frame and an update never loses the
// scroll position, the open branches or a rename being typed.
(function (root) {
  const node = typeof module === 'object' && module.exports;
  const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
  const ROW = 22, INDENT = 12, OVERSCAN = 8;

  // ---- The tree ------------------------------------------------------------------------------

  // {byName, roots} from [{name, parent, kind}]. A parent that is not in the list puts the object
  // at the top level; a cycle (A under B under A) is cut where it closes. Siblings sort by name,
  // numbers in order (Blender's outliner does the same).
  function build(entries) {
    const byName = new Map();
    for (const entry of entries ?? []) {
      const name = entry?.name;
      if (typeof name !== 'string' || !name || byName.has(name)) continue;
      const parent = typeof entry.parent === 'string' && entry.parent && entry.parent !== name ? entry.parent : null;
      byName.set(name, {key: name, name, view: name, parent, kind: entry.kind ?? 'mesh', children: []});
    }
    for (const item of byName.values()) if (item.parent && !byName.has(item.parent)) item.parent = null;
    for (const item of byName.values()) {
      const seen = new Set([item.name]);
      for (let at = item; at.parent;) {
        if (seen.has(at.parent)) { at.parent = null; break; }
        seen.add(at.parent);
        at = byName.get(at.parent);
      }
    }
    const roots = [];
    for (const item of byName.values()) (item.parent ? byName.get(item.parent).children : roots).push(item);
    const order = (a, b) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    roots.sort(order);
    for (const item of byName.values()) item.children.sort(order);
    for (const item of byName.values()) item.parentKey = item.parent;
    return {byName, byKey: byName, roots, names: new Set(byName.keys()), count: byName.size};
  }

  // ---- Blender's outliner (scene_feed.py `outline`) -------------------------------------------

  // Blender's BLI_strcasecmp_natural, which its outliner sorts objects by: case-insensitive,
  // numbers by value (leading zeros break ties), '.' before any other character, on UTF-8 bytes.
  const utf8 = new TextEncoder();
  const isDigit = byte => byte >= 48 && byte <= 57;
  const lower = byte => byte >= 65 && byte <= 90 ? byte + 32 : byte;
  const signed = byte => byte > 127 ? byte - 256 : byte;
  function naturalCompare(a, b) {
    const s1 = utf8.encode(String(a)), s2 = utf8.encode(String(b));
    let d1 = 0, d2 = 0, tiebreaker = 0;
    const at = (s, i) => i < s.length ? s[i] : 0;
    for (;;) {
      if (isDigit(at(s1, d1)) && isDigit(at(s2, d2))) {
        let p1 = d1, p2 = d2, zeros1 = 0, zeros2 = 0;
        while (at(s1, p1) === 48) { p1++; zeros1++; }
        while (at(s2, p2) === 48) { p2++; zeros2++; }
        let digits = 0, numeric = 0;
        for (;; digits++) {
          const x = isDigit(at(s1, p1 + digits)), y = isDigit(at(s2, p2 + digits));
          if (x && y) continue;
          if (x) { numeric = 1; break; }
          if (y) { numeric = -1; break; }
          break;
        }
        if (numeric) return numeric;
        for (let i = 0; i < digits; i++) {
          const x = at(s1, p1 + i), y = at(s2, p2 + i);
          if (x !== y) return x < y ? -1 : 1;
        }
        if (!tiebreaker && zeros1 !== zeros2) tiebreaker = zeros1 > zeros2 ? 1 : -1;
        d1++; while (isDigit(at(s1, d1))) d1++;
        d2++; while (isDigit(at(s2, d2))) d2++;
      }
      const c1 = lower(at(s1, d1)), c2 = lower(at(s2, d2));
      if (!c1 || !c2) break;
      if (c1 !== c2) {
        if (c1 === 46) return -1;
        if (c2 === 46) return 1;
        return signed(c1) < signed(c2) ? -1 : 1;
      }
      d1++; d2++;
    }
    if (tiebreaker) return tiebreaker;
    for (let i = 0; i < Math.max(s1.length, s2.length); i++) {
      const x = at(s1, i), y = at(s2, i);
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  // The outline a glTF document carries (the scene's extras), or null.
  function documentOutline(document) {
    let text = document?.scenes?.[document?.scene ?? 0]?.extras?.fabric_outline;
    if (typeof text !== 'string' || !text) return null;
    try {
      const outline = JSON.parse(text);
      return outline && typeof outline.objects === 'object' && typeof outline.collections === 'object' ? outline : null;
    } catch { return null; }
  }

  // The viewport nodes of a glTF document: {uids: Map(uid → node name), names: Set}.
  function documentNodes(document) {
    const uids = new Map(), names = new Set();
    for (const item of Array.isArray(document?.nodes) ? document.nodes : []) {
      if (typeof item?.name !== 'string' || !item.name) continue;
      names.add(item.name);
      const uid = item.extras?.fabric_uid;
      if (typeof uid === 'string' && uid && !uids.has(uid)) uids.set(uid, item.name);
    }
    return {uids, names};
  }

  const clone = outline => ({...outline, objects: Object.fromEntries(Object.entries(outline.objects).map(([name, entry]) => [name, {...entry}])),
    collections: Object.fromEntries(Object.entries(outline.collections).map(([name, entry]) => [name, {...entry}]))});

  // `outline` with a delta's changes applied in order (scene_feed.py `apply_outline_changes`).
  // Returns null when a change does not fit (the app then waits for a whole outline).
  function applyChanges(outline, changes) {
    const next = clone(outline), {objects, collections} = next;
    for (const change of Array.isArray(changes) ? changes : []) {
      const kind = change?.do;
      if (kind === 'rename') {
        if (!objects[change.from] || objects[change.to]) return null;
        objects[change.to] = objects[change.from];
        delete objects[change.from];
      } else if (kind === 'remove') delete objects[change.name];
      else if (kind === 'add' || kind === 'set') {
        if (!change.entry || typeof change.entry !== 'object') return null;
        objects[change.name] = {...change.entry};
      } else if (kind === 'parent' || kind === 'visibility' || kind === 'collections') {
        if (!objects[change.name]) return null;
        const {do: _, name: __, ...fields} = change;
        Object.assign(objects[change.name], fields);
      } else if (kind === 'collection_rename') {
        if (!collections[change.from] || collections[change.to]) return null;
        collections[change.to] = collections[change.from];
        delete collections[change.from];
      } else if (kind === 'collection') {
        if (change.entry == null) delete collections[change.name];
        else collections[change.name] = {...change.entry};
      } else return null;
    }
    return next;
  }

  // The outline after the streamed batches above the scene: {outline, hash, stale}. A whole
  // outline replaces what is held; a delta applies only on the hash it names (a batch that went
  // missing, came twice or out of order leaves the outline as it was and marks it stale until
  // the next whole one: never a half-applied tree).
  function foldOutline(base, batches) {
    let outline = base, hash = base?.hash ?? null, stale = false;
    const sorted = [...(Array.isArray(batches) ? batches : [])].filter(Boolean).sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
    for (const batch of sorted) {
      for (const op of batch.ops ?? []) {
        if (op?.op === 'outline' && op.outline && typeof op.outline.objects === 'object') {
          outline = op.outline; hash = op.hash ?? null; stale = false;
        } else if (op?.op === 'outline_delta') {
          if (stale || !outline || op.base !== hash) { if (op.hash !== hash) stale = true; continue; }
          const next = applyChanges(outline, op.changes);
          if (!next) { stale = true; continue; }
          outline = next; hash = op.hash;
        }
      }
    }
    return {outline, hash, stale};
  }

  const KIND = {MESH: 'mesh', EMPTY: 'empty', ARMATURE: 'rig', CAMERA: 'camera', LIGHT: 'light', CURVE: 'curve', SURFACE: 'curve',
    FONT: 'text', META: 'mesh', LATTICE: 'lattice', CURVES: 'curve', GPENCIL: 'curve', GREASEPENCIL: 'curve'};
  // What the viewport never draws, by type.
  const NOT_DRAWN = {CAMERA: 'camera', LIGHT: 'light', LIGHT_PROBE: 'light probe', SPEAKER: 'speaker', LATTICE: 'lattice',
    GPENCIL: 'grease pencil', GREASEPENCIL: 'grease pencil', CURVES: 'hair curves', POINTCLOUD: 'point cloud', VOLUME: 'volume'};
  const STRUCTURE = new Set(['EMPTY', 'ARMATURE']);
  const segment = (kind, id) => kind + ':' + id;

  // The rows of Blender's outliner (View Layer mode, sorted alphabetically, object children on):
  // each collection lists its child collections in Blender's order, then its objects whose parent
  // is not in it, by name; an object lists all its children by name, those in another collection
  // marked `elsewhere` (Blender fades them). `viewOf(name, entry)` gives the viewport's name for an
  // object (null when the viewport has none).
  function buildOutline(outline, {viewOf = name => name} = {}) {
    const objects = outline?.objects ?? {}, collections = outline?.collections ?? {};
    const byKey = new Map(), roots = [], children = new Map();
    for (const [name, entry] of Object.entries(objects)) {
      const parent = entry?.parent;
      if (typeof parent === 'string' && objects[parent] && parent !== name) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(name);
      }
    }
    for (const list of children.values()) list.sort(naturalCompare);
    const views = new Map();
    const viewName = name => {
      if (!views.has(name)) views.set(name, viewOf(name, objects[name]) ?? null);
      return views.get(name);
    };
    const add = item => { byKey.set(item.key, item); return item; };
    const reasonOf = (entry, view, state) => {
      if (NOT_DRAWN[entry.type]) return NOT_DRAWN[entry.type];
      if (state.excluded) return 'excluded collection';
      if (state.hidden && !entry.visible) return 'hidden collection';
      if (!view && !STRUCTURE.has(entry.type)) return entry.visible === false ? 'hidden' : 'not in the view';
      return '';
    };
    const objectItem = (name, parentKey, depthSeen, members, state, collection) => {
      const entry = objects[name];
      const id = entry.uid || name;
      const key = parentKey + '/' + segment('o', id);
      const view = viewName(name);
      const reason = reasonOf(entry, view, state);
      const notes = [];
      if (entry.parent_bone) notes.push('bone ' + entry.parent_bone);
      const elsewhere = !members.has(name);
      if (elsewhere) notes.push('in ' + ((entry.collections ?? []).map(key => key || 'Scene Collection').join(', ') || 'no collection'));
      const item = add({key, name, kind: KIND[entry.type] ?? 'empty', type: entry.type, view, parentKey, collection,
        reason, dim: !!reason, elsewhere, render: entry.hide_render === true && !reason && entry.visible !== false,
        bone: entry.parent_bone ?? null, data: entry.data ?? null, notes, children: []});
      if (depthSeen.has(name) || depthSeen.size > 64) return item;
      const seen = new Set(depthSeen).add(name);
      for (const child of children.get(name) ?? []) item.children.push(objectItem(child, key, seen, members, state, collection));
      return item;
    };
    const collectionItem = (name, parentKey, seen, inherited) => {
      const entry = collections[name];
      const key = parentKey == null ? segment('c', '') : parentKey + '/' + segment('c', name);
      const state = {excluded: inherited.excluded || entry.exclude === true,
        hidden: inherited.hidden || entry.hide === true || entry.hide_viewport === true};
      const item = add({key, name: name || 'Scene Collection', kind: name ? 'collection' : 'scene', collection: name, view: null,
        parentKey, reason: name && entry.exclude ? 'excluded' : '', dim: state.excluded, render: entry.hide_render === true,
        hiddenCollection: !!name && (entry.hide === true || entry.hide_viewport === true), notes: [], children: []});
      if (seen.has(name) || seen.size > 64) return item;
      const inside = new Set(seen).add(name);
      for (const child of Array.isArray(entry.children) ? entry.children : []) {
        if (collections[child] && child) item.children.push(collectionItem(child, key, inside, state));
      }
      const members = new Set((Array.isArray(entry.objects) ? entry.objects : []).filter(object => objects[object]));
      const top = [...members].filter(object => !members.has(objects[object].parent)).sort(naturalCompare);
      for (const object of top) item.children.push(objectItem(object, key, new Set(), members, state, name));
      return item;
    };
    if (collections['']) roots.push(collectionItem('', null, new Set(), {excluded: false, hidden: false}));
    return {byKey, roots, names: new Set(Object.keys(objects)), count: Object.keys(objects).length, outline: true};
  }

  // The tree of the scene the viewport shows: Blender's outline when its GLB carries one (and the
  // batches streamed above it), else the legacy tree from `entries`. `viewNames`: the names the
  // viewport can select (meshes drawn, and those the saved scene hides).
  function sceneTree(asset, {documentOf, cache, viewNames = [], extra = []} = {}) {
    const {glb} = sceneOf(asset);
    let read = null;
    if (glb && documentOf) {
      read = cache?.get('outline:' + glb);
      if (!read) {
        let document = null;
        try { document = documentOf(glb); } catch { document = null; }
        read = {outline: documentOutline(document), nodes: documentNodes(document)};
        if (cache) {
          cache.set('outline:' + glb, read);
          while (cache.size > 8) cache.delete(cache.keys().next().value);
        }
      }
    }
    const batches = [...(asset?.ops ?? []), ...(extra ?? [])];
    const streamed = batches.some(batch => (batch?.ops ?? []).some(op => op?.op === 'outline'));
    if (!read?.outline && !streamed) {
      return build(entries(asset, {documentOf, cache}));
    }
    const folded = foldOutline(read?.outline ?? null, batches);
    if (!folded.outline) return build(entries(asset, {documentOf, cache}));
    const selectable = new Set(viewNames), uids = read?.nodes.uids ?? new Map();
    const deleted = new Set(asset?.pendingDeletes ?? []);
    const viewOf = (name, entry) => {
      const node = entry?.uid ? uids.get(entry.uid) : null;
      const view = node && selectable.has(node) ? node : selectable.has(name) ? name : null;
      return view && !deleted.has(view) ? view : null;
    };
    const tree = buildOutline(folded.outline, {viewOf});
    tree.stale = folded.stale;
    tree.hash = folded.hash;
    return tree;
  }

  // The objects of a glTF document with their parents: named nodes in scene order. Bones (skin
  // joints) are left out, and what hangs under a bone hangs under its rig.
  function documentEntries(document) {
    const nodes = Array.isArray(document?.nodes) ? document.nodes : [];
    const joints = new Set((document?.skins ?? []).flatMap(skin => Array.isArray(skin?.joints) ? skin.joints : []));
    const entries = [], visited = new Set();
    const visit = (index, parent) => {
      const item = nodes[index];
      if (!item || visited.has(index)) return;
      visited.add(index);
      let here = parent;
      if (!joints.has(index) && typeof item.name === 'string' && item.name) {
        const children = Array.isArray(item.children) ? item.children : [];
        const kind = item.mesh != null ? 'mesh' : item.camera != null ? 'camera'
          : item.extensions?.KHR_lights_punctual ? 'light' : children.some(child => joints.has(child)) ? 'rig' : 'empty';
        entries.push({name: item.name, parent, kind});
        here = item.name;
      }
      for (const child of Array.isArray(item.children) ? item.children : []) visit(child, here);
    };
    const scene = document?.scenes?.[document.scene ?? 0];
    const listed = Array.isArray(scene?.nodes) ? scene.nodes : null;
    const childOf = new Set(nodes.flatMap(item => Array.isArray(item?.children) ? item.children : []));
    for (const index of listed ?? nodes.map((_, index) => index).filter(index => !childOf.has(index))) visit(index, null);
    // Nodes no scene root reaches (a cycle in a bad file) are still listed, at the top level.
    if (!listed) for (let index = 0; index < nodes.length; index++) if (!visited.has(index)) visit(index, null);
    return entries;
  }

  const kindOfType = type => ({MESH: 'mesh', EMPTY: 'empty', ARMATURE: 'rig', CAMERA: 'camera', LIGHT: 'light'})[type] ?? (type ? 'empty' : 'mesh');

  // Takes `name` out; its children move up to its parent (Blender keeps them when it is deleted).
  function removeEntry(map, name) {
    const gone = map.get(name);
    if (!gone) return;
    map.delete(name);
    for (const item of map.values()) if (item.parent === name) item.parent = gone.parent;
  }
  function renameEntry(map, from, to) {
    const item = map.get(from);
    if (!item || typeof to !== 'string' || !to || map.has(to)) return;
    map.delete(from);
    map.set(to, {...item, name: to});
    for (const other of map.values()) if (other.parent === from) other.parent = to;
  }

  // The scene GLB an asset shows: its own, or for a live asset (live-scene.js) the newest full
  // scene of its chain, else its root's. Also the names the chain's updates removed since.
  function sceneOf(asset) {
    if (!asset) return {glb: null, removed: []};
    if (!asset.live) return {glb: typeof asset.glb === 'string' ? asset.glb : null, removed: []};
    let glb = typeof asset.root?.glb === 'string' ? asset.root.glb : null, removed = [];
    for (const update of asset.updates ?? []) {
      if (typeof update?.full === 'string') { glb = update.full; removed = []; continue; }
      removed.push(...(update?.removed ?? []));
    }
    return {glb, removed};
  }

  // Every object of the scene the viewport shows, with its parent and kind. `documentOf` reads a
  // GLB's JSON (rig-glb.js); `cache` keeps the last few GLBs' entries (a long run streams many
  // batches over one scene).
  function entries(asset, {documentOf, cache} = {}) {
    if (!asset) return [];
    const {glb, removed} = sceneOf(asset);
    let base = [];
    if (glb && documentOf) {
      base = cache?.get(glb);
      if (!base) {
        try { base = documentEntries(documentOf(glb)); } catch { base = []; }
        if (cache) {
          cache.set(glb, base);
          while (cache.size > 4) cache.delete(cache.keys().next().value);
        }
      }
    }
    const map = new Map(base.map(item => [item.name, {...item}]));
    for (const name of removed) removeEntry(map, name);
    // Masked for a delete (app.js renderObjects reads the unmasked GLB): as the masked GLB lists them.
    for (const name of asset.maskRemoved ?? []) if (map.has(name)) map.get(name).kind = 'empty';
    for (const mesh of asset.meshes ?? []) {
      if (typeof mesh?.name !== 'string' || !mesh.name) continue;
      const known = map.get(mesh.name);
      if (!known) map.set(mesh.name, {name: mesh.name, parent: null, kind: 'mesh'});
      else known.kind = 'mesh';
    }
    for (const batch of asset.ops ?? []) {
      for (const op of batch?.ops ?? []) {
        if (!op || typeof op !== 'object') continue;
        if (op.op === 'add' && typeof op.name === 'string' && op.name) {
          map.delete(op.name);
          map.set(op.name, {name: op.name, parent: op.parent ?? null, kind: kindOfType(op.type)});
        } else if (op.op === 'remove') removeEntry(map, op.name);
        else if (op.op === 'rename') renameEntry(map, op.from, op.to);
        else if (op.op === 'parent' && map.has(op.name)) map.get(op.name).parent = op.parent ?? null;
      }
    }
    // Objects the saved scene hides are not in the viewers' GLB: listed from the scene's facts.
    for (const object of asset.objects ?? []) {
      if (typeof object?.name !== 'string' || !object.name || map.has(object.name)) continue;
      map.set(object.name, {name: object.name, parent: typeof object.parent === 'string' ? object.parent : null, kind: 'mesh'});
    }
    for (const name of asset.pendingDeletes ?? []) removeEntry(map, name);
    return [...map.values()];
  }

  // The rows on screen: a depth-first walk that skips the children of collapsed rows.
  function rows(tree, collapsed = new Set()) {
    const out = [];
    const walk = (items, depth) => {
      for (const item of items) {
        out.push({item, depth});
        if (item.children.length && !collapsed.has(item.key)) walk(item.children, depth + 1);
      }
    };
    walk(tree.roots, 0);
    return out;
  }

  // The row and every row under it (keys).
  function subtree(tree, key) {
    const out = [], start = tree.byKey.get(key);
    const walk = item => { out.push(item.key); item.children.forEach(walk); };
    if (start) walk(start);
    return out;
  }

  // What a row stands for in the viewport, whose selection and hiding work on meshes: the object
  // itself, or for an empty, a rig, a camera or a collection, the meshes under it (viewport names).
  function meshesOf(tree, key, selectable) {
    const own = tree.byKey.get(key);
    if (!own) return [];
    if (own.view && selectable.has(own.view)) return [own.view];
    return [...new Set(subtree(tree, key).map(each => tree.byKey.get(each).view).filter(view => view && selectable.has(view)))];
  }

  // Shift+click: the rows from the anchor to the clicked row, in screen order (keys).
  function range(list, anchor, key) {
    const keys = list.map(row => row.item.key ?? row.item.name);
    const to = keys.indexOf(key);
    if (to < 0) return [];
    const from = keys.indexOf(anchor);
    if (from < 0) return [key];
    return keys.slice(Math.min(from, to), Math.max(from, to) + 1);
  }

  // A collapsed or anchored key with object `from` renamed to `to` (keys without a uid name it).
  const renameKey = (key, from, to) => typeof key !== 'string' ? key : key === from ? to
    : key.split('/').map(part => part === 'o:' + from ? 'o:' + to : part).join('/');

  // A click's new selection, by the viewport's rules: a click selects, Ctrl/Cmd adds or removes,
  // Shift selects the rows from the anchor (with Ctrl/Cmd, adds them). Hidden meshes are never
  // selected (app.js: nothing would show them).
  function clickSelection({selection = [], targets = [], rangeTargets = null, ctrl = false, hidden = new Set()}) {
    const pick = (rangeTargets ?? targets).filter(name => !hidden.has(name));
    if (rangeTargets) return ctrl ? [...new Set([...selection, ...pick])] : [...new Set(pick)];
    if (!ctrl) return [...new Set(pick)];
    const all = pick.length && pick.every(name => selection.includes(name));
    return all ? selection.filter(name => !pick.includes(name)) : [...new Set([...selection, ...pick])];
  }

  // The renames a batch of operations makes, in order: [[from, to], …].
  const renamesIn = ops => (Array.isArray(ops) ? ops : [])
    .filter(op => op?.op === 'rename' && typeof op.from === 'string' && typeof op.to === 'string' && op.from !== op.to)
    .map(op => [op.from, op.to]);

  // A name with `from` renamed: for lists of names the app keeps (selection, hidden, collapsed).
  const renameIn = (names, from, to) => names.map(name => name === from ? to : name);

  // Why a new name cannot be used, or ''. Blender keeps names to 63 bytes and unique.
  function nameProblem(name, {from, existing = []} = {}) {
    const text = String(name ?? '').trim();
    if (!text) return 'Type a name';
    if (new TextEncoder().encode(text).length > 63) return 'Names are at most 63 characters';
    if (text !== from && existing.includes(text)) return 'Another object is already called ' + text;
    return '';
  }

  // ---- The panel -----------------------------------------------------------------------------

  const SVG = 'http://www.w3.org/2000/svg';
  const ICONS = {
    mesh: 'M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    empty: 'M12 4v16M4 12h16M7 7l10 10M17 7 7 17',
    rig: 'M6 18l5-6m2-2 5-6M9 9.5a2.5 2.5 0 1 0 0 .01M15.5 14.5a2.5 2.5 0 1 0 0 .01',
    camera: 'M4 8h11v9H4zM15 11l5-3v9l-5-3',
    collection: 'M3 7h7l2 2h9v10H3zM3 7V5h6l2 2',
    scene: 'M4 6h16v12H4zM4 10h16M9 10v8',
    curve: 'M4 18C8 4 16 20 20 6',
    text: 'M5 6h14M12 6v13M9 19h6',
    lattice: 'M5 5h14v14H5zM5 12h14M12 5v14',
    light: 'M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3zM9.5 20h5',
    eye: 'M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    hidden: 'M3 3l18 18M10.6 6.1A9 9 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.6 3.3M6.6 6.6A16 16 0 0 0 2.5 12S6 18 12 18a9 9 0 0 0 4.4-1.1',
    twisty: 'M9 6l6 6-6 6',
    editing: 'M5 19h4l10-10-4-4L5 15zM13 7l4 4',
  };
  function icon(document, path, className) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', className);
    const shape = document.createElementNS(SVG, 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    return svg;
  }

  class Outliner {
    // `element`: the [data-outliner] notch (index.html). `on`: select(names, {name, additive}),
    // toggle(names, visible), rename(from, to) → Promise of '' or the reason it failed,
    // menu(event, name), frame(names), open(open).
    constructor(element, {on = {}, displayName = name => name, storage = null} = {}) {
      this.element = element;
      this.document = element.ownerDocument;
      this.on = on;
      this.displayName = displayName;
      this.storage = storage;
      this.tab = element.querySelector('[data-outliner-tab]');
      this.count = element.querySelector('[data-outliner-count]');
      this.panel = element.querySelector('[data-outliner-panel]');
      this.summary = element.querySelector('[data-outliner-summary]');
      this.scroller = element.querySelector('[data-outliner-tree]');
      this.spacer = this.document.createElement('div');
      this.spacer.className = 'outliner-spacer';
      this.scroller.append(this.spacer);
      this.empty = element.querySelector('[data-outliner-empty]');
      this.rowsByName = new Map();
      this.state = {tree: build([]), rows: [], selection: new Set(), hidden: new Set(), selectable: new Set(), busy: false, editing: null};
      this.collapsed = new Set();
      this.anchor = null;
      this.cursor = null;
      this.renaming = null;
      this.pending = new Map();
      this.lastSelection = '';
      this.ownSelection = false;
      // The tree's scroll position and height, kept from events: drawing never reads layout,
      // so an update in the middle of the app's own DOM work never forces a page layout.
      this.viewTop = 0;
      this.viewHeight = 0;
      this.open = this.read('open') === '1';
      const width = Number(this.read('width'));
      this.width = Number.isFinite(width) && width >= 180 ? width : 248;
      this.wire();
      this.applyOpen(false);
    }

    read(key) { try { return this.storage?.getItem('fabric3d-outliner-' + key) ?? null; } catch { return null; } }
    write(key, value) { try { this.storage?.setItem('fabric3d-outliner-' + key, value); } catch { /* private window */ } }

    // ---- Open, closed, width

    setOpen(open, {focus = false} = {}) {
      if (this.open === !!open) { if (open && focus) this.scroller.focus(); return; }
      this.open = !!open;
      this.write('open', this.open ? '1' : '0');
      this.applyOpen(focus);
      this.on.open?.(this.open);
    }
    toggle(options) { this.setOpen(!this.open, options); }
    applyOpen(focus) {
      this.element.toggleAttribute('data-open', this.open);
      this.tab.setAttribute('aria-expanded', String(this.open));
      this.panel.hidden = !this.open;
      this.element.style.setProperty('--outliner-width', this.width + 'px');
      if (this.open) {
        // A hidden panel forgets its scroll position: put it back.
        if (this.viewTop) this.scroller.scrollTop = this.viewTop;
        this.paint();
        this.scrollTo(this.cursor ?? this.shownAs([...this.state.selection][0]));
        if (focus) this.scroller.focus();
      }
    }

    // ---- Updates

    // The scene and the viewport's state; cheap to call on every viewport sync: nothing is
    // touched when nothing changed.
    update({entries: list = [], tree: given = null, selection = [], hidden = [], selectable = [], busy = false, editing = null, visible = true} = {}) {
      this.element.hidden = !visible;
      if (!visible) return;
      const tree = given ?? build(list);
      const views = new Set([...tree.byKey.values()].map(item => item.view).filter(Boolean));
      const selected = new Set(selection.filter(name => views.has(name)));
      const key = selection.join('\n');
      const fromOutside = key !== this.lastSelection && !this.ownSelection;
      const before = new Set(this.lastSelection.split('\n'));
      const added = [...selected].filter(name => !before.has(name));
      this.lastSelection = key;
      this.ownSelection = false;
      this.state = {tree, views, selection: selected, hidden: new Set(hidden), selectable: new Set(selectable), busy, editing,
        rows: rows(tree, this.collapsed)};
      for (const [from, to] of this.pending) if (!tree.names.has(from) || tree.names.has(to)) this.pending.delete(from);
      if (this.renaming && !tree.byKey.has(this.renaming.key)) this.stopRename(false);
      if (this.cursor && !tree.byKey.has(this.cursor)) this.cursor = null;
      this.element.toggleAttribute('data-outline', !!tree.outline);
      this.element.toggleAttribute('data-stale', !!tree.stale);
      const total = tree.count ?? tree.byKey.size, hiddenCount = [...this.state.hidden].filter(name => views.has(name)).length;
      const text = total + (hiddenCount ? ' · ' + hiddenCount + ' hidden' : '');
      if (this.count.textContent !== String(total)) this.count.textContent = String(total);
      this.tab.setAttribute('aria-label', 'Objects, ' + total + (hiddenCount ? ', ' + hiddenCount + ' hidden' : ''));
      if (this.summary.textContent !== text) this.summary.textContent = text;
      if (this.empty) this.empty.hidden = total > 0;
      if (this.open) {
        this.paint();
        // An object selected in the viewport scrolls into view; inside a closed branch, the branch
        // does (marked as holding the selection; the tree never opens or closes branches itself).
        if (fromOutside && added.length) this.scrollTo(this.shownAs(added[0]));
      }
    }

    // The row that shows viewport object `name`: its own (the first, when it is in several
    // collections), or that of its nearest closed ancestor.
    shownAs(name) {
      const {byKey} = this.state.tree;
      const own = [...byKey.values()].find(item => item.view === name);
      if (!own) return null;
      let shown = own.key;
      for (let at = byKey.get(own.parentKey); at; at = byKey.get(at.parentKey)) if (this.collapsed.has(at.key)) shown = at.key;
      return shown;
    }

    // An object was renamed (by an agent, in Blender, or here): its row keeps its open branch,
    // its anchor and a rename being typed.
    renamed(from, to) {
      this.collapsed = new Set([...this.collapsed].map(key => renameKey(key, from, to)));
      this.anchor = renameKey(this.anchor, from, to);
      this.cursor = renameKey(this.cursor, from, to);
      if (this.renaming?.name === from) { this.renaming.name = to; this.renaming.key = renameKey(this.renaming.key, from, to); }
      for (const [key, row] of [...this.rowsByName]) {
        const next = renameKey(key, from, to);
        if (next === key || this.rowsByName.has(next)) continue;
        this.rowsByName.delete(key); this.rowsByName.set(next, row); row.dataset.key = next;
        if (row.dataset.name === from) row.dataset.name = to;
      }
      this.lastSelection = this.lastSelection.split('\n').map(name => name === from ? to : name).join('\n');
    }

    // ---- Drawing: only the rows in view exist, each patched in place.

    paint() {
      const {rows: list} = this.state;
      const height = list.length * ROW;
      if (this.spacer.style.height !== height + 'px') this.spacer.style.height = height + 'px';
      if (!this.viewHeight) this.viewHeight = this.scroller.clientHeight;
      const view = this.viewHeight || 600, top = this.viewTop;
      const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN), last = Math.min(list.length, Math.ceil((top + view) / ROW) + OVERSCAN);
      const keep = new Set();
      for (let index = first; index < last; index++) {
        const {item, depth} = list[index];
        keep.add(item.key);
        let row = this.rowsByName.get(item.key);
        if (!row) { row = this.makeRow(); row.dataset.key = item.key; this.rowsByName.set(item.key, row); this.scroller.append(row); }
        row.dataset.name = item.name;
        this.patch(row, item, depth, index);
      }
      for (const [key, row] of this.rowsByName) {
        if (keep.has(key) || this.renaming?.key === key && row.contains(this.document.activeElement)) continue;
        row.remove();
        this.rowsByName.delete(key);
      }
    }

    makeRow() {
      const document = this.document, row = document.createElement('div');
      row.className = 'outliner-row';
      row.setAttribute('role', 'treeitem');
      const twisty = icon(document, ICONS.twisty, 'outliner-twisty');
      const kind = document.createElement('span');
      kind.className = 'outliner-kind';
      const label = document.createElement('span');
      label.className = 'outliner-name';
      const note = document.createElement('span');
      note.className = 'outliner-note';
      const mark = icon(document, ICONS.editing, 'outliner-editing');
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'outliner-eye';
      eye.tabIndex = -1;
      eye.append(icon(document, ICONS.eye, 'outliner-eye-open'), icon(document, ICONS.hidden, 'outliner-eye-shut'));
      row.append(twisty, kind, label, note, mark, eye);
      row.parts = {twisty, kind, label, note, mark, eye};
      return row;
    }

    patch(row, item, depth, index) {
      const {selection, hidden, selectable, busy, editing, tree} = this.state;
      const targets = meshesOf(tree, item.key, selectable);
      const own = item.view && selectable.has(item.view);
      const isHidden = targets.length ? targets.every(name => hidden.has(name)) : !!item.view && hidden.has(item.view);
      const grouping = item.kind === 'collection' || item.kind === 'scene';
      const isSelected = !!item.view && selection.has(item.view) || !own && !grouping && targets.length > 0 && targets.every(name => selection.has(name));
      const holds = !isSelected && this.collapsed.has(item.key) && item.children.length > 0
        && subtree(tree, item.key).some(key => key !== item.key && selection.has(tree.byKey.get(key).view));
      const shown = grouping ? item.name : this.pending.get(item.name) ?? item.name;
      const isEditing = !!editing && item.view === editing;
      const noteText = item.reason || (item.render ? 'hidden in render' : '') || (item.bone ? 'bone ' + item.bone : '');
      const signature = [index, depth, item.kind, item.children.length, this.collapsed.has(item.key), isHidden, isSelected,
        isEditing, busy, shown, holds, this.pending.has(item.name), this.cursor === item.key, targets.length, noteText,
        item.dim, item.elsewhere, (item.notes ?? []).join(',')].join('|');
      if (row.signature === signature) return;
      row.signature = signature;
      const {twisty, kind, label, note, mark, eye} = row.parts;
      row.style.transform = 'translateY(' + index * ROW + 'px)';
      row.style.setProperty('--depth', depth);
      row.setAttribute('aria-level', String(depth + 1));
      row.setAttribute('aria-selected', String(isSelected));
      if (item.children.length) row.setAttribute('aria-expanded', String(!this.collapsed.has(item.key)));
      else row.removeAttribute('aria-expanded');
      row.toggleAttribute('data-hidden', isHidden);
      row.toggleAttribute('data-editing', isEditing);
      row.toggleAttribute('data-holds-selection', holds);
      row.toggleAttribute('data-pending', this.pending.has(item.name));
      row.toggleAttribute('data-cursor', this.cursor === item.key);
      row.toggleAttribute('data-dim', !!item.dim);
      row.toggleAttribute('data-elsewhere', !!item.elsewhere);
      row.toggleAttribute('data-collection', grouping);
      if (item.reason) row.dataset.reason = item.reason; else delete row.dataset.reason;
      if (note.textContent !== noteText) note.textContent = noteText;
      row.id = 'outliner-row-' + index;
      twisty.style.visibility = item.children.length ? '' : 'hidden';
      if (kind.dataset.kind !== item.kind) {
        kind.dataset.kind = item.kind;
        kind.replaceChildren(icon(this.document, ICONS[item.kind] ?? ICONS.mesh, 'outliner-icon'));
      }
      if (this.renaming?.key !== item.key) {
        // Blender's outline shows Blender's exact names; the legacy tree its display names.
        const text = tree.outline ? shown : this.displayName(shown) || shown;
        if (label.textContent !== text) label.textContent = text;
      }
      const kindWord = {empty: 'Empty', rig: 'Armature', camera: 'Camera', light: 'Light', collection: 'Collection', scene: 'Scene collection',
        curve: 'Curve', text: 'Text', lattice: 'Lattice'}[item.kind];
      const facts = [...(item.reason ? ['not drawn here: ' + item.reason] : []), ...(item.render ? ['hidden in render'] : []),
        ...(item.notes ?? []), ...(item.data && item.data !== item.name ? ['data ' + item.data] : [])];
      row.title = (kindWord ? kindWord + ' · ' : '') + shown + facts.map(fact => ' · ' + fact).join('') + (isEditing ? ' · in Edit Mode' : '')
        + (isHidden ? ' · hidden' : '') + (this.pending.has(item.name) ? ' · renaming…' : '');
      mark.style.display = isEditing ? '' : 'none';
      const what = tree.outline ? item.name : this.displayName(item.name) || item.name;
      eye.hidden = !targets.length;
      eye.disabled = busy;
      eye.setAttribute('aria-pressed', String(!isHidden));
      eye.setAttribute('aria-label', (isHidden ? 'Show ' : 'Hide ') + what);
      eye.title = busy ? 'Fabric is working' : (isHidden ? 'Show ' : 'Hide ') + what + ' (H)';
    }

    scrollTo(key) {
      if (!key || !this.open) return;
      const index = this.state.rows.findIndex(row => row.item.key === key);
      if (index < 0) return;
      if (!this.viewHeight) this.viewHeight = this.scroller.clientHeight;
      const top = index * ROW, view = this.viewHeight || 600;
      let next = this.viewTop;
      if (top < next) next = top;
      else if (top + ROW > next + view) next = top + ROW - view;
      if (next !== this.viewTop) { this.viewTop = next; this.scroller.scrollTop = next; }
      this.paint();
    }

    // ---- Input

    rowOf(event) { return event.target?.closest?.('.outliner-row') ?? null; }

    wire() {
      this.tab.addEventListener('click', () => this.setOpen(true, {focus: true}));
      this.element.querySelector('[data-outliner-close]')?.addEventListener('click', () => this.setOpen(false));
      this.scroller.addEventListener('scroll', () => { this.viewTop = this.scroller.scrollTop; this.paint(); }, {passive: true});
      if (typeof ResizeObserver === 'function') new ResizeObserver(([entry]) => {
        const height = Math.round(entry.contentRect.height);
        if (height && height !== this.viewHeight) { this.viewHeight = height; if (this.open) this.paint(); }
      }).observe(this.scroller);
      this.scroller.addEventListener('mousedown', event => {
        // A double-click renames; it must not select the text under it.
        if (event.detail > 1 && this.rowOf(event)) event.preventDefault();
      });
      this.scroller.addEventListener('click', event => {
        const row = this.rowOf(event);
        if (!row || event.target.closest('.outliner-rename')) return;
        const key = row.dataset.key;
        if (event.target.closest('.outliner-eye')) return this.toggleEye(key);
        if (event.target.closest('.outliner-twisty')) return this.toggleBranch(key, event.altKey);
        this.click(key, {shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey});
      });
      this.scroller.addEventListener('dblclick', event => {
        const row = this.rowOf(event);
        if (!row || event.target.closest('.outliner-eye,.outliner-twisty,.outliner-rename')) return;
        this.startRename(row.dataset.key);
      });
      this.scroller.addEventListener('contextmenu', event => {
        const row = this.rowOf(event);
        if (!row) return;
        event.preventDefault();
        const key = row.dataset.key, item = this.state.tree.byKey.get(key);
        this.cursor = key;
        // A right-click outside the selection acts on that row, as in the viewport.
        const targets = meshesOf(this.state.tree, key, this.state.selectable);
        if (targets.length && !targets.every(each => this.state.selection.has(each))) this.click(key, {});
        this.on.menu?.(event, item?.view ?? null, key);
      });
      this.scroller.addEventListener('keydown', event => this.key(event));
      const handle = this.element.querySelector('[data-outliner-resize]');
      handle?.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        handle.setPointerCapture?.(event.pointerId);
        const start = event.clientX, from = this.width;
        const stage = this.element.parentElement?.clientWidth || 1200;
        const move = next => {
          this.width = Math.round(Math.min(Math.max(180, from + start - next.clientX), Math.max(220, stage * .6)));
          this.element.style.setProperty('--outliner-width', this.width + 'px');
        };
        const up = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
          this.write('width', String(this.width));
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    }

    click(key, {shift = false, ctrl = false} = {}) {
      const {tree, selectable, hidden} = this.state, selection = [...this.state.selection];
      const targets = meshesOf(tree, key, selectable);
      const name = tree.byKey.get(key)?.view ?? tree.byKey.get(key)?.name ?? key;
      // One hidden object, clicked: it is shown and selected (as the Objects list did).
      if (!shift && !ctrl && targets.length && targets.every(item => hidden.has(item))) {
        this.cursor = this.anchor = key;
        this.on.toggle?.(targets, true);
        this.ownSelection = true;
        this.on.select?.(targets, {name});
        return;
      }
      // A range takes the meshes on its rows; an empty, a rig or a collection adds what is under
      // it only when its branch is closed (open, its rows are in the range already).
      const rangeTargets = shift ? range(this.state.rows, this.anchor ?? key, key).flatMap(each => {
        const view = tree.byKey.get(each)?.view;
        return view && selectable.has(view) ? [view] : this.collapsed.has(each) || each === key ? meshesOf(tree, each, selectable) : [];
      }) : null;
      const next = clickSelection({selection, targets, rangeTargets, ctrl, hidden});
      if (!shift) this.anchor = key;
      this.cursor = key;
      this.ownSelection = true;
      this.on.select?.(next, {name});
    }

    toggleEye(key) {
      const {tree, selectable, hidden, busy} = this.state;
      if (busy) return;
      const targets = meshesOf(tree, key, selectable);
      if (!targets.length) return;
      this.on.toggle?.(targets, targets.every(item => hidden.has(item)));
    }

    // Opens or closes a branch; Alt does the same to every branch under it.
    toggleBranch(key, deep = false) {
      const item = this.state.tree.byKey.get(key);
      if (!item?.children.length) return;
      const close = !this.collapsed.has(key);
      for (const each of deep ? subtree(this.state.tree, key) : [key]) {
        if (!this.state.tree.byKey.get(each)?.children.length) continue;
        if (close) this.collapsed.add(each); else this.collapsed.delete(each);
      }
      if (this.collapsed.size > 5000) this.collapsed = new Set([...this.collapsed].slice(-2500));
      this.state.rows = rows(this.state.tree, this.collapsed);
      this.paint();
    }

    key(event) {
      if (event.target.closest('.outliner-rename')) return;
      const list = this.state.rows, names = list.map(row => row.item.key);
      const first = this.cursor ?? this.shownAs([...this.state.selection][0]);
      const at = Math.max(0, names.indexOf(first));
      const item = this.state.tree.byKey.get(names[at]);
      const go = index => {
        const name = names[Math.max(0, Math.min(names.length - 1, index))];
        if (!name) return;
        if (event.shiftKey) this.click(name, {shift: true});
        else this.click(name, {});
        this.scrollTo(name);
      };
      const handled = () => { event.preventDefault(); event.stopPropagation(); };
      if (event.key === 'ArrowDown') { handled(); go(names.indexOf(this.cursor) < 0 ? 0 : at + 1); }
      else if (event.key === 'ArrowUp') { handled(); go(at - 1); }
      else if (event.key === 'Home') { handled(); go(0); }
      else if (event.key === 'End') { handled(); go(names.length - 1); }
      else if (event.key === 'ArrowRight' && item) {
        handled();
        if (item.children.length && this.collapsed.has(item.key)) this.toggleBranch(item.key);
        else if (item.children.length) go(at + 1);
      } else if (event.key === 'ArrowLeft' && item) {
        handled();
        if (item.children.length && !this.collapsed.has(item.key)) this.toggleBranch(item.key);
        else if (item.parentKey != null && names.includes(item.parentKey)) go(names.indexOf(item.parentKey));
      } else if (event.key === 'F2' && item) { handled(); this.startRename(item.key); }
      else if (event.key === ' ' && item) { handled(); this.toggleEye(item.key); }
      else if (event.key === 'Escape') { handled(); this.setOpen(false); this.on.done?.(); }
      else if ((event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') && item) {
        handled();
        const row = this.rowsByName.get(item.key), box = row?.getBoundingClientRect();
        this.on.menu?.({clientX: box ? box.left + 24 : 0, clientY: box ? box.bottom : 0, preventDefault() {}, target: row, currentTarget: this.scroller}, item.view ?? null, item.key);
      }
    }

    // ---- Renaming: the row's name becomes a text field; Enter or leaving it saves, Esc cancels.

    // `key` is a row's key, or (from the viewport's menu) an object's viewport name.
    startRename(key) {
      const {busy, tree} = this.state;
      if (!tree.byKey.has(key)) key = this.shownAs(key) ?? key;
      const item = tree.byKey.get(key), row = this.rowsByName.get(key);
      if (!item || !row) return;
      const name = item.name;
      if (item.kind === 'collection' || item.kind === 'scene') { this.on.notice?.('Collections are renamed in Blender'); return; }
      if (this.pending.has(name)) return;
      if (busy) { this.on.notice?.('Renaming waits until Fabric finishes'); return; }
      this.stopRename(false);
      const input = this.document.createElement('input');
      input.className = 'outliner-rename';
      input.value = name;
      input.setAttribute('aria-label', 'New name for ' + (this.displayName(name) || name));
      input.spellcheck = false;
      input.maxLength = 63;
      this.renaming = {key, name, input};
      row.parts.label.replaceChildren(input);
      input.focus();
      input.select();
      input.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Enter') { event.preventDefault(); this.stopRename(true); }
        else if (event.key === 'Escape') { event.preventDefault(); this.stopRename(false); }
      });
      input.addEventListener('blur', () => { if (this.renaming?.input === input) this.stopRename(true, {keepFocus: false}); });
      input.addEventListener('input', () => {
        const problem = nameProblem(input.value, {from: this.renaming?.name, existing: [...this.state.tree.names]});
        input.toggleAttribute('data-invalid', !!problem);
        input.title = problem;
      });
    }

    stopRename(save, {keepFocus = true} = {}) {
      const editing = this.renaming;
      if (!editing) return;
      this.renaming = null;
      const from = editing.name, to = editing.input.value.trim();
      const row = this.rowsByName.get(editing.key);
      if (row) { row.signature = ''; row.parts.label.textContent = this.state.tree.outline ? from : this.displayName(from) || from; }
      const problem = save && to !== from ? nameProblem(to, {from, existing: [...this.state.tree.names]}) : '';
      if (problem) this.on.notice?.(problem);
      if (save && to !== from && !problem && this.state.tree.names.has(from)) {
        this.pending.set(from, to);
        Promise.resolve(this.on.rename?.(from, to)).then(error => {
          if (error) this.on.notice?.(error);
        }).finally(() => {
          if (this.pending.get(from) === to) this.pending.delete(from);
          this.paint();
        });
      }
      this.paint();
      if (keepFocus) this.scroller.focus();
    }
  }

  const api = {build, documentEntries, entries, rows, subtree, meshesOf, range, clickSelection, renamesIn, renameIn, nameProblem,
    naturalCompare, documentOutline, documentNodes, applyChanges, foldOutline, buildOutline, sceneTree, renameKey, Outliner, ROW};
  if (node) module.exports = api;
  else root.FabricOutliner = api;
})(typeof window === 'undefined' ? globalThis : window);
