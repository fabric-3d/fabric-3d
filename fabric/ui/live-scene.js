// Live scene updates while agents work. The app keeps the job's shaded scene as an immutable
// "live asset": the full scene the chain starts from (the root) plus the incremental updates the
// backend streamed since, each naming the revision it applies to. Plain functions, so Node tests can
// load them; the Three.js viewport (rig-editor.js) applies the updates to the objects it shows.
(root => {
  // The revision of a scene the app holds: live assets and tagged scenes carry one, the scene a job
  // started from takes the job's base revision, and "no scene" is null.
  function revisionOf(asset, baseRevision) {
    if (!asset) return null;
    if (typeof asset.revision === 'string') return asset.revision;
    return typeof baseRevision === 'string' ? baseRevision : undefined;
  }

  // The scene after `update`, or null when the update does not apply to `current` (a missed or
  // reordered message); the checkpoint that follows every commit then brings the scene back in step.
  // `root` is the job's starting scene, whose revision and image hashes come from the live_base event.
  function applyUpdate(current, update, {baseRevision, baseImages} = {}) {
    const currentRevision = revisionOf(current, baseRevision);
    if (!update || update.base !== currentRevision || currentRevision === undefined) return null;
    if (typeof update.full === 'string') {
      return {glb:update.full, meshes:update.meshes ?? [], bones:update.bones ?? [], revision:update.revision,
        imageHashes:update.images ?? []};
    }
    const chain = current?.live ? current : {
      live:true, root:current, rootRevision:currentRevision,
      rootImages:current ? (current.imageHashes ?? current.image_hashes ?? baseImages ?? null) : null,
      updates:[], meshes:current?.meshes ?? [], bones:current?.bones ?? [],
    };
    const stale = new Set([...(update.staleObjects ?? []), ...(update.removed ?? [])]);
    const added = Array.isArray(update.meshes) ? update.meshes : [];
    const replaced = new Set(added.map(mesh => mesh.name));
    const meshes = chain.meshes.filter(mesh => !stale.has(mesh.name) && !replaced.has(mesh.name)).concat(added);
    return {...chain, updates:[...chain.updates, update], revision:update.revision, meshes,
      bones:Array.isArray(update.bones) ? update.bones : chain.bones};
  }

  // Where the viewer, now showing `revision`, joins the chain: the index of the first update it
  // still needs, or -1 when it shows something else and has to load the root and replay.
  function chainStart(asset, revision, hasScene) {
    if (!asset?.live) return -1;
    if (revision === asset.revision) return asset.updates.length;
    const at = asset.updates.findIndex(update => update.revision === revision);
    if (at >= 0) return at + 1;
    if (asset.rootRevision === undefined) return -1;
    if (asset.rootRevision === null) return hasScene ? -1 : 0;
    return revision === asset.rootRevision ? 0 : -1;
  }

  // A checkpoint replaces the live chain when it is the scene on screen (same revision), when the
  // chain fell out of step, or when nothing has streamed yet.
  function checkpointShown(job, checkpoint, baseRevision) {
    if (!checkpoint) return false;
    if (job.liveStale || job.shaded === undefined) return true;
    const current = revisionOf(job.shaded, baseRevision);
    return !checkpoint.revision || checkpoint.revision === current || !job.shaded?.live;
  }

  // A checkpoint can supply native data only for the same revision on screen.
  function exportableAsset(displayed, checkpoint) {
    if (!displayed) return null;
    if (checkpoint?.glb && displayed.revision && displayed.revision === checkpoint.revision) return checkpoint;
    // A GLB built when read (scene-actions.js withoutObjects) is one: not built just to say so.
    if (Object.getOwnPropertyDescriptor(displayed, 'glb')?.get) return displayed;
    return displayed.glb ? displayed : null;
  }

  // Coalesces Live Cycles reloads: one in flight, and only the newest scene waits behind it.
  function reloadQueue(send) {
    let running = false, waiting = null;
    const run = async scene => {
      running = true;
      try { await send(scene); } catch (error) { console.warn('Live Cycles reload failed', error); }
      running = false;
      if (waiting) {
        const next = waiting;
        waiting = null;
        return run(next);
      }
    };
    return scene => {
      if (running) { waiting = scene; return Promise.resolve(); }
      return run(scene);
    };
  }

  // "@sculptor added Zanka_Blade" for the activity chip.
  function changeLabel(update, fallbackAgent) {
    const agent = update.agent || fallbackAgent || 'all';
    return {agent, message:update.summary || 'updated the scene'};
  }

  const api = {revisionOf, applyUpdate, chainStart, checkpointShown, exportableAsset, reloadQueue, changeLabel};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricLive = api;
})(typeof window === 'undefined' ? globalThis : window);
