// A placeholder for an image or mesh slot whose content is being generated:
// at the slot's final size, a heavily blurred, desaturated copy of the input
// (a part's crop, a reference) or a soft neutral gradient, a CSS-only shimmer
// (static under prefers-reduced-motion) and a stage / elapsed overlay. When
// the result is ready it crossfades into the real image; on an error it turns
// into a muted "Failed" state with Retry where one is possible.
//
// Shared by the progress cards (TRELLIS parts, the component grid, reference
// images, the full-body and face close-up slots) and meant for any other slot
// that waits on a generated image (Recraft drafts): create once per slot, then
// `update` it in place so the crossfade runs. DOM building only, never HTML.
(root => {
  const STATES = ['working', 'ready', 'failed', 'idle'];

  const image = value => value && typeof value.base64 === 'string' && /^image\/(png|jpeg|webp)$/.test(value.mime ?? 'image/png')
    ? {mime: value.mime ?? 'image/png', base64: value.base64} : null;
  const url = value => value ? 'data:' + value.mime + ';base64,' + value.base64 : '';

  // The next state of a slot. `ready` needs something to show (the result,
  // else the input); a failed slot can work again (Retry); a ready slot stays.
  function next(previous, update) {
    const current = {status: 'working', source: null, result: null, label: '', detail: '', retry: false, ...(previous ?? {})};
    const status = STATES.includes(update?.status) ? update.status : current.status;
    const state = {
      ...current,
      source: image(update?.source) ?? current.source,
      result: image(update?.result) ?? current.result,
      label: update?.label ?? current.label,
      detail: update?.detail ?? current.detail,
      retry: status === 'failed' && !!(update?.retry ?? current.retry),
    };
    if (current.status === 'ready' && status !== 'ready') return {...state, status: 'ready', retry: false};
    state.status = status === 'ready' && !state.result && !state.source ? 'idle' : status;
    return state;
  }

  function el(document, tag, className) {
    const node = document.createElement(tag);
    if (className) node.setAttribute('class', className);
    return node;
  }

  // A placeholder node: [data-state] with the blurred source (or gradient),
  // the shimmer, the result image and the overlay.
  function create(document, options = {}) {
    const node = el(document, 'div', 'fabric-placeholder');
    node.setAttribute('role', 'img');
    const blur = el(document, 'img', 'fabric-placeholder-blur');
    blur.setAttribute('alt', '');
    blur.setAttribute('hidden', '');
    const shimmer = el(document, 'div', 'fabric-placeholder-shimmer');
    const result = el(document, 'img', 'fabric-placeholder-result');
    result.setAttribute('alt', '');
    result.setAttribute('hidden', '');
    const overlay = el(document, 'div', 'fabric-placeholder-overlay');
    const label = el(document, 'span', 'fabric-placeholder-label');
    const detail = el(document, 'span', 'fabric-placeholder-detail');
    overlay.append(label, detail);
    node.append(blur, shimmer, result, overlay);
    node.placeholder = {doc: document, blur, shimmer, result, overlay, label, detail, retryButton: null, state: null, shown: null};
    update(node, options);
    return node;
  }

  // Applies a state change in place: images are swapped only when they change,
  // so the result crossfades once (CSS) instead of reloading.
  function update(node, options = {}) {
    const parts = node.placeholder;
    const state = next(parts.state, options);
    const previous = parts.state;
    parts.state = state;
    node.setAttribute('data-state', state.status);
    node.setAttribute('aria-label', [state.label, state.detail].filter(Boolean).join(' · ') || 'Generating');
    if (state.source && state.source.base64 !== previous?.source?.base64) {
      parts.blur.setAttribute('src', url(state.source));
      parts.blur.removeAttribute('hidden');
    }
    node.setAttribute('data-source', state.source ? 'image' : 'gradient');
    const shown = state.status === 'ready' ? state.result ?? state.source : null;
    if (shown && shown.base64 !== parts.shown?.base64) {
      parts.result.setAttribute('src', url(shown));
      parts.result.removeAttribute('hidden');
      parts.shown = shown;
    }
    parts.label.textContent = state.status === 'failed' ? (state.label || 'Failed') : state.label;
    parts.detail.textContent = state.status === 'ready' ? '' : state.detail;
    if (state.retry && !parts.retryButton) {
      const retry = el(parts.doc, 'button', 'fabric-placeholder-retry');
      retry.setAttribute('type', 'button');
      retry.textContent = 'Retry';
      for (const [name, value] of Object.entries(options.retryAttributes ?? {})) retry.setAttribute(name, value);
      parts.overlay.append(retry);
      parts.retryButton = retry;
    } else if (!state.retry && parts.retryButton) {
      parts.retryButton.setAttribute('hidden', '');
    } else if (state.retry && parts.retryButton) {
      parts.retryButton.removeAttribute('hidden');
    }
    return state;
  }

  const api = {next, create, update, STATES};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricPlaceholder = api;
})(typeof window === 'undefined' ? globalThis : window);
