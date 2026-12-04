// The briefing @all gives in the chat when a run ends, successful or not.
// Its facts come from Fabric's own records, never from what an agent said:
// what the committed scene contains (the asset the app adopted), whether this
// run saved anything, and how many paid 3D generations its cards show. The
// agent's closing words lead, in plain language and without any claim about
// what is in the scene (the fish run of Nov 20 said "the new mesh is in the
// scene" over a scene with nothing in it).
(root => {
  const Cards = typeof module === 'object' && module.exports ? require('./progress-cards.js') : root.FabricProgressCards;

  // Helpers a script or the agents leave behind, not things the user made.
  const HELPER = /^(?:(world|root)$|(script object|empty|helper|temp|tmp|proxy|guide|bounds|bbox|placeholder|camera|light|sun|armature)\b)/i;

  // Names Blender or a generator gave, which say nothing to the user.
  const GENERIC = /^(geometry|mesh|object|generated|untitled|cube|sphere|plane|cylinder|default)( ?\d+)?$/i;

  function displayName(name) {
    return String(name ?? '').replace(/\.\d{3}$/, '').replaceAll('_', ' ').replace(/\s+/g, ' ').trim();
  }

  // The objects in a committed scene, by the names the user sees in it.
  function contents(asset) {
    const names = [];
    for (const mesh of asset?.meshes ?? []) {
      const name = displayName(mesh?.name);
      if (name && !HELPER.test(name) && !names.includes(name)) names.push(name);
    }
    return names;
  }

  function list(items) {
    return items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1);
  }

  // Many parts of one thing read as that thing: "Crate (20 parts)".
  function grouped(names) {
    if (names.length <= 5) return names;
    const groups = new Map();
    for (const name of names) {
      const head = name.split(' ')[0];
      groups.set(head, [...(groups.get(head) ?? []), name]);
    }
    return [...groups.entries()].map(([head, members]) => members.length > 1 ? head + ' (' + members.length + ' parts)' : members[0]);
  }

  function describe(names) {
    const named = names.filter(name => !GENERIC.test(name));
    const unnamed = names.length - named.length;
    const groups = grouped(named);
    const parts = groups.slice(0, 5);
    if (groups.length > parts.length) parts.push((groups.length - parts.length) + ' more');
    if (unnamed) parts.push(unnamed === 1 && !parts.length ? 'one model' : unnamed + ' unnamed ' + (unnamed === 1 ? 'model' : 'models'));
    return list(parts);
  }

  function sceneLine(asset) {
    const names = contents(asset);
    return names.length ? 'In your scene now: ' + describe(names) + '.' : 'Your scene is empty.';
  }

  // What this run added and removed, when the scene had something before.
  function changeLine(before, after) {
    const old = contents(before);
    if (!old.length) return '';
    const now = contents(after);
    const added = now.filter(name => !old.includes(name)), removed = old.filter(name => !now.includes(name));
    return [added.length ? 'Added ' + describe(added) + '.' : '', removed.length ? 'Removed ' + describe(removed) + '.' : ''].filter(Boolean).join(' ');
  }

  // A sentence ends at . ! or ? followed by a space or the end, so "0.2 m" stays whole.
  const sentences = text => String(text ?? '').trim().split(/(?<=[.!?]["')\]]*)\s+/).map(part => part.trim()).filter(Boolean);

  // The agent's closing words, minus what Fabric states itself: the scene's
  // contents and a bare "Scene updated.".
  function agentWords(text) {
    const plain = Cards.chatText(String(text ?? '').trim());
    // Fabric's own placeholders say nothing ("Completed one specialist stage.").
    if (!plain || /^(scene updated|completed (one|\d+) (specialist|workflow) (stage|step)s?)\.?$/i.test(plain)) return '';
    // A briefing, not the report: the first two sentences (the report is in
    // the activity panel).
    const kept = sentences(plain.split(/\n\s*\n/)[0]).filter(sentence => !/\b(in|into|to) (the|your) scene\b/i.test(sentence)).slice(0, 2).join(' ');
    return kept.length > 320 ? kept.slice(0, 320).replace(/\s+\S*$/, '') + '…' : kept;
  }

  function generationsLine(board) {
    const count = Cards.paidGenerations(board);
    if (!count) return '';
    return count === 1 ? 'This used one paid 3D generation.' : 'This used ' + count + ' paid 3D generations.';
  }

  // A 3D generation that failed, in Fabric's words from its card (an e2e run
  // of Nov 20: the agent blamed a missing reference; the service was down).
  function failedGenerationLine(board, said) {
    const failed = [...(board?.cards?.values() ?? [])].filter(found => found.tool === 'trellis' && found.state === 'failed');
    if (!failed.length) return '';
    const reason = Cards.chatText(String(failed.at(-1).error ?? '')).replace(/[\s.]+$/, '');
    if (reason && said && said.includes(reason)) return '';
    return (failed.length === 1 ? 'Making the 3D model failed' : 'Making the 3D model failed ' + failed.length + ' times')
      + (reason ? ': ' + reason.replace(/^./, letter => letter.toLowerCase()) + '.' : '.');
  }

  // outcome: 'done', 'partial' (saved, but Fabric records the run
  // unfinished), 'failed' (a step failed, or the run errored), 'stopped'
  // (the user pressed Stop) or 'agent_stopped' (the agent ended without
  // finishing). `kept`: whether this run's work was saved to the scene.
  // `question`: `reason` asks the user to decide (outcomeOf); it is shown
  // whole, as the question it is.
  // `changed: false`: Fabric measured the run and nothing is different. Its
  // own statement then stands in for the agent's words, which may claim
  // success (F-022) or be a plan sentence (F-024).
  // `stopped`: Fabric's record of a run the user stopped (run_record.rs),
  // one sentence each: when, what was kept, what was cancelled, what paid
  // work was saved. It is its own paragraph, before the scene's facts.
  function compose({outcome = 'done', agentText = '', reason = '', question = false, asset = null, before = null, kept = true, board = null, changed = null, stopped = null} = {}) {
    const lines = [];
    const why = Cards.chatText(String(reason ?? '').trim()).replace(/[\s.]+$/, '');
    if (outcome === 'done' && changed === false) {
      lines.push('Nothing changed: Fabric compared the scene before and after and found no visible change.');
    } else if (outcome === 'done') {
      const words = agentWords(agentText);
      lines.push(words || 'Finished.');
    } else if (outcome === 'partial' && question && why) {
      lines.push('Partly done. ' + questionText(reason).replace(/^./, letter => letter.toUpperCase()));
    } else if (outcome === 'partial') {
      // The run saved its work but Fabric records it unfinished: say so,
      // whatever the agents said (an e2e run of Nov 20: "the fish is
      // finished, nothing else is pending" over a partial outcome).
      lines.push('Partly done' + (why ? '. Not finished: ' + why + '.' : '.'));
    } else if (outcome === 'stopped') {
      lines.push('Stopped, as you asked.' + (kept ? ' I kept what was finished before that.' : ' No scene update was confirmed; the native scene was not verified.'));
    } else {
      lines.push((outcome === 'agent_stopped' ? 'This stopped before it was finished' : 'This didn\'t finish') + (why ? ': ' + why + '.' : '.')
        + (kept ? ' I kept what was finished before that.' : ' No scene update was confirmed; the native scene was not verified.'));
    }
    const unverified=!kept&&['failed','stopped','agent_stopped'].includes(outcome);
    const sceneFacts=unverified?sceneLine(asset).replace('In your scene now: ','Last confirmed scene: ').replace('Your scene is empty.','The last confirmed scene was empty.'):sceneLine(asset);
    const facts = [failedGenerationLine(board, why), unverified?'':changeLine(before, asset), sceneFacts, generationsLine(board)].filter(Boolean).join(' ');
    const record = outcome === 'stopped' ? stoppedFacts(stopped).join('\n') : '';
    return [lines.join(' '), record, facts].filter(Boolean).join('\n\n');
  }

  // The stopped run's sentences as the chat shows them (no internal names,
  // one line each, at most eight).
  function stoppedFacts(stopped) {
    return (Array.isArray(stopped) ? stopped : []).filter(line => typeof line === 'string' && line.trim())
      .map(line => Cards.chatText(line.trim()).replace(/\s*\n\s*/g, ' ')).slice(0, 8);
  }

  // "(1) … (2)" or a "1. … 2." list.
  const OPTIONS = /(^|\s)\(?1[.)]\s[\s\S]*(^|\s)\(?2[.)]\s/;

  // A question for the user, in the chat in full: every option stays (the
  // Yamamoto run of Nov 20 asked to pick one of three where the user could
  // not see them). Internal names still go (chatText).
  function questionText(text) {
    return Cards.chatText(String(text ?? '').trim());
  }

  // How the run ended, from Fabric's records: unfinished whenever Fabric
  // kept work with an error, left a task pending, or the newest agent report
  // said work was left undone in its plan's `unfinished` field (Fabric keeps
  // only the newest: an earlier stage's plan is stale once later stages ran).
  // Prose saying "done" never counts; `end` is chat-pending.js turnEnd.
  function outcomeOf(result, end) {
    const left = (Array.isArray(result?.unfinished) ? result.unfinished : []).filter(item => typeof item === 'string' && item.trim()).slice(-1);
    // A question with its options stays whole; any other account keeps its
    // first sentence (the rest is in the activity panel).
    if (left.length) {
      const item = left[0].trim();
      // Whether it is a question is Fabric's record (result.ask_user: the
      // agent's explicit ask), never the wording (F-094). A numbered list
      // of options is shown whole too; that only decides how much text is
      // shown, never whether Fabric waits for the user.
      return result?.ask_user === true || OPTIONS.test(item) ? {outcome: 'partial', reason: item, question: true} : {outcome: 'partial', reason: sentences(item)[0] ?? item};
    }
    // user_reason: Fabric's plain account of an internal error (an unfinished
    // review); workflowError itself is written for the agents.
    const plain = typeof result?.user_reason === 'string' && result.user_reason.trim() ? result.user_reason : null;
    if (typeof result?.pending_task === 'string' && result.pending_task.trim()) return {outcome: 'partial', reason: plain ?? result.workflowError ?? result.pending_task};
    if (result?.workflowError) return {outcome: 'partial', reason: plain ?? result.workflowError};
    if (end?.kind === 'stopped') return {outcome: 'agent_stopped', reason: end.reason};
    return {outcome: 'done', reason: ''};
  }

  // An agent as the activity log and the work group name it: "Sculptor",
  // "Stage director". The coordinator speaks as Fabric.
  function roleName(agent) {
    const id = String(agent ?? '').replace(/^@/, '').trim();
    if (!id || id === 'all' || id === 'fabric') return 'Fabric';
    if (/^(critic|review)/.test(id)) return 'Review';
    const words = id.replace(/[-_]+/g, ' ');
    return words[0].toUpperCase() + words.slice(1);
  }

  const api = {compose, stoppedFacts, outcomeOf, contents, sceneLine, agentWords, displayName, questionText, roleName};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricRunSummary = api;
})(typeof window === 'undefined' ? globalThis : window);
