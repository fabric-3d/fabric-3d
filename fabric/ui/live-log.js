// What the app tells Fabric's diagnostics about each live update the viewer
// applied (src-tauri/src/live_log.rs `live_sync_applied`): one small report
// per batch, scene update, scene swap or rollback, with the times Fabric
// stamped on the event, so the log shows Blender → viewer → window.
(root => {
  const num = value => Number.isFinite(value) ? value : undefined;
  const names = ops => {
    const seen = [];
    for (const op of Array.isArray(ops) ? ops : []) {
      for (const name of [op?.name, op?.to]) if (typeof name === 'string' && name && !seen.includes(name)) seen.push(name);
    }
    return seen.slice(0, 8);
  };

  // A streamed batch (scene_ops), as decoded (scene-ops.js) or as received.
  function batch(event, decoded) {
    const ops = Array.isArray(decoded?.ops) ? decoded.ops : event?.ops;
    return {kind: 'ops', version: num(event?.version), count: Array.isArray(ops) ? ops.length : 0, objects: names(ops),
      blenderAt: num(event?.at), sentAt: num(event?.sentAt)};
  }

  // A committed scene's incremental update (scene_update).
  function update(event) {
    return {kind: 'scene_update', seq: num(event?.seq), summary: typeof event?.summary === 'string' ? event.summary : '',
      version: num(event?.opVersion), appliedAt: num(event?.appliedAt) ?? num(event?.committedAt),
      sentAt: num(event?.sentAt), windowAt: num(event?.windowAt)};
  }

  // The checkpoint behind it: kept in place (commit) or loaded whole (swap).
  function checkpoint(event, swap) {
    return {kind: swap ? 'swap' : 'commit', version: num(event?.opVersion), appliedAt: num(event?.appliedAt),
      sentAt: num(event?.sentAt), windowAt: num(event?.windowAt)};
  }

  // A rolled-back attempt's streamed operations came off the scene.
  function revert(event) {
    return {kind: 'revert', version: num(event?.version)};
  }

  const api = {batch, update, checkpoint, revert};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricLiveLog = api;
})(typeof window === 'object' ? window : globalThis);
