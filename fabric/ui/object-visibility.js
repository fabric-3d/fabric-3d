// Hiding objects in the viewport: which are hidden, the menu entries and
// their reasons when disabled, the Blender-style shortcuts, and the Objects
// list with its eye toggles. State only; app.js applies it to the viewers.
(function (root) {
  const node = typeof module === 'object' && module.exports;

  const hiddenSet = target => new Set(Array.isArray(target?.hiddenObjects) ? target.hiddenObjects : []);

  // The hidden names after showing or hiding `names`, kept to objects that
  // exist (`all`), in scene order.
  function change(hidden, names, visible, all) {
    const next = new Set(hidden);
    for (const name of names) if (visible) next.delete(name); else next.add(name);
    return (all ?? [...next]).filter(name => next.has(name));
  }
  // "Hide others": everything but `keep`.
  const isolate = (all, keep) => all.filter(name => !keep.includes(name));

  // The viewport menu's entries. A disabled entry always says why.
  function menuItems({selection = [], clicked = null, all = [], hidden = [], busy = false, displayName = name => name} = {}) {
    const hiddenNow = new Set(hidden);
    const shown = all.filter(name => !hiddenNow.has(name));
    // A right-click on a mesh outside the selection acts on that mesh.
    const subject = clicked && !selection.includes(clicked) ? [clicked] : selection.filter(name => !hiddenNow.has(name));
    const one = subject.length === 1 && clicked && !selection.includes(clicked);
    const none = !all.length ? 'There is nothing in the scene yet' : 'Select a mesh first';
    const working = 'Fabric is working';
    const others = shown.filter(name => !subject.includes(name));
    return [
      {id: 'hide', label: one ? 'Hide ' + displayName(subject[0]) : 'Hide selected', shortcut: 'H', names: subject,
        disabled: busy || !subject.length, title: busy ? working : !subject.length ? none : ''},
      {id: 'isolate', label: 'Hide others', shortcut: 'Shift+H', names: others,
        disabled: busy || !subject.length || !others.length, title: busy ? working : !subject.length ? none : !others.length ? 'Nothing else is showing' : ''},
      {id: 'show-all', label: 'Show all', shortcut: 'Alt+H', names: [...hiddenNow],
        disabled: busy || !hiddenNow.size, title: busy ? working : !hiddenNow.size ? 'Nothing is hidden' : ''},
    ];
  }

  // H hides the selection, Shift+H hides the others, Alt+H shows everything
  // (Blender's keys). Never with Ctrl/Cmd, and never while typing: the caller
  // passes only keys pressed outside text fields.
  function shortcut(event) {
    // Option+H types "˙" on a Mac: the key's position counts there (keys.js).
    const keys = root.FabricKeys ?? (node ? require('./keys.js') : null);
    const letter = keys ? keys.letter(event ?? {}) : String(event?.key).toLowerCase();
    if (!event || event.ctrlKey || event.metaKey || letter !== 'h') return null;
    if (event.altKey && event.shiftKey) return null;
    return event.altKey ? 'show-all' : event.shiftKey ? 'isolate' : 'hide';
  }
  const typing = target => !!target?.closest?.('textarea,input,select,[contenteditable]');

  const summary = (all, hidden) => {
    const count = all.filter(name => hidden.includes(name)).length;
    return all.length + (all.length === 1 ? ' object' : ' objects') + (count ? ' · ' + count + ' hidden' : '');
  };

  // The Objects list: a row per object (click selects and frames it) and an
  // eye button that hides or shows it.
  function renderList(document, list, {all = [], hidden = [], selection = [], busy = false, displayName = name => name, onToggle, onPick} = {}) {
    const hiddenNow = new Set(hidden), selected = new Set(selection);
    const rows = all.map(name => {
      const row = document.createElement('li');
      row.setAttribute('data-object', name);
      if (hiddenNow.has(name)) row.setAttribute('data-hidden', '');
      if (selected.has(name)) row.setAttribute('aria-current', 'true');
      const pick = document.createElement('button');
      pick.setAttribute('type', 'button');
      pick.className = 'object-name';
      pick.textContent = displayName(name);
      pick.setAttribute('title', hiddenNow.has(name) ? 'Hidden. Click to show, select and frame it' : 'Select and frame ' + displayName(name));
      pick.onclick = () => onPick?.(name);
      const eye = document.createElement('button');
      eye.setAttribute('type', 'button');
      eye.className = 'object-eye';
      eye.setAttribute('aria-pressed', String(!hiddenNow.has(name)));
      eye.setAttribute('aria-label', (hiddenNow.has(name) ? 'Show ' : 'Hide ') + displayName(name));
      eye.setAttribute('title', busy ? 'Fabric is working' : hiddenNow.has(name) ? 'Show' : 'Hide');
      if (busy) eye.setAttribute('disabled', '');
      eye.onclick = () => onToggle?.(name, hiddenNow.has(name));
      row.append(pick, eye);
      return row;
    });
    list.replaceChildren(...rows);
    return rows.length;
  }

  // The undo step a Hide or Show leaves: "Hid Lamp", "Showed 3 objects".
  function stepLabel(names, visible, displayName = name => name) {
    const list = [...new Set(names ?? [])];
    const what = list.length === 1 ? displayName(list[0]) : list.length + ' objects';
    return (visible ? 'Showed ' : 'Hid ') + what;
  }

  const api = {hiddenSet, change, isolate, menuItems, shortcut, typing, summary, renderList, stepLabel};
  if (node) module.exports = api;
  else root.FabricVisibility = api;
})(typeof window === 'undefined' ? globalThis : window);
