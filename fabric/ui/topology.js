// Topology counts and wire geometry for the Mesh display. Plain functions, so Node tests can load them.
(root => {
  // Counts for the meshes the status line describes: the selection, or the whole scene when nothing
  // is selected. `drawn` is how many triangles the flat preview carries; the Blender worker decimates
  // dense all-triangle meshes in that preview, so it can be far below `tessellated`.
  function meshCounts(meshes, selection = []) {
    const selected = new Set(selection);
    const counted = (meshes ?? []).filter(mesh => !selected.size || selected.has(mesh.name));
    const known = counted.every(mesh => mesh.polygon_arities);
    let tessellated = 0, triangles = 0, quads = 0, drawn = 0;
    for (const mesh of counted) {
      const total = mesh.evaluated_triangles ?? mesh.triangles ?? mesh.faces?.length ?? 0;
      tessellated += total;
      if (known) {
        triangles += mesh.polygon_arities[3] ?? 0;
        quads += mesh.polygon_arities[4] ?? 0;
      }
      drawn += Math.min(total, mesh.faces?.length ?? total);
    }
    return {
      scope: selected.size ? 'selection' : 'scene',
      meshes: counted.length,
      known,
      triangles: known ? triangles : tessellated,
      quads: known ? quads : null,
      tessellated,
      drawn,
    };
  }

  const plural = (count, word) => count.toLocaleString('en-US') + ' ' + word + (count === 1 ? '' : 's');

  // `simplified` is true when the viewport draws the flat preview geometry rather than the full GLB.
  // `unknown`: meshes the Mesh display draws as triangles because their polygons are not known yet.
  function counterText(counts, {simplified = false, unknown = 0} = {}) {
    const scope = counts.scope === 'scene' ? 'Scene'
      : counts.meshes.toLocaleString('en-US') + (counts.meshes === 1 ? ' selected mesh' : ' selected meshes');
    let text = scope + ' · ' + plural(counts.triangles, 'triangle') +
      (counts.known ? ' · ' + plural(counts.quads, 'quad') : ' · Quad count unavailable');
    const reduced = simplified && counts.drawn < counts.tessellated;
    if (reduced) {
      text += ' · simplified preview: ' + counts.drawn.toLocaleString('en-US') + ' of ' +
        counts.tessellated.toLocaleString('en-US') + ' triangles drawn';
    }
    if (unknown) text += ' · ' + (unknown === 1 ? '1 mesh shows' : unknown.toLocaleString('en-US') + ' meshes show') + ' triangles until its polygons load';
    const label = (counts.scope === 'selection' ? 'Selected mesh' : 'Scene') + ' triangle and quad counts';
    const title = [
      counts.known ? plural(counts.tessellated, 'triangle') + ' after tessellation.' : '',
      reduced ? 'This view draws a decimated preview for speed; the counts are the real mesh.' : '',
      unknown ? 'Blender has not described the polygons of the mesh on screen yet (it changed since), so its edges are drawn as triangles.' : '',
    ].filter(Boolean).join(' ');
    return {text, label, title, reduced, unknown};
  }

  // Each undirected edge of an indexed triangle list once, as a flat [a,b, a,b, ...] index list.
  function uniqueEdges(index, vertexCount) {
    const triangles = index ? Math.floor(index.length / 3) : Math.floor(vertexCount / 3);
    const at = index ? offset => index[offset] : offset => offset;
    const keys = new Float64Array(triangles * 3);
    let count = 0;
    for (let t = 0; t < triangles; t++) {
      const a = at(3 * t), b = at(3 * t + 1), c = at(3 * t + 2);
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        if (u === v) continue;
        keys[count++] = u < v ? u * vertexCount + v : v * vertexCount + u;
      }
    }
    const sorted = keys.subarray(0, count).sort();
    const Out = vertexCount > 65535 ? Uint32Array : Uint16Array;
    let edges = new Out(count * 2), written = 0;
    for (let i = 0; i < count; i++) {
      if (i && sorted[i] === sorted[i - 1]) continue;
      const key = sorted[i];
      const low = Math.floor(key / vertexCount);
      edges[written++] = low;
      edges[written++] = key - low * vertexCount;
    }
    return edges.slice(0, written);
  }

  // ---- Blender's polygons on the viewer's triangles ---------------------------------------------
  // The GLB the viewer draws has only triangles, split where normals or UVs differ, in the glTF
  // exporter's order. Blender's polygons come from the scene preview when it is the mesh itself
  // (`viewport_meshes` in scene_worker.py, `topology.inline`) or are fetched on demand
  // (polygon-store.js; `base` in older previews): every loop triangle by Blender vertex, a mask of
  // which of its sides are polygon boundaries, Blender's own counts. `bindPolygons` finds, by position, each viewer triangle's polygon and which of its
  // sides are real edges. The result is keyed by the viewer's own vertex indices, so it stays right
  // while vertices move (Edit Mode, an agent's live mesh update with the same triangles); a new
  // triangle list needs a new binding (rig-editor.js `polygonTopology`). Typed arrays and CSR
  // lists throughout: a 400k-vertex mesh binds in well under a second.

  // Lists keyed by a small integer, built in two passes (CSR): `add(key, value)` counts first,
  // then fills. {start, list}.
  function lists(size, each) {
    const start = new Uint32Array(size + 1);
    each((key) => { start[key + 1]++; });
    for (let k = 0; k < size; k++) start[k + 1] += start[k];
    const fill = start.slice(0, size), list = new Int32Array(start[size]);
    each((key, value) => { list[fill[key]++] = value; });
    return {start, list};
  }

  // An open-addressing table of integer triples (positions on a 1e-5 grid) to dense ids.
  function mix(h) {
    h ^= h >>> 16; h = Math.imul(h, 0x85EBCA6B); h ^= h >>> 13; h = Math.imul(h, 0xC2B2AE35); h ^= h >>> 16;
    return h >>> 0;
  }
  class Triples {
    constructor(capacity) {
      let size = 16; while (size < capacity * 2) size <<= 1;
      this.mask = size - 1;
      this.slots = new Int32Array(size).fill(-1);
      this.keys = new Float64Array(capacity * 3);
      this.count = 0;
    }
    slot(x, y, z) {
      let slot = mix(mix(mix(x | 0) ^ (y | 0)) ^ (z | 0) ^ (Math.floor(x / 4294967296) | 0)) & this.mask;
      for (;;) {
        const at = this.slots[slot];
        if (at < 0 || (this.keys[at*3] === x && this.keys[at*3+1] === y && this.keys[at*3+2] === z)) return slot;
        slot = (slot + 1) & this.mask;
      }
    }
    get(x, y, z) { return this.slots[this.slot(x, y, z)]; }
    add(x, y, z) {
      const slot = this.slot(x, y, z);
      if (this.slots[slot] >= 0) return this.slots[slot];
      const id = this.count++;
      this.keys[id*3] = x; this.keys[id*3+1] = y; this.keys[id*3+2] = z;
      this.slots[slot] = id;
      return id;
    }
  }

  // Whether pair (a, b), a < b, is in a CSR list keyed by the smaller end.
  function hasPair(pairs, a, b) {
    for (let k = pairs.start[a]; k < pairs.start[a + 1]; k++) if (pairs.list[k] === b) return true;
    return false;
  }

  // The sides of triangles (corner ids per triangle in `corners`, `count` ids), by smaller end:
  // {start, list (larger end), owner (triangle), side}. `keep(t, side)` filters.
  function sides(corners, count, keep) {
    const total = corners.length / 3;
    const each = visit => {
      for (let t = 0; t < total; t++) for (let side = 0; side < 3; side++) {
        const u = corners[t*3 + side], v = corners[t*3 + (side + 1) % 3];
        if (u === v || !keep(t, side)) continue;
        visit(u < v ? u : v, t * 3 + side);
      }
    };
    const csr = lists(count, each);
    const other = new Int32Array(csr.list.length);
    for (let k = 0; k < csr.list.length; k++) {
      const t = (csr.list[k] / 3) | 0, side = csr.list[k] % 3;
      const u = corners[t*3 + side], v = corners[t*3 + (side + 1) % 3];
      other[k] = u < v ? v : u;
    }
    return {start:csr.start, list:other, owner:csr.list};
  }

  // A mesh's polygons as typed arrays: {positions (x, y, z per Blender vertex, world space, Blender
  // axes), triangles (3 vertex ids each), masks (bit k: side k is a polygon edge), counts,
  // polygon_arities}. Fetched polygons (polygon-store.js) already are; a scene preview that is its
  // own polygon source (arrays of arrays) is converted once.
  const sourceCache = new WeakMap();
  function polygonSource(mesh) {
    if (!mesh) return null;
    if (mesh.positions && mesh.triangles && mesh.masks) return mesh;
    if (!Array.isArray(mesh.faces) || !Array.isArray(mesh.edge_masks) || !Array.isArray(mesh.vertices)) return null;
    const cached = sourceCache.get(mesh);
    if (cached) return cached;
    const positions = new Float64Array(mesh.vertices.length * 3), triangles = new Int32Array(mesh.faces.length * 3);
    const masks = new Uint8Array(mesh.faces.length);
    mesh.vertices.forEach((point, i) => { positions[i*3] = point[0]; positions[i*3+1] = point[1]; positions[i*3+2] = point[2]; });
    mesh.faces.forEach((face, t) => { triangles[t*3] = face[0]; triangles[t*3+1] = face[1]; triangles[t*3+2] = face[2]; masks[t] = mesh.edge_masks[t] ?? 7; });
    const source = {positions, triangles, masks, counts:mesh.counts, polygon_arities:mesh.polygon_arities};
    sourceCache.set(mesh, source);
    return source;
  }

  // A polygon source's polygons: per triangle its polygon id (triangles joined across sides that
  // are not boundaries), and Blender's counts. Cached on the source.
  const polygonCache = new WeakMap();
  function previewPolygons(mesh) {
    const source = polygonSource(mesh);
    if (!source) return null;
    const cached = polygonCache.get(source);
    if (cached) return cached;
    const corners = source.triangles, masks = source.masks, total = corners.length / 3;
    const vertices = source.positions.length / 3;
    const parent = new Int32Array(total);
    for (let t = 0; t < total; t++) parent[t] = t;
    const find = t => { while (parent[t] !== t) { parent[t] = parent[parent[t]]; t = parent[t]; } return t; };
    // Sides inside a polygon join the two triangles that share them.
    const inner = sides(corners, vertices, (t, side) => !(masks[t] & (1 << side)));
    const stamp = new Int32Array(vertices).fill(-1), first = new Int32Array(vertices);
    for (let u = 0; u < vertices; u++) {
      for (let k = inner.start[u]; k < inner.start[u + 1]; k++) {
        const v = inner.list[k], t = (inner.owner[k] / 3) | 0;
        if (stamp[v] !== u) { stamp[v] = u; first[v] = t; continue; }
        const x = find(first[v]), y = find(t);
        if (x !== y) parent[y] = x;
      }
    }
    const face = new Int32Array(total), id = new Int32Array(total).fill(-1);
    let polygons = 0;
    for (let t = 0; t < total; t++) { const root = find(t); if (id[root] < 0) id[root] = polygons++; face[t] = id[root]; }
    let counts = source.counts && Number.isFinite(source.counts.vertices) ? {...source.counts} : null;
    if (!counts) {
      // Older previews: count the boundary sides once each.
      const outer = sides(corners, vertices, (t, side) => !!(masks[t] & (1 << side)));
      stamp.fill(-1);
      let edges = 0;
      for (let u = 0; u < vertices; u++) for (let k = outer.start[u]; k < outer.start[u + 1]; k++) {
        if (stamp[outer.list[k]] !== u) { stamp[outer.list[k]] = u; edges++; }
      }
      counts = {vertices, edges, faces:polygons};
    }
    const result = {face, polygons, counts};
    polygonCache.set(source, result);
    return result;
  }

  // Whether a preview mesh is all triangles (its polygons are the triangles themselves).
  function allTriangles(mesh) {
    const arities = mesh?.polygon_arities;
    return !!arities && Object.keys(arities).every(arity => arity === '3' || !arities[arity]);
  }

  // Binds Blender's polygons to the viewer's triangles. `positions` (x, y, z per vertex) and
  // `triangles` (3 vertex indices each) are the node's primitives together, in its own space;
  // `matrix` (16 numbers, column-major) takes them to the viewer's world, which is Blender's world
  // in glTF axes. Returns {face (polygon per triangle, -1 for a degenerate one), mask (bit k: side
  // k is a real edge), corner (each triangle corner's Blender position id), polygons, counts}, or
  // null when the preview does not describe these triangles (another version of the mesh).
  function bindPolygons(positions, triangles, matrix, mesh) {
    const source = polygonSource(mesh), polygons = previewPolygons(source);
    if (!polygons) return null;
    const total = triangles.length / 3, sourceTriangles = source.triangles.length / 3;
    if (sourceTriangles < total) return null;
    // Source vertices on a 1e-5 grid (Blender world, Z up): one class per position.
    const points = source.positions, pointCount = points.length / 3;
    const table = new Triples(pointCount), vertexClass = new Int32Array(pointCount);
    for (let i = 0; i < pointCount; i++) {
      vertexClass[i] = table.add(Math.round(points[i*3] * 1e5), Math.round(points[i*3+1] * 1e5), Math.round(points[i*3+2] * 1e5));
    }
    const classCount = table.count;
    // Each viewer vertex's class: its world position in Blender axes on the same grid; one on a
    // rounding boundary (or moved by float error) lands a step or two off, so neighbours are tried.
    const e = matrix, n = positions.length / 3, classes = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const x = positions[i*3], y = positions[i*3+1], z = positions[i*3+2];
      const bx = (e[0]*x + e[4]*y + e[8]*z + e[12]) * 1e5, by = -(e[2]*x + e[6]*y + e[10]*z + e[14]) * 1e5, bz = (e[1]*x + e[5]*y + e[9]*z + e[13]) * 1e5;
      const rx = Math.round(bx), ry = Math.round(by), rz = Math.round(bz);
      let found = table.get(rx, ry, rz);
      if (found < 0) {
        let best = Infinity;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
          const c = table.get(rx + dx, ry + dy, rz + dz);
          if (c < 0) continue;
          const d = (rx + dx - bx) ** 2 + (ry + dy - by) ** 2 + (rz + dz - bz) ** 2;
          if (d < best) { best = d; found = c; }
        }
      }
      if (found < 0) return null;
      classes[i] = found;
    }
    // Blender's edges (the boundary sides) by position class, and each class's polygons. The
    // exporter may split an n-gon into other triangles than Blender's loop triangles, so a viewer
    // triangle is matched by its sides and the polygon holding all three corners, never whole.
    const previewCorners = new Int32Array(sourceTriangles * 3);
    for (let i = 0; i < previewCorners.length; i++) previewCorners[i] = vertexClass[source.triangles[i]];
    const edges = sides(previewCorners, classCount, (t, side) => !!(source.masks[t] & (1 << side)));
    const around = lists(classCount, visit => {
      for (let t = 0; t < sourceTriangles; t++) for (let k = 0; k < 3; k++) visit(previewCorners[t*3 + k], polygons.face[t]);
    });
    const holds = (c, f) => { for (let k = around.start[c]; k < around.start[c + 1]; k++) if (around.list[k] === f) return true; return false; };
    const face = new Int32Array(total), mask = new Uint8Array(total), corner = new Int32Array(total * 3);
    for (let t = 0; t < total; t++) {
      const a = classes[triangles[t*3]], b = classes[triangles[t*3+1]], c = classes[triangles[t*3+2]];
      corner[t*3] = a; corner[t*3+1] = b; corner[t*3+2] = c;
      if (a === b || b === c || a === c) { face[t] = -1; continue; }
      let f = -1;
      for (let k = around.start[a]; k < around.start[a + 1] && f < 0; k++) {
        const id = around.list[k];
        if (holds(b, id) && holds(c, id)) f = id;
      }
      if (f < 0) return null;
      face[t] = f;
      mask[t] = (hasPair(edges, a < b ? a : b, a < b ? b : a) ? 1 : 0) | (hasPair(edges, b < c ? b : c, b < c ? c : b) ? 2 : 0)
        | (hasPair(edges, c < a ? c : a, c < a ? a : c) ? 4 : 0);
    }
    return {face, mask, corner, classes:classCount, polygons:polygons.polygons, counts:polygons.counts};
  }

  // The triangles' polygon boundary edges, each Blender edge once, as vertex index pairs; `map`
  // (optional) renames the vertices first (Edit Mode's welded vertices). Without a binding, every
  // triangle side (a triangle-only mesh, whose polygons are its triangles).
  function boundaryEdges(binding, triangles, map = null, count = 0) {
    const total = triangles.length / 3;
    const name = map ? v => map[v] : v => v;
    // Dedupe by Blender position (a binding) or by vertex (none): smaller end, a stamp per neighbour.
    let ids = binding ? binding.corner : null, size = binding ? binding.classes : 0;
    if (!ids) {
      ids = new Int32Array(triangles.length);
      for (let i = 0; i < triangles.length; i++) { ids[i] = name(triangles[i]); size = Math.max(size, ids[i] + 1); }
      size = Math.max(size, count);
    }
    const keep = binding ? (t, side) => binding.face[t] >= 0 && !!(binding.mask[t] & (1 << side)) : () => true;
    const csr = sides(ids, size, keep), stamp = new Int32Array(size).fill(-1);
    const out = new Uint32Array(csr.list.length * 2);
    let written = 0;
    for (let u = 0; u < size; u++) for (let k = csr.start[u]; k < csr.start[u + 1]; k++) {
      const v = csr.list[k];
      if (stamp[v] === u) continue;
      stamp[v] = u;
      const t = (csr.owner[k] / 3) | 0, side = csr.owner[k] % 3;
      const a = name(triangles[t*3 + side]), b = name(triangles[t*3 + (side + 1) % 3]);
      if (a === b) continue;
      out[written++] = a; out[written++] = b;
    }
    return out.slice(0, written);
  }

  // Each polygon's triangles (CSR {start, list}), for selecting whole faces.
  function polygonTriangles(binding) {
    return lists(binding.polygons, visit => binding.face.forEach((f, t) => { if (f >= 0) visit(f, t); }));
  }

  const api = {meshCounts, counterText, uniqueEdges,
    polygonSource, previewPolygons, allTriangles, bindPolygons, boundaryEdges, polygonTriangles};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricTopology = api;
})(typeof window === 'undefined' ? globalThis : window);
