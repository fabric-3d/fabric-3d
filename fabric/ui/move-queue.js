// Gizmo moves without waiting for Blender. Each drag shows at once and joins a
// per-conversation queue; after a short pause the queued drags go to Blender,
// one step at a time: a step is one drag (a `stroke`: every object one gizmo
// drag moved), sent as one edit_scene call with one coalesced 'transform' edit
// per object, and is one undo step. Drags made while a call runs follow, one
// call each, in order; nothing is batched by pause.
//
// Edits are Blender-space and relative (transform-gizmo.js): a move adds a
// world delta, a rotate turns about the object's origin, a scale multiplies
// along the object's own axes. Turning and scaling change only the object's
// basis (one from the left, one from the right) and moving only its origin, so
// any sequence of them nets to one world delta, one world turn and one scale.
//
// The queue also keeps, per object, the viewport transform last confirmed by
// Blender (for a revert) and the newest one on screen (so a returned scene
// does not snap a newer drag back). Pending drags are mirrored into
// target.pendingMoves, which the workspace saves with the conversation, so a
// closed window replays them on the same saved scene the next time it opens.
(root => {
  const clean = value => Math.abs(value) < 1e-12 ? 0 : Number(value.toFixed(9));

  function multiply([ax,ay,az,aw], [bx,by,bz,bw]) {
    return [aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz];
  }
  function fromAxisAngle(axis, angle) {
    const length = Math.hypot(...axis) || 1, sine = Math.sin(angle/2);
    return [axis[0]/length*sine, axis[1]/length*sine, axis[2]/length*sine, Math.cos(angle/2)];
  }

  // The net change of a list of drag edits, in the order they were made.
  function net(edits) {
    let delta = [0,0,0], turn = [0,0,0,1], factor = [1,1,1];
    for (const edit of edits) {
      if (edit.action === 'move') delta = delta.map((value,i) => value+edit.delta[i]);
      else if (edit.action === 'rotate') turn = multiply(fromAxisAngle(edit.axis, edit.angle), turn);
      else if (edit.action === 'scale') factor = factor.map((value,i) => value*edit.factor[i]);
      else if (edit.action === 'transform') {
        delta = delta.map((value,i) => value+edit.delta[i]);
        turn = multiply(fromAxisAngle(edit.axis, edit.angle), turn);
        factor = factor.map((value,i) => value*edit.factor[i]);
      }
    }
    return {delta, turn, factor};
  }

  // One 'transform' edit for an object's drags.
  function transformEdit(name, edits) {
    const {delta, turn, factor} = net(edits);
    let [x,y,z,w] = turn;
    const length = Math.hypot(x,y,z,w) || 1;
    [x,y,z,w] = [x/length, y/length, z/length, w/length];
    if (w < 0) [x,y,z,w] = [-x,-y,-z,-w];
    const sine = Math.hypot(x,y,z);
    const angle = sine < 1e-12 ? 0 : 2*Math.atan2(sine, w);
    const axis = angle ? [x/sine, y/sine, z/sine].map(value => clean(Math.max(-1, Math.min(1, value)))) : [0,0,1];
    return {name, action:'transform', delta:delta.map(clean), axis, angle:clean(angle), factor:factor.map(clean)};
  }

  // How many of the queued drags make the first step: the drags of the first one's stroke (one
  // gizmo drag of several objects). Drags without a stroke (saved by an older Fabric, or a caller
  // that names none) go together, as one batch.
  function stepLength(drags) {
    if (!drags.length) return 0;
    const stroke = drags[0].stroke;
    let count = 1;
    while (count < drags.length && drags[count].stroke === stroke) count++;
    return count;
  }

  // A step's name from its drags: "Moved Haori", "Rotated Haori and Hat", "Transformed 3 objects".
  function stepLabel(drags) {
    const names = [...new Set(drags.map(drag => drag.name))];
    const kinds = new Set(drags.map(drag => drag.edit?.action));
    const verb = kinds.size === 1 ? ({move:'Moved', rotate:'Rotated', scale:'Scaled'})[[...kinds][0]] ?? 'Transformed' : 'Transformed';
    const who = names.length === 1 ? names[0] : names.length === 2 ? names.join(' and ') : names.length + ' objects';
    return verb + ' ' + who;
  }

  // Drags ({name, edit}) as one edit per object, in the order each object was first moved.
  function coalesce(drags) {
    const byName = new Map();
    for (const {name, edit} of drags) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(edit);
    }
    return [...byName].map(([name, edits]) => transformEdit(name, edits));
  }

  // Which saved scene the pending drags are relative to. The .blend when there
  // is one: hiding deleted objects changes the GLB but not the .blend.
  function fingerprint(asset) {
    if(asset?.native?.__fabric_native_snapshot__)return asset.native.__fabric_native_snapshot__;
    const text = typeof asset?.native === 'string' ? asset.native : typeof asset?.glb === 'string' ? asset.glb : null;
    if (text === null) return null;
    let hash = 0;
    const step = Math.max(1, Math.floor(text.length/256));
    for (let i = 0; i < text.length; i += step) hash = (hash*31 + text.charCodeAt(i)) | 0;
    return text.length+':'+hash;
  }

  // A viewport transform ({position, quaternion, scale}) as a column-major glTF matrix.
  function matrixOf({position:[px,py,pz], quaternion:[x,y,z,w], scale:[sx,sy,sz]}) {
    const xx = x*x, yy = y*y, zz = z*z, xy = x*y, xz = x*z, yz = y*z, wx = w*x, wy = w*y, wz = w*z;
    return [(1-2*(yy+zz))*sx, 2*(xy+wz)*sx, 2*(xz-wy)*sx, 0,
      2*(xy-wz)*sy, (1-2*(xx+zz))*sy, 2*(yz+wx)*sy, 0,
      2*(xz+wy)*sz, 2*(yz-wx)*sz, (1-2*(xx+yy))*sz, 0,
      px, py, pz, 1];
  }
  // The drags as absolute operations (each object's newest transform), for the user's own Blender.
  function opsFor(drags) {
    const newest = new Map();
    for (const {name, after} of drags) if (after) newest.set(name, after);
    return [...newest].map(([name, after]) => ({op:'transform', name, matrix:matrixOf(after)}));
  }

  const copy = transform => transform ? {position:[...transform.position], quaternion:[...transform.quaternion], scale:[...transform.scale]} : null;

  class MoveQueue {
    // invoke: the Tauri invoke. ready(target): may a batch start now (no other
    // scene change running)? settled(target, outcome): a batch finished;
    // outcome is {result, error, base, reverts, failed}. changed(target): the
    // pending state changed (redraw the indicator, save the workspace).
    // gone(target): the conversation was deleted, so its moves are dropped.
    // command: the Tauri command that saves a batch ('scene_user_ops': versioned viewer edits);
    // conversation(target): the conversation id it is for.
    // duringRun(target): the drags were made on a running agent's live view (they wait in its run).
    constructor({invoke, command = 'edit_scene', conversation = () => null, duringRun = () => false, ready = () => true, settled = () => {}, changed = () => {}, gone = () => false, delay = 1000,
      // Called as methods of the queue, so the browser's timers are wrapped: WebView2 and
      // WebKit throw "Illegal invocation" for setTimeout called on anything but the window,
      // which once made every gizmo drag throw before its batch was scheduled.
      setTimeout: later = (run, ms) => globalThis.setTimeout(run, ms),
      clearTimeout: cancel = timer => globalThis.clearTimeout(timer)} = {}) {
      Object.assign(this, {invoke, command, conversation, duringRun, ready, settled, changed, gone, delay, later, cancel});
      this.states = new WeakMap();
    }

    state(target) {
      if (!this.states.has(target)) this.states.set(target, {queued:[], flight:null, timer:null, confirmed:new Map(), resumed:false});
      return this.states.get(target);
    }

    // A finished drag: shown already, saved to Blender after the pause.
    // `before` and `after` are the object's viewport transforms around the drag.
    // `stroke`: the gizmo drag it belongs to (the same for every object one drag moved).
    add(target, name, edit, {before = null, after = null, stroke = null} = {}) {
      const state = this.state(target);
      this.resume(target);
      state.resumed = true;
      state.queued.push({name, edit, before:copy(before), after:copy(after), ...(stroke === null ? {} : {stroke})});
      if (!state.confirmed.has(name) && before) state.confirmed.set(name, copy(before));
      this.persist(target);
      this.schedule(target);
      this.changed(target);
    }

    pending(target) {
      const state = this.states.get(target);
      return !!(state && (state.queued.length || state.flight)) || !!target.pendingMoves?.drags?.length;
    }
    idle(target) { return !this.pending(target); }
    flying(target) { return !!this.states.get(target)?.flight; }

    // The newest on-screen transform of every object with a drag Blender has not confirmed.
    overrides(target) {
      const state = this.states.get(target), overrides = new Map();
      for (const {name, after} of [...(state?.flight?.drags ?? []), ...(state?.queued ?? [])]) {
        if (after) overrides.set(name, after);
      }
      return overrides;
    }

    // Drops queued drags of objects that no longer exist (deleted by the user).
    forget(target, names) {
      const state = this.states.get(target), gone = new Set(names);
      if (!state) return;
      state.queued = state.queued.filter(drag => !gone.has(drag.name));
      for (const name of gone) if (!state.flight?.drags.some(drag => drag.name === name)) state.confirmed.delete(name);
      if (!state.queued.length && !state.flight) this.stop(state);
      this.persist(target);
      this.changed(target);
    }

    schedule(target, delay = this.delay) {
      const state = this.state(target);
      this.stop(state);
      state.timer = this.later(() => { state.timer = null; void this.flush(target); }, delay);
    }

    stop(state) {
      if (state.timer !== null) this.cancel(state.timer);
      state.timer = null;
    }

    // Sends the queued drags now. Resolves true once that batch finished, false
    // when nothing was sent (nothing queued, or another scene change runs).
    flush(target) {
      const state = this.state(target);
      this.resume(target);
      this.stop(state);
      if (state.flight) return state.flight.promise.then(() => false);
      if (!state.queued.length) return Promise.resolve(false);
      if (this.gone(target)) {
        state.queued = [];
        state.confirmed.clear();
        return Promise.resolve(false);
      }
      if (!this.ready(target)) {
        this.schedule(target, 400);
        return Promise.resolve(false);
      }
      // Drags a run handed back (requeue) wait until the run is over and its final scene is the
      // conversation's: sent now, they would be saved on the scene from before the run (SA-J4).
      if (state.afterRun && this.duringRun(target)) {
        this.schedule(target, 400);
        return Promise.resolve(false);
      }
      state.afterRun = false;
      // One step per call: the first drag (stroke) waiting; the rest follow when it returns.
      const count = stepLength(state.queued);
      const drags = state.queued.slice(0, count), base = target.asset;
      state.queued = state.queued.slice(count);
      const edits = coalesce(drags);
      const flight = {drags};
      flight.promise = (async () => {
        let result = null, error = null;
        try {
          const request = {sceneId:target.sceneId,data:base.glb, native:base.native ?? null, title:target.title, edits};
          if (this.command !== 'edit_scene') {
            request.conversation = this.conversation(target) ?? null;
            request.duringRun = !!this.duringRun(target);
            request.ops = opsFor(drags);
          }
          result = await this.invoke(this.command, request);
        } catch (caught) {
          error = caught ?? new Error('The scene edit failed.');
        }
        state.flight = null;
        if (result?.requeue) {
          // The agent's run ended before it could apply them: the same drags go again, to the idle scene.
          state.queued = [...drags, ...state.queued];
          state.afterRun = true;
          this.persist(target);
          this.schedule(target, 0);
          this.changed(target);
          return true;
        }
        // Compare and swap: the returned scene is the base plus these drags. When the conversation's
        // scene changed meanwhile (the run's result, an agent's checkpoint), taking it would throw that
        // change away: the drags go again, on the scene that is there now (SA-J4).
        if (!error && result && !result.queued && target.asset !== base && (state.rebases = (state.rebases | 0) + 1) <= 8) {
          state.queued = [...drags, ...state.queued];
          this.persist(target);
          this.schedule(target, 0);
          this.changed(target);
          return true;
        }
        state.rebases = 0;
        const names = new Set(drags.map(drag => drag.name));
        // Newest wins: an agent change of the same object after the drag replaces it (user_ops.rs).
        const superseded = (result?.superseded ?? []).filter(name => names.has(name));
        const failed = error ? names
          : new Set([...(result?.failed_edits ?? []), ...(result?.failed ?? [])].map(failure => failure?.name)
            .concat(superseded).filter(name => names.has(name)));
        // Failed objects go back to the transform Blender last confirmed; their
        // newer queued drags were relative to the failed one and go too.
        const reverts = new Map();
        for (const name of failed) {
          if (state.confirmed.has(name)) reverts.set(name, state.confirmed.get(name));
          state.confirmed.delete(name);
        }
        state.queued = state.queued.filter(drag => !failed.has(drag.name));
        for (const name of names) {
          if (failed.has(name)) continue;
          const newer = state.queued.some(drag => drag.name === name);
          const sent = drags.filter(drag => drag.name === name).at(-1)?.after;
          if (newer && sent) state.confirmed.set(name, sent);
          else state.confirmed.delete(name);
        }
        try {
          // The app takes the returned scene (target.asset) here; the saved drags then name it.
          this.settled(target, {result:error || result?.queued ? null : result, error, base, reverts, failed:[...failed],
            superseded, edits, label:stepLabel(drags)});
        } finally {
          this.persist(target);
          // The next step waiting goes now (each its own call), after the pause if the user is still moving things.
          if (state.queued.length && state.timer === null) void this.flush(target);
          else if (!state.queued.length) this.stop(state);
          this.changed(target);
        }
        return true;
      })();
      state.flight = flight;
      this.persist(target);
      this.changed(target);
      return flight.promise;
    }

    // Sends everything pending and waits until Blender has it all. Resolves
    // false if a batch could not start (another scene change is running).
    async settle(target) {
      const state = this.state(target);
      this.resume(target);
      for (let rounds = 0; this.pending(target) && rounds < 100; rounds++) {
        if (state.flight) { await state.flight.promise; continue; }
        if (!await this.flush(target) && !state.flight && state.queued.length) return false;
      }
      return this.idle(target);
    }

    // Mirrors the pending drags into the conversation, relative to its saved scene.
    persist(target) {
      const state = this.states.get(target);
      const drags = [...(state?.flight?.drags ?? []), ...(state?.queued ?? [])];
      target.pendingMoves = drags.length ? {base:fingerprint(target.asset), drags:drags.map(drag => ({...drag}))} : null;
    }

    // Saved drags from an earlier session go back in the queue when the saved
    // scene they belong to is the one loaded; otherwise they are dropped.
    resume(target) {
      const state = this.state(target);
      if (state.resumed || !target.sceneLoaded || !target.asset) return;
      state.resumed = true;
      const saved = target.pendingMoves;
      target.pendingMoves = null;
      if (!saved?.drags?.length) return;
      if (saved.base !== fingerprint(target.asset)) {
        console.warn('Dropped saved gizmo moves: the scene they belong to changed.');
        return;
      }
      for (const drag of saved.drags) {
        if (typeof drag?.name !== 'string' || !drag.edit) continue;
        state.queued.push({name:drag.name, edit:drag.edit, before:copy(drag.before), after:copy(drag.after),
          ...(drag.stroke === undefined ? {} : {stroke:drag.stroke})});
        if (!state.confirmed.has(drag.name) && drag.before) state.confirmed.set(drag.name, copy(drag.before));
      }
      this.persist(target);
      if (state.queued.length) this.schedule(target);
    }
  }

  const api = {MoveQueue, stepLength, stepLabel, coalesce, transformEdit, net, fingerprint, matrixOf, opsFor};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricMoveQueue = api;
})(globalThis);
