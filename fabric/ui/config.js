(() => {
  const invoke = window.__TAURI__.core.invoke;
  const dialog = document.getElementById('cloud-config');
  const form = document.getElementById('provider-form');
  const active = document.getElementById('active-provider');
  const status = document.getElementById('config-status');
  const save = form.querySelector('[type=submit]');

  function showConfig(config) {
    active.replaceChildren(new Option('Choose a provider', ''));
    active.options[0].disabled = true;
    for (const provider of config.providers) active.add(new Option(provider.name, provider.name));
    active.value = config.active ?? '';
  }

  document.getElementById('open-config').onclick = async () => {
    setPage(true);
    status.textContent = '';
    try { showConfig(await invoke('cloud_config')); }
    catch (error) { status.textContent = String(error); }
  };
  const config = document.getElementById('open-config');
  const conversations = document.getElementById('open-conversations');
  function setPage(showConfig) {
    dialog.hidden = !showConfig;
    document.querySelectorAll('#fab3d main > .view, #fab3d main > .talk').forEach(panel => panel.hidden = showConfig);
    (showConfig ? config : conversations).setAttribute('aria-current', 'page');
    (showConfig ? conversations : config).removeAttribute('aria-current');
    if (!showConfig) form.elements.key.value = '';
  }
  conversations.onclick = () => setPage(false);
  document.addEventListener('click', event => {
    if (event.target.closest('#fnew, #fthreads button, #focus-prompt')) setPage(false);
  }, true);

  active.onchange = async () => {
    active.disabled = true;
    try {
      showConfig(await invoke('activate_provider', { name: active.value }));
      status.textContent = 'Active provider updated.';
    } catch (error) {
      status.textContent = String(error);
      try { showConfig(await invoke('cloud_config')); } catch {}
    } finally {
      active.disabled = false;
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    const fields = Object.fromEntries(new FormData(form));
    try {
      showConfig(await invoke('add_provider', {
        provider: { name: fields.name, endpoint: fields.endpoint, model: fields.model },
        key: fields.key
      }));
      form.reset();
      active.value = fields.name.trim();
      status.textContent = 'Provider active. Use /ask in chat to send a cloud request.';
    } catch (error) {
      status.textContent = String(error);
    } finally {
      save.disabled = false;
    }
  };
})();
