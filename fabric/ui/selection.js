// Selecting in the viewport, as Blender does: B box, C circle, a click; Shift adds, Ctrl
// subtracts. By default only what the camera sees is picked: a vertex (or a face's centre) is
// visible when the depth buffer of the rendered meshes is no nearer than it, within a small
// tolerance. X-ray (Alt+Z) lets selection reach through.
//
// A depth buffer is {width, height, scale, data, left?, top?}: `data` is one view distance per
// pixel (row 0 at the top, Infinity where nothing is drawn), `scale` its pixels per canvas pixel
// and `left`, `top` where it starts when it covers only part of the canvas. The viewer
// renders one on the GPU (rig-editor.js `depthBuffer`); `raster` draws one on the CPU (the flat
// viewer, tests).
(() => {
  // Shift adds, Ctrl (or Cmd) subtracts, nothing replaces.
  function operation(event) {
    return event?.ctrlKey || event?.metaKey ? 'subtract' : event?.shiftKey ? 'add' : 'set';
  }

  // Applies `hits` (indices) to a 0/1 array.
  function apply(selected, hits, op) {
    if (op === 'set') selected.fill(0);
    const value = op === 'subtract' ? 0 : 1;
    for (const index of hits) selected[index] = value;
    return selected;
  }

  // A box {left, top, right, bottom} or a circle {x, y, radius}: its bounds.
  function bounds(shape) {
    if (shape.radius !== undefined) {
      return {left:shape.x - shape.radius, right:shape.x + shape.radius, top:shape.y - shape.radius, bottom:shape.y + shape.radius};
    }
    return shape;
  }

  // Whether canvas point (x, y) is inside the shape.
  function inside(shape, x, y) {
    if (shape.radius !== undefined) {
      const dx = x - shape.x, dy = y - shape.y;
      return dx*dx + dy*dy <= shape.radius*shape.radius;
    }
    return x >= shape.left && x <= shape.right && y >= shape.top && y <= shape.bottom;
  }

  // How far behind the drawn surface a point may be and still count as seen.
  function tolerance(buffer, depth) {
    return Math.max(depth * (buffer.relative ?? .004), buffer.bias ?? 0);
  }

  // Whether a point at canvas (x, y) and view distance `depth` is seen: the farthest surface in
  // the 3x3 pixels around it is no nearer (so a vertex on a silhouette is seen). No buffer: yes.
  // A buffer may cover only part of the canvas: `left` and `top` are its first pixel there.
  function visible(buffer, x, y, depth) {
    if (!buffer) return true;
    const s = buffer.scale ?? 1, cx = Math.floor(x * s) - (buffer.left ?? 0), cy = Math.floor(y * s) - (buffer.top ?? 0);
    const {width, height, data} = buffer;
    // Most points are on the surface at their own pixel: one read.
    if (cx >= 0 && cy >= 0 && cx < width && cy < height && depth <= data[cy * width + cx] + tolerance(buffer, depth)) return true;
    let far = -Infinity;
    for (let j = cy - 1; j <= cy + 1; j++) {
      if (j < 0 || j >= height) continue;
      for (let i = cx - 1; i <= cx + 1; i++) {
        if (i < 0 || i >= width) continue;
        const d = data[j * width + i];
        if (d > far) far = d;
      }
    }
    if (far === -Infinity) return false;
    return depth <= far + tolerance(buffer, depth);
  }

  // A CPU depth buffer (and, with `ids`, which triangle is in front at each pixel): `screen` holds
  // x,y per vertex (canvas pixels), `depth` a view distance per vertex, `triangles` 3 vertex
  // indices each. Only pixels inside `clip` ({left, top, right, bottom}) are drawn when given.
  function raster(screen, depth, triangles, width, height, {clip = null, ids = false, scale = 1} = {}) {
    width = Math.max(1, Math.round(width * scale)); height = Math.max(1, Math.round(height * scale));
    const data = new Float32Array(width * height).fill(Infinity);
    const owner = ids ? new Int32Array(width * height).fill(-1) : null;
    const x0 = clip ? Math.max(0, Math.floor(clip.left * scale)) : 0, x1 = clip ? Math.min(width - 1, Math.ceil(clip.right * scale)) : width - 1;
    const y0 = clip ? Math.max(0, Math.floor(clip.top * scale)) : 0, y1 = clip ? Math.min(height - 1, Math.ceil(clip.bottom * scale)) : height - 1;
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t], b = triangles[t+1], c = triangles[t+2];
      const ax = screen[a*2]*scale, ay = screen[a*2+1]*scale, bx = screen[b*2]*scale, by = screen[b*2+1]*scale, cx = screen[c*2]*scale, cy = screen[c*2+1]*scale;
      if (!(ax === ax && bx === bx && cx === cx)) continue; // behind the camera
      const area = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
      if (!area) continue;
      const left = Math.max(x0, Math.floor(Math.min(ax, bx, cx))), right = Math.min(x1, Math.ceil(Math.max(ax, bx, cx)));
      const top = Math.max(y0, Math.floor(Math.min(ay, by, cy))), bottom = Math.min(y1, Math.ceil(Math.max(ay, by, cy)));
      if (left > right || top > bottom) continue;
      const da = depth[a], db = depth[b], dc = depth[c];
      for (let py = top; py <= bottom; py++) {
        const y = py + .5;
        for (let px = left; px <= right; px++) {
          const x = px + .5;
          const u = ((bx-x)*(cy-y) - (by-y)*(cx-x)) / area, v = ((cx-x)*(ay-y) - (cy-y)*(ax-x)) / area, w = 1 - u - v;
          if (u < 0 || v < 0 || w < 0) continue;
          const d = u*da + v*db + w*dc, at = py * width + px;
          if (d < data[at]) { data[at] = d; if (owner) owner[at] = t / 3; }
        }
      }
    }
    return {width, height, scale, data, ids:owner};
  }

  // The distinct ids drawn inside the shape (an id buffer: {width, height, scale, ids, left?, top?}).
  function idsInside(buffer, shape) {
    const s = buffer.scale ?? 1, box = bounds(shape), found = new Set(), dx = buffer.left ?? 0, dy = buffer.top ?? 0;
    const x0 = Math.max(0, Math.floor(box.left * s) - dx), x1 = Math.min(buffer.width - 1, Math.ceil(box.right * s) - dx);
    const y0 = Math.max(0, Math.floor(box.top * s) - dy), y1 = Math.min(buffer.height - 1, Math.ceil(box.bottom * s) - dy);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const id = buffer.ids[y * buffer.width + x];
      if (id >= 0 && inside(shape, (x + dx + .5) / s, (y + dy + .5) / s)) found.add(id);
    }
    return found;
  }

  // FNV-1a over the indices: the same selection always gets the same short id.
  function hash(indices) {
    let h = 0x811c9dc5;
    for (const index of indices) {
      for (let k = 0; k < 4; k++) { h ^= (index >>> (k * 8)) & 255; h = Math.imul(h, 0x01000193); }
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  const api = {operation, apply, bounds, inside, tolerance, visible, raster, idsInside, hash};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.FabricSelection = api;
})();
