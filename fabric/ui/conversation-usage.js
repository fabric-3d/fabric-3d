// What each conversation has produced: OUTPUT tokens only (never input, and
// never cached tokens), per run, per agent and per model, kept with the
// conversation (workspace.js detail field `usage`). Fabric reports one usage
// event per provider turn (usage.rs `report`: `counted_output`,
// `output_by_model`, `seq`); a conversation saved before this has no `usage`
// and shows "not recorded", never 0. Plain functions, so Node tests can load them.
(root => {
  const node = typeof module !== 'undefined' && module.exports;
  const MAX_RUNS = 100;
  const MAX_ROWS = 200;

  const whole = value => Number.isSafeInteger(value) && value > 0 ? value : 0;

  // `1,234 out` -> "1.2k out"; 12 400 -> "12.4k out"; 2 500 000 -> "2.50M out".
  function compact(count) {
    const n = whole(count);
    if (n < 1000) return String(n);
    if (n < 1_000_000) return (n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, '') + 'k';
    return (n / 1_000_000).toFixed(2) + 'M';
  }

  const recorded = store => !!store && typeof store === 'object' && Number.isSafeInteger(store.out);

  // The figure for the header and the list: "12.4k out", or "not recorded".
  function figure(store) {
    return recorded(store) ? compact(store.out) + ' out' : 'not recorded';
  }

  // Counts one usage event into the conversation's store. `seen` is the run's
  // set of event numbers already counted (a repeated event adds nothing);
  // `runKey` names the run. Returns the store, or null when nothing was added.
  function add(chat, usage, {seen, runKey, now = Date.now()} = {}) {
    if (!usage || typeof usage !== 'object') return null;
    if (seen && Number.isSafeInteger(usage.seq)) {
      if (seen.has(usage.seq)) return null;
      seen.add(usage.seq);
    }
    const byModel = {};
    let total = 0;
    if (usage.output_by_model && typeof usage.output_by_model === 'object') {
      for (const [model, count] of Object.entries(usage.output_by_model)) {
        const out = whole(count);
        if (out) { byModel[model] = (byModel[model] ?? 0) + out; total += out; }
      }
    }
    if (!total) total = whole(usage.counted_output);
    if (!total) return null;
    if (!Object.keys(byModel).length) byModel[String(usage.model || usage.models?.[0] || 'unknown')] = total;
    const store = recorded(chat.usage) ? chat.usage : (chat.usage = {out: 0, rows: [], runs: [], last: 0});
    const agent = String(usage.agent || 'unknown').replace(/^@/, '');
    for (const [model, out] of Object.entries(byModel)) {
      let row = store.rows.find(item => item.agent === agent && item.model === model);
      if (!row) {
        if (store.rows.length >= MAX_ROWS) row = store.rows.find(item => item.agent === 'other' && item.model === 'other') ?? store.rows[store.rows.push({agent: 'other', model: 'other', out: 0}) - 1];
        else row = store.rows[store.rows.push({agent, model, out: 0}) - 1];
      }
      row.out += out;
    }
    store.out += total;
    store.last = now;
    let run = runKey == null ? null : store.runs.find(item => item.key === runKey);
    if (!run) {
      run = {key: runKey ?? String(now), at: now, out: 0};
      store.runs.push(run);
      if (store.runs.length > MAX_RUNS) store.runs.splice(0, store.runs.length - MAX_RUNS);
    }
    run.out += total;
    return store;
  }

  const sum = (rows, field) => {
    const totals = new Map();
    for (const row of rows) totals.set(row[field], (totals.get(row[field]) ?? 0) + row.out);
    return [...totals].map(([name, out]) => ({name, out})).sort((a, b) => b.out - a.out || a.name.localeCompare(b.name));
  };

  // The hover breakdown: totals by agent and by model, runs and paid generations.
  function breakdown(store, paid = 0) {
    if (!recorded(store)) return {recorded: false, lines: ['Output tokens are not recorded for this conversation.']};
    const rows = store.rows ?? [];
    const byAgent = sum(rows, 'agent');
    const byModel = sum(rows, 'model');
    const runs = (store.runs ?? []).length;
    const lines = ['Output tokens (cached and input tokens are not counted)'];
    for (const agent of byAgent) lines.push('@' + agent.name + ': ' + compact(agent.out));
    for (const model of byModel) lines.push(model.name + ': ' + compact(model.out));
    lines.push('Runs: ' + runs, 'Paid generations: ' + whole(paid));
    return {recorded: true, total: store.out, byAgent, byModel, runs, paid: whole(paid), lines};
  }

  // One row per conversation for the Configuration table.
  function tableRows(chats, paidOf, lastOf) {
    return chats.map(chat => ({
      name: chat.title || 'Untitled',
      out: recorded(chat.usage) ? chat.usage.out : (Number.isSafeInteger(chat.summary?.out) ? chat.summary.out : null),
      paid: paidOf(chat),
      last: lastOf(chat) || 0,
      id: chat.sceneId,
    }));
  }

  // key: name | out | paid | last; direction 'asc' | 'desc'. A conversation
  // with no record sorts below every figure whichever way it is sorted.
  function sortRows(rows, key = 'out', direction = 'desc') {
    const sign = direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      if (key === 'name') return sign * a.name.localeCompare(b.name);
      const missing = (a[key] == null) - (b[key] == null);
      if (missing) return missing;
      return sign * ((a[key] ?? 0) - (b[key] ?? 0)) || a.name.localeCompare(b.name);
    });
  }

  const api = {compact, figure, recorded, add, breakdown, tableRows, sortRows};
  if (node) module.exports = api;
  else root.FabricConversationUsage = api;
})(typeof window === 'undefined' ? globalThis : window);
