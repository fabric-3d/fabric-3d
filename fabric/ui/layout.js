// The window's panels: the conversation list and the chat resize by their
// splitters and collapse by their toggles; the widths are remembered. Loaded
// before app.js; it only touches layout attributes and CSS variables on
// #fabric-review, which redesign.css reads.
window.FabricLayout = (() => {
  const root = document.getElementById('fabric-review');
  const KEY = 'fabric-layout';
  const LIMITS = {sidebar: [200, 420, 264], chat: [300, 760, 400]};
  const narrow = window.matchMedia('(max-width: 1100px)');
  let state = {sidebar: LIMITS.sidebar[2], chat: LIMITS.chat[2], sidebarCollapsed: false, chatCollapsed: false, narrowSidebar: false};
  try {
    const stored=JSON.parse(localStorage.getItem(KEY)||'{}');
    if(!stored.version&&stored.chat===520)stored.chat=400;
    state={...state,...stored,version:2};
  } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };
  const clamp = (panel, value) => Math.min(LIMITS[panel][1], Math.max(LIMITS[panel][0], Math.round(Number(value) || LIMITS[panel][2])));

  // In a narrow window the list starts hidden and opens over the scene.
  const sidebarHidden = () => narrow.matches ? !state.narrowSidebar : state.sidebarCollapsed;

  function apply() {
    root.style.setProperty('--sidebar-w', clamp('sidebar', state.sidebar) + 'px');
    root.style.setProperty('--chat-w', clamp('chat', state.chat) + 'px');
    root.toggleAttribute('data-narrow', narrow.matches);
    root.toggleAttribute('data-sidebar-collapsed', sidebarHidden());
    root.toggleAttribute('data-chat-collapsed', !!state.chatCollapsed);
    for (const button of root.querySelectorAll('[data-toggle-sidebar]')) button.setAttribute('aria-expanded', String(!sidebarHidden()));
    for (const button of root.querySelectorAll('[data-toggle-chat]')) {
      button.setAttribute('aria-expanded', String(!state.chatCollapsed));
      button.title = state.chatCollapsed ? 'Show the chat' : 'Hide the chat';
      button.setAttribute('aria-label', button.title);
    }
    for (const splitter of root.querySelectorAll('[data-splitter]')) {
      const panel = splitter.dataset.splitter;
      splitter.setAttribute('aria-valuemin', LIMITS[panel][0]);
      splitter.setAttribute('aria-valuemax', LIMITS[panel][1]);
      splitter.setAttribute('aria-valuenow', clamp(panel, state[panel]));
    }
  }

  function toggleSidebar() {
    if (narrow.matches) state.narrowSidebar = !state.narrowSidebar;
    else state.sidebarCollapsed = !state.sidebarCollapsed;
    save(); apply();
  }
  function toggleChat(show) {
    state.chatCollapsed = show === undefined ? !state.chatCollapsed : !show;
    save(); apply();
  }
  for (const button of root.querySelectorAll('[data-toggle-sidebar]')) button.addEventListener('click', toggleSidebar);
  for (const button of root.querySelectorAll('[data-toggle-chat]')) button.addEventListener('click', () => toggleChat());
  // Picking a conversation in a narrow window puts the list away again.
  root.querySelector('.sidebar')?.addEventListener('click', event => {
    if (narrow.matches && state.narrowSidebar && event.target.closest('[data-conversation-scene],[data-page]')) { state.narrowSidebar = false; apply(); }
  });
  // Escape, with the focus in the activity drawer, closes it.
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const drawer = event.target.closest?.('[data-activity-drawer]');
    const toggle = drawer?.querySelector('[data-viewport-activity]');
    if (toggle?.getAttribute('aria-expanded') !== 'true') return;
    event.preventDefault();
    toggle.click();
    toggle.focus();
  });
  narrow.addEventListener('change', apply);

  for (const splitter of root.querySelectorAll('[data-splitter]')) {
    const panel = splitter.dataset.splitter;
    // The list grows to the right of its edge, the chat to the left of its.
    const direction = panel === 'sidebar' ? 1 : -1;
    splitter.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const start = event.clientX, from = clamp(panel, state[panel]);
      splitter.setPointerCapture(event.pointerId);
      root.setAttribute('data-resizing', '');
      const move = moved => { state[panel] = clamp(panel, from + (moved.clientX - start) * direction); apply(); };
      const done = () => {
        splitter.removeEventListener('pointermove', move);
        root.removeAttribute('data-resizing');
        save();
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', done, {once: true});
      splitter.addEventListener('pointercancel', done, {once: true});
    });
    splitter.addEventListener('dblclick', () => { state[panel] = LIMITS[panel][2]; save(); apply(); });
    splitter.addEventListener('keydown', event => {
      const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0;
      if (!step) return;
      event.preventDefault();
      state[panel] = clamp(panel, clamp(panel, state[panel]) + step * direction);
      save(); apply();
    });
  }

  // "See details" in the chat: the activity drawer under the viewport, or
  // the full log when this conversation has no steps to show.
  function openDrawer() {
    const toggle = root.querySelector('[data-viewport-activity]');
    if (toggle && !toggle.hidden) {
      if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
      toggle.focus();
    } else root.querySelector('[data-page=diagnostics]')?.click();
  }

  apply();
  return {openDrawer, toggleChat, toggleSidebar, apply};
})();
