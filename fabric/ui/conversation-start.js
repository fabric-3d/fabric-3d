// Fabric opens to a new, empty conversation that is not saved yet. Saved
// conversations stay listed and open (and load their scenes) only when the
// user selects one. The new conversation joins the saved list at the first
// save after the user does something in it: a message, a draft, an
// attachment, a model, a rename. Until then it lives only in memory, so
// relaunching never piles up empty "Untitled scene" entries, and "New
// conversation" reuses it instead of making another.
//
// Only conversations made in this session carry `unsaved`; a conversation
// loaded from disk never does, so nothing saved is ever left out of a save
// (an empty conversation an earlier build saved stays saved and listed).
const FabricStart = (() => {
  const size = value => value instanceof Map || value instanceof Set ? value.size : Array.isArray(value) ? value.length : 0;

  // Nothing in it the user made or would miss.
  function isBlank(chat) {
    if (!chat) return false;
    return !size(chat.messages) && !chat.asset && !size(chat.undo) && !size(chat.redo)
      && !size(chat.attachments) && !size(chat.references) && !size(chat.library) && !size(chat.board)
      && !size(chat.boardNotes) && !size(chat.renders) && !size(chat.deletedObjects)
      && !String(chat.draft ?? '').trim() && !chat.customTitle && !chat.promptTitle
      && !chat.pendingReference && !chat.pendingClarification && !chat.sharedRoom
      && !chat.job && !chat.busy && !chat.lastRun;
  }

  // A new conversation, not saved until it has something in it.
  function blank(chat) {
    chat.unsaved = true;
    return chat;
  }

  // Made in this session and still empty: left out of saves.
  function isUnsaved(chat) {
    return !!chat?.unsaved && isBlank(chat);
  }

  // What a save writes: every conversation except the unsaved empty ones,
  // with `selected` as an index into that list. A new conversation that now
  // has something in it is saved from here on, even if it empties again.
  function stored(chats, selected) {
    const list = [];
    for (const chat of chats) {
      if (chat.unsaved && !isBlank(chat)) delete chat.unsaved;
      if (!chat.unsaved) list.push(chat);
    }
    const index = list.indexOf(chats[selected]);
    return {list, selected: index < 0 ? 0 : index};
  }

  // The conversations at launch: the new empty one first (selected), then
  // every saved one, in their saved order.
  function launch(current, saved) {
    return {chats: [current, ...saved], selected: 0};
  }

  // The empty, unsaved conversation "New conversation" should open instead
  // of making another one.
  function reusable(chats) {
    return chats.find(isUnsaved) ?? null;
  }

  // After a restart or a reload (splash.js), Fabric opens where it was: the
  // conversation that was open and its scroll position (null: at the newest
  // item). `view` is what `lastView` recorded; a conversation no longer
  // listed, or a cold start, opens the new conversation as usual.
  function lastView(chat, scroll) {
    if (!chat || isUnsaved(chat) || typeof chat.sceneId !== 'string') return null;
    return {sceneId: chat.sceneId, scroll: Number.isFinite(scroll) ? Math.max(0, scroll) : null};
  }

  function reopen(chats, view, restarted) {
    if (!restarted || !view || typeof view.sceneId !== 'string') return null;
    const index = chats.findIndex(chat => chat.sceneId === view.sceneId && !isUnsaved(chat));
    return index < 0 ? null : {index, scroll: Number.isFinite(view.scroll) ? view.scroll : null};
  }

  return {isBlank, blank, isUnsaved, stored, launch, reusable, lastView, reopen};
})();

if (typeof module === 'object' && module.exports) module.exports = FabricStart;
