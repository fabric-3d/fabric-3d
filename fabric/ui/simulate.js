// The Animation tab's Simulate list: the scene's physics simulations (from
// each object's `simulations` summary, scene_simulation.py), with their kind,
// frames and state (set up, baked, stale), Bake/Rebake and Clear (viewer
// edits through the history, simulation.rs `panel_edits`) and Play, which
// shows the baked clip on the timeline.
(() => {
  const KINDS = {rigid: 'Rigid bodies', shatter: 'Shatter', cloth: 'Cloth', soft: 'Soft body', spring: 'Spring bones',
    smoke: 'Smoke', fire: 'Fire', fluid: 'Fluid'};
  const STATES = {'set up': 'Set up', baked: 'Baked', stale: 'Stale'};

  // One row per simulation name, merged from every object that carries it.
  function collect(asset) {
    const rows = new Map();
    for (const object of asset?.objects ?? []) {
      for (const row of object?.simulations ?? []) {
        if (row && typeof row.name === 'string' && !rows.has(row.name)) rows.set(row.name, row);
      }
    }
    return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function describe(row) {
    const [start, end] = Array.isArray(row.frames) ? row.frames : [1, 1];
    const kind = KINDS[row.kind] ?? row.kind;
    const state = STATES[row.state] ?? row.state;
    const failed = row.state === 'baked' && row.checks === false;
    return {kind, state, failed, frames: `${start}–${end}`, label: `${row.name} · ${kind} · frames ${start} to ${end} · ${state}${failed ? ', checks failed' : ''}`};
  }

  window.FabricSimulate = class {
    constructor(panel, {run, play}) {
      this.panel = panel;
      this.list = panel.querySelector('[data-simulation-list]');
      this.run = run;
      this.play = play;
      this.rows = [];
      this.working = null;
    }

    // Shows the asset's simulations; `locked` while the scene is busy.
    render(asset, locked, clips = []) {
      this.asset = asset;
      this.rows = collect(asset);
      this.locked = locked;
      this.lastClips = clips;
      this.panel.hidden = !this.rows.length;
      const available = new Set(clips.map(clip => clip.name));
      this.list.replaceChildren(...this.rows.map(row => this.row(row, available)));
    }

    row(row, clips) {
      const info = describe(row);
      const item = document.createElement('li');
      item.className = 'simulation-row';
      item.setAttribute('data-state', row.state);
      if (info.failed) item.setAttribute('data-failed', '');
      item.setAttribute('aria-label', info.label);
      const name = document.createElement('span');
      name.className = 'simulation-name';
      name.textContent = row.name;
      name.title = [info.kind, ...(row.objects ?? [])].join(' · ');
      const meta = document.createElement('span');
      meta.className = 'simulation-meta';
      meta.textContent = `${info.kind} · ${info.frames}`;
      const state = document.createElement('span');
      state.className = 'simulation-state';
      state.textContent = info.failed ? info.state + ' · check' : info.state;
      if (row.exports) state.title = Object.entries(row.exports).map(([format, text]) => format.toUpperCase() + ': ' + text).join('\n');
      const actions = document.createElement('span');
      actions.className = 'simulation-actions';
      const busy = this.working === row.name;
      const button = (text, label, onclick, disabled) => {
        const control = document.createElement('button');
        control.type = 'button';
        control.textContent = text;
        control.setAttribute('aria-label', label);
        control.title = label;
        control.disabled = disabled;
        control.onclick = onclick;
        return control;
      };
      const clip = row.clip ?? row.name;
      const playable = row.state !== 'set up' && clips.has(clip);
      const bakeText = busy && this.op === 'bake' ? 'Baking…' : row.state === 'set up' ? 'Bake' : 'Rebake';
      actions.append(
        button('Play', `Play ${row.name} on the timeline`, () => this.play(clip), !playable || this.locked),
        button(bakeText, `${row.state === 'set up' ? 'Bake' : 'Rebake'} ${row.name}`, () => this.act(row.name, 'bake'), this.locked || !!this.working),
        button(busy && this.op === 'clear' ? 'Clearing…' : 'Clear', `Clear ${row.name}`, () => this.act(row.name, 'clear'), this.locked || !!this.working),
      );
      if (busy) item.setAttribute('aria-busy', 'true');
      item.append(name, meta, state, actions);
      return item;
    }

    async act(name, op) {
      if (this.working || this.locked) return;
      this.working = name;
      this.op = op;
      this.render(this.asset, this.locked, this.lastClips);
      try {
        await this.run(name, op);
      } finally {
        this.working = null;
        this.op = null;
        this.render(this.asset, this.locked, this.lastClips);
      }
    }
  };
  window.FabricSimulate.collect = collect;
  window.FabricSimulate.describe = describe;
})();
