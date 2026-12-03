// The viewport's "Opening scene…" state while a saved conversation's scene
// loads: reading its files and stored pieces from disk (counted, so the bar
// shows real progress), then building the viewport. It appears only once a
// load has taken DELAY ms, so small scenes open without a flash, and only
// for the conversation on screen: each load is keyed by its conversation,
// and selecting another one shows that one's state (or nothing).
//
// `load` runs one load and applies its result only while it is still
// wanted. A result that arrives after the user moved on is dropped, never
// applied to (or saved as) another conversation, and an error always clears
// the indicator before it reaches the caller.
const FabricSceneLoading = (() => {
  const DELAY = 300;

  function text(state) {
    if (state.phase === 'viewport') return 'Building the viewport…';
    if (state.total > 1) return 'Opening scene… ' + Math.min(state.done, state.total) + ' of ' + state.total + ' parts';
    return 'Opening scene…';
  }

  function view(state) {
    const fraction = state.phase === 'viewport' || state.total <= 1 ? null : Math.min(1, state.done / state.total);
    return {text: text(state), fraction, phase: state.phase};
  }

  // `render(view | null)` draws the indicator; timers and clock are
  // injectable for tests.
  function indicator({render, delay = DELAY, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout}) {
    const loads = new Map();
    let focused = null, timer = null, shown = null, next = 0;

    function refresh() {
      clearTimer(timer);
      timer = null;
      const load = loads.get(focused);
      if (!load) return draw(null);
      const wait = delay - (now() - load.started);
      if (wait > 0) {
        draw(null);
        timer = setTimer(refresh, wait);
        return;
      }
      draw(view(load));
    }

    function draw(value) {
      if (JSON.stringify(value) === JSON.stringify(shown)) return;
      shown = value;
      render(value);
    }

    return {
      // A load of `key` starts; returns its token for the calls below.
      start(key) {
        const token = ++next;
        loads.set(key, {token, started: now(), done: 0, total: 0, phase: 'read'});
        if (key === focused) refresh();
        return token;
      },
      progress(key, token, {done, total}) {
        const load = loads.get(key);
        if (load?.token !== token) return;
        Object.assign(load, {done, total});
        if (key === focused && shown) refresh();
      },
      phase(key, token, phase) {
        const load = loads.get(key);
        if (load?.token !== token) return;
        load.phase = phase;
        if (key === focused && shown) refresh();
      },
      finish(key, token) {
        if (loads.get(key)?.token !== token) return;
        loads.delete(key);
        if (key === focused) refresh();
      },
      // The conversation now on screen.
      focus(key) {
        focused = key;
        refresh();
      },
      loading: key => loads.has(key),
      get shown() { return shown; },
    };
  }

  // One scene load for `key`. `read(onProgress)` resolves to the scene, or
  // `undefined` when it stopped early because it was no longer wanted.
  // `apply(scene)` runs only if `wanted()` still holds when the result
  // arrives; it may return a promise for the viewport build, which keeps
  // the indicator (as "Building the viewport…") until it settles without
  // holding up the returned promise. Resolves to whether it was applied.
  async function load({key, indicator, read, wanted, apply}) {
    const token = indicator?.start(key);
    let building = null;
    try {
      const scene = await read(progress => indicator?.progress(key, token, progress));
      if (scene === undefined || !wanted()) return false;
      building = apply(scene) ?? null;
      return true;
    } finally {
      if (building && typeof building.then === 'function') {
        indicator?.phase(key, token, 'viewport');
        Promise.resolve(building).catch(() => {}).then(() => indicator?.finish(key, token));
      } else {
        indicator?.finish(key, token);
      }
    }
  }

  return {DELAY, indicator, load, text};
})();

if (typeof module === 'object' && module.exports) module.exports = FabricSceneLoading;
