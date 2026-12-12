// The agent's turn while it is still being written: its words as they
// arrive, and under them one compact row per action Fabric runs for it.
// A message is an ordered list of typed parts that update in place (the
// model of the AI SDK's UI message stream); src-tauri/src/stream.rs sends them:
//
//   turn-start  {agent, turn}
//   text-delta  {agent, turn, text, delta}   text: everything so far
//   text-end    {agent, turn}
//   step-start / step-update / step-end  {step, label, state, detail, card}
//               state: running | done | failed | no-change | timed-out
//               A Blender step's start has blender: true and its time limit
//               limit_s (step_limit.rs); the step keeps when it started.
//   turn-end    {agent, turn}
//
// Nothing here is saved. When the agent's message is recorded in the
// conversation, `settle` drops the streamed words so the saved message stands
// in their place.
//
// Interface, for the app and for a redesign:
//   create()                 state for one running job
//   handles(kind)            whether an event kind is a part event
//   apply(state, event, now) true when the view changed; now: the clock
//                            (performance.now()) a step's start is kept in
//   settle(state)            the saved message replaces the streamed words
//   view(state)              null, or {agent, text, streaming, steps: [{id, label, state, detail, blender, limit, since}]}
//                            and earlier: how many older steps are folded away (only when some are)
//   element(document)        an empty row
//   update(row, view, label, specialist) fills a row in place; label(node, agent)
//                            names the agent; specialist(agent): its words are work
//                            in progress (a muted working line, its newest words)
//   mount(log, state, options)  keeps one row in the transcript, before options.before
//   shownText(text, specialist) the words as the row shows them
(root => {
  const KINDS = new Set(['turn-start', 'text-delta', 'text-end', 'step-start', 'step-update', 'step-end', 'turn-end']);
  const STATE_TEXT = {running: '', done: 'Done', failed: "Didn't work", 'no-change': 'No visible change', 'timed-out': 'Took too long · stopped'};
  // The run's steps stay listed across turns, one plain line each (Fabric
  // writes them from what each step did: progress_lines.rs); the newest few
  // show and the rest fold into a count. Owner's run of Nov 26: seven
  // minutes of measuring, a rolled-back attempt and physics passes looked
  // like nothing was happening.
  const SHOWN_STEPS = 4;
  const KEPT_STEPS = 80;

  function create() {
    return {turn: null, agent: '', text: '', streaming: false, settled: false, steps: []};
  }

  function handles(kind) {
    return KINDS.has(kind);
  }

  function begin(state, event) {
    state.turn = event.turn ?? null;
    state.agent = typeof event.agent === 'string' ? event.agent : '';
    state.text = '';
    state.streaming = true;
    state.settled = false;
    // A new turn keeps the run's earlier steps; only its words start over.
    state.steps = Array.isArray(state.steps) ? state.steps : [];
  }

  function apply(state, event, now = Date.now()) {
    if (!state || !event || !handles(event.kind)) return false;
    switch (event.kind) {
      case 'turn-start':
        begin(state, event);
        return true;
      case 'text-delta': {
        // A turn joined late (the start was missed) begins at its first words.
        if (event.turn !== state.turn) begin(state, event);
        if (state.settled) return false;
        const text = typeof event.text === 'string' ? event.text : state.text + String(event.delta ?? '');
        if (text === state.text && state.streaming) return false;
        state.text = text;
        state.streaming = true;
        return true;
      }
      case 'text-end':
        if (event.turn !== state.turn || !state.streaming) return false;
        state.streaming = false;
        return true;
      case 'turn-end':
        if (event.turn !== state.turn || !state.streaming) return false;
        state.streaming = false;
        return true;
      default: {
        // A hosted job's step is its progress card (ui/progress-cards.js).
        if (event.card != null || typeof event.step !== 'string') return false;
        let step = state.steps.find(step => step.id === event.step);
        if (!step) {
          if (event.kind !== 'step-start') return false;
          step = {id: event.step, label: '', state: 'running', detail: '', blender: event.blender === true,
            limit: Number.isFinite(event.limit_s) && event.limit_s > 0 ? event.limit_s : null, since: now};
          state.steps.push(step);
          if (state.steps.length > KEPT_STEPS) state.steps.splice(0, state.steps.length - KEPT_STEPS);
          if (!state.agent && typeof event.agent === 'string') state.agent = event.agent;
        }
        // A step's end may rename it with what it did: that line says it all.
        if (event.kind === 'step-end' && typeof event.label === 'string' && event.label && event.label !== step.label) step.fact = true;
        if (typeof event.label === 'string' && event.label) step.label = event.label;
        if (typeof event.detail === 'string') step.detail = event.detail;
        if (typeof event.state === 'string' && event.state in STATE_TEXT) step.state = event.state;
        return true;
      }
    }
  }

  // The agent's message was recorded in the conversation: it is the final
  // form of the streamed words.
  function settle(state) {
    if (!state || (!state.text && !state.streaming)) return false;
    state.text = '';
    state.streaming = false;
    state.settled = true;
    return true;
  }

  function view(state) {
    if (!state || (!state.text && !state.streaming && !state.steps.length)) return null;
    const earlier = Math.max(0, state.steps.length - SHOWN_STEPS);
    const shown = {agent: state.agent, text: state.text, streaming: state.streaming,
      steps: state.steps.slice(earlier).map(step => ({id: step.id, label: step.label, state: step.state, detail: step.detail,
        blender: !!step.blender, limit: step.limit ?? null, since: step.since, ...(step.fact ? {fact: true} : {})}))};
    if (earlier) shown.earlier = earlier;
    return shown;
  }

  // The newest step, in plain words, for the status line (app.js).
  function latestStep(state) {
    const step = state?.steps?.at?.(-1);
    return step?.label ? {label: step.label, state: step.state} : null;
  }

  // "3 earlier steps"
  function earlierText(count) {
    return count === 1 ? '1 earlier step' : count + ' earlier steps';
  }

  function element(document) {
    const make = (tag, name) => {
      const node = document.createElement(tag);
      node.className = name;
      return node;
    };
    const row = make('div', 'chat-turn chat-stream');
    row.setAttribute('data-chat-stream', '');
    // The look of a briefing in the chat timeline (ui/redesign.css, ui/chat-timeline.js).
    row.setAttribute('data-kind', 'briefing');
    row.setAttribute('aria-live', 'polite');
    const meta = make('div', 'chat-turn-meta');
    const name = document.createElement('strong');
    meta.append(name);
    const line = make('div', 'chat-stream-text');
    const words = make('div', 'chat-stream-words chat-markdown');
    const caret = make('span', 'chat-stream-caret');
    caret.setAttribute('aria-hidden', 'true');
    line.append(words, caret);
    const steps = make('ul', 'chat-stream-steps');
    row.append(meta, line, steps);
    row.stream = {document, name, line, words, caret, steps, agent: null, rows: new Map()};
    return row;
  }

  const show = (node, shown) => shown ? node.removeAttribute('hidden') : node.setAttribute('hidden', '');

  // Words still being written, without their Markdown marks ("**Statue:**"
  // reads "Statue:"); the saved message draws the Markdown. A specialist's
  // words are a working line: only the newest of them (the owner's run of
  // Nov 23 streamed the sculptor's whole report, marks and all, as the chat).
  const TAIL = 180;
  function shownText(text, specialist = false) {
    let plain = String(text ?? '')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1').replace(/`([^`\n]+)`/g, '$1')
      .replace(/^[ \t]*[-*+][ \t]+/gm, '• ').replace(/^#{1,6}[ \t]+/gm, '');
    if (!specialist) return plain;
    plain = plain.replace(/\s+/g, ' ').trim();
    if (plain.length <= TAIL) return plain;
    return '…' + plain.slice(-TAIL).replace(/^\S*\s/, '');
  }

  function update(row, shown, label, specialist, render) {
    const parts = row.stream;
    const working = !!(specialist && shown.agent && specialist(shown.agent));
    if (parts.agent !== shown.agent) {
      parts.agent = shown.agent;
      if (label) label(parts.name, shown.agent);
      else parts.name.textContent = shown.agent ? '@' + shown.agent : '';
      if (working) row.setAttribute('data-specialist', ''); else row.removeAttribute('data-specialist');
    }
    const source=working?shownText(shown.text,true):String(shown.text??'');
    parts.pendingText=source;
    parts.render=working?null:render;
    const draw=()=>{
      parts.timer=null;
      if(parts.lastText===parts.pendingText && parts.lastRender===!!parts.render)return;
      const log=row.parentNode;
      const pinned=log && log.scrollHeight-log.clientHeight-log.scrollTop<24;
      if(parts.render)parts.words.replaceChildren(parts.render(parts.pendingText));
      else parts.words.textContent=parts.pendingText;
      parts.lastText=parts.pendingText;parts.lastRender=!!parts.render;
      parts.drawnAt=Date.now();
      if(pinned)log.scrollTop=log.scrollHeight;
    };
    if(!shown.streaming || !parts.drawnAt || Date.now()-parts.drawnAt>=120){clearTimeout(parts.timer);draw();}
    else if(!parts.timer && (parts.lastText!==source||parts.lastRender!==!!parts.render)){
      parts.timer=setTimeout(()=>{parts.timer=null;if(row.isConnected)draw();},120-(Date.now()-parts.drawnAt));
    }
    show(parts.caret, shown.streaming);
    show(parts.line, shown.streaming || !!shown.text);
    // Each step keeps its row and changes in place.
    const known = new Set(shown.steps.map(step => step.id));
    let changed = false;
    for (const id of [...parts.rows.keys()]) if (!known.has(id)) { parts.rows.delete(id); changed = true; }
    for (const step of shown.steps) {
      let item = parts.rows.get(step.id);
      if (!item) {
        item = parts.document.createElement('li');
        item.className = 'chat-stream-step';
        const mark = parts.document.createElement('span');
        mark.className = 'chat-stream-mark';
        mark.setAttribute('aria-hidden', 'true');
        const name = parts.document.createElement('span');
        name.className = 'chat-stream-label';
        const state = parts.document.createElement('span');
        state.className = 'chat-stream-state';
        item.append(mark, name, state);
        item.stream = {name, state};
        parts.rows.set(step.id, item);
        changed = true;
      }
      if (item.getAttribute('data-state') !== step.state) item.setAttribute('data-state', step.state);
      if (item.stream.name.textContent !== step.label) item.stream.name.textContent = step.label;
      // A step Fabric renamed with what it did needs no "Done" beside it.
      const state = step.state === 'running' ? step.detail : step.fact && (step.state === 'done' || step.state === 'failed') ? '' : STATE_TEXT[step.state];
      if (item.stream.state.textContent !== state) item.stream.state.textContent = state;
    }
    // Older steps fold into one count above the newest few.
    const folded = shown.earlier > 0 ? earlierText(shown.earlier) : '';
    if (!parts.more) {
      parts.more = parts.document.createElement('li');
      parts.more.className = 'chat-stream-step chat-stream-more';
    }
    if (parts.more.textContent !== folded) parts.more.textContent = folded;
    const wantMore = !!folded;
    if (wantMore !== !!parts.moreShown || changed) {
      parts.moreShown = wantMore;
      parts.steps.replaceChildren(...(wantMore ? [parts.more] : []), ...parts.rows.values());
    }
    show(parts.steps, parts.rows.size > 0);
    return row;
  }

  // Keeps the one streamed row of `log` in step with `state`: created when
  // there is something to show, placed before `options.before` (the pending
  // row), updated in place, removed when there is nothing.
  function mount(log, state, options = {}) {
    const shown = view(state);
    let row = log.querySelector('[data-chat-stream]');
    if (!shown) {
      clearTimeout(row?.stream?.timer);
      row?.remove();
      return null;
    }
    const nearBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
    if (!row) {
      row = element(options.document ?? log.ownerDocument);
      log.insertBefore(row, options.before ?? null);
    }
    update(row, shown, options.label, options.specialist, options.render);
    if (nearBottom && options.keepBottom !== false) log.scrollTop = log.scrollHeight;
    return row;
  }

  const api = {create, handles, apply, settle, view, element, update, mount, shownText, latestStep, earlierText, STATE_TEXT, SHOWN_STEPS};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricStream = api;
})(typeof window === 'undefined' ? globalThis : window);
