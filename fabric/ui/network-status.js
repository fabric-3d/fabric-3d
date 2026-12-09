// The connection banner above the chat: whether the machine is online, the
// Fabric server answers its health check, and the model provider is reachable.
// Plain functions, so Node tests can load them.
(root => {
  // Poll intervals for the Fabric server health check. The backend reuses a
  // result for at least 10 s, so the fast re-check can't flood the server.
  const HEALTHY_MS = 60_000;
  const DOWN_MS = 15_000;
  const RECOVERED_MS = 4_000;

  // Provider retry reasons from provider.rs that mean the request never got an answer.
  const PROVIDER_DOWN = /could not connect to provider|provider request timed out|provider connection dropped/i;

  // Errors that mean the request never reached its server: Rust (reqwest,
  // provider.rs, agent_tools.rs), the Claude and Codex CLIs (Node and Rust
  // HTTP clients) and the webview's fetch. "timed out" alone is not enough:
  // a model_gen job that ran too long is not a network failure.
  const NETWORK_ERROR = new RegExp([
    'could not reach', 'could not connect', 'failed to connect', 'unable to connect', 'connection (?:refused|reset|error|closed|dropped|aborted)',
    'network (?:is )?(?:unreachable|error|down)', 'failed to fetch', 'fetch failed', 'error sending request', 'dns error',
    'getaddrinfo', 'enotfound', 'econnrefused', 'econnreset', 'etimedout', 'eai_again', 'enetunreach', 'ehostunreach',
    'no route to host', 'name or service not known', 'nodename nor servname', 'no such host', 'internet connection appears to be offline',
    'is offline', 'lost contact', '(?:provider|connect|connection|operation) (?:request )?timed out',
  ].join('|'), 'i');

  function isNetworkError(value) {
    return NETWORK_ERROR.test(String(value ?? ''));
  }

  // What went wrong, by the most specific thing known down: the machine, then
  // the Fabric server, then the model provider.
  function problem(state) {
    if (state?.online === false) return 'offline';
    if (state?.server && state.server.reachable === false) return 'server';
    if (state?.provider) return 'provider';
    return null;
  }

  // The banner for `state`, or null when everything answers.
  function banner(state) {
    switch (problem(state)) {
      case 'offline':
        return {kind: 'offline', text: 'You are offline. Agents, 3D generation and images can’t run until the network is back. Fabric will reconnect on its own.'};
      case 'server':
        return {kind: 'server', text: 'Can’t reach the Fabric server' + (state.server.error ? ' (' + state.server.error + ')' : '')
          + '. 3D generation and other hosted steps will fail until it answers. Checking again every ' + DOWN_MS / 1000 + ' s.'};
      case 'provider':
        return {kind: 'provider', text: 'Can’t reach the model provider' + (state.provider.agent ? ' for @' + state.provider.agent : '')
          + '. Check your connection, then press Retry provider.'};
      default:
        return null;
    }
  }

  // The banner after a change from `before` to `after`: the new problem, a
  // short "restored" note when one clears, or null.
  function transition(before, after) {
    const now = banner(after);
    if (now) return now;
    return problem(before) ? {kind: 'recovered', text: 'Connection restored.', clearAfter: RECOVERED_MS} : null;
  }

  // How long until the next health check.
  function nextCheckMs(state) {
    return problem(state) ? DOWN_MS : HEALTHY_MS;
  }

  // A provider event from the live channel: the provider marked unreachable on a
  // connection failure, cleared when any other step of the job arrives.
  function providerFromEvent(current, event) {
    const kind = String(event?.kind ?? '');
    if ((kind === 'provider_retry' || kind === 'provider_paused') && PROVIDER_DOWN.test(String(event.reason ?? ''))) {
      return {agent: typeof event.agent === 'string' ? event.agent : '', reason: String(event.reason)};
    }
    if (kind.startsWith('provider_')) return current ?? null;
    return null;
  }

  // The chat text for a failed request: a plain sentence when the network or a
  // server couldn't be reached, else null (the caller shows its usual text).
  function errorText(value, state) {
    const text = String(value ?? '');
    if (!isNetworkError(text)) return null;
    if (state?.online === false) return 'The request failed because you are offline. Check your internet connection, then try again.';
    if (/fabric (?:server|cloud)/i.test(text) || (state?.server && state.server.reachable === false))
      return 'The request failed because the Fabric server is unreachable. Check your connection, then try again.';
    if (/provider|custom api|openrouter|anthropic|openai|claude|codex|gemini/i.test(text))
      return 'The request failed because the model provider is unreachable. Check your connection, then try again.';
    return 'The request failed because the network or server is unreachable. Check your connection, then try again.';
  }

  // The chat's one line for a run that waits because the provider could not
  // be reached (F-093: the run used to end with "The request failed because
  // you are offline."); null for other pauses.
  function pausedText(event) {
    if (!PROVIDER_DOWN.test(String(event?.reason ?? ''))) return null;
    return 'The connection dropped. Your scene so far is kept, and the work continues when you are back online.';
  }

  // Whether a paused run is retried now: it waits for the network, and the
  // network (or the Fabric server) just came back.
  function resumesOnline(before, after, job) {
    if (!job?.providerPaused || job.retrySending || job.stopping || !PROVIDER_DOWN.test(String(job.pausedReason ?? ''))) return false;
    const was = problem(before), now = problem(after);
    return (was === 'offline' || was === 'server') && now !== 'offline' && now !== 'server';
  }

  const api = {pausedText, resumesOnline, HEALTHY_MS, DOWN_MS, RECOVERED_MS, isNetworkError, problem, banner, transition, nextCheckMs, providerFromEvent, errorText};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricNetwork = api;
})(typeof window === 'undefined' ? globalThis : window);
