// Progress cards for long hosted jobs in the chat (TRELLIS, P3-SAM, regional
// edits, reference images). They extend the live generation progress of
// 44a2d2c / f9d2e4e: the `component_progress`, `component_failed` and
// `component_mesh` events still drive each component's state and preview, and
// the backend's `hosted_job` events (src-tauri/src/hosted_progress.rs) add the
// queue position, GPU warm-up, stage and step, elapsed time and ETA. Plain
// functions and DOM building (never HTML), so Node tests can load them.
(root => {
  const Placeholder = typeof module === 'object' && module.exports ? require('./placeholder.js') : root.FabricPlaceholder;
  const FINAL = new Set(['done', 'failed', 'cancelled', 'stopped']);
  const isFinal = card => FINAL.has(card?.state);

  // "41 s", "2 min 05 s", "1 h 03 min".
  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    if (total < 60) return total + ' s';
    if (total < 3600) return Math.floor(total / 60) + ' min ' + String(total % 60).padStart(2, '0') + ' s';
    return Math.floor(total / 3600) + ' h ' + String(Math.floor(total % 3600 / 60)).padStart(2, '0') + ' min';
  }

  // Rounded so it doesn't jitter: "a few seconds left", "about 40 s left", "about 3 min left".
  function formatEta(seconds) {
    if (!Number.isFinite(seconds)) return '';
    if (seconds < 10) return 'a few seconds left';
    if (seconds < 60) return 'about ' + Math.ceil(seconds / 5) * 5 + ' s left';
    if (seconds < 3600) return 'about ' + Math.round(seconds / 60) + ' min left';
    return 'about ' + (seconds / 3600).toFixed(1).replace(/\.0$/, '') + ' h left';
  }

  // Seconds since the card appeared (a component's from its segmentation),
  // until it finished.
  function elapsedNow(card, now) {
    if (!card || !Number.isFinite(card.started)) return 0;
    const end = isFinal(card) && Number.isFinite(card.finished) ? card.finished : now;
    return Math.max(0, end - card.started) / 1000;
  }

  // Marks the moment a card reaches a final state.
  function settle(card, now) {
    if (isFinal(card)) card.finished ??= now;
    else card.finished = undefined;
  }

  // Seconds left, counting down between events; null without an estimate.
  function etaNow(card, now) {
    if (!card || isFinal(card) || !Number.isFinite(card.eta)) return null;
    return Math.max(0, card.eta - Math.max(0, now - card.receivedAt) / 1000);
  }

  function createBoard() {
    return {cards: new Map(), batch: null};
  }

  const keyFor = (part, id) => part ? 'part:' + part : 'job:' + id;
  const image = value => value && typeof value.base64 === 'string' && /^image\/(png|jpeg|webp)$/.test(value.mime ?? 'image/png')
    ? {mime: value.mime ?? 'image/png', base64: value.base64} : null;

  function card(board, key, now, defaults) {
    let found = board.cards.get(key);
    if (!found) {
      found = {key, state: 'queued', started: now, receivedAt: now, ...defaults};
      board.cards.set(key, found);
    }
    return found;
  }

  // A `hosted_job` event: a TRELLIS, P3-SAM, regional or image job's state.
  // A component's job joins that component's card.
  function applyHostedJob(board, event, now) {
    if (!event || typeof event.id !== 'string') return null;
    const part = typeof event.part === 'string' && event.part ? event.part : null;
    const target = card(board, keyFor(part, event.id), now, {part, batch: !!part && !!board.batch});
    // A retried component starts a new job: its card follows the new one.
    target.jobId = event.id;
    target.phaseLatest = false;
    target.tool = event.tool ?? target.tool;
    target.label = event.label ?? target.label;
    target.title = event.title ?? target.title;
    // How long Fabric waits for the job before giving up (hosted_progress.rs `limit`).
    if (Number.isFinite(event.limit_s) && event.limit_s > 0) target.limit = event.limit_s;
    // `changed: false` on a finished job: Fabric compared before and after and saw no difference.
    if (typeof event.changed === 'boolean') target.changed = event.changed;
    target.agent = event.agent || target.agent;
    target.state = ['queued', 'warming', 'running', 'done', 'failed', 'cancelled'].includes(event.state) ? event.state : 'running';
    if (target.part && target.batch && ['failed', 'cancelled'].includes(target.state)) {
      // A component's job failing is not the end of the part: it may wait out
      // a full queue or retry. The component events say when it is skipped.
      target.state = 'queued';
      target.phase = event.state === 'failed' ? '3D generation failed' : '3D generation cancelled';
      target.phaseLatest = true;
    }
    target.stage = event.stage ?? null;
    target.stageLabel = event.stage_label ?? null;
    target.step = Number.isFinite(event.step) ? event.step : null;
    target.steps = Number.isFinite(event.steps) ? event.steps : null;
    target.progress = Number.isFinite(event.progress) ? Math.min(Math.max(event.progress, 0), 1) : null;
    target.queuePosition = Number.isFinite(event.queue_position) ? event.queue_position : null;
    target.eta = Number.isFinite(event.eta_s) ? event.eta_s : null;
    target.receivedAt = now;
    target.cancellable = event.cancellable === true && !isFinal(target);
    target.error = typeof event.error === 'string' ? event.error.slice(0, 400) : null;
    // A finished image job's thumbnail is its result; before that, the input.
    if (target.state === 'done' && image(event.thumbnail)) target.result = image(event.thumbnail);
    else target.thumbnail = image(event.thumbnail) ?? target.thumbnail ?? null;
    settle(target, now);
    return target;
  }

  // A step of Fabric's that ran these hosted jobs ended with no visible
  // change (stream.rs `step-end`, state `no-change`, `cards`): their finished
  // cards say so, exactly as a finished `hosted_job` with `changed: false`.
  // Returns the cards it marked.
  function markUnchanged(board, ids) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string'));
    const marked = [];
    for (const found of board?.cards?.values() ?? []) {
      if (!wanted.has(found.jobId) || found.changed === false) continue;
      found.changed = false;
      marked.push(found);
    }
    return marked;
  }

  // Big Brother's component states (components.rs `progress`) as card states.
  function componentState(text) {
    const state = String(text ?? '');
    if (/^Skipped · cancelled/.test(state)) return 'cancelled';
    if (/^Skipped/.test(state)) return 'failed';
    if (/^(Mesh preview ready|Mesh saved)/.test(state)) return 'done';
    if (/^Planned for Blender/.test(state)) return 'planned';
    if (/^(Segmenting|Segment ready|Waiting for (model_gen|TRELLIS|the 3D generator)|Mask unavailable|(model_gen|TRELLIS|The 3D generator) busy)/.test(state)) return 'queued';
    return 'running';
  }

  const BUSY = /^(model_gen|TRELLIS|The 3D generator) busy/;

  // Text the user sees names Fabric's tools, not the models and hosts behind
  // them (the same rules as hosted_progress::user_text, for errors that reach
  // the chat without a live event).
  // A Python traceback in an error becomes one plain sentence with the
  // exception's message; the traceback stays in diagnostics.
  function withoutTraceback(text) {
    const at = text.indexOf('Traceback (most recent call last)');
    if (at === -1) return text;
    const lines = text.slice(at).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const last = [...lines].reverse().find(line => /^[A-Za-z_.]*(Error|Exception)\b:?/.test(line)) ?? '';
    const message = last.replace(/^[A-Za-z_.]*(Error|Exception):?\s*/, '').trim() || 'a check in the script failed';
    const lead = text.slice(0, at).replace(/Blender MCP · [\w_]+:?\s*$/, '').replace(/[\s:·.]+$/, '').trim();
    return (lead ? lead + ': the Blender step failed: ' : 'The Blender step failed: ') + message;
  }

  // Generators, models, hosts, tools and image ids, as the user reads them
  // (hosted_progress.rs NAME_RULES; tests/fixtures/plain-language.json checks both).
  const NAME_RULES = [
    [/\b(failed|timed out|is rate limited|is unavailable) on Modal\b/g, '$1'],
    [/\b(on|to|from|via) Modal\b/g, ''],
    [/\bdirect(ly)? to Modal\b/g, ''],
    [/\bthe Modal app\b/g, 'the model service'],
    [/^Modal\b/, 'The model service'],
    [/\bModal\b/g, 'the model service'],
    [/\bTRELLIS(\.2)?( shape prior)?\b/g, 'the 3D generator'],
    [/\bTrellis\b/g, 'the 3D generator'],
    [/\bP3-SAM\b/g, 'part splitting'],
    [/\bSAM image segmentation\b/g, 'Image segmentation'],
    [/\bSAM( 2\.1)?\b/g, 'segmentation'],
    [/\bFLUX( 3)?( Image Klein)?\b/g, 'the image model'],
    [/\bHunyuan( ?3D)?( Paint)?\b/g, 'the texture painter'],
    [/\bGarmentGPT\b/g, 'the clothing generator'],
    [/\bSyncHuman\b/g, 'the character generator'],
    [/\bAniGen\b/g, 'the animation generator'],
    [/\bPixel3DMM\b/g, 'the face fitter'],
    [/\b(WiLoR|Hamba)\b/g, 'the hand fitter'],
    [/\bUniRig\b/g, 'the auto-rigger'],
    [/\bGemini( [\d.]+)?( (Flash|Pro))?( Image)?\b/g, 'the image model'],
    [/\b(google|openai|black-forest-labs|bytedance|anthropic|qwen)\/[\w.:-]+/g, 'the image model'],
    [/\bthe model claude-[\w-]+(\.[\w-]+)*/g, 'the selected model'],
    [/\bclaude-[\w-]+(\.[\w-]+)*/g, 'the selected model'],
    [/\bcodex:[\w-]+(\.[\w-]+)*/g, 'the agent'],
    [/\bgpt-[\w-]+(\.[\w-]+)*/g, 'the agent'],
    [/\b(Claude )?(Haiku|Sonnet|Opus)( \d+(\.\d+)?)?\b/g, 'the agent'],
    [/\bQwen[\w.-]*/g, 'the agent'],
    [/\b(Blender MCP|blender_mcp) · [a-z_]+\b/g, 'Blender'],
    [/\bmodel_gen\b/g, '3D generation'],
    [/\bgenerate_components\b/g, 'part-by-part generation'],
    [/\bsegment_parts\b/g, 'part splitting'],
    [/\breference_image\b/g, 'a reference image'],
    [/\bdraft_image\b/g, 'a quick sketch'],
    [/\bhosted_model\b/g, 'a generator'],
    [/\b(edit_mesh|upsample_mesh)\b/g, 'a model edit'],
    [/\blocal_texture_fusion\b/g, 'a face texture edit'],
    [/\b(execute_blender_code|mesh_program)\b/g, 'a Blender step'],
    [/\bcapture_review_views\b/g, 'review views'],
    [/\bcapture_view\b/g, 'a view capture'],
    [/\bvalidate_asset\b/g, 'a model check'],
    [/\bget_scene_info\b/g, 'a scene check'],
    [/\bget_blender_reference\b/g, 'the Blender manual'],
    [/\bscene_command\b/g, 'a scene command'],
    [/\brig_unirig\b/g, 'auto-rigging'],
    [/\bgenerate_motion\b/g, 'motion generation'],
    [/\b(Blender MCP|blender_mcp)\b/g, 'Blender'],
    [/\s*\(`?(img|mgi)\d+`?\)/g, ''],
    [/\b(references?|images?|pictures?) `?(img|mgi)\d+\b`?/g, '$1'],
    [/`?\b(img|mgi)\d+\b`?/g, 'the reference image'],
  ];

  // Object ids, code formatting and Fabric's machinery, for the main chat
  // (hosted_progress.rs CHAT_RULES).
  const CHAT_RULES = [
    [/`?\bgeometry_\d+\b`?/g, 'the model'],
    // Capture and scratch names ("TmpOverview", "TmpKings"), and positions
    // given as axis ranges ("of z 1.30-1.66", "x -0.388 to -0.230").
    [/`?\bTmp[A-Z]\w*`?/g, 'the view'],
    [/,?\s*\b(?:of|at|from|between|around|spans|spanning)?\s*(?:[xyz]\s*(?:=|:)?\s*[-±+]?\d*\.\d+(?:\s*(?:-|–|to)\s*[-±+]?\d*\.\d+)?(?:\s*(?:m|cm))?(?:,\s*|\s+and\s+)?)+/g, ''],
    [/`?\bobject_count\b`?:?\s*`?(\d+)`?/g, '$1 objects'],
    [/`?\bobject_count\b`?/g, 'object count'],
    [/`([^`\n]{1,80})`/g, '$1'],
    [/@critic\b/g, 'the review'],
    [/\bthe [Cc]ritic\b/g, 'the review'],
    [/\bCritic\b/g, 'Review'],
    [/\bcritic\b/g, 'review'],
    [/\b([Rr])e-?planned\b/g, '$1eworked'],
    [/\b([Rr])e-?planning\b/g, '$1eworking'],
    [/\b([Rr])e-?plans?\b/g, '$1ework'],
    [/(@?[Ss]tage[- ][Dd]irector)|\b([Ww]orkflow )?([Ss])tage(\(s\)|s)?\b/g,
      (match, director, workflow, s, plural) => director ?? ((s === 'S' ? 'Step' : 'step') + (plural ?? ''))],
  ];

  function tidy(original, text) {
    const result = [
      // A bracket a rule emptied ("(z 0.1 to 0.3 m)") goes first, with its space.
      [/\s*\(\s*\)/g, ''],
      [/\b([Tt]he|[Aa]n?) (the|a) /g, '$1 '],
      // "This TRELLIS server" must not become "This the 3D generator server".
      [/\b([Tt]his|[Tt]hat|[Tt]hese|[Tt]hose|[Yy]our|[Oo]ur|[Ee]ach|[Ee]very) the /g, '$1 '],
      [/  +/g, ' '],
      [/ ([.,:;])/g, '$1'],
    ].reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), text).trim();
    const first = original.trimStart()[0];
    return first && first !== first.toLowerCase() && /^[a-z]/.test(result) ? result[0].toUpperCase() + result.slice(1) : result;
  }

  // Text the user sees never names the generators, models, hosts or tools
  // behind Fabric, nor its image ids: it says what they do. A GPU running out
  // of memory reads as that; the raw error stays in diagnostics.
  // What the user reads when the 3D generation host refuses or is down
  // (hosted_progress.rs SERVICE_UNAVAILABLE); the raw reply stays in diagnostics.
  const SERVICE_UNAVAILABLE = "The 3D model service isn't available right now.";
  const serviceUnavailable = text => text.includes('modal-http:')
    || /(TRELLIS|model_gen|Modal)[^\n]{0,40}\(HTTP (404|410|500|502|503|504)\)/.test(text);

  function userText(value) {
    // What the agent alone is told stays out (notes.rs FOR_THE_AGENT).
    let text = withoutTraceback(String(value ?? '').split('For the agent:')[0].trimEnd());
    if (serviceUnavailable(text)) return SERVICE_UNAVAILABLE;
    const lower = text.toLowerCase();
    if (lower.includes('out of memory') && /cuda|gpu|accelerator/.test(lower)) {
      const index = text.indexOf(' failed');
      text = (index > 0 ? text.slice(0, index).trim() : 'The 3D generator') + ' ran out of GPU memory.';
    }
    return tidy(text, NAME_RULES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), text));
  }

  // userText for a line in the main chat: also no object ids, code formatting
  // or Fabric's machinery (stages, the critic, re-plans).
  // Review numbers and verdict words are Fabric's working, not chat text
  // (F-054: "Reference cosine 0.010 · … objective 6.281", "scores 0.03 out of
  // 1"; F-030: the review's "Approved." over 6 of 32 chess pieces).
  const METRIC = /\bcosine\b|\bobjective\b|\bout of 1\b|\bAPI spend\b/i;
  function withoutMetrics(text) {
    if (!METRIC.test(text) && !/^\s*(\*\*)?Approved\b/.test(text)) return text;
    return text.split('\n').map(line => {
      if (!METRIC.test(line)) return line;
      const lead = line.match(/^\s*(?:[-*]|\d+\.)\s+/)?.[0] ?? '';
      const kept = line.slice(lead.length).split(/(?<=[.!?])\s+(?=[A-Z"'(])/)
        .map(sentence => METRIC.test(sentence) ? sentence.split(' · ').filter(part => !METRIC.test(part)).join(' · ') : sentence)
        .filter(sentence => sentence.trim() && !METRIC.test(sentence));
      return kept.length ? lead + kept.join(' ') : null;
    }).filter(line => line !== null).join('\n').replace(/^\s*(\*\*)?Approved\b(\*\*)?[.:!]?\s*/, '');
  }

  function chatText(value) {
    const named = withoutMetrics(userText(value));
    return tidy(named, CHAT_RULES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), named));
  }

  // A `component_batch` event: a new batch replaces the last one's part cards.
  function startBatch(board, now) {
    for (const [key, found] of board.cards) if (found.part) board.cards.delete(key);
    board.batch = {started: now, finished: null};
  }

  // `component_progress`, `component_failed` and `component_mesh` events.
  function applyComponent(board, event, now) {
    const name = typeof event?.name === 'string' ? event.name : null;
    if (!name) return null;
    const target = card(board, keyFor(name), now, {part: name, batch: true, title: name, label: '3D generation'});
    let text = event.state;
    if (event.kind === 'component_mesh') text = 'Mesh preview ready';
    if (event.kind === 'component_failed') text = 'Failed · choose Retry or Skip';
    const state = event.kind === 'component_failed' ? 'failed' : componentState(text);
    const hostedActive = !!target.jobId && !target.phaseLatest && ['queued', 'warming', 'running'].includes(target.state);
    if (['done', 'failed', 'cancelled', 'planned'].includes(state)) {
      target.state = state;
    } else if (target.state === 'done') {
      // "Mesh received · preparing preview" after the hosted job finished.
    } else if (!hostedActive || BUSY.test(text)) {
      target.state = state;
    }
    target.phase = text;
    // While its hosted job runs, that job's (finer) stage is shown.
    target.phaseLatest = !hostedActive || BUSY.test(text) || isFinal(target);
    target.choice = event.kind === 'component_failed';
    if (event.kind === 'component_failed') target.error = String(event.error ?? '').slice(0, 400);
    settle(target, now);
    if (state === 'done') target.cancellable = false;
    const preview = image(event.image);
    if (preview) target.thumbnail = preview;
    target.agent = event.agent || target.agent;
    return target;
  }

  // The job ended (finished, stopped or failed): whatever still runs stops.
  function stopAll(board, now) {
    for (const found of board.cards.values()) {
      if (isFinal(found) || found.state === 'planned') continue;
      found.state = 'stopped';
      settle(found, now);
      found.cancellable = false;
      found.choice = false;
    }
    if (board.batch && !board.batch.finished) board.batch.finished = now;
  }

  function stateText(found, now) {
    switch (found.state) {
      case 'queued':
        if (found.phase && (!found.jobId || found.phaseLatest)) return found.phase;
        return Number.isFinite(found.queuePosition) && found.queuePosition > 0
          ? 'Queued · ' + found.queuePosition + ' ahead' : 'Queued';
      case 'warming': return 'Starting the GPU';
      case 'running': {
        const stage = (found.phaseLatest ? found.phase : found.stageLabel) ?? found.phase ?? 'Running';
        return Number.isFinite(found.step) && Number.isFinite(found.steps) ? stage + ' ' + found.step + '/' + found.steps : stage;
      }
      // Fabric's own before/after check found nothing different.
      // Under a second there is no time worth showing (never "Done in 0 s").
      case 'done': return found.changed === false ? 'No visible change' : elapsedNow(found, now) < 1 ? 'Done' : 'Done in ' + formatDuration(elapsedNow(found, now));
      case 'failed': return found.choice ? 'Failed · choose Retry or Skip' : 'Failed';
      case 'cancelled': return 'Cancelled';
      case 'stopped': return 'Stopped';
      case 'planned': return 'Built in Blender';
      default: return found.phase ?? '';
    }
  }

  // A card's title says what is being done. A job that arrives without one,
  // or with a title that says nothing, is named after its kind of work.
  const EMPTY_TITLE = /^(working on it|finished it|hosted job|working|running)\.?$/i;
  const TOOL_TITLES = {image: 'Making a picture', trellis: 'Making the 3D model', texture: 'Painting the surface', rig: 'Adding a skeleton',
    regional: 'Changing one part of the model', p3sam: 'Splitting the model into parts', sam: 'Finding the parts in the picture', motion: 'Making the movement'};
  function cardTitle(found) {
    const given = String(found?.title ?? found?.label ?? '').trim();
    if (given && !EMPTY_TITLE.test(given)) return given;
    return TOOL_TITLES[found?.tool] ?? 'Changing the model';
  }

  // " (stops at 20 min)": the time Fabric gives up on a job, when it has one.
  function limitText(found) {
    if (!Number.isFinite(found?.limit) || found.limit <= 0) return '';
    const limit = found.limit;
    return ' (stops at ' + (limit % 60 === 0 ? limit / 60 + ' min' : limit + ' s') + ')';
  }

  // What a card shows: title, state, bar, time, ETA.
  function view(found, now) {
    const elapsed = elapsedNow(found, now);
    const eta = etaNow(found, now);
    return {
      title: found.part && found.batch ? found.part.replaceAll('_', ' ') : cardTitle(found),
      state: found.state,
      text: stateText(found, now),
      progress: found.state === 'done' ? 1 : found.progress,
      time: isFinal(found) || found.state === 'planned' ? '' : formatDuration(elapsed) + limitText(found),
      eta: formatEta(eta),
      cancellable: !!found.cancellable && !!found.jobId,
      choice: !!found.choice,
    };
  }

  const parts = board => [...board.cards.values()].filter(found => found.part && found.batch);
  const loose = board => [...board.cards.values()].filter(found => !(found.part && found.batch));

  // One line in plain language about a component batch:
  // "Segmented 7 parts. 2 done, generating 3 at a time. Head is the slowest (1 min 40 s)."
  function narrate(board, now) {
    const all = parts(board);
    if (!all.length) return '';
    const segmenting = all.filter(found => /^Segmenting/.test(found.phase ?? ''));
    if (segmenting.length === all.length) return 'Segmenting ' + all.length + (all.length === 1 ? ' part…' : ' parts…');
    const count = state => all.filter(found => found.state === state).length;
    const running = all.filter(found => ['running', 'warming'].includes(found.state));
    const done = count('done'), failed = count('failed') + count('cancelled'), waiting = count('queued');
    const sentences = ['Segmented ' + all.length + (all.length === 1 ? ' part.' : ' parts.')];
    const progress = [];
    if (done) progress.push(done + ' done');
    if (running.length) progress.push('generating ' + running.length + ' at a time');
    if (waiting) progress.push(waiting + ' waiting');
    if (failed) progress.push(failed + ' skipped');
    if (progress.length) sentences.push(progress.join(', ').replace(/^./, letter => letter.toUpperCase()) + '.');
    const slowest = running.map(found => [found, elapsedNow(found, now)]).sort((a, b) => b[1] - a[1])[0];
    if (running.length > 1 && slowest && slowest[1] >= 30) {
      sentences.push(slowest[0].part.replaceAll('_', ' ') + ' is the slowest (' + formatDuration(slowest[1]) + ').');
    }
    return sentences.join(' ');
  }

  // "2 min", "41 s": how long a finished step took, as the chat says it.
  function roughDuration(seconds) {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return total + ' s';
    if (total < 3600) return Math.round(total / 60) + ' min';
    return Math.floor(total / 3600) + ' h ' + Math.round(total % 3600 / 60) + ' min';
  }

  // "Making the 3D model" → "Made the 3D model".
  function pastTense(title) {
    return String(title).replace(/^Making\b/, 'Made').replace(/^Splitting\b/, 'Split').replace(/^Shaping\b/, 'Shaped')
      .replace(/^Painting\b/, 'Painted').replace(/^Adding\b/, 'Added').replace(/^Working on\b/, 'Finished');
  }

  // The history line a finished card leaves: "Made the 3D model · 2 min".
  function summary(found, now) {
    // A finished image is shown in the chat by its owner (references, drafts).
    if (found.tool === 'image' && found.state === 'done') return null;
    const title = userText(found.part ? 'Making ' + found.part.replaceAll('_', ' ') : cardTitle(found));
    // Fabric's own check saw no difference: the line says so, not how long it took.
    if (found.state === 'done' && found.changed === false) return title + ' · no visible change';
    if (found.state === 'done') return pastTense(title) + (elapsedNow(found, now) < 1 ? '' : ' · ' + roughDuration(elapsedNow(found, now)));
    const what = title.replace(/^Making\b/, 'making').replace(/^Splitting\b/, 'splitting').replace(/^Shaping\b/, 'shaping')
      .replace(/^Painting\b/, 'painting').replace(/^Adding\b/, 'adding').replace(/^Working on\b/, 'working on');
    if (found.state === 'cancelled') return 'Cancelled ' + what + '.';
    if (found.state === 'failed') return 'Stopped ' + what + (found.error ? ': ' + chatText(found.error) : '.');
    return null;
  }

  // The history line a finished batch leaves: "Made 6 of 7 parts · 3 min · Head not made".
  function batchSummary(board, now) {
    const all = parts(board).filter(found => found.state !== 'planned');
    if (!board.batch || !all.length) return null;
    const done = all.filter(found => found.state === 'done');
    const skipped = all.filter(found => found.state !== 'done').map(found => found.part.replaceAll('_', ' '));
    const took = roughDuration(((board.batch.finished ?? now) - board.batch.started) / 1000);
    return 'Made ' + done.length + ' of ' + all.length + ' parts · ' + took
      + (skipped.length ? ' · ' + skipped.join(', ') + ' not made' : '');
  }

  // Whole-model 3D generations this run ran (each is a paid step), from
  // Fabric's own cards rather than what an agent said.
  function paidGenerations(board) {
    return [...(board?.cards?.values() ?? [])].filter(found => found.tool === 'trellis' && !found.part
      && (found.state === 'done' || (found.state === 'failed' && found.progress > 0))).length;
  }

  // Questions answered at once from the cards, without interrupting the agents.
  function isStatusQuestion(text) {
    const value = String(text ?? '').trim().toLowerCase();
    if (!value || value.length > 160) return false;
    // Only a message that is one short question. Anything longer is for the
    // agent: "how many times will you apologize. What are you doing??" is a
    // complaint, not a request for the timer (F-079).
    if (value.split(/[.!?]+\s+/).filter(Boolean).length > 1 || value.split(/\s+/).length > 8) return false;
    return /\b(how (much )?(long|longer)|how much (time|longer)|time left|eta\b|remaining|how far|how('s| is) it going|status|progress|what('s| is| are) (you|it|happening|going on)|what are you (doing|working on)|still (working|running|going)|are you (done|stuck)|almost done|when will)/.test(value);
  }

  // Whether a step label tells the user anything ("Working…" does not).
  const says = step => typeof step === 'string' && step.trim() !== '' && !/^(working|thinking|planning the next step)\b[\s.…]*$/i.test(step.trim());

  // Whether there is anything to answer a status question with: a running
  // card or a step that says something. Without either the message goes to
  // the agent like any other note.
  function hasNews(board, {step} = {}) {
    return says(step) || [...(board?.cards?.values() ?? [])].some(found => !isFinal(found) && found.state !== 'planned');
  }

  function answer(board, now, {agent, step} = {}) {
    const running = [...board.cards.values()].filter(found => !isFinal(found) && found.state !== 'planned');
    const lines = [];
    // Fabric's one voice, and only a step that says something: never
    // "@sculptor is working: working…." (the reply a complaint once got).
    if (says(step)) lines.push('Working on it: ' + step.trim().replace(/^./, letter => letter.toLowerCase()).replace(/[.…\s]+$/, '') + '.');
    // An agent is busy but its step says nothing (merge with experimental-streaming).
    else if (agent) lines.push('Still working.');
    const story = narrate(board, now);
    if (story) lines.push(story);
    const longest = running.map(found => etaNow(found, now)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    for (const found of running.slice(0, 4)) {
      const shown = view(found, now);
      lines.push('- ' + shown.title + ': ' + shown.text.toLowerCase() + (shown.eta ? ', ' + shown.eta : '') + ' (' + shown.time + ' so far)');
    }
    if (running.length > 4) lines.push('- and ' + (running.length - 4) + ' more');
    if (Number.isFinite(longest)) lines.push('This should finish in ' + formatEta(longest).replace(/ left$/, '') + '; then the agents check the result.');
    else if (!running.length) lines.push('Nothing long is running right now, so there is no estimate yet.');
    lines.push('Your message did not interrupt the work.');
    return lines.join('\n');
  }

  function element(document, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.setAttribute('class', className);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // The card's slot as a placeholder (ui/placeholder.js): working with the
  // blurred input or a gradient, ready with the result (else the input, sharp),
  // failed with Retry when the component waits for that choice.
  function slot(found, now) {
    const status = found.state === 'done' ? 'ready' : found.state === 'planned' ? 'idle'
      : ['failed', 'cancelled', 'stopped'].includes(found.state) ? 'failed' : 'working';
    const shown = view(found, now);
    const label = status === 'failed' ? {failed: 'Failed', cancelled: 'Cancelled', stopped: 'Stopped'}[found.state]
      : status === 'idle' ? 'Blender' : shown.text;
    return {status, source: found.thumbnail, result: found.result, label, detail: shown.time, retry: !!found.choice,
      retryAttributes: found.part ? {'data-card-choice': 'retry', 'data-card-part': found.part} : {}};
  }

  // In a card the picture carries no words: the card's body shows the status
  // and the timer, once each (they were on the picture as well).
  function placeholderFor(document, found, now, cache) {
    const bare = {...slot(found, now), label: '', detail: ''};
    let node = cache?.get(found.key);
    if (node) Placeholder.update(node, bare);
    else {
      node = Placeholder.create(document, bare);
      cache?.set(found.key, node);
    }
    return node;
  }

  // The picture a live card holds at full size: a finished image job's
  // result, else its input (a part's 3D model input or mask).
  const livePicture = found => image(found?.result) ?? image(found?.thumbnail);

  // What a card's picture was for, as the viewer and the conversation's
  // pictures label it: "Reference image", "Head · 3D model input".
  function pictureLabel(found) {
    if (found?.part) {
      const name = String(found.part).replaceAll('_', ' ');
      return found.label && found.label !== '3D generation' ? name + ' · ' + userText(found.label) : name + ' · 3D model input';
    }
    const title = userText(cardTitle(found));
    // A running image job shows its input until the result arrives.
    if (found?.tool === 'image' && !found.result && found.thumbnail) return 'Input picture · ' + title;
    if (found?.tool === 'image') {
      const what = title.replace(/^(Generating|Making|Made|Generated)\s+(an?\s+|the\s+)?/i, '');
      return what ? what[0].toUpperCase() + what.slice(1) : 'Picture';
    }
    return 'Input picture · ' + title;
  }

  function renderCard(document, found, now, cache) {
    const shown = view(found, now);
    const node = element(document, 'div', 'progress-card' + (found.tool === 'image' ? ' progress-card-image' : ''));
    node.setAttribute('data-card', found.key);
    node.setAttribute('data-state', shown.state);
    const thumb = element(document, 'div', 'progress-card-thumb');
    thumb.append(placeholderFor(document, found, now, cache));
    // A card's picture opens full size (app.js openCardPicture): a reference
    // made along the way, a part's 3D model input or mask, a close-up.
    if (livePicture(found) || found.picture) {
      thumb.setAttribute('data-card-picture', found.key);
      thumb.setAttribute('role', 'button');
      thumb.setAttribute('tabindex', '0');
      thumb.setAttribute('title', 'Open picture');
      thumb.setAttribute('aria-label', 'Open picture: ' + pictureLabel(found));
    }
    const body = element(document, 'div', 'progress-card-body');
    const head = element(document, 'div', 'progress-card-head');
    head.append(element(document, 'strong', 'progress-card-title', shown.title));
    const time = element(document, 'time', 'progress-card-time', shown.time);
    time.setAttribute('data-card-time', found.key);
    head.append(time);
    const stateLine = element(document, 'div', 'progress-card-state');
    stateLine.append(element(document, 'span', 'progress-card-stage', shown.text));
    const eta = element(document, 'span', 'progress-card-eta', shown.eta);
    eta.setAttribute('data-card-eta', found.key);
    stateLine.append(eta);
    const bar = element(document, 'progress', 'progress-card-bar');
    bar.setAttribute('max', '1');
    // No value: an indeterminate bar while there is no fraction to show.
    if (Number.isFinite(shown.progress)) bar.setAttribute('value', String(shown.progress));
    if (isFinal(found) || found.state === 'planned') bar.setAttribute('hidden', '');
    body.append(head, stateLine, bar);
    if (found.error && found.state === 'failed') body.append(element(document, 'div', 'progress-card-error', found.error));
    const actions = element(document, 'div', 'progress-card-actions');
    if (shown.cancellable) {
      const cancel = element(document, 'button', null, 'Cancel');
      cancel.setAttribute('type', 'button');
      cancel.setAttribute('data-card-cancel', found.jobId);
      actions.append(cancel);
    }
    if (shown.choice) {
      // Retry sits on the failed placeholder; Skip here.
      for (const [label, choice] of [['Skip', 'skip']]) {
        const button = element(document, 'button', null, label);
        button.setAttribute('type', 'button');
        button.setAttribute('data-card-choice', choice);
        button.setAttribute('data-card-part', found.part);
        actions.append(button);
      }
    }
    if (actions.childNodes.length) body.append(actions);
    node.append(thumb, body);
    return node;
  }

  // The cards of a running job: loose jobs as a list, a component batch as
  // a grid of part cards under its plain-language line.
  // `cache` (a Map) keeps each card's placeholder between renders, so a
  // result crossfades in once instead of the slot being rebuilt.
  function render(document, board, now, cache) {
    const container = element(document, 'div', 'progress-cards');
    for (const found of loose(board)) container.append(renderCard(document, found, now, cache));
    const all = parts(board);
    if (all.length) {
      const batch = element(document, 'div', 'progress-batch');
      const line = element(document, 'p', 'progress-batch-line', narrate(board, now));
      line.setAttribute('data-batch-line', '');
      const grid = element(document, 'div', 'progress-grid');
      for (const found of all) grid.append(renderCard(document, found, now, cache));
      batch.append(line, grid);
      container.append(batch);
    }
    return container;
  }

  // Cards in the chat timeline. Each card (and a component batch's grid) is
  // a chat turn placed when its job started, so later messages come below it
  // (user report, Nov 22: a finished "Generating a reference image" card sat
  // under two later messages, pinned to the bottom of the chat). The turn is
  // [CARD_SENDER, text, stamp, null, null, null, null, snapshot]: its text is
  // the plain line for search and the agents, and the snapshot redraws the
  // card after the job ends or the app reloads. While the job runs, the live
  // card fills the turn's row in place.
  const CARD_SENDER = 'Progress';
  const isCardTurn = turn => Array.isArray(turn) && turn[0] === CARD_SENDER && typeof turn[7]?.key === 'string';
  const batchKey = board => board?.batch ? 'batch:' + Math.round(board.batch.started * 1000) / 1000 : null;

  // Whether `key` is still on the board (a replaced batch is not).
  function liveKey(board, key) {
    if (!board) return false;
    if (key.startsWith('batch:')) return key === batchKey(board) && parts(board).length > 0;
    const found = board.cards.get(key);
    return !!found && !(found.part && found.batch);
  }

  // Cards on the board without a turn yet, in the order they appeared.
  function newTurnKeys(board, placed) {
    const keys = loose(board).map(found => found.key);
    if (parts(board).length) keys.push(batchKey(board));
    return keys.filter(key => !placed.has(key));
  }

  const finalOrPlanned = found => isFinal(found) || found?.state === 'planned';

  // What a card's turn keeps: enough to draw it again without the board.
  function snapshot(board, key, now) {
    if (key.startsWith('batch:')) {
      const all = parts(board);
      const finished = all.length > 0 && all.every(finalOrPlanned);
      return {key, kind: 'batch', final: finished, line: (finished ? batchSummary(board, now) : null) ?? narrate(board, now),
        parts: all.slice(0, 64).map(found => ({title: view(found, now).title, state: found.state, text: stateText(found, now),
          seconds: Math.round(elapsedNow(found, now))}))};
    }
    const found = board.cards.get(key);
    const shown = view(found, now);
    return {key, kind: 'card', final: finalOrPlanned(found), title: userText(shown.title), state: found.state,
      text: stateText(found, now), tool: found.tool ?? null, seconds: Math.round(elapsedNow(found, now)),
      error: found.state === 'failed' && found.error ? chatText(found.error) : null,
      ...(found.changed === false ? {changed: false} : {}),
      summary: summary(found, now)};
  }

  // The turn's plain line: the history line once finished.
  function snapshotText(snap) {
    if (snap.kind === 'batch') return snap.line || 'Making the parts';
    return snap.summary ?? (snap.title + ' · ' + snap.text);
  }

  function cardTurn(board, key, now, stamp) {
    const snap = snapshot(board, key, now);
    return [CARD_SENDER, snapshotText(snap), stamp, null, null, null, null, snap];
  }

  // Brings a turn up to date with its card. Returns true when it changed in
  // a way worth saving (state or the final line), not for each clock tick.
  function updateTurn(turn, board, now) {
    const previous = turn[7];
    if (!isCardTurn(turn) || !liveKey(board, previous.key)) return false;
    const snap = {...snapshot(board, previous.key, now), ...(previous.thumb ? {thumb: previous.thumb} : {}),
      ...(previous.picture ? {picture: previous.picture} : {})};
    // A part's picture (its library id) stays with the part.
    if (snap.kind === 'batch' && Array.isArray(previous.parts)) {
      for (const part of snap.parts) {
        const kept = previous.parts.find(old => old?.title === part.title)?.picture;
        if (kept) part.picture = kept;
      }
    }
    turn[7] = snap;
    turn[1] = snapshotText(snap);
    return snap.final !== previous.final || snap.state !== previous.state || snap.summary !== previous.summary
      || (snap.kind === 'batch' && snap.parts.map(part => part.state).join() !== previous.parts?.map(part => part.state).join());
  }

  // A picture kept in the conversation's library, by id ("img12").
  const libraryId = value => typeof value === 'string' && /^img\d{1,7}$/.test(value) ? value : null;

  // A saved snapshot as a card: a card left running when the app closed reads as stopped.
  function savedCard(snap) {
    const state = finalOrPlanned({state: snap.state}) ? snap.state : 'stopped';
    const thumb = image(snap.thumb);
    const seconds = Number.isFinite(snap.seconds) ? snap.seconds : 0;
    return {key: snap.key, state, title: cardTitle({title: snap.title, tool: snap.tool}), changed: snap.changed, tool: snap.tool ?? null, part: snap.part ?? null, batch: false,
      thumbnail: thumb, result: thumb, started: 0, finished: seconds * 1000, receivedAt: 0,
      error: typeof snap.error === 'string' ? snap.error : null, picture: libraryId(snap.picture)};
  }

  // A card turn's row content once its job is over: the card as it ended.
  function renderSaved(document, snap) {
    const container = element(document, 'div', 'progress-cards');
    if (snap?.kind === 'batch') {
      const batch = element(document, 'div', 'progress-batch');
      const grid = element(document, 'div', 'progress-grid');
      for (const part of Array.isArray(snap.parts) ? snap.parts : []) {
        const found = savedCard({...part, key: snap.key + ':' + part.title, part: part.title});
        grid.append(renderCard(document, found, found.finished, null));
      }
      batch.append(element(document, 'p', 'progress-batch-line', String(snap.line ?? '')), grid);
      container.append(batch);
    } else if (snap) {
      const found = savedCard(snap);
      container.append(renderCard(document, found, found.finished, null));
    }
    return container;
  }

  // A card turn's row content while its job runs.
  function renderLive(document, board, key, now, cache) {
    const container = element(document, 'div', 'progress-cards');
    if (key.startsWith('batch:')) {
      const batch = element(document, 'div', 'progress-batch');
      const line = element(document, 'p', 'progress-batch-line', narrate(board, now));
      line.setAttribute('data-batch-line', '');
      const grid = element(document, 'div', 'progress-grid');
      for (const found of parts(board)) grid.append(renderCard(document, found, now, cache));
      batch.append(line, grid);
      container.append(batch);
    } else if (board.cards.get(key)) {
      container.append(renderCard(document, board.cards.get(key), now, cache));
    }
    return container;
  }

  // A saved or shared snapshot, checked: plain fields only.
  function cleanSnapshot(snap) {
    if (!snap || typeof snap !== 'object' || typeof snap.key !== 'string' || snap.key.length > 300) return null;
    const text = value => typeof value === 'string' ? value.slice(0, 600) : null;
    const thumb = image(snap.thumb);
    return {key: snap.key, kind: snap.kind === 'batch' ? 'batch' : 'card', final: snap.final === true, title: text(snap.title),
      state: text(snap.state), text: text(snap.text), tool: text(snap.tool), seconds: Number.isFinite(snap.seconds) ? snap.seconds : 0,
      error: text(snap.error), summary: text(snap.summary), line: text(snap.line), ...(snap.changed === false ? {changed: false} : {}),
      parts: Array.isArray(snap.parts) ? snap.parts.slice(0, 64).map(part => ({title: text(part?.title), state: text(part?.state),
        text: text(part?.text), seconds: Number.isFinite(part?.seconds) ? part.seconds : 0,
        ...(libraryId(part?.picture) ? {picture: part.picture} : {})})) : undefined,
      ...(thumb && thumb.base64.length <= 200_000 ? {thumb} : {}),
      ...(libraryId(snap.picture) ? {picture: snap.picture} : {})};
  }

  // ---- Opening a card's picture ---------------------------------------------

  // The card key a click or Enter/Space on a card's picture names, else null.
  function pictureKeyOf(event) {
    if (!event || (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ')) return null;
    if (event.type !== 'click' && event.type !== 'keydown') return null;
    // Retry on a failed part's picture is a button of its own.
    if (event.target?.closest?.('button')) return null;
    const thumb = event.target?.closest?.('[data-card-picture]');
    if (!thumb) return null;
    if (event.type === 'keydown') event.preventDefault?.();
    return thumb.getAttribute('data-card-picture');
  }

  const OLDER_PREVIEW = 'Only a preview was kept for this older picture.';
  const isUserTurn = turn => /^You\b/.test(String(turn?.[0] ?? ''));

  // The pictures of one card turn, each {key, label, live, ref, thumb}: from
  // the board while its job runs, else from the saved snapshot.
  function turnPictures(turn, board) {
    const snap = turn[7];
    if (liveKey(board, snap.key)) {
      const found = snap.key.startsWith('batch:') ? parts(board) : [board.cards.get(snap.key)];
      return found.map(item => ({key: item.key, label: pictureLabel(item), live: livePicture(item),
        ref: snap.key.startsWith('batch:') ? snap.parts?.find(part => part.title === view(item, 0).title)?.picture ?? null : snap.picture ?? null,
        thumb: snap.key.startsWith('batch:') ? null : image(snap.thumb)}));
    }
    if (snap.kind === 'batch') {
      return (Array.isArray(snap.parts) ? snap.parts : []).map(part => ({key: snap.key + ':' + part.title,
        label: pictureLabel({part: part.title}), live: null, ref: libraryId(part.picture), thumb: null}));
    }
    return [{key: snap.key, label: pictureLabel(savedCard(snap)), live: null, ref: libraryId(snap.picture), thumb: image(snap.thumb)}];
  }

  // Every picture of the run around the card turn at `at` (the card turns
  // between the user's messages), for the viewer: {pictures, index}. Each
  // picture is the full one: the conversation's library copy ({file}), the
  // live job's, or, for an older card that kept only a preview, that preview
  // with a note. `key` is the clicked picture's card key.
  function runPictures(messages, at, key, {board = null, library = []} = {}) {
    const list = Array.isArray(messages) ? messages : [];
    let start = at, end = at;
    while (start > 0 && !isUserTurn(list[start - 1])) start--;
    while (end < list.length - 1 && !isUserTurn(list[end + 1])) end++;
    const pictures = [];
    let index = 0;
    for (let position = start; position <= end; position++) {
      const turn = list[position];
      if (!isCardTurn(turn)) continue;
      for (const item of turnPictures(turn, board)) {
        const entry = item.ref ? (library ?? []).find(found => found?.id === item.ref && found.file) : null;
        const shown = entry ? {picture: {file: entry.file}, label: item.label, entry}
          : item.live ? {picture: item.live, label: item.label}
          : item.thumb ? {picture: item.thumb, label: item.label, note: OLDER_PREVIEW} : null;
        if (!shown) continue;
        if (position === at && item.key === key) index = pictures.length;
        pictures.push({...shown, key: item.key});
      }
    }
    return {pictures, index};
  }

  // What the agents read of a card turn: its line once finished, as Fabric's.
  function agentTurn(turn) {
    if (!isCardTurn(turn)) return turn;
    return turn[7].final ? ['Fabric 3D', turn[1], turn[2]] : null;
  }

  // A long job (over a minute) that finished while the window was in the
  // background earns a native notification.
  function notifies(found, focused) {
    return !focused && found?.state === 'done' && elapsedNow(found, found.finished) > 60;
  }

  const api = {hasNews, CARD_SENDER, isCardTurn, batchKey, liveKey, newTurnKeys, snapshot, cardTurn, updateTurn, renderSaved, renderLive,
    cleanSnapshot, agentTurn, pictureKeyOf, runPictures, pictureLabel, livePicture, OLDER_PREVIEW, userText, chatText, roughDuration, paidGenerations, slot, formatDuration, formatEta, elapsedNow, etaNow, createBoard, applyHostedJob, markUnchanged, startBatch, applyComponent,
    componentState, stopAll, view, narrate, summary, batchSummary, cardTitle, isStatusQuestion, answer, render, notifies, isFinal};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricProgressCards = api;
})(typeof window === 'undefined' ? globalThis : window);
