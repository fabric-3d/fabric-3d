// Group selection in the conversation list, with desktop file-manager rules:
// Ctrl/Cmd-click toggles a row, Shift-click selects the range from the anchor
// (Ctrl/Cmd+Shift adds the range), Ctrl/Cmd+A selects every visible row and
// Esc clears. A plain click opens a conversation and clears the selection.
//
// The selection is a set of scene ids plus the anchor. `order` is always the
// visible rows, top to bottom: a row hidden by the search or a collapsed
// project is never selected, so a group action never touches what the user
// cannot see (retain() drops such rows whenever the list changes).
(root => {
  function create() {
    return {ids: new Set(), anchor: null};
  }

  function toggle(state, id) {
    if (state.ids.has(id)) state.ids.delete(id);
    else state.ids.add(id);
    state.anchor = id;
    return state;
  }

  // From the anchor to `id` in the visible order. Without an anchor (or one
  // no longer visible) `fallback` (the open row) is used, else `id` alone.
  function range(state, order, id, {add = false, fallback = null} = {}) {
    const to = order.indexOf(id);
    if (to < 0) return state;
    let from = order.indexOf(state.anchor);
    if (from < 0) from = order.indexOf(fallback);
    if (from < 0) from = to;
    if (!add) state.ids.clear();
    for (let index = Math.min(from, to); index <= Math.max(from, to); index++) state.ids.add(order[index]);
    state.anchor = order[from];
    return state;
  }

  function all(state, order) {
    state.ids = new Set(order);
    if (!order.includes(state.anchor)) state.anchor = order[0] ?? null;
    return state;
  }

  function clear(state) {
    state.ids.clear();
    return state;
  }

  // Keep only rows still visible; reports whether anything was dropped.
  function retain(state, order) {
    const visible = new Set(order);
    let changed = false;
    for (const id of state.ids) if (!visible.has(id)) { state.ids.delete(id); changed = true; }
    if (state.anchor !== null && !visible.has(state.anchor)) state.anchor = null;
    return changed;
  }

  // The selected conversations, in the visible order.
  function selected(state, order, items, idOf = item => item.sceneId) {
    const byId = new Map(items.map(item => [idOf(item), item]));
    return order.filter(id => state.ids.has(id) && byId.has(id)).map(id => byId.get(id));
  }

  // A running conversation is never deleted: it is kept and named.
  function partitionForDelete(items) {
    return {deleting: items.filter(item => !item.busy), running: items.filter(item => item.busy)};
  }

  // The conversation to open when the open one is deleted with others: like a
  // single delete, the next one in the list, else the one before, else none
  // (the caller makes a blank one).
  function nextAfterDelete(chats, active, deleting) {
    const gone = new Set(deleting);
    const at = chats.indexOf(active);
    for (let index = at + 1; index < chats.length; index++) if (!gone.has(chats[index])) return chats[index];
    for (let index = at - 1; index >= 0; index--) if (!gone.has(chats[index])) return chats[index];
    return null;
  }

  // "“A”, “B” and 3 more": up to `limit` names for a confirmation.
  function nameList(names, limit = 5) {
    const quoted = names.slice(0, limit).map(name => '“' + name + '”');
    const more = names.length - quoted.length;
    if (more > 0) return quoted.join(', ') + ' and ' + more + ' more';
    if (quoted.length < 2) return quoted.join('');
    return quoted.slice(0, -1).join(', ') + ' and ' + quoted.at(-1);
  }

  const api = {create, toggle, range, all, clear, retain, selected, partitionForDelete, nextAfterDelete, nameList};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricConversationSelection = api;
})(globalThis);
