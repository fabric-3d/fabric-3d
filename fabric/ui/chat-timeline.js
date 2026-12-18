// The chat as a timeline of a few kinds of item, each drawn its own way:
//
//   user      what the user wrote (attachments as thumbnails)
//   trace     a button the user pressed ("You approved this reference")
//   briefing  Fabric's plan or update, in plain words
//   step      a progress card: one job, updating in place (progress-cards.js)
//   render    a check image; a run's check images share one strip
//   image     a picture Fabric made for the user (a reference, a sketch)
//   decision  a question or a reference waiting for the user
//   result    the end of a run: what changed, Keep / Undo
//   report    a specialist's closing words, in the run's work group (meta.kind 'report')
//   handoff   @all passing the work on to a specialist (meta.kind 'handoff',
//             set from Fabric's mark on the event): one working line in the
//             work group
//   problem   a run that failed: what happened, that the model is safe, options
//   notice    a line from Fabric itself ("Undid 1 scene action.")
//   switch    the model changed (a quiet note)
//   hidden    nothing the user needs (usage lines, placeholders, old handoffs)
//
// The saved messages are unchanged: [sender, text, stamp, image, skills,
// efforts, usedReferences, cardSnapshot, meta]. `meta` (index 8) is new and
// optional; a conversation saved without it is classified from its text.
// One voice: every agent's words are shown as "Fabric". meta.kind 'answer'
// marks the run's final answer when no result card closes it (a team run
// that measured or explained and changed nothing): a message from Fabric
// that closes the run like a result card does.
// Plain functions and DOM building (never HTML), so Node tests can load them.
(root => {
  const node = typeof module === 'object' && module.exports;
  const Cards = node ? require('./progress-cards.js') : root.FabricProgressCards;
  const Summary = node ? require('./run-summary.js') : root.FabricRunSummary;
  const Pending = node ? require('./chat-pending.js') : root.FabricChatPending;

  const META = 8;
  const SWITCH_SENDER = 'Agent';
  const metaOf = turn => (Array.isArray(turn) && turn[META] && typeof turn[META] === 'object' ? turn[META] : null);
  const isAgent = sender => /^@[\w-]+$/.test(String(sender));
  // Who talks to the user: any agent, or the single assistant ("Fabric").
  const speaks = sender => isAgent(sender) || sender === 'Fabric';
  const isUser = sender => sender === 'You';
  const isNote = sender => /^You · (?:note|follow-up)\b/.test(String(sender));

  // Lines that tell the user nothing (audit of Nov 22: 20 of 408 messages).
  const PLACEHOLDER = /^(completed (one|\d+) (specialist|workflow) (stage|step)s?|scene updated|working on it|finished it|applying the requested scene command|proposed a reference image for approval)\.?$/i;
  // Measurements for the activity panel, not the chat.
  const METRIC = /^(Reference cosine|Geometry-only objective|Objective \d|API spend unavailable)/;
  // Text that is an error as a program printed it.
  const RAW_ERROR = /(Traceback \(most recent call last\)|\b[A-Z][A-Za-z]*(?:Error|Exception)\b\s*[:(]|\bexit code:? ?\d|^Error: |\bWinError\b|File ".*", line \d+)/m;
  // What the user's own buttons write into the chat.
  const TRACES = new Map([
    ['Use this reference', 'You approved this reference'],
    ['Use these references', 'You approved these references'],
    ['Approve reference', 'You approved this reference'],
    ['Reject this reference', 'You rejected this reference'],
    ['Reject these references', 'You rejected these references'],
    ['Chat about this reference', 'You chose to talk about this picture first'],
    ['Chat about these references', 'You chose to talk about these pictures first'],
    ['Build without reference', 'You chose to build without a reference'],
    ['Attach my own', 'You chose to attach your own picture'],
    ['Attach my own instead', 'You chose to attach your own picture'],
    ['Quick pose sketches', 'You asked for quick sketches first'],
    ['Reject these sketches', 'You turned down these sketches'],
    ['Chat about these sketches', 'You chose to talk about the sketches first'],
  ]);
  function traceText(text) {
    const plain = String(text ?? '').trim();
    if (TRACES.has(plain)) return TRACES.get(plain);
    const final = /^Use (.+) for the final reference$/.exec(plain);
    return final ? 'You picked ' + final[1] + ' for the final reference' : null;
  }

  // How a run ended, from its closing message: `meta.outcome` when Fabric
  // recorded it, else the fixed wording of FabricRunSummary.compose.
  function outcomeOf(turn) {
    const meta = metaOf(turn);
    if (meta?.kind === 'result' && typeof meta.outcome === 'string') return meta.outcome;
    // Undo during a run, or "Restore to before this": the scene was put back.
    if (turn?.[0] === 'Fabric 3D' && /^Restored (the|your) scene\b/.test(String(turn[1] ?? ''))) return 'restored';
    if (!isAgent(turn?.[0]) || turn[3]) return null;
    const text = String(turn[1] ?? '');
    if (/^Stopped, as you asked\./.test(text)) return 'stopped';
    if (/^This didn['’]t finish/.test(text)) return 'failed';
    if (/^This stopped before it was finished/.test(text)) return 'agent_stopped';
    const facts = /(^|\n\n)(?:[^\n]*\s)?(In your scene now: |Your scene is empty\.)/.test(text);
    if (!facts) return null;
    return /^Partly done/.test(text) ? 'partial' : 'done';
  }

  const HEADLINES = {restored: 'Put back', done: 'Done', partial: 'Partly done', stopped: 'Stopped by you', failed: 'This didn’t work', agent_stopped: 'Stopped before it was finished'};
  const sentencesOf = text => String(text ?? '').match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map(part => part.trim()).filter(Boolean) ?? [];

  // A closing message as the parts of its card: headline, the words, whether
  // the scene is safe, and Fabric's facts as a list.
  function resultParts(turn) {
    const outcome = outcomeOf(turn);
    if (!outcome) return null;
    if (outcome === 'restored') {
      const named = /before (“[^”]+”)/.exec(String(turn[1] ?? ''))?.[1];
      return {outcome, headline: HEADLINES.restored, words: 'Your scene is as it was before ' + (named ?? 'this request') + '.',
        safety: /Redo brings/.test(String(turn[1])) ? 'Redo brings the changes back.' : '', facts: [], problem: false};
    }
    const [first = '', ...rest] = String(turn[1] ?? '').split(/\n\s*\n/);
    let words = first.trim();
    let safety = '';
    const kept = /\s*I kept what was finished before that\.$/, nothing = /\s*Nothing from this run was saved\.$/;
    if (kept.test(words)) { safety = 'Everything finished before this is kept.'; words = words.replace(kept, ''); }
    else if (nothing.test(words)) { safety = 'No saved scene update was recorded; the native scene was not verified.'; words = words.replace(nothing, ''); }
    const unverified=/\s*No scene update was confirmed; the native scene was not verified\.$/;
    if(unverified.test(words)){safety='The native scene may contain changes; no scene update was confirmed.';words=words.replace(unverified,'');}
    words = words.replace(/^(Stopped, as you asked\.|This didn['’]t finish[:.]?|This stopped before it was finished[:.]?|Partly done\.?|Finished\.)\s*/, '').trim();
    if (words) words = words[0].toUpperCase() + words.slice(1);
    // A stopped run's record (run_record.rs) is its own paragraph, one fact
    // per line, kept whole: its labels may hold a "1.5 m".
    const record = outcome === 'stopped' && Array.isArray(metaOf(turn)?.stoppedFacts) ? metaOf(turn).stoppedFacts.filter(line => typeof line === 'string') : [];
    let facts = [...record, ...sentencesOf((record.length ? rest.slice(1) : rest).join(' ')).filter(line => !PLACEHOLDER.test(line))];
    if (/not verified|may contain changes/.test(safety)) facts=facts.map(line=>line.replace('In your scene now: ','Last confirmed scene: ').replace('Your scene is empty.','The last confirmed scene was empty.'));
    // Fabric's own check found the run changed nothing the user can see.
    const unchanged = outcome === 'done' && metaOf(turn)?.changed === false;
    return {outcome, headline: unchanged ? 'No visible change' : HEADLINES[outcome] ?? 'Done', ...(unchanged ? {unchanged: true} : {}), words, safety, facts, problem: outcome === 'failed' || outcome === 'agent_stopped'};
  }

  // "1. …" / "(1) …" / "1) …" options of a question, on lines or inline.
  function parseOptions(text) {
    const plain = String(text ?? '');
    let found = [...plain.matchAll(/^[ \t]*\(?(\d)[.)][ \t]+(.+)$/gm)].map(match => [Number(match[1]), match[2]]);
    if (found.length < 2) found = [...plain.matchAll(/\((\d)\)\s+([^()]+?)(?=\s*(?:\(\d\)|$))/g)].map(match => [Number(match[1]), match[2]]);
    const options = [];
    for (const [number, label] of found) {
      if (number !== options.length + 1) break;
      options.push(label.replace(/\*\*/g, '').replace(/[\s;,.]+$/, '').trim());
    }
    return options.length >= 2 && options.length <= 6 ? options : [];
  }

  // A raw error, in words a person can use. The original goes to the drawer.
  function plainError(text) {
    const translated = Cards.userText(String(text ?? '')).split('\n')[0].trim();
    if (translated && !RAW_ERROR.test(translated) && translated.length <= 220) return translated;
    return 'A step hit a technical error.';
  }

  // Fabric's words for the chat: no internal names (chatText), and no
  // sentence that is only a measurement ("Arm_R spans x -0.388 to -0.230…").
  const AXIS = /\b[xyz]\s*(?:=|:)?\s*[-±+]?\d*\.\d+/;
  const handleWord = id => id === 'all' || id === 'fabric' ? 'Fabric' : 'the ' + Summary.roleName(id).toLowerCase();
  const withoutHandles = text => String(text ?? '').replace(/(^|[\s(“"'])@([a-z][\w-]*)\b/gi, (match, before, id) => before + handleWord(id.toLowerCase()));
  function plainChat(text) {
    return withoutHandles(text).split('\n').map(line => {
      if (!AXIS.test(line)) return Cards.chatText(line);
      const kept = line.split(/(?<=[.!?])\s+(?=[A-Z@])/).map(sentence => AXIS.test(sentence)
        ? (Cards.chatText(sentence).split(/\s+/).length >= 4 ? Cards.chatText(sentence) : '') : Cards.chatText(sentence));
      return kept.filter(Boolean).join(' ');
    }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // A check image's caption: the view it shows, never the capture's name
  // ("geometry_0 · front · textured" → "Front").
  function captionOf(text) {
    const parts = String(text ?? '').replace(/^Scene render:\s*/i, '').split(' · ').map(part => part.trim());
    const view = parts.find(part => /^(front|back|left|right|side|top|bottom|close-?up|three-quarter|overview)\b/i.test(part));
    const first = parts[0] ?? '';
    const named = /^(geometry_\d+|Tmp\w*|Render-|render_|\w+_\d+$)/.test(first) || /\d+\s*×\s*\d+/.test(first) ? '' : Cards.chatText(first);
    const label = view && named && named.toLowerCase() !== view.toLowerCase() ? named + ', ' + view.toLowerCase() : view || named || 'Check image';
    return label[0].toUpperCase() + label.slice(1);
  }

  // The text a turn shows: without the lines that are not for the chat.
  // A sketch's line without library ids, for chats saved before the label
  // dropped them: "Sketch 4 of 4 · Recraft · img1 · free model" reads
  // "Sketch 4 of 4 · Recraft · free model" ("from img7" reads "from a sketch").
  const SKETCH_LINE = /^(?:Draft|Sketch)(?: \d+ of \d+)? · Recraft\b/;
  function sketchLine(text) {
    if (!SKETCH_LINE.test(text)) return text;
    const [first, ...rest] = text.split('\n');
    const parts = first.split(' · ').filter(part => !/^img\d+$/.test(part.trim()))
      .map(part => part.replace(/^from img\d+$/, 'from a sketch'));
    return [parts.join(' · '), ...rest].join('\n');
  }

  function displayText(turn, item) {
    const text = sketchLine(String(turn?.[1] ?? ''));
    if (item?.kind === 'user' && ((item.named ?? item.attachments?.length) || item.files?.length)) {
      // The attached files are shown as pictures (or file chips), not as text.
      return text.split('\n').slice(0, -1).join('\n').trim();
    }
    if (item?.kind === 'trace') return item.trace;
    // A specialist's closing words, readable: Markdown kept, internal names
    // and raw axis ranges out (the activity log has the rest).
    if (item?.kind === 'report') return withoutHandles(text).split('\n').map(line => Cards.chatText(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // A hand-off is one working line: its first sentence.
    if (item?.kind === 'handoff') return sentencesOf(plainChat(text).split(/\n/)[0])[0] ?? '';
    if (item?.kind === 'problem' && item.raw) return plainError(text);
    if (item?.kind === 'briefing' || item?.kind === 'notice' || item?.kind === 'decision') {
      const kept = text.split('\n').filter(line => !METRIC.test(line.trim()) && !PLACEHOLDER.test(line.trim()));
      return plainChat(kept.join('\n'));
    }
    return text;
  }

  // Attached files named on the last line of the user's message, as the
  // library's entries for them (references.js), so they show as pictures.
  function attachmentsOf(turn, library) {
    const last = String(turn?.[1] ?? '').split('\n').at(-1);
    const names = last.split(', ').map(name => name.trim()).filter(Boolean);
    if (!names.length || !Array.isArray(library)) return [];
    const found = [];
    for (const name of names) {
      const entry = library.find(item => item?.file?.name === name || item?.title === 'Attached · ' + name);
      if (entry?.file) found.push({name, file: entry.file});
    }
    return found.length === names.length ? found : [];
  }
  // File names on the last line of a message whose pictures are not kept
  // (an older save, or a 3D file): shown as chips, not as message text.
  const FILE_NAME = /^[^\n,]{1,120}\.(png|jpe?g|webp|glb|gltf|bin|blend|blender|obj|stl|fbx|ply|meshy)$/i;
  function fileNamesOf(turn) {
    const lines = String(turn?.[1] ?? '').split('\n');
    const names = lines.at(-1).split(', ').map(name => name.trim()).filter(Boolean);
    return names.length && names.every(name => FILE_NAME.test(name)) ? names : [];
  }

  // Retry resolves durable library IDs instead of guessing from filenames.
  // Older messages keep their filename-based attachment lookup.
  function requestOf(messages, turn, library = []) {
    for (let index = messages.indexOf(turn); index >= 0; index--) {
      const found = messages[index];
      if (found[0] !== 'You' || traceText(found[1])) continue;
      const saved = metaOf(found)?.request;
      const attached = attachmentsOf(found, library);
      const descriptors = Array.isArray(saved?.files) ? saved.files : fileNamesOf(found).map(name => ({name}));
      const files = [], missing = [];
      for (const descriptor of descriptors) {
        const entry = descriptor.id ? library.find(item => item.id === descriptor.id)
          : library.find(item => item.message === index && item.file?.name === descriptor.name)
            ?? library.find(item => item.file?.name === descriptor.name);
        if (entry?.file) files.push(entry.file);
        else missing.push(descriptor.name);
      }
      return {turn: found, text: typeof saved?.text === 'string' ? saved.text : displayText(found, {kind: 'user', attachments: attached, files: descriptors}), files, missing};
    }
    return null;
  }

  // Scene objects a message talks about, by the names the user sees, so the
  // message can offer to show them ("Show Fish Tail"). `meta.focus` (an
  // object name, set by Fabric) comes first.
  const escapeRegExp = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameMatcher = shown => new RegExp('(^|[^\\p{L}\\p{N}_])(' + escapeRegExp(shown) + ')(?![\\p{L}\\p{N}_])', 'iu');
  function focusTargets(turn, meshNames = []) {
    const found = [];
    const focus = metaOf(turn)?.focus;
    if (typeof focus === 'string' && meshNames.includes(focus)) found.push(focus);
    const text = String(turn?.[1] ?? '');
    for (const name of meshNames) {
      const shown = Summary.displayName(name);
      if (shown.length < 4 || found.includes(name)) continue;
      if (nameMatcher(shown).test(text) || (shown !== String(name) && nameMatcher(String(name)).test(text))) found.push(name);
      if (found.length >= 8) break;
    }
    return found;
  }

  // The objects a message names become links in its own words: subtle,
  // inline, and a click selects the object and frames it. Each object once
  // per message; never inside code, links or buttons. Returns the names linked.
  const SKIP = new Set(['BUTTON', 'CODE', 'PRE', 'A', 'KBD', 'SCRIPT', 'STYLE']);
  function linkObjects(document, root, names, onFocus) {
    const linked = [];
    if (!root || !names?.length || typeof onFocus !== 'function') return linked;
    const wanted = names.map(name => ({name, shown: Summary.displayName(name)})).filter(entry => entry.shown.length >= 4)
      .sort((a, b) => b.shown.length - a.shown.length);
    const visit = parent => {
      const children = [...(parent.childNodes ?? [])];
      let changed = false;
      const next = [];
      for (const child of children) {
        if (child.nodeType === 1) {
          if (!SKIP.has(String(child.tagName).toUpperCase())) visit(child);
          next.push(child);
          continue;
        }
        if (child.nodeType !== 3) { next.push(child); continue; }
        let rest = String(child.data ?? child.textContent ?? '');
        let split = false;
        // The earliest name in this text first, then the rest of it.
        for (;;) {
          let best = null;
          for (const entry of wanted) {
            if (linked.includes(entry.name)) continue;
            const match = nameMatcher(entry.shown).exec(rest);
            if (match && (!best || match.index + match[1].length < best.at)) best = {entry, at: match.index + match[1].length, length: match[2].length};
          }
          if (!best) break;
          split = true;
          if (best.at) next.push(document.createTextNode(rest.slice(0, best.at)));
          const link = button(document, 'tl-object', rest.slice(best.at, best.at + best.length), event => { event?.preventDefault?.(); onFocus(best.entry.name); });
          link.setAttribute('data-focus-target', best.entry.name);
          link.setAttribute('title', 'Select ' + best.entry.shown + ' and frame it');
          next.push(link);
          linked.push(best.entry.name);
          rest = rest.slice(best.at + best.length);
        }
        if (split) { if (rest) next.push(document.createTextNode(rest)); changed = true; }
        else next.push(child);
      }
      if (changed) parent.replaceChildren(...next);
    };
    visit(root);
    return linked;
  }

  // What the Approve button leaves in the conversation: the user's own line,
  // with which pictures were approved and when.
  function approvalTurn(imageIds, stamp = Date.now()) {
    const ids = (Array.isArray(imageIds) ? imageIds : []).filter(id => typeof id === 'string');
    return setMeta(['You', ids.length > 1 ? 'Use these references' : 'Use this reference', stamp, null, null, null],
      {kind: 'approval', images: ids, at: stamp});
  }
  // The other two answers to a proposed reference, recorded the same way:
  // meta {kind: 'reference-decision', decision: 'rejected' | 'discussing', images, at}.
  // 'rejected': nothing may be built from those pictures. 'discussing': they
  // stay pending, and nothing is approved.
  function referenceDecisionTurn(decision, imageIds, stamp = Date.now()) {
    const ids = (Array.isArray(imageIds) ? imageIds : []).filter(id => typeof id === 'string');
    const many = ids.length > 1;
    const text = decision === 'rejected' ? (many ? 'Reject these references' : 'Reject this reference')
      : (many ? 'Chat about these references' : 'Chat about this reference');
    return setMeta(['You', text, stamp, null, null, null], {kind: 'reference-decision', decision: decision === 'rejected' ? 'rejected' : 'discussing', images: ids, at: stamp});
  }
  // The answers to the sketch card other than a pick, recorded the same way:
  // meta {kind: 'sketch-decision', decision: 'rejected' | 'discussing', images, at}.
  // 'rejected': no reference takes anything from those sketches. 'discussing':
  // they stay neither picked nor rejected.
  function sketchDecisionTurn(decision, imageIds, stamp = Date.now()) {
    const ids = (Array.isArray(imageIds) ? imageIds : []).filter(id => typeof id === 'string');
    const rejected = decision === 'rejected';
    return setMeta(['You', rejected ? 'Reject these sketches' : 'Chat about these sketches', stamp, null, null, null],
      {kind: 'sketch-decision', decision: rejected ? 'rejected' : 'discussing', images: ids, at: stamp});
  }
  // A proposed reference blocks the composer until the user answers it with
  // one of the three buttons (Chat about it opens the composer again).
  function composerBlocked(chat) {
    return !chat?.job && !chat?.busy && !!chat?.pendingReference?.candidates?.length && !chat.pendingReference.discussing;
  }

  function kindOf(turn, context = {}) {
    const [sender, message, , image] = turn;
    const text = String(message ?? '').trim();
    if (sender === SWITCH_SENDER) return 'switch';
    if (sender === 'Usage' || /^@[\w-]+ → @[\w-]+$/.test(String(sender))) return 'hidden';
    if (Cards.isCardTurn(turn)) return 'step';
    if (isNote(sender)) return 'user';
    if (isUser(sender)) return traceText(text) ? 'trace' : 'user';
    if (image) {
      if (context.pendingReference?.candidates?.some(candidate => candidate?.image?.file === image.file)) return 'decision';
      if (image.review || (image.kind === 'render' && /^Scene render\b|·\s*(front|back|left|right|side|top|textured|untextured)\b/i.test(text))) return 'render';
      return 'image';
    }
    const meta = metaOf(turn);
    if (meta?.kind === 'report') return text ? 'report' : 'hidden';
    if (meta?.kind === 'handoff') return text ? 'handoff' : 'hidden';
    // The agent's answer to a message the user sent during the run.
    if (meta?.kind === 'note_reply') return text ? 'reply' : 'hidden';
    if (outcomeOf(turn)) return outcomeOf(turn) === 'failed' || outcomeOf(turn) === 'agent_stopped' ? 'problem' : 'result';
    if (!text || PLACEHOLDER.test(text) || text.split('\n').every(line => METRIC.test(line.trim()) || !line.trim())) return 'hidden';
    if (RAW_ERROR.test(text)) return 'problem';
    if (sender === 'Fabric 3D') return 'notice';
    if (speaks(sender)) {
      if (context.question && turn === context.question) return 'decision';
      return 'briefing';
    }
    return 'notice';
  }

  // The turn that asks the question the conversation waits on. Fabric marks
  // it: meta {kind: 'question', options?: [text, …]} on the message (turn[8]),
  // set when a run ends asking the user, together with pendingClarification
  // (set only from the agent's explicit ask). Its wording is never matched
  // (F-094): a save from before the mark counts when the message is the
  // recorded pending question itself, question mark or not.
  function asks(turn, pending) {
    const meta = metaOf(turn);
    if (meta?.kind === 'question') return true;
    if (meta || pending?.asks === false) return false;
    return String(turn[1] ?? '').trim() === String(pending?.question ?? '').trim();
  }
  function questionTurn(turns, context) {
    if (context.busy || !context.pendingClarification) return null;
    for (let index = turns.length - 1; index >= 0; index--) {
      const turn = turns[index];
      if (isUser(turn[0]) && !traceText(turn[1])) return null;
      if (speaks(turn[0]) && !turn[3] && !Cards.isCardTurn(turn)) return asks(turn, context.pendingClarification) ? turn : null;
    }
    return null;
  }

  // Every turn as an item, with what the layout needs: which run it belongs
  // to, whether it is folded into "N updates", which strip a render joins.
  // A run is everything from one request of the user's to the next.
  function plan(turns, context = {}) {
    const question = questionTurn(turns, context);
    const items = turns.map(turn => {
      const kind = kindOf(turn, {...context, question});
      const item = {turn, kind};
      if (kind === 'user') {
        const named = attachmentsOf(turn, context.library);
        // Pictures sent with the message without being files the user picked
        // (the proposed reference, after "Chat about it"): meta.attached, library ids.
        const sent = (Array.isArray(metaOf(turn)?.attached) ? metaOf(turn).attached : [])
          .map(id => (context.library ?? []).find(entry => entry?.id === id)).filter(entry => entry?.file)
          .map(entry => ({name: entry.file.name ?? entry.id, file: entry.file}));
        item.attachments = [...sent, ...named];
        // Spots the user pointed at on the model when sending (pointing.js).
        const points = metaOf(turn)?.points;
        if (Array.isArray(points) && points.length) item.points = points.map(String);
        item.named = named.length;
        if (!named.length) item.files = fileNamesOf(turn);
      }
      if (kind === 'briefing' || kind === 'decision' || kind === 'result' || kind === 'problem') item.focus = focusTargets(turn, context.meshNames);
      if (kind === 'briefing' && metaOf(turn)?.kind === 'answer') item.answer = true;
      if (kind === 'trace') item.trace = traceText(turn[1]);
      if (kind === 'problem' && !outcomeOf(turn)) item.raw = true;
      if (kind === 'result' || (kind === 'problem' && !item.raw)) item.result = resultParts(turn);
      if (kind === 'decision' && !turn[3]) {
        // Fabric's own buttons (meta.fixed) win over options read from the wording.
        const meta = metaOf(turn);
        item.options = meta?.fixed && Array.isArray(meta.options) && meta.options.length ? meta.options.map(String) : parseOptions(turn[1]);
      }
      return item;
    });
    let run = -1, runs = [];
    for (const item of items) {
      if (item.kind === 'user' && !isNote(item.turn[0])) { run++; runs[run] = []; }
      if (run < 0) { run = 0; runs[0] = []; }
      item.run = run;
      runs[run].push(item);
    }
    const lastRun = runs.length - 1;
    // The same line twice in a run is shown once (a retry or a second code
    // path posted it again, sometimes with a tail added).
    const normal = item => String(item.turn[1] ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    for (const members of runs) {
      const seen = [];
      for (const item of members) {
        if (!['briefing', 'notice', 'problem'].includes(item.kind) || item.turn[3]) continue;
        const text = normal(item);
        if (seen.some(old => old === text || (Math.min(old.length, text.length) > 40 && (old.startsWith(text) || text.startsWith(old))))) {
          item.kind = 'hidden';
          item.duplicate = true;
        } else seen.push(text);
      }
    }
    for (const [index, members] of runs.entries()) {
      const closed = members.some(item => item.kind === 'result' || (item.kind === 'problem' && !item.raw) || item.answer);
      // A run still being written (the newest, while a job runs).
      const live = !!context.busy && index === lastRun;
      const narration = members.filter(item => item.kind === 'briefing' || item.kind === 'notice' || (item.kind === 'problem' && item.raw));
      const said = narration.filter(item => item.kind === 'briefing');
      const firstWork = members.findIndex(item => item.kind === 'step' || item.kind === 'render' || item.kind === 'image');
      const planItem = said[0] && (firstWork < 0 || members.indexOf(said[0]) < firstWork) ? said[0] : null;
      if (planItem) planItem.plan = true;
      // The newest words stay in view until the run has its closing card.
      const newest = closed ? null : narration.at(-1);
      for (const item of narration) {
        if (item === planItem || item === newest || item.answer) continue;
        // A raw error in a run that is over, or still going, is detail.
        item.minor = true;
      }
      // Specialists' closing words and hand-offs are the work's detail.
      for (const item of members) if (item.kind === 'report' || item.kind === 'handoff') item.minor = true;
      // The run's end, the one thing a rating is about: its closing card or
      // answer, else (once the run is over) its newest words to the user.
      const closing = members.findLast(item => item.result || item.answer);
      const ending = closing ?? (live ? null : members.findLast(item => (item.kind === 'briefing' || item.kind === 'decision') && speaks(item.turn[0]) && !item.turn[3]));
      if (ending && !(ending.minor && !closing)) ending.final = true;
      const renders = members.filter(item => item.kind === 'render');
      renders.forEach(item => { item.strip = index; });
      // A run that has its closing card reads as three things: the request,
      // the plan and the result. The steps, check images and updates in
      // between fold into one line ("How it went").
      if (closed) for (const item of members) {
        if (['step', 'render', 'trace', 'notice', 'briefing', 'problem', 'report', 'handoff'].includes(item.kind) && !item.plan && !item.result && !item.answer) item.folded = true;
      }
      // Buttons act on the newest run only.
      for (const item of members) item.current = index === lastRun;
    }
    // Before / after for a closing card: the run's last check image, and
    // the one before it in the conversation.
    let previous = null;
    for (const members of runs) {
      const renders = members.filter(item => item.kind === 'render');
      const closing = members.findLast(item => item.result);
      if (closing && renders.length) {
        closing.after = renders.at(-1).turn[3];
        closing.before = previous;
      }
      if (renders.length) previous = renders.at(-1).turn[3];
      // Pictures Fabric recorded with the result (meta.before / meta.after,
      // each {mime, base64}) are the pair to show.
      const recorded = closing && metaOf(closing.turn);
      if (recorded?.after?.base64) closing.after = recorded.after;
      if (recorded?.before?.base64) closing.before = recorded.before;
    }
    return items;
  }

  // What a row's look depends on beyond the turn itself (for the row cache).
  function signature(item) {
    return [item.kind, item.plan ? 'plan' : '', item.current ? 'current' : '', item.final ? 'final' : '', item.answer ? 'answer' : '', item.attachments?.length ?? 0, item.files?.join() ?? '', item.focus?.join() ?? '',
      item.before?.file ? 'b' : '', item.after?.file ? 'a' : '', JSON.stringify(metaOf(item.turn) ?? null)].join('|');
  }

  // ---- The conversation at a glance (chat header, conversation list) -------

  function lastResult(messages) {
    for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
      const turn = messages[index];
      if (isUser(turn?.[0]) && !traceText(turn[1])) return null;
      const outcome = outcomeOf(turn);
      if (outcome) return outcome;
      // The last thing that happened was the user's own Undo.
      if (turn?.[0] === 'Fabric 3D' && /^Undid \d+ scene action/.test(String(turn[1] ?? ''))) return 'undone';
    }
    return null;
  }

  // state: working | needs-you | done | partial | failed | stopped | idle.
  function conversationState(chat) {
    if (!chat) return {state: 'idle', label: ''};
    if (chat.job) {
      if (chat.job.stopping) return {state: 'working', label: 'Stopping'};
      return {state: 'working', label: chat.job.providerPaused ? 'Waiting to retry' : 'Working'};
    }
    // Messages not read yet (workspace.js): the state saved with the list.
    if (chat.detailLoaded === false && typeof chat.summary?.state === 'string') return {state: chat.summary.state, label: String(chat.summary.label ?? '')};
    if (chat.pendingReference?.candidates?.length) return {state: 'needs-you', label: 'Needs you', detail: 'Approve the reference'};
    if (chat.pendingReference) return {state: 'needs-you', label: 'Needs you', detail: 'Choose a reference'};
    if (questionTurn(chat.messages ?? [], {pendingClarification: chat.pendingClarification})) return {state: 'needs-you', label: 'Needs you', detail: 'Answer a question'};
    const outcome = lastResult(chat.messages);
    if (chat.pendingStop?.agent) return outcome === 'partial' ? {state: 'partial', label: 'Partly done'} : {state: 'failed', label: 'Stopped early'};
    const label = String(chat.lastRun?.label ?? '');
    if (outcome === 'undone') return {state: 'stopped', label: 'Undone'};
    if (outcome === 'failed' || label === 'Failed') return {state: 'failed', label: 'Failed'};
    if (outcome === 'agent_stopped' || label === 'Agent stopped') return {state: 'failed', label: 'Stopped early'};
    if (outcome === 'partial' || label === 'Stopped · progress kept') return {state: 'partial', label: 'Partly done'};
    if (outcome === 'restored') return {state: 'stopped', label: 'Put back'};
    if (outcome === 'stopped' || label === 'Stopped') return {state: 'stopped', label: 'Stopped'};
    if (outcome === 'done' || label === 'Finished' || label === 'Awaiting your reply') return {state: 'done', label: 'Done'};
    return {state: 'idle', label: ''};
  }

  function lastActivityAt(chat) {
    let latest = Number.isFinite(chat?.lastRun?.finished) ? chat.lastRun.finished : 0;
    if (chat?.detailLoaded === false && Number.isFinite(chat.summary?.at)) latest = Math.max(latest, chat.summary.at);
    const messages = chat?.messages ?? [];
    for (let index = messages.length - 1; index >= 0 && index >= messages.length - 4; index--) {
      if (Number.isFinite(messages[index]?.[2])) latest = Math.max(latest, messages[index][2]);
    }
    return latest || (Number.isFinite(chat?.createdAt) ? chat.createdAt : 0);
  }

  // "now", "12 min", "3 h", "Yesterday", "Nov 12".
  function ago(stamp, now = Date.now()) {
    if (!Number.isFinite(stamp) || stamp <= 0) return '';
    const minutes = Math.floor((now - stamp) / 60_000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return minutes + ' min';
    if (minutes < 24 * 60) return Math.floor(minutes / 60) + ' h';
    if (minutes < 48 * 60) return 'Yesterday';
    if (minutes < 7 * 24 * 60) return Math.floor(minutes / 1440) + ' days';
    return new Date(stamp).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
  }

  // Paid 3D generations the conversation's cards record.
  function paidGenerations(messages) {
    let count = 0;
    for (const turn of messages ?? []) {
      if (!Cards.isCardTurn(turn)) continue;
      const snap = turn[7];
      if (snap.kind === 'batch') count += (snap.parts ?? []).filter(part => part.state === 'done').length;
      else if (snap.tool === 'trellis' && snap.state === 'done') count++;
    }
    return count;
  }

  // The newest picture of the model a conversation holds, for its list row:
  // {file} or {mime, base64}.
  function pictureOf(chat) {
    if (chat?.detailLoaded === false) return chat.summaryPicture ?? null;
    const messages = chat?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index--) {
      const turn = messages[index];
      if (turn?.[3]?.file && (turn[3].kind === 'render' || turn[3].review)) return {file: turn[3].file};
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const turn = messages[index];
      if (Cards.isCardTurn(turn) && turn[7].thumb?.base64) return turn[7].thumb;
      if (turn?.[3]?.file) return {file: turn[3].file};
    }
    return null;
  }

  // The conversation list shows a small copy of that picture (at most
  // LIST_THUMB_PX on its longest side, a data URL kept in the summary as
  // `thumb`), never the full-size image: a row then needs no blob read, no
  // object URL and no decode of a 1–2 MB render. `key` names the picture it
  // was made from (its file name and time), so a newer picture makes a new one.
  const LIST_THUMB_PX = 128;
  // Pictures kept inline ({base64}) at most this long are shown as they are.
  const SMALL_INLINE = 24 * 1024;
  function pictureKey(picture) {
    if (typeof picture?.base64 === 'string') {
      const data = picture.base64;
      return 'inline|' + data.length + '|' + data.slice(64, 96) + data.slice(-32);
    }
    const file = picture?.file ?? picture;
    if (!file || typeof file !== 'object') return null;
    // A saved summary's picture is still its stored tag ({$f: 'Blob', n, m}).
    const name = file.$f === 'Blob' ? file.n : file.name;
    const time = file.$f === 'Blob' ? file.m : file.lastModified;
    return typeof name === 'string' && name ? name + '|' + (Number(time) || 0) : null;
  }
  const isThumb = thumb => !!thumb && typeof thumb.base64 === 'string' && thumb.base64.length > 0 && typeof thumb.mime === 'string';

  // What a list row shows: {thumb} (a small picture to show now), or
  // {make, stale} (a thumbnail still to be made from `make`, a picture
  // `{file}` or 'summary' for a saved summary's; `stale` is an older one to
  // show meanwhile), or null (the letter tile).
  function listThumb(chat) {
    const made = [chat?.listThumb, chat?.summary?.thumb].filter(isThumb);
    if (chat?.detailLoaded === false) {
      const saved = chat.summary?.picture;
      if (!saved || typeof saved !== 'object') return null;
      if (typeof saved.base64 === 'string' && saved.base64.length <= SMALL_INLINE) return {thumb: saved};
      const key = pictureKey(typeof saved.base64 === 'string' ? saved : saved.file);
      const current = key ? made.find(thumb => thumb.key === key) : isThumb(chat.listThumb) && chat.listThumb.source === 'summary' ? chat.listThumb : null;
      if (current) return {thumb: current};
      return chat.listThumbFailed === (key ?? true) ? null : {make: 'summary', stale: made[0] ?? null, key};
    }
    const picture = pictureOf(chat);
    if (!picture) return null;
    if (typeof picture.base64 === 'string' && picture.base64.length <= SMALL_INLINE) return {thumb: picture};
    const key = pictureKey(picture);
    const current = key ? made.find(thumb => thumb.key === key) : isThumb(chat.listThumb) && chat.listThumb.source === picture.file ? chat.listThumb : null;
    if (current) return {thumb: current};
    return chat.listThumbFailed === (key ?? picture.file) ? null : {make: picture, stale: made[0] ?? null, key};
  }

  // A small copy of a picture file: {base64, mime, width, height}. WebP where
  // the web view can write it, else PNG. Rejects an empty or unreadable file.
  async function makeThumb(file, env = globalThis) {
    if (typeof file?.base64 === 'string') {
      const text = env.atob(file.base64), bytes = new Uint8Array(text.length);
      for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
      file = new Blob([bytes], {type: file.mime ?? 'image/png'});
    }
    if (!file || !(file.size > 0)) throw new Error('The picture is empty.');
    const bitmap = await env.createImageBitmap(file);
    try {
      const scale = Math.min(1, LIST_THUMB_PX / Math.max(bitmap.width, bitmap.height, 1));
      const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
      if (typeof env.OffscreenCanvas === 'function' && typeof env.FileReader === 'function') {
        // Encoded off the main thread's long tasks (a startup list of pictures took 2 s as toDataURL).
        const canvas = new env.OffscreenCanvas(width, height), context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, width, height);
        let blob = await canvas.convertToBlob({type: 'image/webp', quality: 0.82});
        if (blob.type !== 'image/webp') blob = await canvas.convertToBlob({type: 'image/png'});
        const url = await new Promise((resolve, reject) => {
          const reader = new env.FileReader();
          reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob);
        });
        const comma = url.indexOf(','), base64 = url.slice(comma + 1);
        if (!base64) throw new Error('The picture could not be drawn.');
        return {base64, mime: blob.type, width, height};
      }
      const canvas = env.document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      let url = canvas.toDataURL('image/webp', 0.82);
      if (!/^data:image\/webp[;,]/.test(url)) url = canvas.toDataURL('image/png');
      const comma = url.indexOf(',');
      const mime = url.slice(5, comma).split(';')[0];
      const base64 = url.slice(comma + 1);
      if (!base64) throw new Error('The picture could not be drawn.');
      return {base64, mime, width, height};
    } finally {
      bitmap.close?.();
    }
  }

  // Titles an earlier build saved in place of a name.
  const BROKEN_TITLE = /^(message names a subject\b|the (user|message)\b.*\b(asks?|names?|wants?)\b|untitled( scene)?$|n\/a$|none$)/i;
  function shownTitle(chat, titleFromPrompt) {
    const title = String(chat?.title ?? '').trim();
    if (title && (chat?.customTitle || !BROKEN_TITLE.test(title) || /^untitled/i.test(title))) return title || 'Untitled scene';
    if (chat?.detailLoaded === false && typeof chat.summary?.title === 'string' && chat.summary.title) return chat.summary.title;
    const first = (chat?.messages ?? []).find(turn => isUser(turn?.[0]) && !traceText(turn[1]));
    const made = first && typeof titleFromPrompt === 'function' ? titleFromPrompt(String(first[1]).split('\n')[0]) : '';
    return made || 'Untitled scene';
  }

  // The build, as the window shows it: "1.2.3+abc1234".
  function versionText(build) {
    const version = String(build?.version ?? '').trim(), commit = String(build?.commit ?? '').trim();
    if (!version) return '';
    return version.includes('+') || !commit ? version : version + '+' + commit.slice(0, 7);
  }

  // The closed activity bar: the latest step a user can read. Lines about
  // skills, plans and metrics are for the opened log.
  const INTERNAL_STEP = /^(Skills?|Planned|Plan|Tools?|Reference cosine)\b\s*:?/i;
  function activityLine(steps, fallback) {
    const list = Array.isArray(steps) ? steps : [];
    for (let index = list.length - 1; index >= 0; index--) {
      const message = String(list[index]?.message ?? '').trim();
      if (!message || INTERNAL_STEP.test(message) || METRIC.test(message)) continue;
      const plain = Cards.chatText(message.replace(/@\w+/g, 'Fabric'));
      if (plain) return plain;
    }
    return fallback ? Cards.chatText(String(fallback)) : list.length ? 'Working' : 'No steps to show';
  }

  function formatRun(ms) {
    const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (seconds < 60) return seconds + ' s';
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? minutes + ' min' + (seconds % 60 ? ' ' + (seconds % 60) + ' s' : '') : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
  }

  // ---- DOM ------------------------------------------------------------------

  function el(document, tag, className, text) {
    const made = document.createElement(tag);
    if (className) made.setAttribute('class', className);
    if (text !== undefined && text !== null) made.textContent = text;
    return made;
  }
  function button(document, className, label, onClick) {
    const made = el(document, 'button', className, label);
    made.setAttribute('type', 'button');
    if (onClick) made.onclick = onClick;
    return made;
  }
  const urls = new WeakMap();
  function sourceOf(picture) {
    if (!picture) return '';
    if (picture.base64) return 'data:' + (picture.mime ?? 'image/png') + ';base64,' + picture.base64;
    const file = picture.file ?? picture;
    if (typeof URL === 'undefined' || !file || typeof file !== 'object') return '';
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file);
  }
  function thumb(document, picture, label, onOpen) {
    const made = button(document, 'tl-thumb', undefined, onOpen);
    made.setAttribute('aria-label', label ? 'Open ' + label : 'Open picture');
    if (label) made.setAttribute('title', label);
    const image = el(document, 'img');
    image.setAttribute('alt', label ?? '');
    image.setAttribute('loading', 'lazy');
    image.setAttribute('src', sourceOf(picture));
    made.append(image);
    return made;
  }

  // One dialog for every picture in the chat: large, with its neighbours.
  // A picture may carry a `note` (an older card kept only its preview);
  // `options.actions(shown)` gives the reference and export actions for the shown picture.
  let lightbox = null;
  function openPictures(document, pictures, index, options = {}) {
    if (!pictures.length || typeof document.querySelector !== 'function') return;
    if (!lightbox) {
      const dialog = el(document, 'dialog', 'tl-lightbox');
      dialog.setAttribute('aria-label', 'Picture');
      const caption = el(document, 'p', 'tl-lightbox-caption');
      const image = el(document, 'img');
      const previous = button(document, 'tl-lightbox-nav', '‹'), next = button(document, 'tl-lightbox-nav', '›');
      previous.setAttribute('aria-label', 'Previous picture'); next.setAttribute('aria-label', 'Next picture');
      const close = button(document, 'tl-lightbox-close', 'Close');
      const actions = el(document, 'div', 'tl-lightbox-actions');
      const head = el(document, 'header');
      head.append(caption, actions, close);
      const note = el(document, 'p', 'tl-lightbox-note');
      note.setAttribute('role', 'status');
      note.hidden = true;
      const stage = el(document, 'div', 'tl-lightbox-stage');
      stage.append(previous, image, next);
      dialog.append(head, note, stage);
      (document.getElementById('fabric-review') ?? document.body).append(dialog);
      lightbox = {dialog, caption, image, previous, next, actions, note, pictures: [], index: 0, options: {}};
      const show = step => {
        lightbox.index = (lightbox.index + step + lightbox.pictures.length) % lightbox.pictures.length;
        const shown = lightbox.pictures[lightbox.index];
        image.src = sourceOf(shown.picture);
        image.alt = shown.label ?? '';
        caption.textContent = [shown.label, lightbox.pictures.length > 1 ? (lightbox.index + 1) + ' of ' + lightbox.pictures.length : ''].filter(Boolean).join(' · ');
        note.textContent = shown.note ?? '';
        note.hidden = !shown.note;
        actions.replaceChildren(...(lightbox.options.actions?.(shown) ?? []));
        previous.hidden = next.hidden = lightbox.pictures.length < 2;
      };
      lightbox.show = show;
      previous.onclick = () => show(-1);
      next.onclick = () => show(1);
      close.onclick = () => dialog.close();
      dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
      dialog.addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft') show(-1);
        if (event.key === 'ArrowRight') show(1);
      });
    }
    lightbox.pictures = pictures;
    lightbox.index = index;
    lightbox.options = options ?? {};
    lightbox.show(0);
    if (!lightbox.dialog.open) lightbox.dialog.showModal();
  }

  // The sender as the chat names it: one voice for every agent.
  function senderLabel(turn) {
    const sender = String(turn[0]);
    if (isNote(sender)) return {name: 'You', detail: Pending.noteState(sender)};
    if (isUser(sender)) return {name: 'You'};
    if (metaOf(turn)?.kind === 'note_reply') return {name: 'Fabric', detail: 'Reply to your message'};
    return {name: 'Fabric'};
  }

  const ICONS = {
    restored: 'M4.5 8.5a3.6 3.6 0 1 0 1-2.6M4.3 4.2v2.2h2.2',
    done: 'm3.5 8.5 3 3 6-7', partial: 'M3 8h10', failed: 'M8 4.5v4m0 2.6v.2', agent_stopped: 'M8 4.5v4m0 2.6v.2', stopped: 'M5.5 5.5h5v5h-5z',
    decision: 'M8 11.2v.2M6.2 6.3a1.8 1.8 0 1 1 2.6 1.6c-.5.3-.8.7-.8 1.3',
  };
  function icon(document, name) {
    const svg = document.createElementNS ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : el(document, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'tl-icon');
    const path = document.createElementNS ? document.createElementNS('http://www.w3.org/2000/svg', 'path') : el(document, 'path');
    path.setAttribute('d', ICONS[name] ?? ICONS.done);
    svg.append(path);
    return svg;
  }

  // The closing card of a run. `actions` are the app's:
  //   keep(turn), undo(turn), canUndo(turn), retry(turn), another(turn),
  //   restore(turn), canRestore(turn), details()
  function resultCard(document, item, actions = {}) {
    const parts = item.result, meta = metaOf(item.turn) ?? {};
    const card = el(document, 'div', 'tl-card tl-result');
    card.setAttribute('data-outcome', parts.outcome);
    const head = el(document, 'div', 'tl-card-head');
    const title = el(document, 'strong', 'tl-card-title', parts.headline);
    head.append(icon(document, parts.outcome), title);
    const facts = [];
    if (Number.isFinite(meta.duration)) facts.push(formatRun(meta.duration));
    if (meta.generations > 0) facts.push(meta.generations === 1 ? '1 paid generation' : meta.generations + ' paid generations');
    if (facts.length) head.append(el(document, 'span', 'tl-card-cost', facts.join(' · ')));
    card.append(head);
    if (parts.words) card.append(el(document, 'p', 'tl-card-words', parts.words));
    if (parts.safety) card.append(el(document, 'p', 'tl-card-safe', parts.safety));
    const pictures = [item.before && {picture: item.before, label: 'Before'}, item.after && {picture: item.after, label: item.before ? 'After' : 'Result'}].filter(Boolean);
    if (pictures.length && !parts.problem) {
      const pair = el(document, 'div', 'tl-compare');
      pictures.forEach((shown, index) => {
        const figure = el(document, 'figure');
        figure.append(thumb(document, shown.picture, shown.label, () => openPictures(document, pictures, index)), el(document, 'figcaption', null, shown.label));
        pair.append(figure);
      });
      card.append(pair);
    }
    if (parts.facts.length) {
      const list = el(document, 'ul', 'tl-card-facts');
      for (const fact of parts.facts) list.append(el(document, 'li', null, fact));
      card.append(list);
    }
    const row = el(document, 'div', 'tl-card-actions');
    if (meta.kept) row.append(el(document, 'span', 'tl-card-settled', 'Kept'));
    else if (meta.undone) row.append(el(document, 'span', 'tl-card-settled', 'Undone: the scene is as it was before this request'));
    else if (item.current && parts.outcome !== 'restored') {
      if (parts.problem) {
        row.append(button(document, 'tl-primary', 'Try again', () => actions.retry?.(item.turn)));
        row.append(button(document, null, 'Try another way', () => actions.another?.(item.turn)));
        if (actions.canUndo?.(item.turn)) row.append(button(document, null, 'Restore previous', () => actions.undo?.(item.turn)));
      } else {
        const undoable = !!actions.canUndo?.(item.turn);
        if (undoable) {
          row.append(button(document, 'tl-primary', 'Keep', () => actions.keep?.(item.turn)));
          row.append(button(document, null, 'Undo this run', () => actions.undo?.(item.turn)));
        }
        if (parts.outcome !== 'done' && !actions.offersContinue?.()) row.append(button(document, undoable ? null : 'tl-primary', parts.outcome === 'stopped' ? 'Start again' : 'Finish the rest', () => parts.outcome === 'stopped' ? actions.retry?.(item.turn) : actions.finish?.(item.turn)));
      }
    }
    if (parts.problem || parts.outcome === 'partial') row.append(button(document, 'tl-link', 'See details', () => actions.details?.()));
    if (row.childNodes.length) card.append(row);
    return card;
  }

  // Turns a row built by the app (label, time, text, pictures) into its
  // item: the kind as an attribute for the stylesheet, one voice, and the
  // parts only some kinds have.
  function decorate(document, row, item, actions = {}) {
    row.setAttribute('data-kind', item.kind);
    if (item.plan) row.setAttribute('data-plan', '');
    if (item.kind === 'hidden') { row.setAttribute('hidden', ''); return row; }
    const label = row.querySelector?.('.chat-turn-meta strong');
    if (label && item.kind !== 'step') {
      const shown = senderLabel(item.turn);
      // In the work group a specialist's report says whose it is.
      label.textContent = item.kind === 'report' ? Summary.roleName(metaOf(item.turn)?.agent ?? item.turn[0]) : shown.name;
      label.removeAttribute('data-agent-color');
      if (shown.detail) label.after(el(document, 'small', 'tl-note-state', shown.detail));
    }
    const body = row.querySelector?.('.chat-markdown');
    if (item.kind === 'user') {
      if (item.attachments?.length && body) {
        const strip = el(document, 'div', 'tl-attachments');
        const pictures = item.attachments.map(entry => ({picture: {file: entry.file}, label: entry.name}));
        pictures.forEach((shown, index) => strip.append(thumb(document, shown.picture, shown.label, () => openPictures(document, pictures, index))));
        body.after(strip);
        if (!body.textContent.trim()) body.setAttribute('hidden', '');
      }
      if (item.files?.length && body) {
        const strip = el(document, 'div', 'tl-attachments');
        for (const name of item.files) strip.append(el(document, 'span', 'tl-file', name));
        body.after(strip);
        if (!body.textContent.trim()) body.setAttribute('hidden', '');
      }
      if (item.points?.length && body) {
        const strip = el(document, 'div', 'tl-attachments tl-points');
        for (const label of item.points) strip.append(el(document, 'span', 'tl-point', label));
        body.after(strip);
      }
      if (!isNote(item.turn[0]) && actions.canRestore?.(item.turn)) {
        const restore = button(document, 'tl-restore', 'Restore to before this', () => actions.restore?.(item.turn));
        restore.setAttribute('title', 'Put the scene back to how it was before this request');
        row.querySelector('.chat-turn-meta')?.append(restore);
      }
    }
    if ((item.kind === 'result' || item.kind === 'problem') && item.result && body) {
      body.replaceWith(resultCard(document, item, actions));
    } else if (item.kind === 'problem' && body) {
      const card = el(document, 'div', 'tl-card tl-result');
      card.setAttribute('data-outcome', 'failed');
      const head = el(document, 'div', 'tl-card-head');
      head.append(icon(document, 'failed'), el(document, 'strong', 'tl-card-title', 'A step ran into a problem'));
      const row2 = el(document, 'div', 'tl-card-actions');
      row2.append(button(document, 'tl-link', 'See details', () => actions.details?.()));
      card.append(head, el(document, 'p', 'tl-card-words', displayText(item.turn, item)), row2);
      body.replaceWith(card);
    }
    // The user's own delete, rename or hide after Fabric's last message
    // (app.js noteUserChange): one quiet line with Undo while it still applies.
    if (item.kind === 'notice' && metaOf(item.turn)?.kind === 'user_change') {
      const meta = metaOf(item.turn);
      row.setAttribute('data-user-change', '');
      if (meta.undone) row.append(el(document, 'span', 'tl-note-state', 'Undone'));
      else if (actions.canUndo?.(item.turn)) row.append(button(document, 'tl-link', 'Undo', () => actions.undo?.(item.turn)));
    }
    // Objects named in the words are links to them, in place (no row of
    // buttons under the message).
    if (item.focus?.length && actions.focus) {
      const words = row.querySelector?.('.tl-result') ?? row.querySelector?.('.chat-markdown') ?? body;
      linkObjects(document, words, item.focus, actions.focus);
    }
    if (item.kind === 'report' || item.kind === 'handoff') row.setAttribute('data-work-entry', item.kind);
    // A report shows its first lines; the rest opens in place.
    if (item.kind === 'report' && body) {
      const text = displayText(item.turn, item);
      if (text.length > 160 || text.split('\n').filter(line => line.trim()).length > 2) {
        row.setAttribute('data-clamped', '');
        const more = button(document, 'tl-more', 'Show more', () => {
          const open = row.hasAttribute('data-clamped');
          if (open) row.removeAttribute('data-clamped'); else row.setAttribute('data-clamped', '');
          more.textContent = open ? 'Show less' : 'Show more';
          more.setAttribute('aria-expanded', String(open));
        });
        more.setAttribute('aria-expanded', 'false');
        row.append(more);
      }
    }
    // An answer that changed nothing says so, quietly.
    if (item.answer && metaOf(item.turn)?.changed === false && body) row.append(el(document, 'p', 'tl-answer-note', 'Nothing in the scene was changed.'));
    if (item.kind === 'decision' && item.turn[3]) row.setAttribute('data-pending-picture', '');
    if (item.kind === 'decision') {
      const flag = el(document, 'span', 'tl-flag', item.turn[3] ? 'Needs your approval' : 'Needs your answer');
      row.querySelector('.chat-turn-meta')?.append(flag);
    }
    if (item.kind === 'render' || item.kind === 'image' || item.kind === 'decision') {
      const image = row.querySelector?.('img.chat-image');
      if (image && item.kind !== 'render') {
        image.setAttribute('tabindex', '0');
        image.setAttribute('role', 'button');
        const open = () => openPictures(document, [{picture: item.turn[3], label: item.kind === 'decision' ? 'Proposed reference' : 'Picture'}], 0);
        image.onclick = open;
        image.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } };
      }
    }
    return row;
  }

  // The timeline as the chat lays it out: single items, one strip per run
  // for its check images, and "N updates" for a stretch of minor narration.
  function groups(items) {
    const out = [], strips = new Map();
    let updates = null;
    for (const item of items) {
      if (item.kind === 'hidden') continue;
      if (item.folded) {
        if (out.at(-1)?.type !== 'work') out.push({type: 'work', items: []});
        out.at(-1).items.push(item);
        updates = null;
        continue;
      }
      if (item.kind === 'render') {
        let strip = strips.get(item.strip);
        if (!strip) { strip = {type: 'strip', items: []}; strips.set(item.strip, strip); out.push(strip); updates = null; }
        strip.items.push(item);
        continue;
      }
      if (item.minor) {
        if (!updates) { updates = {type: 'updates', items: []}; out.push(updates); }
        updates.items.push(item);
        continue;
      }
      updates = null;
      out.push({type: 'item', item});
    }
    return out;
  }
  // "3 steps · 4 check images · 2 updates".
  function workLabel(items) {
    const count = (kinds, one, many) => {
      const found = items.filter(item => kinds.includes(item.kind)).length;
      return found ? found + ' ' + (found === 1 ? one : many) : '';
    };
    return [count(['step'], 'step', 'steps'), count(['report'], 'report', 'reports'), count(['render'], 'check image', 'check images'),
      count(['briefing', 'notice', 'problem', 'trace', 'handoff'], 'update', 'updates')].filter(Boolean).join(' · ');
  }

  // Groups the rows of a run: its check images into one strip of thumbnails,
  // its minor narration into "N updates" under the step before it. `rowOf`
  // gives a turn's row; `open` (a WeakMap by turn) remembers what is unfolded.
  function arrange(document, log, items, rowOf, open = new WeakMap()) {
    const strips = new Map();
    let updates = null, work = null;
    const closeWork = () => {
      if (work) work.label.textContent = workLabel(work.items);
      work = null;
    };
    const closeUpdates = () => {
      if (!updates) return;
      const count = updates.rows.length;
      updates.summary.textContent = count === 1 ? '1 update' : count + ' updates';
      updates = null;
    };
    for (const item of items) {
      const row = rowOf(item.turn);
      if (!row) continue;
      if (item.kind !== 'hidden') {
        if (item.folded) {
          if (!work) {
            closeUpdates();
            const details = el(document, 'details', 'tl-work');
            details.setAttribute('data-chat-group', '');
            const summary = el(document, 'summary');
            const label = el(document, 'span', 'tl-work-label');
            summary.append(el(document, 'span', 'tl-work-title', 'How it went'), label);
            const inner = el(document, 'div', 'tl-work-list');
            details.append(summary, inner);
            const key = item.turn;
            if (open.get(key)) details.setAttribute('open', '');
            details.addEventListener?.('toggle', () => open.set(key, details.open));
            row.before(details);
            work = {details, inner, label, items: []};
          }
          work.inner.append(row);
          work.items.push(item);
        } else { closeUpdates(); closeWork(); }
      }
      if (item.kind === 'render') {
        let strip = strips.get(item.strip);
        if (!strip) {
          const box = el(document, 'div', 'tl-strip');
          box.setAttribute('data-chat-group', '');
          const label = el(document, 'span', 'tl-strip-label');
          const thumbs = el(document, 'div', 'tl-strip-thumbs');
          const more = button(document, 'tl-strip-more');
          box.append(label, thumbs, more);
          row.before(box);
          strip = {box, label, thumbs, more, pictures: [], key: item.turn};
          strips.set(item.strip, strip);
          closeUpdates();
        }
        const index = strip.pictures.length;
        strip.pictures.push({picture: item.turn[3], label: captionOf(item.turn[1])});
        const pictures = strip.pictures;
        strip.thumbs.append(thumb(document, item.turn[3], pictures[index].label, () => openPictures(document, pictures, index)));
        row.setAttribute('hidden', '');
        continue;
      }
      if (item.minor && !item.folded && item.kind !== 'hidden') {
        if (!updates) {
          const details = el(document, 'details', 'tl-updates');
          details.setAttribute('data-chat-group', '');
          const summary = el(document, 'summary');
          const inner = el(document, 'div', 'tl-updates-list');
          details.append(summary, inner);
          const key = item.turn;
          if (open.get(key)) details.setAttribute('open', '');
          details.addEventListener?.('toggle', () => open.set(key, details.open));
          row.before(details);
          updates = {details, summary, inner, rows: []};
        }
        updates.inner.append(row);
        updates.rows.push(row);
        continue;
      }
      if (item.kind !== 'hidden') closeUpdates();
    }
    closeUpdates();
    closeWork();
    for (const strip of strips.values()) {
      const count = strip.pictures.length;
      strip.label.textContent = count === 1 ? '1 check image' : count + ' check images';
      const shown = open.get(strip.key) ? count : 5;
      [...strip.thumbs.children].forEach((child, index) => { child.hidden = index >= shown; });
      strip.more.hidden = count <= 5;
      strip.more.textContent = open.get(strip.key) ? 'Show fewer' : '+' + (count - 5);
      strip.more.onclick = () => {
        open.set(strip.key, !open.get(strip.key));
        const now = open.get(strip.key) ? count : 5;
        [...strip.thumbs.children].forEach((child, index) => { child.hidden = index >= now; });
        strip.more.textContent = open.get(strip.key) ? 'Show fewer' : '+' + (count - 5);
      };
    }
  }

  // The dock above the composer: what waits for the user, pinned until it is
  // answered. `review` and `stopped` are the app's own button groups.
  function renderDock(document, dock, {question = null, options = [], reply, reference = null, review = null, sketches = null, stopped = null, stopReason = '', choice = false} = {}) {
    const blocks = [];
    const block = (title, detail) => {
      const box = el(document, 'div', 'tl-decision');
      const head = el(document, 'div', 'tl-decision-head');
      head.append(icon(document, 'decision'), el(document, 'strong', null, title));
      box.append(head);
      if (detail) box.append(el(document, 'p', 'tl-decision-detail', detail));
      blocks.push(box);
      return box;
    };
    if (review) {
      const count = reference?.candidates?.length ?? 1;
      const box = block(count > 1 ? 'Use these ' + count + ' reference pictures?' : 'Use this reference picture?',
        reference?.discussing ? 'Nothing is approved yet. Say what to change below, or choose when you are ready.'
          : 'Fabric builds the 3D model from ' + (count > 1 ? 'them' : 'it') + '. Nothing is built until you choose.');
      box.setAttribute('data-reference-decision', reference?.discussing ? 'discussing' : 'waiting');
      // What it was made from, from Fabric's record of its sources.
      if (typeof reference?.made === 'string' && reference.made) box.append(el(document, 'p', 'tl-decision-detail tl-decision-sources', reference.made));
      if (reference?.candidates?.length) {
        const strip = el(document, 'div', 'tl-decision-pictures');
        strip.setAttribute('data-count', String(count));
        const pictures = reference.candidates.map((candidate, index) => ({picture: candidate.image, label: 'Reference' + (count > 1 ? ' ' + (index + 1) : '')}));
        pictures.forEach((shown, index) => strip.append(thumb(document, shown.picture, shown.label, () => openPictures(document, pictures, index))));
        box.append(strip);
      }
      box.append(review);
    } else if (sketches?.items?.length) {
      // Quick sketches: nothing is used unless the user picks one.
      const items = sketches.items;
      const box = block(items.length > 1 ? 'Use one of these sketches?' : 'Use this sketch?',
        'Fabric makes the final reference from the pose you pick. Nothing is used unless you pick it; typing a reply instead turns them down.');
      box.setAttribute('data-sketch-decision', 'waiting');
      const strip = el(document, 'div', 'tl-decision-pictures tl-sketch-picks');
      strip.setAttribute('data-count', String(items.length));
      const pictures = items.map(item => ({picture: item.picture, label: item.label}));
      items.forEach((item, index) => {
        const pick = el(document, 'div', 'tl-sketch-pick');
        const use = button(document, 'tl-sketch-use', 'Use this one', () => sketches.use?.(index));
        use.setAttribute('data-sketch-decision', 'use');
        use.setAttribute('title', 'Make the final reference from the pose of ' + item.label);
        pick.append(thumb(document, item.picture, item.label, () => openPictures(document, pictures, index)), el(document, 'span', 'tl-sketch-label', item.label), use);
        strip.append(pick);
      });
      box.append(strip);
      const actions = el(document, 'div', 'reference-review-actions sketch-review-actions');
      actions.setAttribute('role', 'group');
      actions.setAttribute('aria-label', 'Sketch review');
      for (const [label, decision, act] of [['Chat about them', 'discuss', sketches.discuss], ['Reject all', 'reject', sketches.reject]]) {
        const answer = button(document, null, label, () => act?.());
        answer.setAttribute('data-reference-decision', decision);
        actions.append(answer);
      }
      box.append(actions);
    } else if (choice) {
      block('How should Fabric get a reference picture?', 'Pick one of the options below, or attach a picture to your next message.');
    }
    if (question) {
      const box = block('Fabric is waiting for your answer', options.length ? 'Pick one, or type your own answer below.' : 'Type your answer below.');
      if (options.length) {
        const list = el(document, 'div', 'chat-request-actions');
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', 'Answer this request');
        options.forEach(label => {
          const option = button(document, null, label, () => reply?.(label));
          list.append(option);
        });
        box.append(list);
      }
    }
    if (stopped) {
      const box = block('Fabric stopped before it was finished', stopReason ? stopReason[0].toUpperCase() + stopReason.slice(1) + '.' : '');
      box.append(stopped);
    }
    dock.replaceChildren(...blocks);
    if (blocks.length) dock.removeAttribute('data-empty'); else dock.setAttribute('data-empty', '');
    return blocks.length;
  }

  // Thumbs up and down go on every message an agent shows the user, while the
  // run is still going too (owner, Nov 27): briefings, updates, reports and
  // the final answer. Only rows the user never sees are left out.
  function rated(item) {
    return !!item && item.kind !== 'hidden';
  }

  // Sets a turn's meta, filling the slots before it (a saved array has no holes).
  function setMeta(turn, meta) {
    for (let index = turn.length; index < META; index++) turn[index] = null;
    turn[META] = meta;
    return turn;
  }

  const api = {META, metaOf, setMeta, referenceDecisionTurn, sketchDecisionTurn, composerBlocked, groups, workLabel, plainChat, captionOf, fileNamesOf, focusTargets, approvalTurn, kindOf, plan, signature, outcomeOf, resultParts, parseOptions, traceText, displayText, attachmentsOf, plainError,
    sketchLine, conversationState, lastActivityAt, ago, paidGenerations, pictureOf, shownTitle, formatRun, versionText, activityLine, senderLabel,
    decorate, arrange, renderDock, resultCard, sourceOf, openPictures, linkObjects, rated, LIST_THUMB_PX, pictureKey, listThumb, makeThumb, requestOf};
  if (node) module.exports = api;
  else root.FabricChatTimeline = api;
})(typeof window === 'undefined' ? globalThis : window);
