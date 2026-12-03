// Thumbs up and down on each agent response in the chat, and an optional
// "What went wrong?" panel under a thumbs down. Votes are kept with the
// conversation (chat.feedback, saved in the workspace index like the rest of
// the conversation) and each change is also appended to feedback.jsonl in the
// app data folder (feedback.rs). Builds made with a feedback endpoint can
// also send ratings to the Fabric team, but only after the user agrees: the
// first vote asks once, inline (CONSENT_QUESTION), and Settings can change
// the answer. Nothing reaches the agents: requests are built from
// chat.messages, which never holds feedback. Plain functions, so Node tests
// can load them.
(root => {
  const REASONS = [
    {id: 'request', label: 'Didn’t follow my request'},
    {id: 'quality', label: 'Model looks wrong or low quality'},
    {id: 'slow', label: 'Too slow'},
    {id: 'unclear', label: 'Didn’t say what it was doing'},
    {id: 'broke', label: 'Broke or lost part of the scene'},
    {id: 'other', label: 'Other'},
  ];
  const REASON_IDS = new Set(REASONS.map(reason => reason.id));
  const TEXT_LIMIT = 2000;
  const CONSENT_QUESTION = 'Send ratings to the Fabric team to help improve it? Includes your comment and a short excerpt of the reply.';
  // Every consent question on screen: answering one hides them all.
  const notices = new Set();
  function hideNotices() {
    for (const notice of notices) notice.hidden = true;
  }
  const EXCERPT_LIMIT = 280;
  const TRANSCRIPT_LABEL = 'Include a condensed transcript of this conversation';
  // What feedback_transcript.rs strips before a transcript leaves.
  const TRANSCRIPT_NEVER = 'Never sent: your user name, home folder paths, email addresses, links, API keys or tokens, your images, references or 3D models.';
  const TRANSCRIPT_MESSAGES = 200;
  const TRANSCRIPT_MESSAGE_LIMIT = 4000;

  // What the app sends for a ticked transcript, or null when unticked: the
  // conversation's text only (images are a flag, never their data), and the
  // rated reply's time so Fabric can find its job's diagnostics.
  function transcriptRequest(target, turn, id, include) {
    if (!include) return null;
    const messages = (target?.messages ?? []).filter(item => Array.isArray(item) && typeof item[0] === 'string')
      .slice(-TRANSCRIPT_MESSAGES)
      .map(([sender, message, stamp, image]) => [sender, String(message ?? '').slice(0, TRANSCRIPT_MESSAGE_LIMIT),
        Number.isFinite(stamp) ? stamp : null, !!image]);
    return {conversation: String(target?.sceneId ?? ''), message: id,
      stamp: Number.isFinite(turn?.[2]) ? Math.round(turn[2]) : null, messages};
  }

  // Agent replies only: @all, the specialists, the single assistant and final results. Not the
  // user's messages, Fabric's system and progress lines, "Skills loaded"
  // lines, agent-switch notes or the pending turn (which isn't a message).
  function eligible(turn) {
    if (!Array.isArray(turn)) return false;
    const [sender, message, , , skills] = turn;
    // "Fabric" is the single assistant's voice (solo-result.js).
    return typeof sender === 'string' && (/^@[\w-]+$/.test(sender) || sender === 'Fabric')
      && typeof message === 'string' && message.trim() !== ''
      && !(Array.isArray(skills) && skills.length);
  }

  // A message's ID within its conversation: its time and position. Messages
  // are only ever appended, so both stay the same across restarts.
  function messageId(turn, index) {
    const stamp = Number.isFinite(turn?.[2]) ? Math.round(turn[2]) : 0;
    return 'm' + stamp + '-' + index;
  }

  function get(target, id) {
    const entry = target?.feedback?.[id];
    return entry && (entry.vote === 'up' || entry.vote === 'down') ? entry : null;
  }

  // Clicking a thumb toggles it; clicking the other one switches the vote.
  // Details belong to a thumbs down and go with it.
  function vote(target, id, value, now = Date.now()) {
    if (value !== 'up' && value !== 'down') throw new Error('Unknown vote ' + value);
    const feedback = target.feedback && typeof target.feedback === 'object' ? {...target.feedback} : {};
    const previous = get(target, id);
    if (previous?.vote === value) {
      delete feedback[id];
    } else {
      feedback[id] = {vote: value, chips: [], text: '', at: now};
    }
    target.feedback = feedback;
    return feedback[id] ?? null;
  }

  // The optional details of a thumbs down: known reasons and a short text.
  function details(target, id, {chips = [], text = ''} = {}, now = Date.now()) {
    const previous = get(target, id);
    if (previous?.vote !== 'down') return null;
    const entry = {...previous,
      chips: [...new Set(chips)].filter(chip => REASON_IDS.has(chip)),
      text: String(text ?? '').trim().slice(0, TEXT_LIMIT), at: now};
    target.feedback = {...target.feedback, [id]: entry};
    return entry;
  }

  function excerpt(message) {
    const text = String(message ?? '').replace(/\s+/g, ' ').trim();
    return text.length > EXCERPT_LIMIT ? text.slice(0, EXCERPT_LIMIT - 1) + '…' : text;
  }

  // One feedback.jsonl line. `vote` is null when the user took the vote back.
  function logEntry({target, turn, id, entry, role = null, model = null, now = Date.now()}) {
    return {
      time: new Date(now).toISOString(),
      conversation: String(target?.sceneId ?? ''),
      message: id,
      agent: String(turn?.[0] ?? '').replace(/^@/, ''),
      role: role ?? null,
      model: model ?? null,
      vote: entry?.vote ?? null,
      chips: (entry?.chips ?? []).map(chip => REASONS.find(reason => reason.id === chip)?.label ?? chip),
      text: entry?.text ?? '',
      excerpt: excerpt(turn?.[1]),
    };
  }

  // The quiet line under the Settings choice: what is waiting and how
  // sending last went. `clock` formats a time.
  function statusText(status, clock) {
    if (!status?.configured) return '';
    if (status.consent !== 'send') return status.consent == null ? 'You haven’t chosen yet. Nothing is sent until you do.' : '';
    const parts = [];
    const queued = Number(status.queued) || 0;
    parts.push(queued ? queued + (queued === 1 ? ' rating' : ' ratings') + ' waiting to send' : 'Nothing waiting to send');
    if (Number.isFinite(status.last_sent)) parts.push('last sent ' + (clock ? clock.format(status.last_sent) : new Date(status.last_sent).toISOString()));
    const text = parts.join(' · ') + '.';
    return queued && status.last_error ? text + ' ' + status.last_error + ' Fabric retries later.' : text;
  }

  // ---- DOM ------------------------------------------------------------------

  // Material Icons "thumb_up" (Apache-2.0); the stylesheet turns it for thumbs down.
  const THUMB = 'M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z';

  function icon(doc) {
    if (typeof doc.createElementNS !== 'function') return '';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', THUMB);
    svg.append(path);
    return svg;
  }

  function element(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  let panelCount = 0;

  // The thumbs and the panel for one message. `get()` returns the saved
  // entry; `onVote(value)` and `onDetails({chips, text})` save a change and
  // return the new entry.
  // `consent`, when the build can send: `pending()` is true until the user
  // has chosen, and `decide(send)` records the choice; a yes shares the vote
  // the question was asked about. `available()` is true when the build can
  // send at all, `sending()` when the user chose to: the transcript box
  // shows only then, ticked by default only when sending.
  function controls(doc, {get: current, onVote, onDetails, consent = null}) {
    const wrap = element(doc, 'div', 'chat-feedback');
    const bar = element(doc, 'div', 'chat-feedback-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Rate this response');
    const up = element(doc, 'button', 'chat-feedback-thumb');
    const down = element(doc, 'button', 'chat-feedback-thumb');
    for (const [button, value, label] of [[up, 'up', 'Good response'], [down, 'down', 'Bad response']]) {
      button.type = 'button';
      button.dataset.feedbackVote = value;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.append(icon(doc));
    }
    const note = element(doc, 'span', 'chat-feedback-note');
    note.setAttribute('role', 'status');
    bar.append(up, down, note);

    const panelId = 'chat-feedback-panel-' + (++panelCount);
    const panel = element(doc, 'div', 'chat-feedback-panel');
    panel.id = panelId;
    panel.hidden = true;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-labelledby', panelId + '-title');
    const head = element(doc, 'div', 'chat-feedback-head');
    const title = element(doc, 'strong', '', 'What went wrong?');
    title.id = panelId + '-title';
    const optional = element(doc, 'span', 'chat-feedback-optional', 'Optional');
    const close = element(doc, 'button', 'chat-feedback-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close without details');
    close.title = 'Close (your vote is kept)';
    head.append(title, optional, close);
    const chips = element(doc, 'div', 'chat-feedback-chips');
    const chipButtons = REASONS.map(reason => {
      const chip = element(doc, 'button', 'chat-feedback-chip', reason.label);
      chip.type = 'button';
      chip.dataset.feedbackChip = reason.id;
      chip.setAttribute('aria-pressed', 'false');
      chips.append(chip);
      return chip;
    });
    const transcriptRow = element(doc, 'div', 'chat-feedback-transcript');
    transcriptRow.hidden = !consent?.available?.();
    const transcriptLabel = element(doc, 'label', '');
    const transcript = element(doc, 'input', '');
    transcript.type = 'checkbox';
    transcript.dataset.feedbackTranscript = '';
    transcriptLabel.append(transcript, ' ' + TRANSCRIPT_LABEL);
    const never = element(doc, 'p', 'chat-feedback-never', TRANSCRIPT_NEVER);
    transcriptRow.append(transcriptLabel, never);
    const text = element(doc, 'textarea', 'chat-feedback-text');
    text.rows = 2;
    text.maxLength = TEXT_LIMIT;
    text.placeholder = 'Tell us more (optional)';
    text.setAttribute('aria-label', 'What went wrong, in your words (optional)');
    const actions = element(doc, 'div', 'chat-feedback-actions');
    const submit = element(doc, 'button', 'chat-feedback-send', 'Send');
    submit.type = 'button';
    const skip = element(doc, 'button', 'chat-feedback-skip', 'Skip');
    skip.type = 'button';
    actions.append(skip, submit);
    panel.append(head, chips, text, transcriptRow, actions);
    down.setAttribute('aria-controls', panelId);
    const notice = element(doc, 'div', 'chat-feedback-consent');
    notice.hidden = true;
    notice.setAttribute('role', 'group');
    notice.setAttribute('aria-label', 'Share ratings');
    const question = element(doc, 'p', '', CONSENT_QUESTION);
    const share = element(doc, 'button', 'chat-feedback-share', 'Send');
    share.type = 'button';
    share.dataset.feedbackConsent = 'send';
    share.setAttribute('aria-label', 'Send ratings to the Fabric team');
    const keep = element(doc, 'button', 'chat-feedback-keep', 'Keep local');
    keep.type = 'button';
    keep.dataset.feedbackConsent = 'local';
    keep.setAttribute('aria-label', 'Keep ratings on this computer');
    const answers = element(doc, 'div', 'chat-feedback-actions');
    answers.append(keep, share);
    notice.append(question, answers);
    wrap.append(bar, panel, notice);

    let noteTimer = null;
    function say(message) {
      note.textContent = message;
      clearTimeout(noteTimer);
      if (message) noteTimer = setTimeout(() => { note.textContent = ''; }, 2500);
    }

    function sync() {
      const entry = current();
      up.setAttribute('aria-pressed', String(entry?.vote === 'up'));
      down.setAttribute('aria-pressed', String(entry?.vote === 'down'));
      down.setAttribute('aria-expanded', String(!panel.hidden));
      wrap.classList?.toggle('voted', !!entry);
    }

    function outside(event) {
      if (!wrap.contains?.(event.target)) closePanel(false);
    }

    function openPanel() {
      const entry = current();
      for (const chip of chipButtons) chip.setAttribute('aria-pressed', String(!!entry?.chips?.includes(chip.dataset.feedbackChip)));
      text.value = entry?.text ?? '';
      // On by default only for someone who already chose to send ratings.
      transcriptRow.hidden = !consent?.available?.();
      transcript.checked = !transcriptRow.hidden && !!consent?.sending?.();
      panel.hidden = false;
      sync();
      doc.addEventListener?.('pointerdown', outside, true);
      chipButtons[0].focus?.();
    }

    function closePanel(restoreFocus = true) {
      if (panel.hidden) return;
      panel.hidden = true;
      doc.removeEventListener?.('pointerdown', outside, true);
      sync();
      if (restoreFocus) down.focus?.();
    }

    function ask() {
      if (!consent?.pending?.()) return;
      notices.add(notice);
      notice.hidden = false;
    }
    function answer(send) {
      consent?.decide?.(send);
      hideNotices();
      notices.clear();
      say(send ? 'Ratings will be sent' : 'Ratings stay on this computer');
    }
    share.addEventListener('click', () => answer(true));
    keep.addEventListener('click', () => answer(false));

    function choose(value) {
      const entry = onVote(value);
      if (entry) ask();
      if (entry?.vote === 'down') openPanel();
      else closePanel(false);
      sync();
      if (entry?.vote === 'up') say('Thanks');
    }

    up.addEventListener('click', () => choose('up'));
    down.addEventListener('click', () => choose('down'));
    for (const chip of chipButtons) {
      chip.addEventListener('click', () => chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true')));
    }
    close.addEventListener('click', () => closePanel());
    skip.addEventListener('click', () => closePanel());
    submit.addEventListener('click', () => {
      const picked = chipButtons.filter(chip => chip.getAttribute('aria-pressed') === 'true').map(chip => chip.dataset.feedbackChip);
      onDetails({chips: picked, text: text.value, transcript: !transcriptRow.hidden && !!transcript.checked});
      closePanel();
      say('Thanks, noted');
    });
    wrap.addEventListener('keydown', event => {
      if (panel.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation?.();
        closePanel();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target === text) {
        event.preventDefault();
        submit.click();
      }
    });
    sync();
    wrap.feedbackSync = sync;
    // The row left the transcript: stop listening for clicks elsewhere.
    wrap.dispose = () => {
      clearTimeout(noteTimer);
      notices.delete(notice);
      doc.removeEventListener?.('pointerdown', outside, true);
    };
    return wrap;
  }

  const api = {REASONS, CONSENT_QUESTION, TRANSCRIPT_LABEL, TRANSCRIPT_NEVER, transcriptRequest, statusText, eligible, messageId, get, vote, details, excerpt, logEntry, controls};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricFeedback = api;
})(typeof window === 'undefined' ? globalThis : window);
