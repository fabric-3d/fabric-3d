// "Point at this": spots the user clicks on the model, sent with the next
// message. The viewers find the spot (rig-editor.js pointAt for the shaded
// view, hitFaces for the first preview); this module holds what a pin is,
// what its chip says and what the request carries (pointing.rs on the other
// side: object, position, normal and bone, Blender's Z-up coordinates).
(() => {
  const MAX = 12;
  const round = (values, digits) => values.map(value => Math.round(value * 10 ** digits) / 10 ** digits);

  // three.js shows glTF Y-up; Fabric's tools use Blender Z-up (front is -Y).
  const toBlender = ([x, y, z]) => [x, -z, y];
  const toThree = ([x, y, z]) => [x, z, -y];

  function unit([x, y, z]) {
    const length = Math.hypot(x, y, z);
    return length > 1e-12 ? [x / length, y / length, z / length] : [0, 0, 1];
  }

  // The face normal of a triangle (world coordinates), facing the eye.
  function faceNormal(a, b, c, eye) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = unit([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    if (eye) {
      const toward = [eye[0] - a[0], eye[1] - a[1], eye[2] - a[2]];
      if (n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] < 0) n = n.map(value => -value);
    }
    return n;
  }

  // The bone that moves a face: the heaviest of its corners' skin weights.
  // `corners` are [[boneIndex x4], [weight x4]] per corner.
  function boneOf(corners, names) {
    const totals = new Map();
    for (const [indices, weights] of corners) {
      for (let i = 0; i < 4; i++) {
        if (!(weights[i] > 0)) continue;
        totals.set(indices[i], (totals.get(indices[i]) ?? 0) + weights[i]);
      }
    }
    let best = null, weight = 0;
    for (const [index, total] of totals) if (total > weight) { best = index; weight = total; }
    return best == null ? null : names[best] ?? null;
  }

  // A pin from a viewer's hit (world position and normal in Blender coordinates).
  function pin({object, position, normal, bone}) {
    if (typeof object !== 'string' || !object || ![position, normal].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) return null;
    return {object, position: round(position, 4), normal: round(unit(normal), 3), bone: typeof bone === 'string' && bone ? bone : null};
  }

  // Adds a pin; a full list keeps its first MAX.
  function add(points, point) {
    return point && points.length < MAX ? [...points, point] : points;
  }

  function remove(points, index) {
    return points.filter((_, at) => at !== index);
  }

  function label(point, index, displayName = name => name) {
    return 'Point ' + (index + 1) + ' · on ' + displayName(point.object);
  }

  function title(point) {
    return (point.bone ? 'Moves with ' + point.bone + '. ' : '') + 'Sent with your next message. Click to remove.';
  }

  // What the request carries (render_view.user_points).
  function payload(points) {
    return points.map(({object, position, normal, bone}) => ({object, position, normal, ...(bone ? {bone} : {})}));
  }

  // A barycentric hit on a projected triangle of the first preview
  // (hitFaces: screen corners a, b, c and their world corners).
  function onTriangle({a, b, c, world}, x, y) {
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < 1e-12) return null;
    const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
    const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) return null;
    return {position: [0, 1, 2].map(i => l1 * world[0][i] + l2 * world[1][i] + l3 * world[2][i]), normal: faceNormal(world[0], world[1], world[2])};
  }

  const api = {MAX, toBlender, toThree, faceNormal, boneOf, pin, add, remove, label, title, payload, onTriangle};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.FabricPointing = api;
})();
