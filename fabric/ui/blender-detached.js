// A Blender Fabric left open when it closed (blender_detach.rs). Opening the
// conversation again offers, once per app session and only by the user's
// choice: reconnect a Blender that is still open, or bring in (one undo step)
// or discard the changes one that has since closed saved. Nothing is taken or
// dropped without that choice; Fabric's own newer steps stay in its undo.
(root => {
  const when = at => {
    if (!at) return '';
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? '' : ' (saved ' + date.toLocaleString([], {dateStyle:'medium', timeStyle:'short'}) + ')';
  };

  // The dialog for a status from blender_detached_status, or null when there is nothing to offer.
  function offer(status) {
    if (status?.state === 'running') {
      return {
        kind: 'running',
        heading: 'This scene is still open in Blender',
        detail: 'Fabric closed while this scene was open in Blender, so that Blender is no longer synced. '
          + 'Reconnect it to sync again: what you changed there comes in as one step you can undo.'
          + (status.diverged ? ' The scene also changed here since; that version stays one undo step back.' : ''),
        primary: 'Reconnect',
        secondary: null,
        cancel: 'Not now',
      };
    }
    if (status?.state === 'saved') {
      return {
        kind: 'saved',
        heading: 'Bring in the changes you made in Blender?',
        detail: 'You changed this scene in Blender after Fabric closed' + when(status.at) + '. '
          + 'Bring them in as one step you can undo, or discard them.'
          + (status.diverged ? ' The scene also changed here since; that version stays one undo step back.' : ''),
        primary: 'Bring in changes',
        secondary: 'Discard',
        cancel: 'Later',
      };
    }
    return null;
  }

  // Ask at most once per conversation per app session (unless the user acted on it).
  class Offers {
    constructor() { this.asked = new Set(); }
    shouldAsk(id) { return !!id && !this.asked.has(id); }
    markAsked(id) { this.asked.add(id); }
    forget(id) { this.asked.delete(id); }
  }

  const api = {offer, Offers};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricBlenderDetached = api;
})(typeof window === 'object' ? window : globalThis);
