// The pending turn at the end of the chat while a request runs: which agent is
// working and its current step. Plain functions, so Node tests can load them.
(root => {
  // "@sculptor · Generating 7 parts with model_gen" → "Generating 7 parts with model_gen";
  // "@all is revising the workflow…" → "Revising the workflow…". The turn's
  // label already names the agent.
  function stepText(status) {
    let text = String(status ?? '').replace(/\s+/g, ' ').trim();
    const named = /^@[\w-]+(?:\s*·\s*|\s+|$)/.exec(text);
    if (named) {
      text = text.slice(named[0].length);
      if (/^is\s/i.test(text)) text = text.slice(3);
    }
    return text ? text[0].toUpperCase() + text.slice(1) : '';
  }

  function thinkingText(tokens) {
    const count = Number(tokens);
    if (!(count > 0)) return 'Thinking';
    return 'Thinking · ~' + (count >= 1000 ? (count / 1000).toFixed(1) + 'k' : Math.round(count)) + ' tokens';
  }

  // The placeholder where a reference generated without a model turn will
  // appear (scene.rs reference_intro), with its own clock.
  const REFERENCE_PENDING_STEP = 'Generating reference image…';

  // A Blender step that runs long shows itself in plain words with a live
  // timer and the time it is stopped at (step_limit.rs), so a slow script
  // never looks like a stall: "Running a Blender step · 45 s (stops at 2 min)".
  const LONG_STEP_S = 20;
  // "45 s", "1 min 05 s".
  function seconds(total) {
    total = Math.max(0, Math.floor(total));
    return total < 60 ? total + ' s' : Math.floor(total / 60) + ' min ' + String(total % 60).padStart(2, '0') + ' s';
  }
  // "2 min", "90 s".
  function limitWords(limit) {
    return limit % 60 === 0 ? limit / 60 + ' min' : limit + ' s';
  }
  // The running row's text for a Blender step (ui/stream.js view step), or
  // '' while it is still short.
  function blenderStepText(step, now) {
    if (!step?.blender || step.state !== 'running' || !Number.isFinite(step.since)) return '';
    const elapsed = (now - step.since) / 1000;
    if (elapsed < LONG_STEP_S) return '';
    const limit = Number.isFinite(step.limit) && step.limit > 0 ? ' (stops at ' + limitWords(step.limit) + ')' : '';
    return 'Running a Blender step · ' + seconds(elapsed) + limit;
  }
  // The running Blender step of a job's streamed turn, when it runs long.
  function longBlenderStep(job, now) {
    const steps = job?.stream?.steps ?? [];
    for (let at = steps.length - 1; at >= 0; at--) {
      const text = blenderStepText(steps[at], now);
      if (text) return text;
    }
    return '';
  }
  // The chat's line when a step was stopped at its time limit: Fabric's
  // voice, no tool or model names. A repeat means Fabric's stop rule may end
  // the run, so it promises nothing.
  function stoppedLine(event) {
    if (event?.kind !== 'step-end' || event.state !== 'timed-out') return '';
    return event.repeated
      ? 'Another step took too long and was stopped; nothing was lost.'
      : 'A step took too long and was stopped; nothing was lost. Fabric is trying a faster way.';
  }

  // `job` is the conversation's running job: agent, thinking, steps,
  // providerPaused and stopping. `status` is the conversation's work status.
  // `now`: the clock of the job's stream (performance.now()).
  function pendingTurn(job, status, fallbackAgent = 'all', now = Date.now()) {
    const agent = job?.thinking?.agent || job?.agent || fallbackAgent;
    let step;
    if (job?.stopping) step = 'Stopping…';
    else if (job?.providerPaused) step = 'Waiting for the provider';
    else if (job?.referencePending) step = REFERENCE_PENDING_STEP;
    else if (longBlenderStep(job, now)) step = longBlenderStep(job, now);
    else if (job?.thinking) step = thinkingText(job.thinking.tokens);
    else step = stepText(status) || stepText(job?.steps?.at?.(-1)?.message) || 'Working…';
    const turn = {agent, step, paused: !!job?.providerPaused};
    // The reference placeholder counts its own seconds (the turn's clock
    // started before the message that announced it).
    if (step === REFERENCE_PENDING_STEP && Number.isFinite(job.referencePending.since)) turn.since = job.referencePending.since;
    return turn;
  }

  // Builds keep one scene writer. While one runs, every message goes to the
  // agent at work (notes.rs), which reads it within seconds and answers it
  // itself: Fabric sends no canned or quick reply of its own.
  function messageRoute(job) {
    return job ? 'reply' : 'request';
  }

  // The label of a note in the chat (the small state on the user's bubble):
  // waiting for an agent to read it, read, sent as a follow-up request after
  // the run (no agent read it in time), or not read (the run was stopped).
  const NOTE_PENDING = 'You · note · waiting';
  function noteLabel(state) {
    if (state === 'read') return 'You · note · read';
    if (state === 'after') return 'You · note · sent after the run';
    if (state === 'unread') return 'You · note · not read: the run ended first';
    return NOTE_PENDING;
  }
  // What the bubble shows for a label, older saved labels included.
  const followupStates={
    sending:'Sending follow-up…', accepted:'Sent to the active turn',
    queued:'Queued for the next turn', after:'Sent as a follow-up',
    draft:'Returned to draft', unknown:'Delivery unconfirmed · check draft'
  };
  function followupLabel(state){
    return 'You · follow-up · '+(followupStates[state]||followupStates.unknown);
  }
  // Keep a single scene writer. A missing acknowledgement is not permission
  // to automatically replay an edit or paid generation.
  function sendFollowup(job, turn, send){
    const entry={turn,state:'sending'};
    (job.followups??=[]).push(entry);
    turn[0]=followupLabel('sending');
    const deliver=async()=>{
      let state='queued';
      if(job.stopping)state='draft';
      else if(job.localLive&&!job.finishing){
        try{state=await send(turn[1])}catch{state='unknown'}
      }
      entry.state=['accepted','queued','draft'].includes(state)?state:'unknown';
      turn[0]=followupLabel(entry.state);
    };
    job.delivery=(job.delivery??Promise.resolve()).then(deliver,deliver);
    return job.delivery;
  }
  function includeInHistory(sender){
    return !String(sender).startsWith('You · follow-up · ') ||
      sender===followupLabel('accepted') || sender===followupLabel('after');
  }
  function settleFollowups(job,canContinue){
    const drafts=[],next=[];
    for(const entry of job.followups||[]){
      if(entry.state==='accepted')continue;
      if(entry.state==='queued'&&canContinue){
        entry.turn[0]=followupLabel('after');
        next.push(entry.turn[1]);
      }else{
        entry.turn[0]=followupLabel(entry.state==='unknown'?'unknown':'draft');
        drafts.push(entry.turn[1]);
      }
    }
    job.followups=[];
    return {drafts,next};
  }
  function noteState(label) {
    if(String(label).startsWith('You · follow-up · '))return label.slice('You · follow-up · '.length);
    const text = String(label ?? '');
    if (/not read/.test(text)) return 'Not read: the run was stopped first';
    if (/sent after the run/.test(text)) return 'Sent after the run';
    if (/· read\b|read by/.test(text)) return 'Read';
    return 'Waiting for Fabric to read this';
  }

  // How a finished turn ends, for the status line. Only a question waits for
  // the user. An agent that stopped with a report (it asked nothing) is
  // "Stopped: <reason>", with Retry and Continue.
  function turnEnd(result, speaker) {
    if (result?.workflowError) return {kind: 'error', status: String(result.workflowError)};
    if (result?.ask_user) return {kind: 'question', status: '@' + speaker + ' is waiting for your reply.', outcome: 'Awaiting your reply'};
    const stop = result?.stage_stopped;
    if (stop && typeof stop === 'object') {
      const reason = String(stop.reason ?? '').replace(/\s+/g, ' ').trim() || 'the agent ended without finishing';
      // Not 'Stopped', which means the user pressed Stop.
      return {kind: 'stopped', status: 'Stopped: ' + reason, outcome: 'Agent stopped', reason,
        agent: typeof stop.agent === 'string' && stop.agent ? stop.agent : speaker,
        task: typeof stop.task === 'string' ? stop.task.trim() : ''};
    }
    return {kind: 'done', status: ''};
  }

  // The buttons Fabric gave its own question (native_tools::more_generations:
  // Continue / Stop here at the paid-generation cap), or null.
  function questionOptions(result) {
    const options = Array.isArray(result?.question_options) ? result.question_options.filter(option => typeof option === 'string' && option.trim()) : [];
    return options.length >= 2 ? options : null;
  }
  // The user's answer to the paid-generation question: 'continue' resumes
  // the held generation with a fresh budget, 'stop' keeps the scene and sends
  // nothing; anything else is an ordinary reply.
  function generationAnswer(pending, text) {
    if (!pending?.more) return null;
    const answer = String(text ?? '').trim().replace(/[.!]+$/, '').toLowerCase();
    return answer === 'continue' ? 'continue' : answer === 'stop here' ? 'stop' : null;
  }

  const api = {includeInHistory, sendFollowup, settleFollowups, pendingTurn, blenderStepText, longBlenderStep, stoppedLine, LONG_STEP_S, stepText, messageRoute, noteLabel, noteState, NOTE_PENDING, turnEnd, REFERENCE_PENDING_STEP, questionOptions, generationAnswer};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricChatPending = api;
})(typeof window === 'undefined' ? globalThis : window);
