// The agent registry as the UI sees it: lookups, @-mention routing, colours and form helpers.
// The backend owns the registry (agents_list and friends); these are plain functions over its
// view, so Node tests can load them.
(root => {
  const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
  const MENTION = /(?<![\w@])@([\w-]+)/g;
  const DESIGN_ROLES = ['sketch-artist', '2d-designer'];
  // Built-in agents have their own colours in style.css. Custom agents take one of these,
  // chosen by a stable hash of their id, in the same light-dark pairs.
  const PALETTE = [
    ['#1f6b66', '#86d6cf'],
    ['#5b6a1d', '#c9da8c'],
    ['#6e3f87', '#dcb4f2'],
    ['#2e5a7b', '#a0c7e6'],
    ['#8b3a3a', '#f2a7a7'],
    ['#6f5713', '#e6c77c'],
  ];

  function hash(text) {
    let value = 2166136261;
    for (const char of String(text)) {
      value ^= char.codePointAt(0);
      value = Math.imul(value, 16777619) >>> 0;
    }
    return value;
  }

  function colorFor(id) {
    return PALETTE[hash(id) % PALETTE.length];
  }

  // CSS rules giving each custom agent its colour, for a generated <style> element.
  function colorRules(agents, scope = '#fabric-review') {
    return (agents ?? []).filter(agent => !agent.builtin && SLUG.test(agent.id)).map(agent => {
      const [light, dark] = colorFor(agent.id);
      return `${scope} [data-agent-color="${agent.id}"]{--agent-color:light-dark(${light},${dark})}`;
    }).join('\n');
  }

  function registry(view) {
    const agents = Array.isArray(view?.agents) ? view.agents : [];
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const visible = agents.filter(agent => !agent.hidden);
    const enabled = visible.filter(agent => agent.enabled);
    const coordinator = agents.find(agent => agent.coordinator) ?? null;
    const withRole = role => enabled.find(agent => agent.role === role && agent.builtin)
      ?? enabled.find(agent => agent.role === role) ?? null;
    return {
      view,
      agents,
      visible,
      enabled,
      coordinator,
      get: id => byId.get(id) ?? null,
      // Known handles are highlighted in text, enabled or not; removed built-ins are not.
      known: id => !!byId.get(id) && !byId.get(id).hidden,
      isEnabled: id => !!byId.get(id) && !byId.get(id).hidden && byId.get(id).enabled,
      withRole,
      isDesign: id => DESIGN_ROLES.includes(byId.get(id)?.role),
      // The coordinator's id even when it is disabled: a label for events with no agent.
      fallback: () => coordinator?.id ?? 'all',
    };
  }

  // Older conversations can still mention either retired handle.
  function alias(handle, reg) {
    const lower = String(handle).toLowerCase();
    if (lower !== 'developer' && lower !== 'topology-master') return lower;
    return reg?.withRole('sculptor')?.id ?? reg?.agents.find(agent => agent.role === 'sculptor')?.id ?? 'sculptor';
  }

  // The distinct known agents a text mentions, in order.
  function mentions(text, reg) {
    const handles = [...String(text ?? '').matchAll(MENTION)].map(match => alias(match[1], reg));
    return [...new Set(handles)].filter(handle => reg.known(handle));
  }

  function disabledHint(ids) {
    if (!ids.length) return '';
    const list = ids.map(id => '@' + id);
    const named = list.length === 1 ? list[0] + ' is' : list.slice(0, -1).join(', ') + ' and ' + list.at(-1) + ' are';
    return named + ' disabled. Enable ' + (list.length === 1 ? 'it' : 'them') + ' on the Agents page.';
  }

  // A default specialist when the coordinator is off: Sculptor's role, else any enabled agent.
  function defaultSpecialist(reg) {
    return reg.withRole('sculptor') ?? reg.enabled.find(agent => !agent.coordinator) ?? null;
  }

  // Which agent a message goes to. One enabled mention goes to that agent. Otherwise the
  // coordinator plans it, or, when the coordinator is disabled, the first mentioned agent or a
  // default specialist. On the Storyboard an unaddressed message goes to the sketch role.
  // A message whose only mentions are disabled agents is not sent.
  function route(text, reg, {preparing = false, resume} = {}) {
    const named = mentions(text, reg);
    const active = named.filter(id => reg.isEnabled(id));
    const disabled = named.filter(id => !reg.isEnabled(id));
    const hint = disabledHint(disabled);
    if (!active.length && disabled.length) return {handle: null, disabled, error: hint};
    if (active.length === 1) return {handle: active[0], disabled, hint};
    if (!named.length && resume && reg.isEnabled(resume)) return {handle: resume, disabled, hint};
    if (preparing && !named.length) {
      const sketch = reg.withRole('sketch-artist');
      if (sketch) return {handle: sketch.id, disabled, hint};
    }
    if (reg.coordinator?.enabled) return {handle: reg.coordinator.id, disabled, hint};
    const handle = active[0] ?? defaultSpecialist(reg)?.id ?? null;
    if (!handle) return {handle: null, disabled, error: reg.view?.error || 'No agent connection is available. Check the connection in Settings.'};
    return {handle, disabled, hint};
  }

  // Mentions offered for "@prefix": enabled agents only.
  function suggestions(prefix, reg) {
    const lower = String(prefix ?? '').toLowerCase();
    return reg.enabled.map(agent => agent.id).filter(id => id.startsWith(lower));
  }

  function slugify(name) {
    const slug = String(name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
    return slug || 'agent';
  }

  function validSlug(id) {
    return SLUG.test(id) && id !== 'developer';
  }

  // `base`, or `base-2`, `base-3`… when taken, kept within 32 characters.
  function uniqueId(base, taken) {
    const used = new Set(taken);
    const stem = slugify(base);
    if (!used.has(stem) && validSlug(stem)) return stem;
    for (let n = 2; ; n++) {
      const suffix = '-' + n;
      const candidate = stem.slice(0, 32 - suffix.length).replace(/-+$/, '') + suffix;
      if (!used.has(candidate)) return candidate;
    }
  }

  function uniqueName(base, taken) {
    const used = new Set([...taken].map(name => name.toLowerCase()));
    if (!used.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) {
      const candidate = base + ' ' + n;
      if (!used.has(candidate.toLowerCase())) return candidate;
    }
  }

  // A custom copy of an agent for the Add form. A built-in becomes a custom agent with the
  // same role; the coordinator's copy becomes a general agent (there is only one coordinator).
  function duplicate(agent, reg) {
    const taken = reg.agents.map(other => other.id);
    const names = reg.agents.map(other => other.name);
    const roles = (reg.view?.roles ?? []).map(role => role.id);
    const role = roles.includes(agent.role) ? agent.role : 'general';
    return {
      id: uniqueId(agent.id + '-copy', taken),
      name: uniqueName(agent.name + ' copy', names),
      description: agent.description ?? '',
      role,
      enabled: true,
      instructions: agent.instructions ?? '',
      tools: [...(agent.tools ?? [])],
      skills: [...(agent.skills ?? [])],
    };
  }

  // The coordinator's "Do the work itself" setting as a select value, and back.
  function soloValue(agent) {
    return agent?.solo === true ? 'on' : agent?.solo === false ? 'off' : 'auto';
  }

  function soloSetting(value) {
    return value === 'on' ? true : value === 'off' ? false : null;
  }

  // What the Agents page says about the coordinator: disabled, working alone, or planning.
  function coordinatorNote(reg) {
    const coordinator = reg.coordinator;
    if (!coordinator) return '';
    if (!coordinator.enabled) {
      return '@' + coordinator.id + ' is disabled, so messages go straight to the agent you mention, or to a default specialist.';
    }
    if (!coordinator.working_solo) return '';
    const specialists = reg.enabled.some(agent => !agent.coordinator && agent.role !== 'critic');
    return '@' + coordinator.id + ' does the work itself' + (specialists ? '' : ' \u2014 no specialists enabled')
      + '. It calls the tools in its own tool list instead of handing work to specialists.';
  }

  // Client-side checks before saving; the backend validates again.
  function validate(draft, reg, {creating = false} = {}) {
    const limits = reg.view?.limits ?? {};
    if (creating) {
      if (!validSlug(draft.id)) return 'Use an ID of lowercase letters, numbers and dashes, starting with a letter or number, up to 32 characters.';
      if (reg.get(draft.id)) return 'An agent with the ID @' + draft.id + ' already exists.';
      if (limits.agents && reg.agents.length >= limits.agents) return 'You can have up to ' + limits.agents + ' agents.';
    }
    const name = String(draft.name ?? '').trim();
    if (!name) return 'Enter a name.';
    if (limits.name && name.length > limits.name) return 'Use a name of up to ' + limits.name + ' characters.';
    if (reg.agents.some(other => other.id !== draft.id && String(other.name).toLowerCase() === name.toLowerCase())) {
      return 'Another agent is already named ' + name + '.';
    }
    if (limits.description && String(draft.description ?? '').length > limits.description) {
      return 'Use a description of up to ' + limits.description + ' characters.';
    }
    const instructions = String(draft.instructions ?? '');
    if (!instructions.trim()) return 'Write the instructions.';
    if (limits.instructions && instructions.length > limits.instructions) {
      return 'Instructions are limited to ' + limits.instructions.toLocaleString('en-US') + ' characters.';
    }
    return '';
  }

  const api = {colorFor, colorRules, registry, alias, mentions, route, suggestions, disabledHint,
    slugify, validSlug, uniqueId, uniqueName, duplicate, validate, soloValue, soloSetting, coordinatorNote,
    DESIGN_ROLES, MENTION};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricAgents = api;
})(typeof window === 'undefined' ? globalThis : window);
