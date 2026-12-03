// The key hints at the left of the bar under the viewport, as in Blender's status bar: what the
// keys and the mouse do right now. `hints(state)` is the one place that maps the viewer's state
// (read by app.js `keyHintState` from the same fields the key and pointer handlers use:
// edit-mode.js, transform-gizmo.js and app.js's Object mode selection) to the hints shown, so a
// hint cannot promise a key that does nothing. `render` draws them; `fit` hides the hints that do
// not fit, from the right, whole.
//
// A hint is {keys, label, on?, plain?, quiet?}: `keys` are alternatives ("Esc" or right-click), each
// a key, a mouse action ('lmb', 'rmb', 'mmb', 'wheel', with '-drag' for a drag) or a combination
// joined by '+'; `plain` shows them side by side without "/" (1 2 3), `on` marks a mode that is on,
// `quiet` a hint with no keys.
(root => {
  const hint = (keys, label, extra) => ({keys, label, ...extra});
  const MOUSE = ['lmb', 'rmb', 'mmb', 'wheel'];
  const KEY_TEXT = {Shift:'⇧', Enter:'↵', Escape:'Esc', Esc:'Esc', Ctrl:'Ctrl', Tab:'Tab', PgUp:'PgUp', '0-9':'0–9'};
  const KEY_NAME = {Shift:'Shift', Enter:'Enter', Esc:'Escape', lmb:'Left click', rmb:'Right click', mmb:'Middle click',
    wheel:'Mouse wheel', '0-9':'Number keys'};
  // A Mac's keys: Ctrl in a hint is ⌘ there (Control+click is the right click, keys.js) and Alt is ⌥.
  const MAC_TEXT = {Ctrl:'⌘', Alt:'⌥'};
  const MAC_NAME = {Ctrl:'Command', Alt:'Option'};
  const macDocument = doc => !!(root.FabricKeys ?? (typeof require !== 'undefined' ? require('./keys.js') : null))?.isMac(doc?.defaultView?.navigator);

  // The camera moves. A middle drag orbits as in Blender; with the box tool every plain left drag is
  // a box, so the left drag orbits with Alt (owner, Nov 26).
  const navigation = (box = false) => [hint([box ? 'Alt+lmb-drag' : 'lmb-drag', 'mmb-drag'], 'Orbit'),
    hint(['Shift+rmb-drag'], 'Pan'), hint(['wheel'], 'Zoom')];

  // What a running transform takes: a key one (G, R, S then the mouse) or a handle being dragged.
  // As in Blender, a modal state leads with how to leave it, which a narrow bar keeps longest.
  function transformHints(t) {
    const list = [];
    if (t.kind === 'handle') {
      list.push(hint(['Esc'], 'Cancel'), hint(['lmb'], 'Release to confirm'));
    } else {
      list.push(hint(['Esc', 'rmb'], 'Cancel'), hint(['Enter', 'lmb'], 'Confirm'), hint(['X', 'Y', 'Z'], 'Axis', {plain:true}));
      // Object mode: the same axis key again constrains to the object's own axis, a third time frees it.
      // Edit Mode: again frees it.
      if (t.axis) {
        const again = !t.edit && t.space !== 'local' ? 'Local axis' : 'Free';
        list.push(hint([t.axis.toUpperCase()], again));
      }
      list.push(hint(['0-9'], 'Value'));
    }
    list.push(hint(['Shift'], 'Precise'), hint(['Ctrl'], 'Snap'));
    if (t.proportional) list.push(hint(['wheel', 'PgUp'], 'Proportional size'));
    return list;
  }

  // The state's kind, which the bar shows as data-hint-context (and tests read).
  function context(state) {
    if (!state || state.context !== 'scene') return 'none';
    if (state.typing) return 'typing';
    if (state.transform) return 'transform';
    if (state.picking === 'circle') return 'circle';
    if (state.picking === 'box') return 'box';
    if (state.point) return 'point';
    if (state.placement) return 'align';
    return state.mode === 'edit' ? 'edit' : 'object';
  }

  // state: {context:'scene' (the 3D Editor's view) or anything else, typing, mode:'object'|'edit',
  //   transform:null|{kind:'key'|'handle', axis, space, edit, proportional}, picking:null|'box'|'circle',
  //   boxTool, point, placement, selected (objects), canTransform, canEdit, proportional (Edit Mode on)}
  function hints(state) {
    switch (context(state)) {
      case 'none': return [];
      // Keys typed into a field are the field's: say so, quietly, instead of promising shortcuts.
      case 'typing': return [hint([], 'Typing · click the 3D view for its keys', {quiet:true})];
      case 'transform': return transformHints(state.transform);
      case 'circle': return [hint(['Esc', 'rmb', 'Enter'], 'Done'), hint(['lmb-drag'], 'Select'),
        hint(['Shift+lmb-drag', 'mmb-drag'], 'Deselect'), hint(['wheel'], 'Size')];
      case 'box': return [hint(['Esc', 'rmb'], 'Cancel'), hint(['lmb-drag'], 'Box'), hint(['Shift+lmb-drag'], 'Add'),
        hint(['Ctrl+lmb-drag'], 'Subtract'), ...navigation(true)];
      case 'point': return [hint(['lmb'], 'Point at a spot'), hint(['Esc'], 'Stop pointing'), ...navigation()];
      case 'align': return [hint(['Esc'], 'Cancel align'), ...navigation()];
    }
    const list = [];
    // The box tool keeps every left drag a box; a click still selects.
    if (state.boxTool) list.push(hint(['lmb-drag'], 'Box'), hint(['Shift+lmb-drag'], 'Add'), hint(['Ctrl+lmb-drag'], 'Subtract'));
    list.push(hint(['lmb'], 'Select'));
    if (state.mode === 'edit') {
      list.push(hint(['B'], 'Box'), hint(['C'], 'Circle'), hint(['1', '2', '3'], 'Vertex/Edge/Face', {plain:true}),
        hint(['G'], 'Move'), hint(['R'], 'Rotate'), hint(['S'], 'Scale'),
        hint(['O'], 'Proportional', state.proportional ? {on:true} : undefined), hint(['N'], 'Values'),
        hint(['Tab'], 'Object Mode'));
      list.push(...navigation(state.boxTool));
      return list;
    }
    list.push(hint(['B'], 'Box'), hint(['C'], 'Circle'));
    if (state.canTransform) list.push(hint(['G'], 'Move'), hint(['R'], 'Rotate'), hint(['S'], 'Scale'));
    if (state.canTransform || state.selected) list.push(hint(['N'], 'Values'));
    if (state.canEdit) list.push(hint(['Tab'], 'Edit Mode'));
    if (state.selected) list.push(hint(['H'], 'Hide'));
    if (state.boxTool) list.push(hint(['Esc'], 'Select tool'));
    // Camera moves last: a narrow bar drops them first and keeps the actions (as Edit Mode does).
    list.push(...navigation(state.boxTool));
    return list;
  }

  // A small mouse with the button used filled; a drag adds a cross of arrows beside it.
  function mouseIcon(doc, token) {
    const [button, drag] = token.split('-');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', drag ? '0 0 19 16' : '0 0 12 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'key-mouse');
    const path = (d, cls) => { const p = doc.createElementNS(ns, 'path'); p.setAttribute('d', d); if (cls) p.setAttribute('class', cls); svg.append(p); };
    path('M6 1.5h0a4.5 4.5 0 0 1 4.5 4.5v4a4.5 4.5 0 0 1-9 0v-4A4.5 4.5 0 0 1 6 1.5zM1.5 7h9M6 1.5V7', 'mouse-body');
    if (button === 'lmb') path('M6 1.5V7H1.5V6A4.5 4.5 0 0 1 6 1.5z', 'mouse-on');
    else if (button === 'rmb') path('M6 1.5V7h4.5V6A4.5 4.5 0 0 0 6 1.5z', 'mouse-on');
    else if (button === 'mmb') path('M5 3h2v4H5z', 'mouse-on');
    else if (button === 'wheel') path('M5 3h2v4H5zM6 9.2l-1.6 1.6h3.2z', 'mouse-on');
    if (drag) path('M15.5 4.5v7M12 8h7M14.3 5.7l1.2-1.2 1.2 1.2M14.3 10.3l1.2 1.2 1.2-1.2', 'mouse-drag');
    return svg;
  }

  const describe = (token, mac = false) => token.split('+').map(part => KEY_NAME[part.replace(/-drag$/, '')]
    ? KEY_NAME[part.replace(/-drag$/, '')] + (part.endsWith('-drag') ? ' drag' : '') : (mac && MAC_NAME[part]) || part).join(' + ');

  // One hint: its keys as chips (alternatives split by a thin slash), then its label.
  function hintElement(doc, item) {
    const mac = macDocument(doc);
    const element = doc.createElement('span');
    element.className = 'key-hint';
    if (item.on) element.dataset.on = '';
    if (item.quiet) element.dataset.quiet = '';
    const keys = doc.createElement('span');
    keys.className = 'key-hint-keys';
    item.keys.forEach((alternative, index) => {
      if (index && !item.plain) { const slash = doc.createElement('span'); slash.className = 'key-or'; slash.textContent = '/'; keys.append(slash); }
      for (const part of alternative.split('+')) {
        if (MOUSE.includes(part.replace(/-drag$/, ''))) keys.append(mouseIcon(doc, part));
        else { const chip = doc.createElement('kbd'); chip.textContent = (mac && MAC_TEXT[part]) || (KEY_TEXT[part] ?? part); keys.append(chip); }
      }
    });
    const label = doc.createElement('span');
    label.className = 'key-hint-label';
    label.textContent = item.label;
    element.title = item.keys.length ? item.keys.map(token => describe(token, mac)).join(item.plain ? ', ' : ' or ') + ': ' + item.label : item.label;
    element.append(keys, label);
    return element;
  }

  // Draws `list` into `container` (only when it changed) and fits it.
  function render(container, list, {context:kind = ''} = {}) {
    const doc = container.ownerDocument;
    const key = JSON.stringify(list);
    container.dataset.hintContext = kind;
    if (container.dataset.hintList !== key) {
      container.dataset.hintList = key;
      container.replaceChildren(...list.map(item => hintElement(doc, item)));
    }
    fit(container);
  }

  // Hides whole hints from the right until the rest fits the container's width.
  function fit(container) {
    const items = [...container.children];
    for (const item of items) item.hidden = false;
    const limit = container.clientWidth;
    if (!limit) return;
    const left = container.getBoundingClientRect().left;
    let cut = false;
    for (const item of items) {
      if (!cut && item.getBoundingClientRect().right - left > limit + .5) cut = true;
      item.hidden = cut;
    }
  }

  const api = {hints, context, transformHints, navigation, render, fit, describe};
  root.FabricKeyHints = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
