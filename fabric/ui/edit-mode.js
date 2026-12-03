// Edit Mode in the viewer, like Blender's Tab: the selected mesh's vertices, selected and moved
// one by one or together, with proportional editing. A confirmed move is one versioned vertex
// edit (scene_vertex_edit.py through user_ops.rs): the moved vertices' positions before the move
// and how far each went, nothing else, and one undo unit in the project's history.
//
// Keys (viewer focused): Tab enter/leave · 1/2/3 vertex/edge/face select · click, Shift+click,
// B then drag (box; Shift adds, Ctrl subtracts, Esc or right-click cancels) · C circle (drag paints,
// Shift or the middle button erases, as does Ctrl; wheel sizes it, Esc/Enter/right-click ends) · Alt+Z X-ray (selection reaches
// hidden vertices; without it only what the camera sees is picked, selection.js) · A all, Alt+A
// none · L linked under the pointer · G/R/S then X/Y/Z, typed
// numbers, Shift fine, Ctrl snap, Enter/click confirm, Esc/right-click cancel · O proportional,
// Shift+O falloff, Alt+O connected only, wheel or Page Up/Down radius while moving · N the median.
//
// The viewer's mesh is the GLB Blender exported: one Blender vertex is several viewer vertices
// where normals or UVs split it, always at the same position. Edit Mode welds them by position
// (`weld`), shows and moves the welded vertices and sends their exact positions, which is how
// Blender finds them again. Large meshes (150k–400k vertices) stay quick: welding is one hash
// pass over typed arrays, picking projects only to the screen, proportional distances use a
// spatial grid, and the vertices draw as one GPU point cloud.
(root => {
  // selection.js: loaded after this file in the page, required in tests.
  const Sel = () => root.FabricSelection ?? (typeof require !== 'undefined' ? require('./selection.js') : null);
  const Keys = () => root.FabricKeys ?? (typeof require !== 'undefined' ? require('./keys.js') : null);
  // Above this many vertices only the edges around the selection are drawn.
  const EDGE_LIMIT = 60_000;
  // Edge pairs of the editable vertices that pass `keep`, each once (a stamp per neighbour: no
  // hashing, so a 400k-vertex mesh lists its edges in milliseconds).
  function edgePairs(adj, keep) {
    const count = adj.start.length - 1, stamp = new Int32Array(count).fill(-1);
    let pairs = new Uint32Array(1024), size = 0;
    for (let v = 0; v < count; v++) {
      for (let k = adj.start[v]; k < adj.start[v+1]; k++) {
        const u = adj.list[k];
        if (u <= v || stamp[u] === v || !keep(v, u)) continue;
        stamp[u] = v;
        if (size + 2 > pairs.length) { const grown = new Uint32Array(pairs.length * 2); grown.set(pairs); pairs = grown; }
        pairs[size++] = v; pairs[size++] = u;
      }
    }
    return pairs.subarray(0, size);
  }
  const FALLOFFS = ['smooth', 'sphere', 'root', 'linear', 'sharp', 'constant'];
  const VIEW = {x:[1,0,0], y:[0,0,-1], z:[0,1,0]}; // Blender axis -> viewer direction

  // Blender's proportional falloff (transform_generics.c): t = 1 - distance/radius.
  function falloff(type, distance, radius) {
    if (!(radius > 0) || distance > radius) return 0;
    const t = Math.max(0, Math.min(1, 1 - distance / radius));
    switch (type) {
      case 'sharp': return t * t;
      case 'root': return Math.sqrt(t);
      case 'linear': return t;
      case 'constant': return 1;
      case 'sphere': return Math.sqrt(Math.max(0, 2 * t - t * t));
      default: return 3 * t * t - 2 * t * t * t; // smooth
    }
  }

  // murmur3's finalizer: float bits differ mostly in their high bits, which a plain product loses.
  function mix(h) {
    h ^= h >>> 16; h = Math.imul(h, 0x85EBCA6B); h ^= h >>> 13; h = Math.imul(h, 0xC2B2AE35); h ^= h >>> 16;
    return h >>> 0;
  }

  // Welds viewer vertices that share a position: {points (k*3), map (n -> welded), count k}.
  function weld(positions) {
    const n = positions.length / 3;
    const bits = new Uint32Array(positions.buffer, positions.byteOffset, n * 3);
    let size = 1; while (size < n * 2) size <<= 1;
    const table = new Int32Array(size).fill(-1);
    const map = new Uint32Array(n), first = new Uint32Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) {
      const a = bits[i*3], b = bits[i*3+1], c = bits[i*3+2];
      let slot = mix(mix(mix(a) ^ b) ^ c) & (size - 1);
      for (;;) {
        const at = table[slot];
        if (at < 0) { table[slot] = count; first[count] = i; map[i] = count++; break; }
        const j = first[at];
        if (bits[j*3] === a && bits[j*3+1] === b && bits[j*3+2] === c) { map[i] = at; break; }
        slot = (slot + 1) & (size - 1);
      }
    }
    const points = new Float32Array(count * 3);
    for (let w = 0; w < count; w++) points.set(positions.subarray(first[w]*3, first[w]*3+3), w*3);
    return {points, map, count};
  }

  // The editable vertices: viewer vertices at the same position (the weld) are one vertex only
  // when they are split copies of one Blender vertex, which always share a neighbouring position
  // (the seam or hard edge between them). Separate pieces that merely touch at a point stay
  // separate. Returns {points, map, count, near}: `near[v]` is a neighbouring editable vertex,
  // which tells Blender which of several vertices at one position is meant.
  function pieces(positions, triangles) {
    const position = weld(positions), n = positions.length / 3;
    // Each viewer vertex's neighbouring positions (CSR).
    const degree = new Uint32Array(n + 1);
    for (let t = 0; t < triangles.length; t += 3) for (let k = 0; k < 3; k++) degree[triangles[t+k]] += 2;
    const start = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) start[i+1] = start[i] + degree[i];
    const fill = start.slice(0, n), list = new Uint32Array(start[n]);
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t], b = triangles[t+1], c = triangles[t+2];
      list[fill[a]++] = position.map[b]; list[fill[a]++] = position.map[c];
      list[fill[b]++] = position.map[c]; list[fill[b]++] = position.map[a];
      list[fill[c]++] = position.map[a]; list[fill[c]++] = position.map[b];
    }
    const parent = new Uint32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    // Members of each position, and within one position, union copies that share a neighbour.
    const order = Array.from({length:n}, (_, i) => i).sort((a, b) => position.map[a] - position.map[b]);
    for (let g = 0; g < n;) {
      let end = g + 1;
      while (end < n && position.map[order[end]] === position.map[order[g]]) end++;
      if (end - g > 1) {
        const owner = new Map();
        for (let m = g; m < end; m++) {
          const v = order[m];
          for (let k = start[v]; k < start[v+1]; k++) {
            const seen = owner.get(list[k]);
            if (seen === undefined) owner.set(list[k], v);
            else { const x = find(seen), y = find(v); if (x !== y) parent[y] = x; }
          }
        }
      }
      g = end;
    }
    const id = new Int32Array(n).fill(-1), map = new Uint32Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) { const root = find(i); if (id[root] < 0) id[root] = count++; map[i] = id[root]; }
    const points = new Float32Array(count * 3);
    for (let i = 0; i < n; i++) points.set(positions.subarray(i*3, i*3+3), map[i]*3);
    const near = new Int32Array(count).fill(-1);
    for (let t = 0; t < triangles.length; t += 3) {
      const a = map[triangles[t]], b = map[triangles[t+1]], c = map[triangles[t+2]];
      if (near[a] < 0 && b !== a) near[a] = b;
      if (near[b] < 0 && c !== b) near[b] = c;
      if (near[c] < 0 && a !== c) near[c] = a;
    }
    return {points, map, count, near};
  }

  // Each viewer vertex's triangles (CSR), for normals.
  function incidence(triangles, count) {
    const start = new Uint32Array(count + 1);
    for (let i = 0; i < triangles.length; i++) start[triangles[i] + 1]++;
    for (let i = 0; i < count; i++) start[i+1] += start[i];
    const fill = start.slice(0, count), list = new Uint32Array(triangles.length);
    for (let i = 0; i < triangles.length; i++) list[fill[triangles[i]]++] = (i / 3) | 0;
    return {start, list};
  }

  // Recomputes the normals of `vertices` (viewer indices) from their triangles, area weighted,
  // as a split vertex shades: only the triangles it belongs to.
  function refreshNormals(positions, normals, triangles, incident, vertices) {
    for (const v of vertices) {
      let x = 0, y = 0, z = 0;
      for (let k = incident.start[v]; k < incident.start[v+1]; k++) {
        const t = incident.list[k] * 3, a = triangles[t]*3, b = triangles[t+1]*3, c = triangles[t+2]*3;
        const ux = positions[b]-positions[a], uy = positions[b+1]-positions[a+1], uz = positions[b+2]-positions[a+2];
        const wx = positions[c]-positions[a], wy = positions[c+1]-positions[a+1], wz = positions[c+2]-positions[a+2];
        x += uy*wz - uz*wy; y += uz*wx - ux*wz; z += ux*wy - uy*wx;
      }
      const length = Math.hypot(x, y, z);
      if (length > 0) { normals[v*3] = x/length; normals[v*3+1] = y/length; normals[v*3+2] = z/length; }
    }
  }

  // Welded neighbours from triangles (CSR): {start, list}.
  function adjacency(triangles, map, count) {
    const degree = new Uint32Array(count + 1);
    const pairs = [];
    for (let i = 0; i < triangles.length; i += 3) {
      const a = map[triangles[i]], b = map[triangles[i+1]], c = map[triangles[i+2]];
      for (const [p, q] of [[a,b],[b,c],[c,a]]) if (p !== q) { pairs.push(p, q); degree[p]++; degree[q]++; }
    }
    const start = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) start[i+1] = start[i] + degree[i];
    const fill = start.slice(0, count), list = new Uint32Array(start[count]);
    for (let i = 0; i < pairs.length; i += 2) { list[fill[pairs[i]]++] = pairs[i+1]; list[fill[pairs[i+1]]++] = pairs[i]; }
    return {start, list};
  }

  // Every welded vertex connected to `seeds`.
  function linked(adj, seeds) {
    const seen = new Uint8Array(adj.start.length - 1), stack = [...seeds];
    for (const seed of seeds) seen[seed] = 1;
    while (stack.length) {
      const v = stack.pop();
      for (let k = adj.start[v]; k < adj.start[v+1]; k++) {
        const u = adj.list[k];
        if (!seen[u]) { seen[u] = 1; stack.push(u); }
      }
    }
    return seen;
  }

  // A uniform grid over the points for radius queries.
  class Grid {
    constructor(points, cell) {
      this.points = points; this.cell = cell > 0 ? cell : 1; this.cells = new Map();
      for (let i = 0; i < points.length / 3; i++) {
        const key = this.key(points[i*3], points[i*3+1], points[i*3+2]);
        let bucket = this.cells.get(key);
        if (!bucket) this.cells.set(key, bucket = []);
        bucket.push(i);
      }
    }
    // A number per cell (cells that share one are told apart by the distance check).
    static cellKey(i, j, k) { return ((Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) >>> 0); }
    key(x, y, z) { return Grid.cellKey(Math.floor(x/this.cell), Math.floor(y/this.cell), Math.floor(z/this.cell)); }
    near(x, y, z, radius, visit) {
      const r = Math.ceil(radius / this.cell), cx = Math.floor(x/this.cell), cy = Math.floor(y/this.cell), cz = Math.floor(z/this.cell);
      const seen = new Set();
      for (let i = cx-r; i <= cx+r; i++) for (let j = cy-r; j <= cy+r; j++) for (let k = cz-r; k <= cz+r; k++) {
        const key = Grid.cellKey(i, j, k);
        if (seen.has(key)) continue;
        seen.add(key);
        const bucket = this.cells.get(key);
        if (bucket) for (let b = 0; b < bucket.length; b++) visit(bucket[b]);
      }
    }
  }

  // Proportional weights: 1 for selected vertices, the falloff of the distance to the nearest
  // selected one within `radius` (along edges when `connected`), else 0. Points in world space.
  function weights(points, selected, radius, type, {connected = false, adj = null, grid = null} = {}) {
    const count = points.length / 3, result = new Float32Array(count), distance = new Float32Array(count).fill(Infinity);
    const seeds = [];
    for (let i = 0; i < count; i++) if (selected[i]) { result[i] = 1; distance[i] = 0; seeds.push(i); }
    if (!(radius > 0) || !seeds.length) return result;
    const gap = (a, b) => Math.hypot(points[a*3]-points[b*3], points[a*3+1]-points[b*3+1], points[a*3+2]-points[b*3+2]);
    if (connected && adj) {
      // Dijkstra along edges, bounded by the radius.
      const heap = seeds.map(seed => [0, seed]);
      const push = item => { heap.push(item); let i = heap.length-1; while (i && heap[(i-1)>>1][0] > heap[i][0]) { [heap[i], heap[(i-1)>>1]] = [heap[(i-1)>>1], heap[i]]; i = (i-1)>>1; } };
      const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2*i+1, r = l+1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
      while (heap.length) {
        const [d, v] = pop();
        if (d > distance[v]) continue;
        for (let k = adj.start[v]; k < adj.start[v+1]; k++) {
          const u = adj.list[k], next = d + gap(v, u);
          if (next < distance[u] && next <= radius) { distance[u] = next; push([next, u]); }
        }
      }
    } else {
      const index = grid ?? new Grid(points, radius);
      for (const seed of seeds) {
        index.near(points[seed*3], points[seed*3+1], points[seed*3+2], radius, u => {
          const d = gap(seed, u);
          if (d < distance[u]) distance[u] = d;
        });
      }
    }
    for (let i = 0; i < count; i++) if (!selected[i] && distance[i] <= radius) result[i] = falloff(type, distance[i], radius);
    return result;
  }

  // The nearest projected vertex within `pixels` of (x, y) that passes `keep`, or -1.
  // `screen`: x,y per vertex (NaN behind the camera).
  function nearest(screen, x, y, pixels = 12, keep = null) {
    let best = -1, bestDistance = pixels * pixels;
    for (let i = 0; i < screen.length / 2; i++) {
      const dx = screen[i*2] - x, dy = screen[i*2+1] - y, d = dx*dx + dy*dy;
      if (d <= bestDistance && (!keep || keep(i))) { bestDistance = d; best = i; }
    }
    return best;
  }

  function inBox(screen, {left, top, right, bottom}) {
    const hits = [];
    for (let i = 0; i < screen.length / 2; i++) {
      const x = screen[i*2], y = screen[i*2+1];
      if (x >= left && x <= right && y >= top && y <= bottom) hits.push(i);
    }
    return hits;
  }

  function base64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }
  const packed = floats => 'r:' + base64(new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength));

  // Edge pairs as an index buffer (edgePairs lists each once already).
  const dedupe = pairs => Uint32Array.from(pairs);
  // topology.js: loaded before this file in the page, required in tests.
  const Topo = () => root.FabricTopology ?? (typeof require !== 'undefined' ? require('./topology.js') : null);

  // Blender's polygons on Edit Mode's welded vertices, from the viewer's polygon topology
  // (rig-editor.js polygonTopology): {state, edges (welded pairs, Blender's edges only), face
  // (polygon per triangle), members (each polygon's welded vertices, CSR), adj (neighbours along
  // real edges, CSR), counts}. All-triangle meshes use their triangles; 'unknown' draws triangles.
  function polygonsOf(topology, triangles, welded) {
    const state = topology?.state ?? 'unknown';
    if (state !== 'polygons') return {state, counts:topology?.counts ?? null, source:topology ?? null};
    const T = Topo(), {binding} = topology;
    const edges = T.boundaryEdges(binding, triangles, welded.map);
    // Each polygon's welded vertices once.
    const count = binding.polygons, stamp = new Int32Array(welded.count).fill(-1);
    const start = new Uint32Array(count + 1), byFace = T.polygonTriangles(binding);
    const list = [];
    for (let f = 0; f < count; f++) {
      for (let k = byFace.start[f]; k < byFace.start[f + 1]; k++) {
        const t = byFace.list[k];
        for (let c = 0; c < 3; c++) { const v = welded.map[triangles[t*3 + c]]; if (stamp[v] !== f) { stamp[v] = f; list.push(v); } }
      }
      start[f + 1] = list.length;
    }
    // Neighbours along real edges (CSR), for edge select.
    const degree = new Uint32Array(welded.count + 1);
    for (let i = 0; i < edges.length; i++) degree[edges[i] + 1]++;
    for (let v = 0; v < welded.count; v++) degree[v + 1] += degree[v];
    const fill = degree.slice(0, welded.count), around = new Uint32Array(edges.length);
    for (let i = 0; i < edges.length; i += 2) { around[fill[edges[i]]++] = edges[i+1]; around[fill[edges[i+1]]++] = edges[i]; }
    return {state, edges, face:binding.face, members:{start, list:Uint32Array.from(list)}, adj:{start:degree, list:around},
      counts:topology.counts, source:topology};
  }

  // The edit for a confirmed move: only vertices that moved, their positions before (mesh space,
  // glTF axes, exactly as exported) and their deltas. Null when nothing moved.
  function vertexEdit(name, before, after, near = null) {
    const moved = [];
    for (let i = 0; i < before.length / 3; i++) {
      if (before[i*3] !== after[i*3] || before[i*3+1] !== after[i*3+1] || before[i*3+2] !== after[i*3+2]) moved.push(i);
    }
    if (!moved.length) return null;
    const from = new Float32Array(moved.length * 3), delta = new Float32Array(moved.length * 3);
    // A neighbour's position before the move: which vertex is meant when pieces share a position.
    const beside = near ? new Float32Array(moved.length * 3) : null;
    moved.forEach((v, k) => {
      for (let c = 0; c < 3; c++) { from[k*3+c] = before[v*3+c]; delta[k*3+c] = after[v*3+c] - before[v*3+c]; }
      if (beside) { const u = near[v] >= 0 ? near[v] : v; for (let c = 0; c < 3; c++) beside[k*3+c] = before[u*3+c]; }
    });
    const edit = {name, action:'vertices', count:moved.length, from:packed(from), delta:packed(delta)};
    if (beside) edit.near = packed(beside);
    return edit;
  }

  // A selection sends at most this many vertex positions (about 3 MB).
  const PAYLOAD_LIMIT = 250_000;
  const boxOf = (a, b) => ({left:Math.min(a.x, b.x), right:Math.max(a.x, b.x), top:Math.min(a.y, b.y), bottom:Math.max(a.y, b.y)});

  // ---------------------------------------------------------------------------------------------
  // How a vertex is drawn: sizes in screen pixels (the same at any zoom), a core and a ring that
  // contrasts with it, so a vertex reads on light and dark themes and on dark textures alike.
  // Unselected vertices are small and muted; hovered ones light up; selected ones are larger and
  // in the accent colour; the active one (the last clicked) is larger still, white ringed in accent.
  const VERTEX_STYLES = {
    idle:{size:5, tint:[.62, .62, .62], ring:[.06, .06, .06]},
    hover:{size:9, tint:[1, .86, .6], ring:[.08, .08, .08]},
    selected:{size:9, tint:[1, .66, .16], ring:[.08, .08, .08]},
    active:{size:12, tint:[1, 1, 1], ring:[1, .55, .05]},
  };
  function vertexStyle({selected = false, active = false, hover = false} = {}) {
    return VERTEX_STYLES[active && selected ? 'active' : selected ? 'selected' : hover ? 'hover' : 'idle'];
  }

  // Round points, sized in pixels, with a ring about 1.25 px wide (2.5 px on the active vertex).
  function pointMaterial(THREE, pixelRatio = 1) {
    return new THREE.ShaderMaterial({
      uniforms:{pixelRatio:{value:pixelRatio}},
      vertexShader:`attribute float size; attribute vec3 tint; attribute vec3 ring;
        uniform float pixelRatio; varying vec3 vTint; varying vec3 vRing; varying float vSize;
        void main() {
          vTint = tint; vRing = ring; vSize = size * pixelRatio;
          // A flat sprite at the surface would be half buried in it: draw it a hair nearer the camera.
          vec4 view = modelViewMatrix * vec4(position, 1.0);
          view.xyz *= 0.996;
          gl_Position = projectionMatrix * view;
          gl_PointSize = vSize;
        }`,
      fragmentShader:`varying vec3 vTint; varying vec3 vRing; varying float vSize;
        void main() {
          float r = length(gl_PointCoord * 2.0 - 1.0);
          if (r > 1.0) discard;
          gl_FragColor = vec4(r > 1.0 - (vSize > 10.0 ? 5.0 : 2.5) / max(vSize, 1.0) ? vRing : vTint, 1.0);
        }`,
      depthTest:true,
    });
  }

  // Selected edges: drawn over the wire in the accent colour.
  const EDGE_COLOR = 0x111111, SELECTED_EDGE_COLOR = 0xffa928;
  const TOOLS = ['select', 'translate', 'rotate', 'scale'];

  // ---------------------------------------------------------------------------------------------
  // Keeping the user's moves and the agent's changes both (rig-editor.js holds an agent's version
  // of the mesh being edited until the user leaves Edit Mode; user_ops.rs applies waiting moves on
  // top of the agent's version, by position, and reports one that no longer fits).
  //
  // Each confirmed move is logged in viewer vertices (`raw`: the GLB's own, split copies and all):
  // their indices, positions before and after, and the mesh's topology (vertex count and triangle
  // list). When a new version of the mesh arrives (the agent's, a checkpoint, the held one released),
  // each move still open is checked against it:
  //   - its vertices are where the move put them: the version has it (done);
  //   - they are where the move found them: not applied yet, so it is shown on the new version;
  //   - elsewhere (the agent moved them too): the move's offsets apply on top of the agent's
  //     positions, and when Blender reported it could not place the move, it is sent again from
  //     there (a re-based move, never twice: only after Blender's failure);
  //   - another topology: matched by position; vertices that are gone make the move "lost", which
  //     the user can re-apply (nearest vertices) or discard. Nothing is dropped silently.
  const SAME = 1e-5;

  // A key for a mesh's topology: vertex count and the triangle list (FNV-1a).
  function topologyKey(count, triangles) {
    let hash = 0x811C9DC5;
    for (let i = 0; i < triangles.length; i++) {
      hash ^= triangles[i]; hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return count + ':' + triangles.length + ':' + hash.toString(16);
  }

  // The node's primitives as one geometry: positions, triangles (offset per primitive), topology.
  function rawGeometry(primitives) {
    const count = primitives.reduce((sum, mesh) => sum + mesh.geometry.attributes.position.count, 0);
    const positions = new Float32Array(count * 3), triangles = [];
    let offset = 0;
    for (const mesh of primitives) {
      const position = mesh.geometry.attributes.position, index = mesh.geometry.index?.array;
      positions.set(position.array.subarray(0, position.count * 3), offset * 3);
      if (index) for (let i = 0; i < index.length; i++) triangles.push(index[i] + offset);
      else for (let i = 0; i < position.count; i++) triangles.push(i + offset);
      offset += position.count;
    }
    const list = Uint32Array.from(triangles);
    return {positions, triangles:list, topology:topologyKey(count, list)};
  }

  // Finds vertices by position within `tolerance`: lookup(x, y, z) -> index or -1 (nearest).
  function positionIndex(positions, tolerance = SAME) {
    const cell = Math.max(tolerance * 4, 1e-9), table = new Map();
    const key = (x, y, z) => Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell);
    for (let i = 0; i < positions.length / 3; i++) {
      const k = key(positions[i*3], positions[i*3+1], positions[i*3+2]);
      const list = table.get(k);
      if (list) list.push(i); else table.set(k, [i]);
    }
    return (x, y, z) => {
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let best = -1, bestDistance = tolerance * tolerance;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        for (const i of table.get((cx+a) + ',' + (cy+b) + ',' + (cz+c)) ?? []) {
          const dx = positions[i*3] - x, dy = positions[i*3+1] - y, dz = positions[i*3+2] - z, d = dx*dx + dy*dy + dz*dz;
          if (d <= bestDistance) { bestDistance = d; best = i; }
        }
      }
      return best;
    };
  }

  const close = (a, ai, b, bi, tolerance = SAME) =>
    Math.abs(a[ai] - b[bi]) <= tolerance && Math.abs(a[ai+1] - b[bi+1]) <= tolerance && Math.abs(a[ai+2] - b[bi+2]) <= tolerance;

  // A logged move against a new version of its mesh (`geometry`: rawGeometry). Returns
  //   {state:'done'} the version has the move;
  //   {state:'apply', raw, base, target, conflict} where the move goes on this version: `base` the
  //     version's positions there, `target` the move's result on it (`conflict`: the agent moved
  //     those vertices as well, so Blender's position match will not find them);
  //   {state:'lost', missing} vertices of the move are not in this version.
  function reconcile(entry, geometry, tolerance = SAME) {
    const {positions} = geometry;
    let raw = entry.raw;
    if (geometry.topology !== entry.topology) {
      // Another topology: the moved vertices by where they were (or where the move put them).
      const find = positionIndex(positions, tolerance);
      const mapped = new Uint32Array(raw.length);
      let missing = 0;
      for (let k = 0; k < raw.length; k++) {
        let at = find(entry.before[k*3], entry.before[k*3+1], entry.before[k*3+2]);
        if (at < 0) at = find(entry.after[k*3], entry.after[k*3+1], entry.after[k*3+2]);
        if (at < 0) missing++; else mapped[k] = at;
      }
      if (missing) return {state:'lost', missing};
      raw = mapped;
    }
    let included = true, untouched = true;
    const base = new Float32Array(raw.length * 3), target = new Float32Array(raw.length * 3);
    for (let k = 0; k < raw.length; k++) {
      const r = raw[k] * 3;
      if (r + 2 >= positions.length) return {state:'lost', missing:raw.length - k};
      if (!close(positions, r, entry.after, k*3, tolerance)) included = false;
      if (!close(positions, r, entry.before, k*3, tolerance)) untouched = false;
      for (let c = 0; c < 3; c++) {
        base[k*3+c] = positions[r+c];
        target[k*3+c] = positions[r+c] + entry.after[k*3+c] - entry.before[k*3+c];
      }
    }
    if (included) return {state:'done'};
    return {state:'apply', raw, base, target, conflict:!untouched};
  }

  // The move found by nearest vertices within `radius` (the user's "Re-apply" of a lost move).
  function nearestPlacement(entry, geometry, radius) {
    const find = positionIndex(geometry.positions, radius), raw = new Uint32Array(entry.raw.length);
    let placed = 0;
    for (let k = 0; k < raw.length; k++) {
      const at = find(entry.before[k*3], entry.before[k*3+1], entry.before[k*3+2]);
      raw[k] = at < 0 ? 0xFFFFFFFF : at;
      if (at >= 0) placed++;
    }
    if (!placed) return null;
    const keep = [...raw.keys()].filter(k => raw[k] !== 0xFFFFFFFF);
    const pick = (array) => Float32Array.from(keep.flatMap(k => [array[k*3], array[k*3+1], array[k*3+2]]));
    return {...entry, raw:Uint32Array.from(keep.map(k => raw[k])), before:pick(entry.before), after:pick(entry.after),
      topology:geometry.topology, placed, total:entry.raw.length};
  }

  // The vertex edit for Blender that moves `raw` vertices of `geometry` to `target` (viewer
  // positions): welded as Edit Mode welds, from the version's own positions.
  function editFor(name, geometry, raw, target) {
    const welded = pieces(geometry.positions, geometry.triangles);
    const after = welded.points.slice();
    for (let k = 0; k < raw.length; k++) {
      const w = welded.map[raw[k]];
      after[w*3] = target[k*3]; after[w*3+1] = target[k*3+1]; after[w*3+2] = target[k*3+2];
    }
    return vertexEdit(name, welded.points, after, welded.near);
  }

  // The selection on a new version: by viewer index when the topology is the same, else by
  // position; vertices that are gone drop out. `state`: {topology, positions (one per selected), raw}.
  function mapSelection(state, geometry, welded, tolerance = SAME) {
    const selected = new Uint8Array(welded.count);
    if (!state?.raw?.length) return selected;
    if (state.topology === geometry.topology) {
      for (const r of state.raw) if (r < welded.map.length) selected[welded.map[r]] = 1;
      return selected;
    }
    const find = positionIndex(geometry.positions, tolerance);
    for (let k = 0; k < state.raw.length; k++) {
      const at = find(state.positions[k*3], state.positions[k*3+1], state.positions[k*3+2]);
      if (at >= 0) selected[welded.map[at]] = 1;
    }
    return selected;
  }

  // ---------------------------------------------------------------------------------------------
  // The controller

  class EditMode {
    // editor: the viewer (rig-editor.js); onEdit(name, edit) saves a confirmed move.
    constructor(editor, {onEdit = null, document:doc = globalThis.document} = {}) {
      Object.assign(this, {editor, onEdit, doc});
      this.active = null;
      this.selectMode = 'vertex';
      // The active tool, as in Blender's toolbar: Select shows no gizmo (G, R and S still move the
      // selection); Move, Rotate or Scale puts their handles on it. Edit Mode starts on Select.
      this.tool = 'select';
      this.hover = -1;
      this.proportional = {on:false, type:'smooth', radius:0, connected:false};
      this.modal = null;
      // B or C: {kind:'box'|'circle', ...} until the box is drawn or the circle put away.
      this.picking = null;
      this.circleRadius = 40;
      // The toolbar's box tool: a plain drag draws a box.
      this.boxTool = false;
      // Each mesh's selection when Edit Mode left it, as Blender keeps it: back on the next Tab.
      this.remembered = new Map();
      // Confirmed moves not yet known to be in the scene the viewer shows (see reconcile).
      this.log = [];
      this.entries = new WeakMap();
      // The 3D view takes focus (a click, the toolbar's buttons), so Tab reaches Edit Mode instead
      // of moving the browser's focus to the next control (WebView2 does that by default).
      if (editor.canvas?.setAttribute && !editor.canvas.hasAttribute?.('tabindex')) {
        editor.canvas.setAttribute('tabindex', '-1');
        editor.canvas.style && (editor.canvas.style.outline = 'none');
      }
      if (globalThis.addEventListener) {
        globalThis.addEventListener('keydown', event => this.key(event), true);
        globalThis.addEventListener('pointerdown', event => this.pointer(event, 'down'), true);
        globalThis.addEventListener('pointermove', event => this.pointer(event, 'move'), true);
        globalThis.addEventListener('pointerup', event => this.pointer(event, 'up'), true);
        globalThis.addEventListener('wheel', event => this.wheel(event), {capture:true, passive:false});
        // A right-click that cancelled a box or ended a circle opens no menu.
        globalThis.addEventListener('contextmenu', event => {
          if (this.quietMenu) { this.quietMenu = false; event.preventDefault(); event.stopImmediatePropagation(); }
        }, true);
      }
    }

    focused() {
      const active = this.doc?.activeElement, canvas = this.editor.canvas;
      return !!canvas && (!active || active === this.doc.body || active === canvas || canvas.contains?.(active)
        || active?.closest?.('.rig-layer, [data-rig-layer]'));
    }

    // The node and its primitives for a mesh name, or null (missing, skinned or empty).
    find(name) {
      let node = null;
      this.editor.model?.traverse(object => { if (!node && object.userData.fabricNode === name && object.userData.fabricMeshNode) node = object; });
      if (!node) return null;
      const primitives = node.isMesh ? [node] : node.children.filter(child => child.isMesh && !child.userData.fabricNode);
      if (!primitives.length || primitives.some(mesh => mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length)) return null;
      return {node, primitives};
    }

    // Enters Edit Mode on `name` (the selected mesh). Returns '' or why not.
    enter(name) {
      const {THREE} = this.editor;
      const found = name && this.find(name);
      if (!found) return name ? 'Edit Mode needs a mesh that is not rigged.' : 'Select a mesh first.';
      const {node, primitives} = found;
      // All primitives of a node share its space: weld them together.
      const parts = primitives.map(mesh => mesh.geometry.attributes.position.array);
      const total = parts.reduce((sum, array) => sum + array.length, 0);
      const all = new Float32Array(total);
      let offset = 0;
      for (const array of parts) { all.set(array, offset); offset += array.length; }
      const triangles = [];
      offset = 0;
      for (const mesh of primitives) {
        const index = mesh.geometry.index?.array, count = mesh.geometry.attributes.position.count;
        if (index) for (let i = 0; i < index.length; i++) triangles.push(index[i] + offset);
        else for (let i = 0; i < count; i++) triangles.push(i + offset);
        offset += count;
      }
      const welded = pieces(all, Uint32Array.from(triangles));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(welded.points.slice(), 3));
      geometry.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(welded.count * 3), 3));
      geometry.setAttribute('ring', new THREE.BufferAttribute(new Float32Array(welded.count * 3), 3));
      geometry.setAttribute('size', new THREE.BufferAttribute(new Float32Array(welded.count), 1));
      const ratio = this.editor.renderer?.getPixelRatio?.() ?? globalThis.devicePixelRatio ?? 1;
      const points = new THREE.Points(geometry, pointMaterial(THREE, ratio));
      points.renderOrder = 20;
      points.userData.fabricEditOverlay = true;
      node.add(points);
      const list = Uint32Array.from(triangles);
      this.active = {name, node, primitives, welded, original:welded.points.slice(), current:welded.points.slice(),
        triangles:list, adj:null, selected:new Uint8Array(welded.count), points, incident:null, last:-1,
        topology:topologyKey(all.length / 3, list)};
      this.syncPolygons();
      this.tool = 'select';
      this.hover = -1;
      // The object's gizmo rests in Edit Mode (transform-gizmo.js sync); on Select no handles show.
      this.editor.gizmo?.sync?.();
      const kept = this.remembered.get(name);
      if (kept?.length === welded.count) this.active.selected.set(kept);
      this.overlays();
      this.paint();
      this.editor.onEditMode?.(true, name);
      this.editor.render();
      return '';
    }

    // The gizmo's handles on the selection (a proxy at its median), like the object gizmo's.
    handlesFor() {
      const Controls = globalThis.FabricThree?.TransformControls;
      if (this.handles || !Controls || !this.editor.canvas?.addEventListener) return this.handles ?? null;
      const {THREE} = this.editor;
      const controls = this.handles = new Controls(this.editor.camera, this.editor.canvas);
      controls.setSpace('world');
      this.handleHelper = controls.getHelper();
      this.editor.world.add(this.handleHelper);
      this.proxy = new THREE.Object3D();
      this.editor.world.add(this.proxy);
      controls.addEventListener('change', () => this.editor.render());
      controls.addEventListener('dragging-changed', event => {
        if (this.editor.controls) this.editor.controls.enabled = !event.value && !this.editor.previewCamera;
      });
      controls.addEventListener('mouseDown', () => {
        if (!this.begin('handles')) return;
        this.proxy.updateMatrixWorld(true);
        this.modal.handleStart = this.proxy.matrixWorld.clone().invert();
      });
      controls.addEventListener('objectChange', () => { if (this.modal?.handleStart) this.update(); });
      controls.addEventListener('mouseUp', () => { if (this.modal?.handleStart) this.finish(true); this.placeHandles(); });
      return controls;
    }

    placeHandles() {
      const controls = this.handlesFor();
      if (!controls) return;
      const median = this.active && !this.modal && this.tool !== 'select' && this.median();
      if (!median) { controls.detach(); return; }
      this.proxy.position.copy(this.editor.world.worldToLocal(median.world.clone()));
      this.proxy.quaternion.identity();
      this.proxy.scale.set(1, 1, 1);
      this.proxy.updateMatrixWorld(true);
      controls.setMode(this.tool);
      controls.attach(this.proxy);
    }

    // Edges (all of them on meshes up to EDGE_LIMIT vertices, else those around the selection)
    // and, in face select, the selected faces: drawn from the points' own positions.
    overlays() {
      const {THREE} = this.editor, active = this.active;
      const position = active.points.geometry.attributes.position;
      if (!active.edges) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', position);
        active.edges = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({color:EDGE_COLOR, transparent:true, opacity:.55, depthTest:true}));
        active.edges.renderOrder = 19;
        active.edges.frustumCulled = false;
        const chosen = new THREE.BufferGeometry();
        chosen.setAttribute('position', position);
        active.chosenEdges = new THREE.LineSegments(chosen, new THREE.LineBasicMaterial({color:SELECTED_EDGE_COLOR, depthTest:true}));
        active.chosenEdges.renderOrder = 20;
        active.chosenEdges.frustumCulled = false;
        active.node.add(active.chosenEdges);
        const faces = new THREE.BufferGeometry();
        faces.setAttribute('position', position);
        active.faces = new THREE.Mesh(faces, new THREE.MeshBasicMaterial({color:0xffa928, transparent:true, opacity:.35,
          side:THREE.DoubleSide, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1}));
        active.faces.renderOrder = 18;
        active.faces.frustumCulled = false;
        active.node.add(active.edges, active.faces);
      }
      // Blender's edges and polygons (polygonsOf): quads and n-gons show without their diagonals.
      this.syncPolygons();
      const selected = active.selected, all = active.welded.count <= EDGE_LIMIT, polygons = active.polygons;
      active.allEdges ??= all ? this.realEdges(() => true) : null;
      // On a large mesh, the edges around the selection; around a very large one the points say enough.
      const around = !all && this.selectedCount() + (active.weights ? EDGE_LIMIT : 0) <= EDGE_LIMIT * 2;
      const shown = all ? active.allEdges : around ? this.realEdges((v, u) => selected[v] || selected[u] || active.weights?.[v] > 0 || active.weights?.[u] > 0) : new Uint32Array(0);
      active.edges.geometry.setIndex(new THREE.BufferAttribute(shown, 1));
      const chosen = this.realEdges((v, u) => selected[v] && selected[u]);
      active.chosenEdges.geometry.setIndex(new THREE.BufferAttribute(chosen, 1));
      active.chosenEdges.visible = chosen.length > 0;
      const map = active.welded.map, tri = active.triangles;
      let picked = new Uint32Array(0);
      if (this.selectMode === 'face') {
        // A face is selected when all its vertices are (Blender's rule): a quad's two triangles together.
        const whole = polygons?.state === 'polygons' ? new Uint8Array(polygons.members.start.length - 1) : null;
        if (whole) this.eachFace((f, members) => { whole[f] = members.every(v => selected[v]) ? 1 : 0; });
        picked = new Uint32Array(tri.length);
        let size = 0;
        for (let t = 0; t < tri.length; t += 3) {
          const a = map[tri[t]], b = map[tri[t+1]], c = map[tri[t+2]];
          if (whole ? polygons.face[t / 3] >= 0 && whole[polygons.face[t / 3]] : selected[a] && selected[b] && selected[c]) {
            picked[size++] = a; picked[size++] = b; picked[size++] = c;
          }
        }
        picked = picked.slice(0, size);
      }
      active.faces.geometry.setIndex(new THREE.BufferAttribute(picked, 1));
      active.faces.visible = picked.length > 0;
    }

    // `quiet`: the same mesh is entered again at once (its geometry changed under it), so the app
    // and the viewer's held changes are not told Edit Mode ended.
    leave({quiet = false} = {}) {
      if (!this.active) return;
      if (this.modal) this.finish(false);
      this.stopPicking();
      this.remembered.set(this.active.name, this.active.selected.slice());
      this.handles?.detach();
      for (const overlay of [this.active.edges, this.active.chosenEdges, this.active.faces]) {
        if (!overlay) continue;
        this.active.node.remove(overlay);
        overlay.geometry.setIndex(null);
        overlay.material.dispose();
      }
      this.active.node.remove(this.active.points);
      this.active.points.geometry.dispose();
      this.active.points.material.dispose?.();
      this.active = null;
      this.hover = -1;
      this.editor.gizmo?.sync?.();
      if (quiet) return;
      this.editor.onEditMode?.(false, null);
      // A change the agent made to this mesh meanwhile applies now (rig-editor.js).
      this.editor.afterEditMode?.();
      this.editor.render();
    }

    // What to keep across a new version of the mesh: the selection (viewer indices and positions),
    // the select mode. Proportional editing, its radius and the camera are untouched anyway.
    keep() {
      const active = this.active;
      if (!active) return null;
      const raw = [], positions = [], seen = new Uint8Array(active.welded.count), map = active.welded.map;
      for (let r = 0; r < map.length; r++) {
        const w = map[r];
        if (!active.selected[w] || seen[w]) continue;
        seen[w] = 1;
        raw.push(r);
        positions.push(active.current[w*3], active.current[w*3+1], active.current[w*3+2]);
      }
      return {name:active.name, topology:active.topology, raw, positions:Float32Array.from(positions)};
    }

    // Enters the mesh again after its geometry changed, with the kept selection mapped onto it.
    rebind(state) {
      if (!state) return '';
      if (this.active) this.leave({quiet:true});
      const reason = this.enter(state.name);
      if (reason) { this.editor.onEditMode?.(false, null, reason); return reason; }
      const geometry = rawGeometry(this.active.primitives);
      this.active.selected = mapSelection(state, geometry, this.active.welded);
      this.paint();
      this.editor.onEditMode?.(true, this.active.name);
      this.editor.render();
      return '';
    }

    // The log entry a sent edit belongs to (the app hears Blender's answer per edit).
    entry(edit) {
      return this.entries.get(edit) ?? null;
    }

    track(edit, entry) {
      if (edit && entry) { entry.edit = edit; this.entries.set(edit, entry); }
    }

    // Entries still open for a mesh, oldest first.
    open(name) {
      const scene = this.editor.options?.sceneKey ?? null;
      return this.log.filter(entry => entry.name === name && entry.state !== 'done' && (entry.scene ?? null) === scene);
    }

    settle(entry, state) {
      entry.state = state;
      if (state === 'done') this.log = this.log.filter(item => item !== entry);
    }

    // Keeps the polygons in step with the viewer's (a new scene preview binds them, a new mesh
    // version enters again). True when they changed.
    syncPolygons() {
      const active = this.active;
      if (!active) return false;
      const topology = this.editor.polygonTopology?.(active.name) ?? null;
      if (active.polygons && active.polygons.source === topology) return false;
      active.polygons = polygonsOf(topology, active.triangles, active.welded);
      active.allEdges = null;
      return true;
    }

    // The real edges as welded pairs: Blender's edges when its polygons are known, else every
    // triangle side.
    realEdges(keep) {
      const polygons = this.active.polygons;
      if (polygons?.state !== 'polygons') return dedupe(edgePairs(this.adjacency(), keep));
      const edges = polygons.edges, out = new Uint32Array(edges.length);
      let size = 0;
      for (let i = 0; i < edges.length; i += 2) if (keep(edges[i], edges[i+1])) { out[size++] = edges[i]; out[size++] = edges[i+1]; }
      return out.slice(0, size);
    }

    // The faces in the current topology: Blender's polygons, or the triangles. `visit(f, members)`
    // with each face's welded vertices.
    eachFace(visit) {
      const active = this.active, polygons = active.polygons;
      if (polygons?.state === 'polygons') {
        const {start, list} = polygons.members;
        for (let f = 0; f + 1 < start.length; f++) visit(f, list.subarray(start[f], start[f + 1]));
        return;
      }
      const tri = active.triangles, map = active.welded.map, members = new Uint32Array(3);
      for (let t = 0; t < tri.length; t += 3) {
        members[0] = map[tri[t]]; members[1] = map[tri[t+1]]; members[2] = map[tri[t+2]];
        visit(t / 3, members);
      }
    }

    // Edit Mode's counts as Blender's statistics show them: {vertices, edges, faces} each
    // {selected, total}; faces and edges count whole polygons and real edges only.
    stats() {
      const active = this.active;
      if (!active) return null;
      this.syncPolygons();
      const selected = active.selected, polygons = active.polygons;
      let vertices = 0;
      for (let i = 0; i < selected.length; i++) vertices += selected[i];
      const edges = polygons?.state === 'polygons' ? polygons.edges : (active.allEdges ?? dedupe(edgePairs(this.adjacency(), () => true)));
      let chosenEdges = 0;
      for (let i = 0; i < edges.length; i += 2) if (selected[edges[i]] && selected[edges[i+1]]) chosenEdges++;
      let faces = 0, chosenFaces = 0;
      this.eachFace((f, members) => {
        faces++;
        if (members.every(v => selected[v])) chosenFaces++;
      });
      const counts = polygons?.counts;
      return {vertices:{selected:vertices, total:counts?.vertices ?? active.welded.count},
        edges:{selected:chosenEdges, total:counts?.edges ?? edges.length / 2},
        faces:{selected:chosenFaces, total:counts?.faces ?? faces}, known:polygons?.state !== 'unknown'};
    }

    adjacency() {
      const active = this.active;
      return active.adj ??= adjacency(active.triangles, active.welded.map, active.welded.count);
    }

    paint() {
      const {selected, points} = this.active, {tint, ring, size} = points.geometry.attributes;
      if (this.active.last >= 0 && !selected[this.active.last]) this.active.last = -1;
      for (let i = 0; i < selected.length; i++) {
        const style = vertexStyle({selected:!!selected[i], active:i === this.active.last, hover:i === this.hover});
        tint.array.set(style.tint, i*3);
        ring.array.set(style.ring, i*3);
        size.array[i] = style.size;
      }
      tint.needsUpdate = ring.needsUpdate = size.needsUpdate = true;
      if (!this.modal) {
        this.overlays();
        this.placeHandles();
      }
    }

    // Redraws one vertex's style (hover changes touch two vertices, not the whole mesh).
    restyle(i) {
      if (!this.active || i < 0) return;
      const {tint, ring, size} = this.active.points.geometry.attributes;
      const style = vertexStyle({selected:!!this.active.selected[i], active:i === this.active.last, hover:i === this.hover});
      tint.array.set(style.tint, i*3);
      ring.array.set(style.ring, i*3);
      size.array[i] = style.size;
      tint.needsUpdate = ring.needsUpdate = size.needsUpdate = true;
    }

    selectedCount() {
      if (!this.active) return 0;
      const selected = this.active.selected;
      let sum = 0;
      for (let i = 0; i < selected.length; i++) sum += selected[i];
      return sum;
    }

    // Projects the welded vertices to canvas pixels (NaN behind the camera); `screen.depth` holds
    // each one's distance along the view (what the depth buffer holds).
    project() {
      const {THREE, camera, canvas} = this.editor, active = this.active;
      active.node.updateMatrixWorld(true);
      camera.updateMatrixWorld?.(true);
      const view = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, active.node.matrixWorld);
      const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, view);
      const e = matrix.elements, m = view.elements, p = active.current, width = canvas.clientWidth || canvas.width, height = canvas.clientHeight || canvas.height;
      const n = p.length / 3, screen = new Float32Array(n * 2), depth = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = p[i*3], y = p[i*3+1], z = p[i*3+2];
        const w = e[3]*x + e[7]*y + e[11]*z + e[15];
        depth[i] = -(m[2]*x + m[6]*y + m[10]*z + m[14]);
        if (w <= 0) { screen[i*2] = screen[i*2+1] = NaN; continue; }
        screen[i*2] = ((e[0]*x + e[4]*y + e[8]*z + e[12]) / w + 1) / 2 * width;
        screen[i*2+1] = (1 - (e[1]*x + e[5]*y + e[9]*z + e[13]) / w) / 2 * height;
      }
      screen.depth = depth;
      return screen;
    }

    // X-ray is on in the viewer: selection reaches vertices behind the surface.
    get xray() { return !!this.editor.xray; }

    // Whether the camera sees a canvas point at a view distance: the viewer's depth buffer
    // (rig-editor.js), read once per selection. Always, in X-ray or without one.
    seer(bounds = null) {
      const buffer = this.xray ? null : this.editor.depthBuffer?.(bounds) ?? null;
      if (buffer && buffer.bias === undefined) buffer.bias = (this.editor.extent || 1) * .002;
      const sel = Sel();
      return (x, y, depth) => x === x && y === y && (!buffer || sel.visible(buffer, x, y, depth));
    }

    // The welded vertices a box or circle takes in the current select mode: vertices inside it;
    // edges with both ends inside; faces whose centre is inside. Each only where the camera sees
    // it, unless X-ray. One pass over typed arrays (400k vertices in a few tens of milliseconds).
    hitsIn(shape) {
      const active = this.active, screen = this.project(), depth = screen.depth, sel = Sel();
      const count = active.welded.count, box = sel.bounds(shape), sees = this.seer(box);
      const {left, right, top, bottom} = box, circle = shape.radius !== undefined;
      const cx = shape.x, cy = shape.y, r2 = circle ? shape.radius * shape.radius : 0;
      const within = (x, y) => x >= left && x <= right && y >= top && y <= bottom
        && (!circle || (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2);
      const mark = new Uint8Array(count);
      this.syncPolygons();
      if (this.selectMode === 'face') {
        // Each face (a whole quad or n-gon) by its centre, as Blender's face select takes it.
        this.eachFace((f, members) => {
          let x = 0, y = 0, d = 0;
          for (const v of members) { x += screen[v*2]; y += screen[v*2+1]; d += depth[v]; }
          x /= members.length; y /= members.length; d /= members.length;
          if (!within(x, y) || !sees(x, y, d)) return;
          for (const v of members) mark[v] = 1;
        });
      } else {
        for (let v = 0; v < count; v++) {
          const x = screen[v*2], y = screen[v*2+1];
          if (within(x, y) && sees(x, y, depth[v])) mark[v] = 1;
        }
        if (this.selectMode === 'edge') {
          // Only vertices with a neighbour inside as well, along a real edge: whole edges.
          const adj = active.polygons?.state === 'polygons' ? active.polygons.adj : this.adjacency(), keep = new Uint8Array(count);
          for (let v = 0; v < count; v++) {
            if (!mark[v]) continue;
            for (let k = adj.start[v]; k < adj.start[v+1]; k++) if (mark[adj.list[k]]) { keep[v] = 1; break; }
          }
          mark.set(keep);
        }
      }
      let total = 0;
      for (let v = 0; v < count; v++) total += mark[v];
      const hits = new Uint32Array(total);
      for (let v = 0, k = 0; v < count; v++) if (mark[v]) hits[k++] = v;
      return hits;
    }

    // Box or circle selection: `op` 'set' (replace), 'add' or 'subtract' (true means add).
    select(shape, op = 'set') {
      if (!this.active) return [];
      const started = globalThis.performance?.now?.() ?? Date.now();
      const hits = this.hitsIn(shape);
      Sel().apply(this.active.selected, hits, op === true ? 'add' : op === false ? 'set' : op);
      this.lastSelectMs = (globalThis.performance?.now?.() ?? Date.now()) - started;
      this.paint();
      this.editor.render();
      return hits;
    }

    // Click selection in the current select mode; `extend` toggles (Shift).
    click(x, y, extend) {
      const active = this.active, screen = this.project(), depth = screen.depth, sees = this.seer();
      let hit = [];
      if (this.selectMode === 'vertex') {
        const index = nearest(screen, x, y, 12, v => sees(screen[v*2], screen[v*2+1], depth[v]));
        if (index >= 0) hit = [index];
      } else if (this.selectMode === 'edge') {
        // The two ends of the nearest real edge's midpoint (no triangle diagonals).
        this.syncPolygons();
        const edges = this.active.polygons?.state === 'polygons' ? this.active.polygons.edges : this.realEdges(() => true);
        let best = Infinity;
        for (let i = 0; i < edges.length; i += 2) {
          const a = edges[i], b = edges[i+1];
          const mx = (screen[a*2] + screen[b*2]) / 2 - x, my = (screen[a*2+1] + screen[b*2+1]) / 2 - y, d = mx*mx + my*my;
          if (d < best && d < 144 && sees(mx + x, my + y, (depth[a] + depth[b]) / 2)) { best = d; hit = [a, b]; }
        }
      } else {
        // Face: the face under the pointer, the whole polygon its triangle belongs to.
        this.syncPolygons();
        const tri = active.triangles, map = active.welded.map, polygons = active.polygons;
        let best = Infinity, under = -1;
        for (let t = 0; t < tri.length; t += 3) {
          const v = [map[tri[t]], map[tri[t+1]], map[tri[t+2]]];
          const [ax, ay, bx, by, cx, cy] = v.flatMap(w => [screen[w*2], screen[w*2+1]]);
          const area = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
          const s = ((bx-x)*(cy-y) - (by-y)*(cx-x)) / area, u = ((cx-x)*(ay-y) - (cy-y)*(ax-x)) / area;
          if (s >= 0 && u >= 0 && s + u <= 1) {
            // The nearest face under the pointer, at the pointer.
            const near = s * depth[v[0]] + u * depth[v[1]] + (1 - s - u) * depth[v[2]];
            if (near < best && near > 0) { best = near; hit = v; under = t / 3; }
          }
        }
        if (hit.length && !sees(x, y, best)) hit = [];
        else if (hit.length && polygons?.state === 'polygons' && polygons.face[under] >= 0) {
          const {start, list} = polygons.members, f = polygons.face[under];
          hit = [...list.subarray(start[f], start[f + 1])];
        }
      }
      if (!extend) active.selected.fill(0);
      const turnOn = !hit.every(index => active.selected[index]);
      for (const index of hit) active.selected[index] = extend ? (turnOn ? 1 : 0) : 1;
      if (hit.length) active.last = hit[hit.length - 1];
      this.paint();
      this.editor.render();
      return hit;
    }

    // A box selection; `extend` true adds, or an operation ('set', 'add', 'subtract').
    box(rect, extend) {
      return this.select(rect, extend === true ? 'add' : extend || 'set');
    }

    // B or C: the next drag draws a box, or the pointer becomes a selection circle.
    startPicking(kind) {
      this.picking = kind === 'circle' ? {kind, painting:null} : {kind:'box', drag:null};
      this.showShape();
    }

    stopPicking() {
      if (!this.picking) return;
      this.picking = null;
      this.editor.onSelectShape?.(null);
    }

    // What the viewer draws over the canvas: the box being dragged or the circle at the pointer.
    showShape() {
      const picking = this.picking;
      if (!picking) return this.editor.onSelectShape?.(null);
      if (picking.kind === 'circle') {
        const at = this.pointerAt;
        return this.editor.onSelectShape?.(at ? {kind:'circle', x:at.x, y:at.y, radius:this.circleRadius} : null);
      }
      const drag = picking.drag;
      this.editor.onSelectShape?.(drag ? {kind:'box', ...boxOf(drag, drag.now)} : null);
    }

    setSelectMode(mode) {
      if (!['vertex', 'edge', 'face'].includes(mode)) return;
      this.selectMode = mode;
      if (this.active) { this.overlays(); this.editor.render(); }
      this.editor.onEditMode?.(!!this.active, this.active?.name ?? null);
    }

    // The toolbar's tool: 'select' (no gizmo) or a transform tool whose handles show on the selection.
    setTool(tool) {
      if (!TOOLS.includes(tool)) return;
      this.tool = tool;
      if (this.active && !this.modal) { this.placeHandles(); this.editor.render(); }
      this.editor.onEditMode?.(!!this.active, this.active?.name ?? null);
    }

    // Hover: the vertex (or, in edge and face select, the vertices) under the pointer light up.
    hoverAt(x, y) {
      if (!this.active || this.modal) return;
      // Only a vertex a click would take: one the camera sees, unless X-ray.
      let index = -1;
      if (this.selectMode === 'vertex') {
        const screen = this.project(), sees = this.seer();
        index = nearest(screen, x, y, 12, v => sees(screen[v*2], screen[v*2+1], screen.depth[v]));
      }
      if (index === this.hover) return;
      const before = this.hover;
      this.hover = index;
      this.restyle(before);
      this.restyle(index);
      this.editor.render();
    }

    selectAll(on = true) {
      this.active.selected.fill(on ? 1 : 0);
      this.paint();
      this.editor.render();
    }

    selectLinked(x, y) {
      const index = nearest(this.project(), x, y, 24);
      const seeds = index >= 0 ? [index] : [...this.active.selected.keys()].filter(i => this.active.selected[i]);
      if (!seeds.length) return;
      const reach = linked(this.adjacency(), seeds);
      for (let i = 0; i < reach.length; i++) if (reach[i]) this.active.selected[i] = 1;
      this.paint();
      this.editor.render();
    }

    // The selection's median in mesh space and in world space.
    median() {
      const {selected, current, node} = this.active;
      let x = 0, y = 0, z = 0, n = 0;
      for (let i = 0; i < selected.length; i++) if (selected[i]) { x += current[i*3]; y += current[i*3+1]; z += current[i*3+2]; n++; }
      if (!n) return null;
      const local = new this.editor.THREE.Vector3(x/n, y/n, z/n);
      return {local, world:local.clone().applyMatrix4(node.matrixWorld), count:n};
    }

    // Starts G/R/S on the selection.
    begin(mode, pointer) {
      const median = this.active && this.median();
      if (!median) return false;
      const {THREE} = this.editor, active = this.active, node = active.node;
      node.updateMatrixWorld(true);
      const world = new Float32Array(active.current.length), matrix = node.matrixWorld;
      const v = new THREE.Vector3();
      for (let i = 0; i < world.length / 3; i++) {
        v.set(active.current[i*3], active.current[i*3+1], active.current[i*3+2]).applyMatrix4(matrix);
        world[i*3] = v.x; world[i*3+1] = v.y; world[i*3+2] = v.z;
      }
      if (!(this.proportional.radius > 0)) this.proportional.radius = Math.max(1e-4, (this.editor.extent || 1) * .1);
      this.modal = {mode, axis:null, typed:'', start:active.current.slice(), world, pivot:median.world,
        pointer:pointer ?? {x:0, y:0}, now:pointer ?? {x:0, y:0}, shift:false, ctrl:false, weights:null};
      this.reweigh();
      this.editor.controls && (this.editor.controls.enabled = false);
      return true;
    }

    reweigh() {
      const modal = this.modal, active = this.active;
      modal.weights = this.proportional.on
        ? weights(modal.world, active.selected, this.proportional.radius, this.proportional.type,
          {connected:this.proportional.connected, adj:this.proportional.connected ? this.adjacency() : null})
        : Float32Array.from(active.selected);
      active.weights = modal.weights;
      this.overlays();
      this.showRadius();
    }

    showRadius() {
      const {THREE} = this.editor, modal = this.modal;
      this.circle?.parent?.remove(this.circle);
      this.circle = null;
      if (!modal || !this.proportional.on) return;
      const points = Array.from({length:65}, (_, i) => new THREE.Vector3(Math.cos(i/32*Math.PI), Math.sin(i/32*Math.PI), 0));
      this.circle = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({color:0xffffff, transparent:true, opacity:.6, depthTest:false}));
      this.circle.position.copy(this.editor.world.worldToLocal?.(modal.pivot.clone()) ?? modal.pivot);
      this.circle.quaternion.copy(this.editor.camera.quaternion);
      this.circle.scale.setScalar(this.proportional.radius);
      this.circle.renderOrder = 30;
      this.editor.world?.add(this.circle);
    }

    // The world transform the modal state describes.
    transform() {
      const {THREE, camera, canvas} = this.editor, modal = this.modal;
      if (modal.handleStart) {
        this.proxy.updateMatrixWorld(true);
        return this.proxy.matrixWorld.clone().multiply(modal.handleStart);
      }
      const typed = modal.typed !== '' && Number.isFinite(Number(modal.typed)) ? Number(modal.typed) : null;
      const pixels = canvas.clientHeight || canvas.height || 1;
      const dx = modal.now.x - modal.pointer.x, dy = modal.now.y - modal.pointer.y;
      const fine = modal.shift ? .1 : 1;
      const unit = (this.editor.extent || 1) / pixels * fine;
      const axis = modal.axis ? new THREE.Vector3(...VIEW[modal.axis]) : null;
      const matrix = new THREE.Matrix4();
      const pivot = modal.pivot;
      if (modal.mode === 'move') {
        let offset;
        if (axis) {
          const screenAxis = pivot.clone().add(axis).project(camera).sub(pivot.clone().project(camera));
          const along = (dx * screenAxis.x - dy * screenAxis.y) / (Math.hypot(screenAxis.x, screenAxis.y) || 1);
          offset = axis.clone().multiplyScalar(typed ?? along * unit);
        } else {
          const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
          offset = right.multiplyScalar(dx * unit).add(up.multiplyScalar(-dy * unit));
        }
        if (modal.ctrl) { const step = 10 ** (Math.floor(Math.log10(this.editor.extent || 1)) - 1); offset.set(...offset.toArray().map(value => Math.round(value / step) * step)); }
        matrix.makeTranslation(offset.x, offset.y, offset.z);
      } else if (modal.mode === 'rotate') {
        let angle = typed !== null ? typed * Math.PI / 180 : (dx - dy) * .01 * fine;
        if (modal.ctrl && typed === null) angle = Math.round(angle / (Math.PI / 36)) * (Math.PI / 36);
        const turnAxis = axis ?? new THREE.Vector3(0,0,-1).applyQuaternion(camera.quaternion);
        matrix.makeTranslation(pivot.x, pivot.y, pivot.z).multiply(new THREE.Matrix4().makeRotationAxis(turnAxis.normalize(), angle))
          .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
      } else {
        let factor = typed ?? Math.max(.001, 1 + (dx - dy) * .005 * fine);
        if (modal.ctrl && typed === null) factor = Math.round(factor * 10) / 10 || .1;
        const scale = axis ? axis.toArray().map(value => value ? factor : 1) : [factor, factor, factor];
        matrix.makeTranslation(pivot.x, pivot.y, pivot.z).multiply(new THREE.Matrix4().makeScale(...scale))
          .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
      }
      return matrix;
    }

    // Applies the modal transform (with the weights) to the welded and the drawn vertices.
    update() {
      const {THREE} = this.editor, modal = this.modal, active = this.active;
      const matrix = this.transform(), inverse = active.node.matrixWorld.clone().invert();
      const v = new THREE.Vector3(), moved = new THREE.Vector3();
      for (let i = 0; i < modal.weights.length; i++) {
        const w = modal.weights[i];
        if (!w) { active.current[i*3] = modal.start[i*3]; active.current[i*3+1] = modal.start[i*3+1]; active.current[i*3+2] = modal.start[i*3+2]; continue; }
        v.set(modal.world[i*3], modal.world[i*3+1], modal.world[i*3+2]);
        moved.copy(v).applyMatrix4(matrix).sub(v).multiplyScalar(w).add(v).applyMatrix4(inverse);
        active.current[i*3] = moved.x; active.current[i*3+1] = moved.y; active.current[i*3+2] = moved.z;
      }
      this.draw();
    }

    // Writes the welded positions into the overlay and every split copy in the drawn mesh.
    draw() {
      const active = this.active, map = active.welded.map;
      // The shape changed: the viewer's depth buffer is drawn again for the next selection.
      this.editor.shapeVersion = (this.editor.shapeVersion | 0) + 1;
      active.points.geometry.attributes.position.array.set(active.current);
      active.points.geometry.attributes.position.needsUpdate = true;
      active.points.geometry.computeBoundingSphere();
      let offset = 0;
      const weights = this.modal?.weights ?? active.weights;
      for (const mesh of active.primitives) {
        const position = mesh.geometry.attributes.position, touched = [];
        for (let i = 0; i < position.count; i++) {
          const w = map[offset + i];
          if (weights?.[w] || active.dirty?.[w]) touched.push(i);
          position.array[i*3] = active.current[w*3]; position.array[i*3+1] = active.current[w*3+1]; position.array[i*3+2] = active.current[w*3+2];
        }
        position.needsUpdate = true;
        // The moved region shades as it now is: its normals and its neighbours'.
        const normal = mesh.geometry.attributes.normal;
        if (normal && touched.length) {
          const index = mesh.geometry.index?.array ?? Uint32Array.from({length:position.count}, (_, i) => i);
          mesh.userData.fabricIncident ??= incidence(index, position.count);
          const incident = mesh.userData.fabricIncident, region = new Set(touched);
          for (const v of touched) for (let k = incident.start[v]; k < incident.start[v+1]; k++) {
            const t = incident.list[k] * 3;
            region.add(index[t]); region.add(index[t+1]); region.add(index[t+2]);
          }
          refreshNormals(position.array, normal.array, index, incident, region);
          normal.needsUpdate = true;
        }
        mesh.geometry.computeBoundingSphere();
        offset += position.count;
      }
      this.editor.render();
    }

    // Confirms or cancels the modal move. A confirmed one is saved as one vertex edit.
    finish(confirm) {
      const modal = this.modal, active = this.active;
      if (!modal) return null;
      this.modal = null;
      this.showRadius();
      this.editor.controls && (this.editor.controls.enabled = !this.editor.previewCamera);
      if (!confirm) {
        active.current.set(modal.start);
        // Put back the normals too: the region it moved is drawn once more.
        active.dirty = modal.weights;
        this.draw();
        active.dirty = null;
        active.weights = null;
        this.overlays();
        return null;
      }
      active.weights = null;
      const edit = vertexEdit(active.name, modal.start, active.current, active.welded.near);
      if (edit) {
        // The move in viewer vertices, for keeping it across the agent's versions of this mesh.
        const map = active.welded.map, raw = [], before = [], after = [];
        for (let r = 0; r < map.length; r++) {
          const w = map[r] * 3;
          if (modal.start[w] === active.current[w] && modal.start[w+1] === active.current[w+1] && modal.start[w+2] === active.current[w+2]) continue;
          raw.push(r);
          before.push(modal.start[w], modal.start[w+1], modal.start[w+2]);
          after.push(active.current[w], active.current[w+1], active.current[w+2]);
        }
        const entry = {name:active.name, scene:this.editor.options?.sceneKey ?? null, topology:active.topology, raw:Uint32Array.from(raw), before:Float32Array.from(before),
          after:Float32Array.from(after), count:edit.count, state:'sent', tries:0, at:Date.now()};
        this.log.push(entry);
        if (this.log.length > 200) this.log.shift();
        this.track(edit, entry);
        this.onEdit?.(active.name, edit, {count:edit.count});
      }
      this.placeHandles();
      this.editor.onEditMode?.(true, active.name);
      return edit;
    }

    // N panel: moves the selection so its median lands at `location` (Blender axes, world).
    setMedian(location) {
      const median = this.median();
      if (!median) return null;
      const target = new this.editor.THREE.Vector3(location[0], location[2], -location[1]);
      this.begin('move');
      const offset = target.sub(median.world);
      this.modal.typed = '';
      this.transform = () => new this.editor.THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z);
      this.update();
      delete this.transform;
      return this.finish(true);
    }

    key(event) {
      if (!this.editor.model || !this.focused() || event.target?.closest?.('textarea,input,select,[contenteditable]')) return;
      // Option+Z types "Ω" on a Mac: Keys().letter reads the key itself (keys.js).
      const key = event.key, lower = Keys()?.letter(event) ?? String(key).toLowerCase();
      const take = () => { event.preventDefault(); event.stopImmediatePropagation(); };
      if (key === 'Tab' && !event.ctrlKey && !event.metaKey) {
        take();
        if (this.active) this.leave();
        else {
          const reason = this.enter(this.editor.options?.selection?.[0]);
          if (reason) this.editor.onEditMode?.(false, null, reason);
        }
        return;
      }
      if (!this.active) return;
      if (lower === 'z' && event.altKey && !event.ctrlKey && !event.metaKey) { take(); this.editor.toggleXray?.(); return; }
      if (this.picking) {
        // Esc cancels a box; Esc or Enter puts the circle away (what it selected stays).
        if (key === 'Escape' || key === 'Enter') { take(); this.stopPicking(); this.editor.onEditMode?.(true, this.active.name); }
        return;
      }
      const modal = this.modal;
      if (modal) {
        take();
        if (key === 'Escape') return this.finish(false);
        if (key === 'Enter') return this.finish(true);
        if (['x','y','z'].includes(lower)) modal.axis = modal.axis === lower ? null : lower;
        else if (/^[0-9.\-]$/.test(key)) modal.typed += key;
        else if (key === 'Backspace') modal.typed = modal.typed.slice(0, -1);
        else if (key === 'PageUp' || key === 'PageDown') { this.proportional.radius *= key === 'PageUp' ? 1.1 : 1/1.1; this.reweigh(); }
        else if (key === 'Shift') modal.shift = true;
        else if (key === 'Control' || key === 'Meta') modal.ctrl = true;
        this.update();
        return;
      }
      if (event.ctrlKey || event.metaKey) return;
      if (key === '1' || key === '2' || key === '3') { take(); this.setSelectMode(['vertex','edge','face'][Number(key) - 1]); return; }
      else if (lower === 'a') { take(); this.selectAll(!event.altKey); }
      else if (lower === 'l') { take(); this.selectLinked(this.pointerAt?.x ?? -1e9, this.pointerAt?.y ?? -1e9); }
      else if (lower === 'b' && !event.altKey) { take(); this.startPicking('box'); }
      else if (lower === 'c' && !event.altKey) { take(); this.startPicking('circle'); }
      else if (lower === 'o') {
        take();
        if (event.altKey) this.proportional.connected = !this.proportional.connected;
        else if (event.shiftKey) this.proportional.type = FALLOFFS[(FALLOFFS.indexOf(this.proportional.type) + 1) % FALLOFFS.length];
        else this.proportional.on = !this.proportional.on;
      } else if (['g','r','s'].includes(lower)) {
        take();
        this.begin({g:'move', r:'rotate', s:'scale'}[lower], this.pointerAt);
      } else if (key === 'Escape') { take(); this.leave(); return; }
      else return;
      this.editor.onEditMode?.(true, this.active?.name ?? null);
    }

    canvasPoint(event) {
      const rect = this.editor.canvas.getBoundingClientRect();
      return {x:event.clientX - rect.left, y:event.clientY - rect.top};
    }

    pointer(event, phase) {
      if (!this.active || event.target !== this.editor.canvas && !this.modal && !this.picking?.drag && !this.picking?.painting) return;
      const point = this.canvasPoint(event);
      this.pointerAt = point;
      const take = () => { event.preventDefault?.(); event.stopImmediatePropagation(); };
      // A Mac's Control+click is a right click (keys.js): it cancels, never selects or draws a box.
      const button = Keys()?.contextClick(event) ? 2 : event.button;
      if (this.picking) return this.pick(event, phase, point, take, button);
      if (this.modal) {
        if (phase === 'move') { this.modal.now = point; this.modal.shift = event.shiftKey; this.modal.ctrl = event.ctrlKey || event.metaKey; this.update(); }
        else if (phase === 'down') { take(); this.finish(button === 0); }
        return;
      }
      // A press is ours only for a box (B) or Shift+click: then nothing else sees it. Every other
      // press reaches the camera controls, and so does its release: swallowing a release once left
      // the camera orbiting with no button held (owner's report, 0.2.0-exp.3).
      // A Shift or Ctrl drag, or any drag with the toolbar's box tool, draws a box. An Alt drag
      // orbits instead (owner, Nov 26: how the box tool orbits); an Alt click still selects.
      if (phase === 'down' && button === 0) {
        if (this.handles?.axis) { this.press = null; return; }
        const own = !event.altKey && (this.boxTool || event.shiftKey || event.ctrlKey || event.metaKey);
        this.press = {...point, own, op:Sel().operation(event)};
        if (own) take();
      } else if (phase === 'move' && this.press?.own) {
        take();
        const press = this.press;
        if (Math.hypot(point.x - press.x, point.y - press.y) >= 4) press.dragged = true;
        this.editor.onSelectShape?.(press.dragged ? {kind:'box', ...boxOf(press, point)} : null);
      } else if (phase === 'move' && !this.press && !event.buttons) {
        this.hoverAt(point.x, point.y);
      } else if (phase === 'up' && this.press && button === 0) {
        const press = this.press;
        this.press = null;
        if (press.own) take();
        this.editor.onSelectShape?.(null);
        if (press.own && Math.hypot(point.x - press.x, point.y - press.y) >= 4) this.select(boxOf(press, point), press.op);
        else if (Math.hypot(point.x - press.x, point.y - press.y) < 4) this.click(point.x, point.y, event.shiftKey);
        this.editor.onEditMode?.(true, this.active.name);
      }
    }

    // Pointer events while B or C is on: they are all Edit Mode's.
    pick(event, phase, point, take, button = event.button) {
      const picking = this.picking;
      // A right-click cancels a box and puts the circle away.
      if (phase === 'down' && button === 2) {
        take(); this.quietMenu = true; this.stopPicking();
        this.editor.onEditMode?.(true, this.active.name);
        return;
      }
      if (picking.kind === 'box') {
        // An Alt press orbits the camera: the box waits for the next plain drag.
        if (phase === 'down' && button === 0 && event.altKey && !picking.drag) return;
        if (phase === 'down' && button === 0) { take(); picking.drag = {...point, now:point, op:Sel().operation(event)}; }
        else if (phase === 'move' && picking.drag) { take(); picking.drag.now = point; }
        else if (phase === 'up' && picking.drag && button === 0) {
          take();
          const drag = picking.drag, op = drag.op === 'set' ? Sel().operation(event) : drag.op;
          this.stopPicking();
          this.select(boxOf(drag, point), op);
          this.editor.onEditMode?.(true, this.active.name);
          return;
        }
        this.showShape();
        return;
      }
      // Circle, as in Blender: a left press paints for as long as the button is held; Shift or the
      // middle button erases (Ctrl too). The middle button is the circle's: it does not orbit.
      if (phase === 'down' && (button === 0 || button === 1)) {
        take();
        picking.painting = button === 1 || event.shiftKey || event.ctrlKey || event.metaKey ? 'subtract' : 'add';
        picking.button = button;
      } else if (phase === 'up' && picking.painting && button === picking.button) {
        take();
        picking.painting = null;
        this.editor.onEditMode?.(true, this.active.name);
      } else if (phase === 'move' && picking.painting) take();
      if (picking.painting && phase !== 'up') this.select({x:point.x, y:point.y, radius:this.circleRadius}, picking.painting);
      this.showShape();
    }

    wheel(event) {
      if (this.picking?.kind === 'circle' && this.active && event.target === this.editor.canvas) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.circleRadius = Math.max(4, Math.min(400, this.circleRadius * (event.deltaY < 0 ? 1.15 : 1/1.15)));
        this.showShape();
        return;
      }
      if (!this.modal || !this.proportional.on) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.proportional.radius *= event.deltaY < 0 ? 1.1 : 1/1.1;
      this.reweigh();
      this.update();
    }

    // What the status line says.
    status() {
      if (!this.active) return '';
      const p = this.proportional;
      // What B and C take is in the key hints under the viewport (key-hints.js), not here.
      // Blender's statistics: vertices, edges and faces selected of all, real edges and whole polygons.
      const stats = this.stats(), n = value => value.toLocaleString('en-US');
      const part = (label, {selected, total}) => label + ' ' + n(selected) + '/' + n(total);
      return 'Edit Mode · ' + this.active.name + ' · ' + this.selectMode + ' select · ' + part('Verts', stats.vertices) + ' · '
        + part('Edges', stats.edges) + ' · ' + part('Faces', stats.faces)
        + (stats.known ? '' : this.active.polygons?.source?.loading ? ' · loading polygons from Blender, showing triangles'
          : ' · polygons not known yet, showing triangles')
        + (this.xray ? ' · X-ray' : '') + (p.on ? ' · proportional ' + p.type + (p.connected ? ' (connected)' : '') : '');
    }

    // The selection as the chat refers to it (selection.rs): the mesh, the select mode, how many
    // vertices, a content id, the world box and centre (Blender axes, Z up), and every selected
    // vertex's exact position (mesh space, glTF axes) with a neighbour's, which is how Blender
    // finds them (scene_vertex_edit.py `match`). Null with nothing selected.
    payload() {
      const active = this.active;
      if (!active) return null;
      const {selected, current, node, welded} = active;
      const indices = [];
      for (let i = 0; i < selected.length; i++) if (selected[i]) indices.push(i);
      if (!indices.length) return null;
      node.updateMatrixWorld(true);
      const e = node.matrixWorld.elements, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      const sum = [0, 0, 0];
      const carried = Math.min(indices.length, PAYLOAD_LIMIT);
      const from = new Float32Array(carried * 3), beside = new Float32Array(carried * 3);
      indices.forEach((v, k) => {
        const x = current[v*3], y = current[v*3+1], z = current[v*3+2];
        const wx = e[0]*x + e[4]*y + e[8]*z + e[12], wy = e[1]*x + e[5]*y + e[9]*z + e[13], wz = e[2]*x + e[6]*y + e[10]*z + e[14];
        // glTF Y up to Blender Z up: (x, y, z) -> (x, -z, y).
        const b = [wx, -wz, wy];
        for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], b[c]); max[c] = Math.max(max[c], b[c]); sum[c] += b[c]; }
        if (k < carried) {
          const u = welded.near[v] >= 0 ? welded.near[v] : v;
          for (let c = 0; c < 3; c++) { from[k*3+c] = current[v*3+c]; beside[k*3+c] = current[u*3+c]; }
        }
      });
      const round = values => values.map(value => Math.round(value * 1e5) / 1e5);
      return {mode:'edit', object:active.name, select_mode:this.selectMode, count:indices.length,
        total:welded.count, hash:Sel().hash(indices), min:round(min), max:round(max), centre:round(sum.map(value => value / indices.length)),
        positions:packed(from), near:packed(beside), carried};
    }
  }

  const api = {FALLOFFS, TOOLS, VERTEX_STYLES, vertexStyle, falloff, weld, pieces, incidence, refreshNormals, adjacency, linked, Grid, weights, nearest, inBox, vertexEdit,
    topologyKey, rawGeometry, positionIndex, reconcile, nearestPlacement, editFor, mapSelection, EditMode};
  root.FabricEditMode = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
