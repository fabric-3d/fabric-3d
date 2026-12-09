// The agent backend and model each conversation runs on. Config sets the
// default for new conversations; the menu below the message box changes one
// conversation, and the choice is kept with it (chat.agentChoice) across
// restarts. Plain functions, so Node tests can load them.
//
// A choice is {backend, model, provider}:
// - backend: claude, codex, gemini, fabric_cloud or custom_api (as generate_scene takes it);
// - model: a Claude Code alias or model ID, or a Codex model ID (null: the default);
// - provider: the id of a saved Custom API provider (null: the default one);
// - effort: the reasoning effort for every agent in the conversation's
//   requests (null: Default, each agent's Config effort, then Fabric's).
(root => {
  const BACKENDS = ['claude', 'codex', 'gemini', 'custom_local', 'fabric_cloud', 'custom_api'];
  const NAMES = {claude: 'Claude', codex: 'Codex', gemini: 'Gemini', custom_local: 'Local agent', fabric_cloud: 'Fabric Cloud', custom_api: 'Custom API'};
  // Chat lines from this sender are notes for the user, never sent to agents.
  const SWITCH_SENDER = 'Agent';
  // The model Fabric passes to Codex when none is chosen (codex_backend.rs).
  const CODEX_DEFAULT = 'gpt-6-sol';

  // The efforts each backend takes. Codex has no Max (codex_backend.rs gives
  // it xhigh); Custom API providers get the OpenAI-style low/medium/high.
  const EFFORT_NAMES = {low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max'};
  const EFFORTS = {
    claude: ['low', 'medium', 'high', 'xhigh', 'max'],
    codex: ['low', 'medium', 'high', 'xhigh'],
    custom_local: [],
    gemini: [], // Gemini CLI uses its configured thinking settings; no effort flag.
    fabric_cloud: ['low', 'medium', 'high', 'xhigh'],
    custom_api: ['low', 'medium', 'high']
  };
  const ORDER = Object.keys(EFFORT_NAMES);

  // An effort the backend takes: the same one, else the nearest lower one.
  function effortFor(backend, effort) {
    const levels = EFFORTS[backend] ?? [];
    for (let index = ORDER.indexOf(effort); index >= 0; index--) {
      if (levels.includes(ORDER[index])) return ORDER[index];
    }
    return null;
  }

  const text = value => typeof value === 'string' && value.trim() ? value.trim().slice(0, 150) : null;

  // A stored or picked choice in canonical form, or null.
  function normalize(choice) {
    if (!choice || typeof choice !== 'object' || !BACKENDS.includes(choice.backend)) return null;
    return {
      backend: choice.backend,
      model: ['claude', 'codex', 'gemini', 'custom_local'].includes(choice.backend) ? text(choice.model) : null,
      provider: ['custom_api','custom_local'].includes(choice.backend) ? text(choice.provider) : null,
      effort: effortFor(choice.backend, choice.effort)
    };
  }

  function same(a, b) {
    a = normalize(a);
    b = normalize(b);
    return !!a && !!b && a.backend === b.backend && a.model === b.model && a.provider === b.provider && a.effort === b.effort;
  }

  // The conversation's own choice, else the Config default.
  function effective(chat, defaults) {
    return normalize(chat?.agentChoice) ?? normalize(defaults);
  }

  // Before a request: a conversation still on the default keeps it, so a
  // later change in Config applies to new conversations only.
  function pin(chat, defaults) {
    const choice = effective(chat, defaults);
    if (choice) chat.agentChoice = choice;
    return choice;
  }

  const findProvider = (providers, id) => (providers ?? []).find(provider => provider?.id === id) ?? null;

  // The provider a custom_api choice runs on: its own, else the default one.
  function providerFor(choice, context = {}) {
    choice = normalize(choice);
    if (choice?.backend !== 'custom_api') return null;
    if (choice.provider) return findProvider(context.providers, choice.provider);
    return findProvider(context.providers, context.defaultProvider) ?? context.providers?.[0] ?? null;
  }

  // Image support of a Custom API model, once a probe reports it as
  // provider.images (true or false); nothing while it is unknown.
  function providerBadge(provider) {
    return provider?.images === true ? 'images' : provider?.images === false ? 'text only' : '';
  }

  function modelName(choice, context = {}) {
    if (!choice.model) return '';
    const listed = (context[choice.backend + 'Models'] ?? [])
      ?.find(option => option.value === choice.model);
    return (listed?.label ?? choice.model).replace(/\s*\(latest\)$/i, '');
  }

  // The selector's short label: "Claude · Opus", "Codex", "Fabric Cloud", or
  // the Custom API provider's name, then the effort ("Claude · Opus · High").
  function label(choice, context = {}) {
    choice = normalize(choice);
    if (!choice) return 'Agent';
    const name = backendLabel(choice, context);
    return choice.effort ? name + ' · ' + EFFORT_NAMES[choice.effort] : name;
  }

  function backendLabel(choice, context) {
    if(choice.backend==='custom_local'){
      const profile=context.localAgents?.find(p=>p.id===choice.provider);
      return (profile?.name||'Local agent (removed)')+(choice.model?' · '+choice.model:'');
    }
    if (choice.backend === 'custom_api') {
      if (choice.provider && !findProvider(context.providers, choice.provider)) return 'Custom API (removed)';
      return providerFor(choice, context)?.name || NAMES.custom_api;
    }
    const model = modelName(choice, context);
    return model ? NAMES[choice.backend] + ' · ' + model : NAMES[choice.backend];
  }

  // Why each backend can't run now, or null when it can. `status` is
  // service_status (whether the Claude Code and Codex CLIs are installed).
  function availability(context = {}) {
    const status = context.status;
    if(status?.cloud_sessions&&!status?.local_runtime)return {
      claude:'local agent runtime is not connected',codex:'local agent runtime is not connected',gemini:'local agent runtime is not connected',custom_local:'local agent runtime is not connected',
      fabric_cloud:null,custom_api:'use the cloud provider configuration'
    };
    return {
      claude: !status || status.claude ? null : 'Claude Code not installed',
      codex: !status || status.codex ? null : 'Codex CLI not installed',
      gemini: status?.local_runtime && status?.gemini === true ? null : 'Gemini CLI not installed or runtime unavailable',
      fabric_cloud: status?.cloud_sessions&&status?.cloud?.agents!==true ? 'cloud agent API unavailable'
        :status?.cloud_configured||context.token ? null : 'no Fabric Cloud token in Config',
      custom_local: status?.local_runtime && context.localAgents?.some(p=>p.enabled&&p.available) ? null : 'no available local agent profiles',
      custom_api: context.providers?.length ? null : 'not set up in Config'
    };
  }

  // Why the choice can't run a request now, as a message for the chat, or ''.
  function unavailableReason(choice, context = {}) {
    choice = normalize(choice);
    if (!choice) return 'Choose an agent for this conversation.';
    if(choice.backend==='custom_local'){
      const profile=context.localAgents?.find(p=>p.id===choice.provider);
      if(!profile)return 'This local agent was removed. Choose another agent.';
      if(!context.status?.local_runtime||!profile.enabled||!profile.available)return profile.name+' is unavailable. Check its executable in Settings.';
      return '';
    }
    const reason = availability(context)[choice.backend];
    if (reason) return NAMES[choice.backend] + ' is not available (' + reason + '). Choose another agent for this conversation.';
    if (choice.backend === 'custom_api' && choice.provider && !findProvider(context.providers, choice.provider)) {
      return 'This conversation’s Custom API provider is no longer saved. Choose another agent for this conversation.';
    }
    return '';
  }

  // The selector's menu: {choice, label, checked} to pick, {other: backend}
  // to type a model ID, or {disabled, reason} for a backend that can't run.
  function entries(current, context = {}) {
    current = normalize(current);
    const reasons = availability(context);
    const list = [];
    // The effort stays when the backend or model changes.
    const add = (choice, text) => {
      choice = normalize({...choice, effort: current?.effort});
      list.push({choice, label: text, checked: !!current && same({...current, effort: choice.effort}, choice)});
    };
    const unavailable = backend => list.push({choice: null, label: NAMES[backend] + ' · ' + reasons[backend], disabled: true, reason: reasons[backend]});
    const models = (backend, options) => {
      const listed = [...options];
      if (current?.backend === backend && current.model && !listed.some(option => option.value === current.model)) {
        listed.push({value: current.model, label: current.model});
      }
      for (const option of listed) add({backend, model: option.value || null}, NAMES[backend] + ' · ' + option.label);
      list.push({other: backend, label: NAMES[backend] + ' · Other model…'});
    };
    if (reasons.claude) unavailable('claude');
    else models('claude', context.claudeModels ?? [{value: '', label: 'Claude Code default'}]);
    if (reasons.codex) unavailable('codex');
    else models('codex', context.codexModels ?? [{value: '', label: 'Default model (' + CODEX_DEFAULT + ')'}]);
    if (reasons.gemini) unavailable('gemini');
    else models('gemini', context.geminiModels ?? [{value: '', label: 'CLI configured model'}]);
    if(!reasons.custom_local)for(const profile of context.localAgents??[]){
      if(!profile.enabled||!profile.available)continue;
      const selected=current?.backend==='custom_local'&&current.provider===profile.id;
      const choice={backend:'custom_local',provider:profile.id,model:selected?current.model:profile.model};
      add(choice,backendLabel(normalize(choice),context));
      list.push({other:'custom_local',provider:profile.id,label:profile.name+' · Other model…'});
    }
    if (reasons.fabric_cloud) unavailable('fabric_cloud');
    else add({backend: 'fabric_cloud'}, NAMES.fabric_cloud);
    if (reasons.custom_api) unavailable('custom_api');
    else {
      for (const provider of context.providers) {
        const badge = providerBadge(provider);
        const checked = current?.backend === 'custom_api' && providerFor(current, context)?.id === provider.id;
        list.push({choice: normalize({backend: 'custom_api', provider: provider.id, effort: current?.effort}), checked,
          label: [NAMES.custom_api, provider.name, provider.model, badge].filter(Boolean).join(' · ')});
      }
    }
    if (current?.backend === 'custom_api' && current.provider && !findProvider(context.providers, current.provider)) {
      list.push({choice: null, label: 'Custom API · removed provider', disabled: true, checked: true, reason: 'no longer saved'});
    }
    return list.filter(entry => !entry.disabled);
  }

  // The effort part of the menu for the current choice: Default and each
  // level its backend takes, as {choice, label, checked}.
  function effortEntries(current) {
    current = normalize(current);
    if (!current) return [];
    return [null, ...EFFORTS[current.backend]].map(effort => ({
      choice: {...current, effort}, effort,
      label: 'Effort · ' + (effort ? EFFORT_NAMES[effort] : 'Default'),
      checked: current.effort === effort
    }));
  }

  // The per-agent efforts a request asks for: the conversation's effort for
  // every agent, else each agent's Config effort. The backend applies the
  // same order (scene.rs request_efforts), then Fabric's defaults.
  function requestEfforts(configEfforts, choice, handles = []) {
    const efforts = {...configEfforts};
    const effort = normalize(choice)?.effort;
    if (effort) for (const handle of handles) efforts[handle] = effort;
    return efforts;
  }

  // Picks a choice for the conversation. Returns the chat note for a switch
  // mid-conversation ("Switched to Codex for this conversation."), or ''.
  function switchTo(chat, choice, defaults, context = {}) {
    const next = normalize(choice);
    if (!next) return '';
    const before = effective(chat, defaults);
    chat.agentChoice = next;
    if (same(before, next) || !chat.messages?.some(([sender]) => sender !== SWITCH_SENDER)) return '';
    return 'Switched to ' + label(next, context) + ' for this conversation.';
  }

  // The generate_scene fields for a choice.
  function requestFields(choice) {
    choice = normalize(choice);
    return {
      agentBackend: choice?.backend ?? null,
      codexModel: choice?.backend === 'codex' ? choice.model : null,
      claudeModel: choice?.backend === 'claude' ? choice.model : null,
      geminiModel: choice?.backend === 'gemini' ? choice.model : null,
      localAgent: choice?.backend === 'custom_local' ? choice.provider : null,
      localModel: choice?.backend === 'custom_local' ? choice.model : null,
      customProvider: choice?.backend === 'custom_api' ? choice.provider : null,
      conversationEffort: choice?.effort ?? null
    };
  }

  const api = {BACKENDS, NAMES, SWITCH_SENDER, CODEX_DEFAULT, EFFORTS, EFFORT_NAMES, effortFor, effortEntries, requestEfforts, normalize, same, effective, pin, providerFor, providerBadge,
    label, availability, unavailableReason, entries, switchTo, requestFields};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricAgentChoice = api;
})(typeof window === 'undefined' ? globalThis : window);
