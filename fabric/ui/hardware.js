// "This computer" on the Configuration page: what Fabric detected
// (hardware.rs `hardware_info`), the tier it works to, and the user's
// override ("Treat this computer as: auto / weak / normal / strong"). On a
// weak computer Fabric's own renders, looks and step time limits are cheaper.
// Pictures render on the GPU Blender can use, else on the CPU at 512 px.
// Plain functions, so Node tests can load them.
(root => {
  const TIERS = {weak: 'Weak', normal: 'Normal', strong: 'Strong'};

  // The tier line: the tier, and whether it was detected or chosen.
  function tierText(info) {
    const tier = TIERS[info?.tier] ?? 'Unknown';
    if (!info || info.treat_as === 'auto' || !info.treat_as) return tier + ' (detected)';
    return tier + ' (your choice; detected as ' + (TIERS[info.detected] ?? 'unknown').toLowerCase() + ')';
  }

  // One line per fact Fabric could read; the others are left out.
  function specLines(info) {
    const facts = info?.facts ?? {};
    const lines = [];
    const cpu = [facts.cpu, Number.isFinite(facts.cpu_threads) ? facts.cpu_threads + ' threads' : null].filter(Boolean).join(', ');
    if (cpu) lines.push('Processor: ' + cpu);
    if (Number.isFinite(facts.ram_gb)) {
      lines.push('Memory: ' + facts.ram_gb + ' GB' + (Number.isFinite(facts.ram_free_gb) ? ' (' + facts.ram_free_gb + ' GB free at start)' : ''));
    }
    const gpus = Array.isArray(facts.gpu) ? facts.gpu : [];
    if (gpus.length) lines.push('Graphics: ' + gpus.join('; '));
    else if (info?.probing) lines.push('Graphics: checking…');
    if (Number.isFinite(facts.disk_free_gb)) lines.push('Free space: ' + facts.disk_free_gb + ' GB on the work drive');
    if (facts.os) lines.push('System: ' + facts.os);
    return lines;
  }

  // What the tier means for Fabric's own defaults.
  function defaultsText(info) {
    const d = info?.facts?.defaults;
    if (!d) return '';
    const device = !d.renders_on ? '' : d.renders_on === 'CPU' ? ' on the CPU (no usable GPU)' : ' on ' + d.renders_on;
    return 'Agent pictures ' + d.look_px + ' px at ' + d.render_samples + ' samples' + device
      + (Number.isFinite(info.step_time_s) ? '; Blender step limit ' + info.step_time_s + ' s' : '')
      + '. Agents keep heavier work within this unless you ask for more quality.'
      + (info.gpu_fallback ? ' The GPU stopped rendering this session (' + info.gpu_fallback + '), so pictures use the CPU until Fabric restarts.' : '');
  }

  // Fills the section and handles the override. `elements`: tier, specs,
  // defaults, select, status, and optionally stepTime (its placeholder shows
  // the default limit for this computer).
  function mount(elements, invoke) {
    const show = info => {
      elements.tier.textContent = tierText(info);
      elements.specs.textContent = specLines(info).join('\n');
      elements.defaults.textContent = defaultsText(info);
      elements.select.value = info?.treat_as ?? 'auto';
      if (elements.stepTime && Number.isFinite(info?.step_time_s)) elements.stepTime.placeholder = String(info.step_time_s);
      return info;
    };
    const load = async () => {
      try { return show(await invoke('hardware_info')); }
      catch (error) { elements.status.textContent = String(error); return null; }
    };
    elements.select.onchange = async () => {
      elements.select.disabled = true;
      elements.status.textContent = '';
      try {
        show(await invoke('set_hardware_tier', {treatAs: elements.select.value}));
        elements.status.textContent = 'Saved. New requests use it.';
      } catch (error) {
        elements.status.textContent = String(error);
        await load();
      } finally {
        elements.select.disabled = false;
      }
    };
    return {load, show};
  }

  const api = {tierText, specLines, defaultsText, mount};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricHardware = api;
})(typeof window === 'undefined' ? globalThis : window);
