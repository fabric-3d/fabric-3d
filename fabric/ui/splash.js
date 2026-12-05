// The splash: the Fabric logo and one plain status line, shown from the
// window's first frame (index.html draws it before any other script loads)
// until the shell answers input. It follows the saved appearance (Auto,
// Light or Dark) before the app's own stylesheet is applied.
//
// Only on a cold start. On a restart (Fabric relaunching itself: startup.rs
// sets `__FABRIC_START__.restarted` before any script runs) or a reload of
// the window (this page's session storage outlives a reload, never the
// process), the app shell shows at once with a thin loading line instead,
// and app.js puts back the open conversation and its scroll position.
//   FabricSplash.status('Loading your conversations…')
//   FabricSplash.done()   hides it (app.js, once the list is shown)
const FabricSplash = (() => {
  const scope = typeof window === 'undefined' ? globalThis : window;
  const state = {text: 'Starting Fabric…', shown: true, painted: false, restarted: false};
  const SESSION = 'fabric-window-session';

  // A restart or a reload, told apart from a cold start by facts, not timing.
  function isRestart(start, session) {
    if (start?.restarted === true) return true;
    try { return session?.getItem(SESSION) === 'open'; } catch { return false; }
  }
  function remember(session) {
    try { session?.setItem(SESSION, 'open'); } catch {}
  }
  const element = () => scope.document?.getElementById('fabric-splash');

  function appearance(storage) {
    try {
      const saved = storage?.getItem('fabric3d-appearance');
      return saved === 'light' || saved === 'dark' ? saved : 'light dark';
    } catch {
      return 'light dark';
    }
  }

  function status(text) {
    state.text = String(text ?? '');
    const line = element()?.querySelector('[data-splash-status]');
    if (line) line.textContent = state.text;
  }

  function done() {
    if (!state.shown) return;
    state.shown = false;
    const splash = element();
    if (!splash) return;
    splash.dataset.done = '';
    splash.setAttribute('aria-hidden', 'true');
    // Gone after its short fade; never in the way of a click.
    setTimeout(() => splash.remove(), 200);
  }

  // The first frame with the splash on screen: the `splash` timing mark.
  function reportPainted() {
    if(!element()){
      scope.document?.addEventListener?.('DOMContentLoaded',reportPainted,{once:true});
      return;
    }
    const frame = scope.requestAnimationFrame?.bind(scope);
    if (!frame) return;
    frame(() => frame(() => {
      state.painted = true;
      try {
        scope.performance?.mark?.('fabric-splash');
        scope.__TAURI__?.core?.invoke('startup_mark', {name: 'splash', detail: null})?.catch?.(() => {});
      } catch {}
    }));
  }

  // The quiet form: no logo or text over the app, a thin line under the
  // title bar until the list is ready.
  function quiet() {
    const splash = element();
    if (!splash) return false;
    splash.dataset.quiet = '';
    splash.setAttribute('aria-label', 'Loading');
    return true;
  }

  if (scope.document) {
    try { scope.document.documentElement.style.colorScheme = appearance(scope.localStorage); } catch {}
    let session;
    try { session = scope.sessionStorage; } catch {}
    state.restarted = isRestart(scope.__FABRIC_START__, session);
    remember(session);
    // Set before the splash element is even parsed, so its first frame is
    // already the quiet form (index.html styles html[data-restart]).
    if (state.restarted) {
      try { scope.document.documentElement.dataset.restart = ''; } catch {}
      if (!quiet()) scope.document.addEventListener?.('DOMContentLoaded', quiet, {once: true});
    }
    reportPainted();
  }

  return {status, done, appearance, isRestart, remember, quiet, state};
})();

// A top-level const is not a property of the window: app.js reaches it as window.FabricSplash.
if (typeof window !== 'undefined') window.FabricSplash = FabricSplash;
if (typeof module === 'object' && module.exports) module.exports = FabricSplash;
