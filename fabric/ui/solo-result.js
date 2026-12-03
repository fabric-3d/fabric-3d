// The single assistant's result: Fabric's closing statement, written from
// what was measured (solo.rs `closing`), in one voice. No internal agent
// names, and never "Finished" unless something measurably changed.
(function (root) {
  const SENDER = 'Fabric';

  // The chat name for an event's agent: the single assistant is "Fabric".
  function who(agent) {
    return agent === 'fabric' ? SENDER : '@' + agent;
  }

  // null for a result of the multi-agent pipeline (it has no outcome record).
  function read(result) {
    const outcome = result?.outcome;
    if (!outcome || typeof outcome !== 'object' || typeof outcome.status !== 'string') return null;
    // A picture waiting for approval is shown by the proposal's own message.
    if (result.reference_request || result.reference_choice || result.draft_images) return null;
    const labels = {done: 'Finished', partly_done: 'Partly done', not_done: 'Nothing changed', answered: 'Answered',
      question: 'Awaiting your reply', waiting: 'Awaiting your reply'};
    const text = String(result.summary ?? '').trim() || (outcome.status === 'done' ? 'The scene changed.' : 'Nothing in the scene was changed.');
    const shot = result.before_after;
    const picture = shot && typeof shot.base64 === 'string' && outcome.status !== 'not_done'
      ? {base64: shot.base64, mime: shot.mime || 'image/png', name: shot.name || 'before-after.png', caption: shot.caption || 'Before and after'} : null;
    // The closing card's meta (ui/chat-timeline.js, turn[8]): the outcome,
    // `changed: false` when Fabric measured no difference, and the before and
    // after close-ups as the proof pictures. A question or a plain answer has
    // no result card.
    let meta = null;
    if (['done', 'partly_done', 'not_done'].includes(outcome.status)) {
      const unchanged = result.changed === false;
      meta = {outcome: outcome.status === 'partly_done' ? 'partial' : outcome.status === 'done' || unchanged ? 'done' : 'failed'};
      if (unchanged) meta.changed = false;
      const proof = side => (picture && typeof shot[side] === 'string' ? {mime: 'image/png', base64: shot[side]} : null);
      if (proof('before') && proof('after')) { meta.before = proof('before'); meta.after = proof('after'); }
    }
    return {sender: SENDER, text, label: labels[outcome.status] ?? 'Answered', status: outcome.status, picture, meta,
      changes: Array.isArray(outcome.changes) ? outcome.changes : [], notDone: Array.isArray(outcome.not_done) ? outcome.not_done : []};
  }

  const api = {SENDER, who, read};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricSoloResult = api;
})(typeof window === 'undefined' ? globalThis : window);
