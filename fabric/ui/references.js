// Routing help for reference images. Plain functions, so Node tests can load them.
(root => {
  const ordinals = {one: 1, first: 1, '1st': 1, two: 2, second: 2, '2nd': 2, three: 3, third: 3, '3rd': 3, four: 4, fourth: 4, '4th': 4};

  // Words addressed to the agents rather than a picture to draw: "I want you
  // to…", "you should…", "use reference 1", "generate your own reference".
  // The "Generate image" button sends these to the agents instead of using
  // them as an image prompt.
  function readsAsInstruction(text) {
    const value = String(text ?? '').toLowerCase();
    return /\b(i want you|i'd like you|i need you|you should|you need to|you have|you can|can you|could you|would you|will you|your own|yourself|go ahead)\b/.test(value)
      || /\b(use|approve|pick|choose|take|keep|reject|decline)\s+(the\s+)?(reference|candidate|image|picture|one|first|second|third|fourth|last)\b/.test(value)
      || referenceNumber(value) !== null
      || /\breference image generator\b|\bgenerate (a |the )?(new |own )?reference\b/.test(value);
  }

  // Which proposed reference the text names: "reference image one",
  // "reference 2", "the first image", "#3". Null when it names none.
  function referenceNumber(text) {
    const value = String(text ?? '').toLowerCase();
    const match = value.match(/\b(?:reference|candidate|image|picture|option|ref)\s*(?:image\s*)?(?:no\.?|number|#)?\s*(\d|one|two|three|four)\b/)
      || value.match(/\b(first|second|third|fourth|1st|2nd|3rd|4th)\s+(?:reference|candidate|image|picture|one|option)\b/)
      || value.match(/(?:^|\s)#([1-4])\b/);
    if (!match) return null;
    const number = ordinals[match[1]] ?? Number(match[1]);
    return number >= 1 && number <= 4 ? number : null;
  }

  const site = url => { try { return url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { return ''; } };
  const isFile = value => !!value && typeof value === 'object' && typeof value.size === 'number' && typeof value.name === 'string';

  // A conversation library entry: a stable id ("img3") and a short label
  // such as "img3 · Reference 1 of 4 · gamerant.com · Yamamoto in front of a
  // tiled wall". The agents see the id and label; the app keeps the file.
  // `kind` is "image" or "model" (an attached GLB, BLEND, ...); `key` is a
  // content key for pictures that arrive as base64 (check views, masks).
  function libraryEntry(id, file, {title, origin, approved = false, message = null, source = null, sourcePage = null, caption = null, kind = 'image', key = null}) {
    const text = caption ? [...String(caption).replace(/\s+/g, ' ').trim()].slice(0, 120).join('') : '';
    const label = [id, title, site(source), text].filter(Boolean).join(' · ');
    return {id, file, name: file.name, label, origin, approved: !!approved, message, source, sourcePage, caption: text || null,
      ...(kind === 'model' ? {kind} : {}), ...(key ? {key} : {})};
  }

  // Adds a file to the library unless it is already there (the same file or
  // the same content key), and returns its entry. Approval only ever turns on.
  function addToLibrary(library, nextId, file, details) {
    if (!isFile(file)) return null;
    const existing = library.find(entry => entry.file === file || (details.key && entry.key === details.key)
      || (entry.name === file.name && entry.file?.size === file.size && entry.file?.lastModified === file.lastModified));
    if (existing) {
      if (details.approved) existing.approved = true;
      return existing;
    }
    const entry = libraryEntry('img' + nextId, file, details);
    library.push(entry);
    return entry;
  }

  // What a picture in a message is, from the message (the same words for a
  // live registration and a backfill).
  function messagePicture(sender, text, image) {
    const words = String(text ?? '');
    const numbered = words.match(/^Reference (\d+) of (\d+)/);
    const fetched = !!image.source;
    const generatedReference = !fetched && /^(Proposed|Generated) reference/.test(words);
    const draft = !fetched && /^(?:Draft|Sketch)(?: \d+ of \d+)? · Recraft\b/.test(words);
    if (image.kind === 'render') {
      const view = image.review ? 'Check view' : /^Captured\b/i.test(words) ? 'Capture' : 'Render';
      return {origin: image.review ? 'check_view' : 'render', title: [view, words.split('\n')[0].slice(0, 80)].filter(Boolean).join(' · ')};
    }
    const origin = fetched ? 'fetched' : generatedReference ? 'generated_reference' : draft ? 'draft' : String(sender).startsWith('You') ? 'attached' : 'generated_image';
    const title = numbered ? numbered[0] : fetched ? 'Reference from the web' : generatedReference ? 'Generated reference' : draft ? 'Sketch · Recraft' : origin === 'attached' ? 'Attached · ' + image.file.name : 'Generated image';
    return {origin, title};
  }

  // Adds every picture of `messages` that the library lacks, in message
  // order, so a conversation (also one saved before the library existed, or
  // before renders and check views were listed) lists every picture it
  // shows. The same messages always give the same ids. Returns the next id.
  function syncLibrary(library, next, messages, references = [], pending = null) {
    const add = (file, details) => { if (addToLibrary(library, next, file, details)?.id === 'img' + next) next++; };
    (messages ?? []).forEach((message, index) => {
      const [sender, text, , image] = message ?? [];
      if (!isFile(image?.file) || library.some(entry => entry.file === image.file)) return;
      const {origin, title} = messagePicture(sender, text, image);
      const approved = (references ?? []).some(reference => reference?.file === image.file);
      add(image.file, {title, origin, approved, message: index, source: image.source ?? null, sourcePage: image.sourcePage ?? null,
        caption: image.source || image.kind === 'render' ? null : image.prompt ?? null});
    });
    for (const candidate of pending?.candidates ?? []) {
      if (!library.some(entry => entry.file === candidate.reference || entry.file === candidate.image?.file)) {
        add(candidate.reference, {title: 'Proposed reference', origin: candidate.image?.source ? 'fetched' : 'generated_reference',
          source: candidate.image?.source ?? null});
      }
    }
    for (const reference of references ?? []) {
      add(reference?.file, {title: 'Active reference', origin: reference?.source ? 'fetched' : 'attached', approved: true, source: reference?.source ?? null});
    }
    return next;
  }

  // The library of a conversation saved before it existed, rebuilt from its
  // messages (proposed and generated images), its active references and an
  // open proposal.
  function buildLibrary(messages, references = [], pending = null) {
    const library = [];
    const next = syncLibrary(library, 1, messages, references, pending);
    return {library, next};
  }

  // The reference that stands for a file in the agents' transcript:
  // [file img12: "Generated reference · knight", image].
  function referenceText(entry) {
    const label = String(entry.label ?? '').replace(new RegExp('^' + entry.id + ' · '), '').replace(/"/g, "'").slice(0, 160);
    return '[file ' + entry.id + ': "' + label + '", ' + (entry.kind === 'model' ? 'model' : /mask/.test(entry.origin ?? '') ? 'mask' : 'image') + ']'
      + (entry.rejected ? ' (rejected by the user)' : '');
  }

  // The whole conversation as the agents read it: [sender, text] for each
  // message `turnOf` keeps (null drops one), every file in it replaced by its
  // reference where it appeared. A file from a dropped message goes with the
  // next kept one; one with no message goes last.
  function transcript(messages, library, turnOf) {
    const byMessage = new Map();
    const loose = [];
    for (const entry of library ?? []) {
      if (Number.isSafeInteger(entry.message) && entry.message >= 0 && entry.message < (messages?.length ?? 0)) {
        if (!byMessage.has(entry.message)) byMessage.set(entry.message, []);
        byMessage.get(entry.message).push(entry);
      } else loose.push(entry);
    }
    const turns = [];
    let carried = [];
    (messages ?? []).forEach((message, index) => {
      carried.push(...(byMessage.get(index) ?? []));
      const turn = turnOf(message, index);
      if (!turn) return;
      turns.push([String(turn[0]), [String(turn[1] ?? ''), ...carried.map(referenceText)].filter(Boolean).join('\n')]);
      carried = [];
    });
    const rest = [...carried, ...loose].map(referenceText);
    if (rest.length) {
      if (turns.length) turns.at(-1)[1] += '\n' + rest.join('\n');
      else turns.push(['Fabric 3D', rest.join('\n')]);
    }
    return turns;
  }

  // A work-group line as the agents read it: "[sculptor report] …" or
  // "[hand-off] …"; any other turn as it is.
  function workLabel(turn, meta) {
    const kind = meta?.kind;
    // A run the user stopped: Fabric's account of what it did, kept and
    // cancelled (run_record.rs), for the agents only.
    if (kind === 'result' && typeof meta.agentText === 'string' && meta.agentText.trim()) {
      return [turn[0], [String(turn[1] ?? ''), meta.agentText.trim().slice(0, 4000)].filter(Boolean).join('\n\n'), ...turn.slice(2)];
    }
    if (kind !== 'report' && kind !== 'handoff') return turn;
    const who = String(meta.agent || turn[0] || '').replace(/^@/, '');
    const label = kind === 'report' ? '[' + (who ? who + ' ' : '') + 'report] ' : '[hand-off] ';
    return [turn[0], label + String(turn[1] ?? ''), ...turn.slice(2)];
  }

  // The library as a request lists it: every entry's metadata, no bytes.
  // The files this message attaches travel as attachments (Fabric matches
  // them by name); every other one is read from the conversation's library
  // on demand.
  function libraryRequest(library, references = []) {
    return (library ?? []).filter(entry => isFile(entry.file) && /^img\d+$/.test(entry.id)
      && (entry.kind === 'model' || /\.(png|jpe?g|webp)$/i.test(entry.name))).map(entry => ({
      id: entry.id, name: entry.name, label: entry.label, origin: entry.origin, kind: entry.kind ?? 'image',
      approved: !!entry.approved && !entry.rejected, rejected: !!entry.rejected,
      // A quick sketch the user picked: the only kind a reference may take its pose from.
      picked: !!entry.picked && !entry.rejected,
      // An approved reference the user has since replaced.
      superseded: !!entry.approved && !entry.rejected && ['generated_reference', 'fetched'].includes(entry.origin)
        && (references ?? []).length > 0 && !(references ?? []).some(reference => reference?.file === entry.file),
      message: Number.isSafeInteger(entry.message) && entry.message >= 0 ? entry.message : null,
      source: entry.source ?? null, source_page: entry.sourcePage ?? null, caption: entry.caption ?? null,
      size: entry.file.size, hash: entry.hash ?? null}));
  }

  // A content key for a picture that arrives as base64 (FNV-1a of the text).
  function contentKey(base64) {
    let hash = 0x811c9dc5;
    const text = String(base64 ?? '');
    for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    return 'k' + (hash >>> 0).toString(16) + '-' + text.length;
  }

  // The library image a "Generate image" text names, or null: an id ("img3"),
  // "reference 2" (in the latest set of proposed images), "that image" or "the
  // last one" (the newest), or a description that matches a label or caption.
  function libraryMatch(text, library) {
    const value = String(text ?? '').toLowerCase();
    const entries = library ?? [];
    if (!entries.length) return null;
    const id = value.match(/\bimg\s?(\d+)\b/);
    if (id) return entries.find(entry => entry.id === 'img' + id[1]) ?? null;
    const number = referenceNumber(value);
    if (number) {
      const sets = entries.filter(entry => /\bReference \d+ of \d+\b/.test(entry.label));
      const newest = sets.at(-1);
      if (newest) {
        const set = newest.label.match(/\bReference \d+ of (\d+)\b/)[1];
        const named = [...sets].reverse().find(entry => entry.label.includes('Reference ' + number + ' of ' + set));
        if (named) return named;
      }
    }
    if (/\b(that|this|the last|the previous|the latest|the same)\s+(one|image|picture|reference)\b/.test(value)) return entries.at(-1);
    const stop = new Set(['the', 'and', 'with', 'that', 'this', 'image', 'picture', 'reference', 'one', 'use', 'from', 'want', 'make', 'generate', 'your', 'own', 'him', 'her', 'his', 'them', 'front', 'like', 'please', 'what', 'where', 'which']);
    const words = [...new Set(value.match(/[a-z]{3,}/g) ?? [])].filter(word => !stop.has(word));
    let best = null, bestScore = 0;
    for (const entry of entries) {
      const haystack = (entry.label + ' ' + (entry.caption ?? '')).toLowerCase();
      const score = words.filter(word => haystack.includes(word)).length;
      if (score > bestScore) { best = entry; bestScore = score; }
    }
    return bestScore >= 2 ? best : null;
  }

  function requestsPartImages(text) {
    const value = String(text ?? '');
    return /\b(?:images?|pictures?|renders?|references?|cutouts?)\b/i.test(value) &&
      /\b(?:(?:each|every|per)\s+(?:part|component|object|region|layer|asset)s?|(?:parts|components|objects|regions|layers|assets)\s+(?:individually|separately)|(?:separate|individual)\s+(?:images|pictures|renders|references|cutouts)\s+(?:of|for))\b/i.test(value);
  }

  // Drops one image from a proposed set (its Reject button) and returns how
  // many are left; the rest stay pending for one approval together.
  function dropCandidate(pending, index) {
    const candidates = pending?.candidates;
    if (!Array.isArray(candidates) || !Number.isSafeInteger(index) || index < 0 || index >= candidates.length) return candidates?.length ?? 0;
    candidates.splice(index, 1);
    return candidates.length;
  }

  // The line under a generated set when part of it failed: the face close-up
  // of a character, or some objects of a scene's set (objects).
  function setFailure(proposal) {
    if (!proposal?.view_error) return '';
    return proposal.objects
      ? 'Some object references failed to generate (' + String(proposal.view_error).slice(0, 300) + '). You can approve the others and ask again for the rest.'
      : 'The matching close-up failed to generate. You can replace the reference set or approve the available view.';
  }

  // The chat line beside a generated reference the agents used without asking
  // (scene.rs, agent_tools::attach_generated_reference).
  function inheritedMessage(output) {
    const redo = ' If it looks wrong, say so and the agents will redo that part.';
    const derived = typeof output?.derived_from === 'string' ? output.derived_from : null;
    // What the picture is, without a fixed "used without asking again" line (F-074).
    if (derived) return 'Made from an image you already approved.' + redo;
    if (output?.approval === 'request') return 'From the reference you approved for this request.' + redo;
    if (output?.approval === 'scene') return 'One more prop for a scene you already approved.' + redo;
    if (output?.approval === 'never') return 'A generated reference (Ask before using generated references: Never).' + redo;
    return 'The picture I made your model from. It counts as approved, since the model was built from it.';
  }

  // Quick pose sketches (draft_image, Recraft through OpenRouter). The prompt
  // prefix matches scene.rs DRAFT_PROMPT, which lets the request past the
  // reference choice like "Generate a reference for review." does.
  const DRAFT_PROMPT = 'Sketch quick pose variations for review.';

  // Shown once above each set of sketches.
  const SKETCH_HEADER = 'Quick sketches to settle pose and composition. Nothing is used unless you pick it: if none fits, say what you want instead.';

  // A sketch's buttons. There is no "build from this sketch": a sketch only
  // guides the pose of the final reference, which is reviewed as usual.
  const SKETCH_ACTIONS = ['Use this sketch for the final reference', 'Iterate'];

  // "Sketch 2" (or "Sketch" when the position is unknown).
  function sketchName(item) {
    const index = Number(item?.index), count = Number(item?.count);
    return Number.isSafeInteger(index) && Number.isSafeInteger(count) && index >= 1 && count >= index ? 'Sketch ' + index : 'Sketch';
  }

  // "Sketch 2 of 4 · Recraft · from Sketch 1": what the chat shows, without
  // library ids (agents get those from image_library). `fromName` is the
  // source sketch's own name ("Sketch 1") when it is one.
  function draftLabel(item, fromName = null) {
    const name = sketchName(item);
    const position = name === 'Sketch' ? name : name + ' of ' + Number(item.count);
    const from = typeof item?.from === 'string' && /^[\w.-]{1,80}$/.test(item.from)
      ? 'from ' + (/^Sketch \d+$/.test(fromName ?? '') ? fromName : 'a sketch') : '';
    // The key couldn't pay for the paid model, so the free text-only one drew it.
    const free = item?.fallback ? (item?.from ? 'free text-only model, from a description' : 'free model') : '';
    return [position, 'Recraft', from, free].filter(Boolean).join(' · ');
  }

  // "Use this sketch for the final reference": the existing reviewed
  // reference path (one full-body reference for a character),
  // with the sketch guiding only the pose and composition. Colours, costume
  // and face come from the brief, so the sketch's rough look never carries over.
  function finalReferencePrompt(id, brief) {
    return 'Generate a reference for review. Use reference_image only, with "from":[{"image":"' + id + '","use":"pose"}] (the sketch the user picked guides only the pose and composition; take the colours, costume, materials and face from the subject below) and face_closeup false (one full-body image for a character; add a separate face close-up only if the user requested it). Subject: ' + String(brief ?? '');
  }

  // The sketches still waiting for the user's answer (the sketch card).
  const awaitingSketches = library => (library ?? []).filter(entry => entry?.origin === 'draft' && entry.awaiting === true);

  // Sketches still open to a pick: waiting on the card, or being talked about.
  const openSketches = library => (library ?? []).filter(entry => entry?.origin === 'draft' && (entry.awaiting === true || entry.discussing === true));

  // The sketch the user chose to iterate on (its Iterate button), set on the
  // library entry; the next message sent picks it. Never read from the text.
  const iteratingSketch = library => (library ?? []).find(entry => entry?.origin === 'draft' && entry.iterating === true) ?? null;
  function iterateOnSketch(library, entry) {
    for (const item of library ?? []) if (item?.origin === 'draft') delete item.iterating;
    if (entry) entry.iterating = true;
  }

  // The user's answer to the sketch card: `picked` (an entry) is the one
  // they chose, every other waiting sketch is rejected; null rejects them
  // all ("Reject all", or a message that picks none). The card is gone after.
  // Sketches being talked about are not rejected by a reply. A typed reply
  // never picks one by what it says: only the card's button or Iterate does.
  function answerSketches(library, picked = null) {
    const waiting = awaitingSketches(library);
    for (const entry of openSketches(library)) delete entry.discussing;
    iterateOnSketch(library, null);
    for (const entry of waiting) {
      delete entry.awaiting;
      if (entry === picked) { entry.picked = true; entry.rejected = false; }
      else { entry.rejected = true; entry.approved = false; entry.picked = false; }
    }
    if (picked && !waiting.includes(picked)) { picked.picked = true; picked.rejected = false; }
    return waiting.map(entry => entry.id);
  }

  // "Chat about them": the card goes, the sketches stay neither picked nor rejected.
  function discussSketches(library) {
    const waiting = awaitingSketches(library);
    for (const entry of waiting) { delete entry.awaiting; entry.discussing = true; }
    return waiting.map(entry => entry.id);
  }

  // Where a proposed reference came from, in plain words, from Fabric's
  // record of its sources (the reference request's from and the library),
  // never from the agent's own text. Ids stay out of the chat.
  const USES = {identity: 'made from', pose: 'pose from', composition: 'composition from', style: 'style from'};
  function sourcesLine(from, library) {
    const sources = (Array.isArray(from) ? from : []).map(item => typeof item === 'string' ? {image: item, use: 'identity'}
      : {image: String(item?.image ?? ''), use: String(item?.use ?? 'identity')});
    if (!sources.length) return 'Made from your description only.';
    const what = name => {
      const entry = (library ?? []).find(item => item.id === name || item.name === name);
      if (!entry) return 'your attached picture';
      if (entry.origin === 'draft') return entry.picked ? 'the sketch you picked' : 'a sketch';
      if (entry.origin === 'attached') return 'your attached picture';
      if (entry.origin === 'fetched') return entry.approved ? 'the web picture you approved' : 'a web picture';
      if (['generated_reference', 'pending_reference'].includes(entry.origin)) return entry.approved ? 'the reference you approved' : 'an earlier proposed picture';
      return 'an earlier picture';
    };
    const parts = sources.map(source => (USES[source.use] ?? 'guided by') + ' ' + what(source.image));
    if (!sources.some(source => source.use === 'identity')) parts.push('everything else from your description');
    const line = parts.join('; ');
    return line[0].toUpperCase() + line.slice(1) + '.';
  }

  // The two other ways on from a proposed reference, beside Approve and
  // Reject: the user's own image instead, or the build from the text alone.
  const PROPOSAL_ACTIONS = ['Attach my own', 'Build without reference'];
  const isImageFile = file => isFile(file) && /\.(png|jpe?g|webp)$/i.test(file.name);

  // "Attach my own": the brief, sent again with the images the user picked
  // (the proposal is dropped). Null while no image is picked, so the
  // proposal stays open when the file dialog is cancelled.
  function attachOwnReference(proposal, picked) {
    const images = [...(picked ?? [])].filter(isImageFile);
    if (!proposal || !images.length) return null;
    const others = [...(proposal.files ?? []), ...(picked ?? [])].filter(file => isFile(file) && !isImageFile(file));
    return {text: String(proposal.text ?? ''), files: [...new Set([...others, ...images])]};
  }

  // "Build without reference": the brief, sent again from the text alone, with
  // the reference declined (the agents model it without one).
  function buildWithoutReference(proposal) {
    if (!proposal) return null;
    return {text: String(proposal.text ?? ''), files: (proposal.files ?? []).filter(file => !isImageFile(file)), approved: true, declined: true};
  }

  // Quick pose sketches on a proposal the app made in place of the reference
  // choice (scene.rs marks it in_place_of_choice): the same sketches that
  // choice offers, when OpenRouter is set up. Not on a reference the agents
  // proposed themselves (after "Generate", from a picked sketch, mid-build).
  const PROPOSAL_SKETCHES = 'Quick pose sketches';
  function offersSketches(proposal, available) {
    return available === true && proposal?.inPlaceOfChoice === true && proposal.generated === true
      && Array.isArray(proposal.candidates) && proposal.candidates.length > 0;
  }

  // The sketch request, from the reference choice or a proposal: four
  // draft_image variations of the brief. The user picks one, and the final
  // reference is made from it (finalReferencePrompt).
  function sketchRequest(pending) {
    if (!pending) return null;
    const text = String(pending.text ?? '');
    return {text: DRAFT_PROMPT + ' Use draft_image only, with 4 variations. Subject: ' + text,
      files: (pending.files ?? []).filter(isFile), approved: true, buildBrief: text};
  }

  // While a reference is generated without a model turn (scene.rs
  // reference_intro), its placeholder offers the two other ways on at once:
  // the user's own image, or the build from the text alone. Either stops the
  // generation; the request then goes as it would from the proposal.
  const REFERENCE_PENDING_ACTIONS = ['Attach my own instead', 'Build without reference'];

  // The request that replaces a reference still generating: `kind` is
  // 'attach' (with the images the user picked) or 'decline'. Null when the
  // job is not generating one, or no image was picked.
  function pendingReferenceSwitch(job, kind, picked) {
    if (!job?.referencePending || job.stopping) return null;
    const brief = {text: String(job.buildBrief ?? ''), files: (job.referencePending.files ?? []).filter(isFile)};
    if (kind === 'attach') {
      const request = attachOwnReference(brief, picked);
      return request && {...request, approved: false, declined: false};
    }
    if (kind === 'decline') return {...buildWithoutReference(brief), label: REFERENCE_PENDING_ACTIONS[1]};
    return null;
  }

  const api = {readsAsInstruction, referenceNumber, addToLibrary, buildLibrary, syncLibrary, messagePicture, referenceText, transcript, workLabel, libraryRequest, contentKey, libraryMatch, requestsPartImages,
    dropCandidate, setFailure, inheritedMessage, DRAFT_PROMPT, SKETCH_HEADER, SKETCH_ACTIONS, sketchName, draftLabel, finalReferencePrompt,
    PROPOSAL_ACTIONS, attachOwnReference, buildWithoutReference, PROPOSAL_SKETCHES, offersSketches, sketchRequest,
    REFERENCE_PENDING_ACTIONS, pendingReferenceSwitch, awaitingSketches, openSketches, iteratingSketch, iterateOnSketch, answerSketches, discussSketches, sourcesLine};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricReferences = api;
})(typeof window === 'undefined' ? globalThis : window);
