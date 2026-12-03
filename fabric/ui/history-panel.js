// The History panel: the scene's steps as a Git-like log (scene-actions.js keeps them as a tree).
//
// Newest first: the line on screen (the scene now is marked, the steps after it are the ones to
// redo, dimmed), and at each step where another branch starts, one compact row for that branch
// (how many steps, its newest one), which opens to list them. Each step says who made it (You,
// @agent, Blender), what it was and when, with a small picture of the scene after it (taken when
// that scene was on screen) and, opened, what it changed per object. Clicking a step goes to it
// (the steps after it stay, to redo); right-clicking an object a step changed restores that object
// from there, as a new step.
//
// `rows` is plain data, so Node tests load it; `HistoryPanel` draws it: rows are absolutely placed
// and only those in view exist, so thousands of steps scroll in well under a frame.
(function (root) {
  const ROW = 44, BRANCH = 28, CHANGE = 19, OPEN_PAD = 6, OVERSCAN = 6;
  const WHAT = {restored:'restored from an earlier step', removed:'deleted', added:'added', renamed:'renamed', moved:'moved', mesh:'mesh edited', faces:'mesh edited',
    hidden:'hidden', shown:'shown', materials:'materials changed', material:'material changed'};

  function authorOf(point) {
    if (!point) return {kind:'start', text:'Start'};
    if (point.author === 'blender' || /in Blender/i.test(point.label ?? '')) return {kind:'blender', text:'Blender'};
    if (point.agent) return {kind:'agent', text:'@' + point.agent};
    return {kind:'user', text:'You'};
  }

  // The newest `at` in a subtree (a branch's age).
  function newest(children, node) {
    let best = node, stack = [node];
    while (stack.length) {
      const at = stack.pop();
      if ((at.point?.at ?? 0) > (best.point?.at ?? 0)) best = at;
      stack.push(...(children.get(at.id) ?? []));
    }
    return best;
  }
  function subtree(children, node) {
    const out = [], stack = [node];
    while (stack.length) {
      const at = stack.pop();
      out.push(at);
      stack.push(...(children.get(at.id) ?? []));
    }
    return out;
  }

  // The rows the panel lists, newest first. `graph`: scene-actions.js graph(target).
  // `open`: branch rows opened (by id); `expanded`: steps whose changes are shown.
  function rows(graph, {open = new Set(), expanded = new Set(), childrenOf} = {}) {
    const {nodes, line, head} = graph;
    const children = childrenOf ? childrenOf(nodes) : (() => {
      const map = new Map();
      for (const node of nodes.values()) {
        if (node.parent === null || !nodes.has(node.parent)) continue;
        if (!map.has(node.parent)) map.set(node.parent, []);
        map.get(node.parent).push(node);
      }
      return map;
    })();
    const onLine = new Set(line.map(node => node.id));
    const out = [];
    const step = (node, state, depth, branch = null) => {
      const changes = Array.isArray(node.point?.changes) ? node.point.changes : [];
      out.push({kind:'step', id:node.id, state, depth, branch, point:node.point ?? null, author:authorOf(node.point),
        label:node.point ? node.point.label || 'Changed the scene' : 'Before the first change', at:node.point?.at ?? null,
        changes, group:node.point?.group ?? null, open:expanded.has(node.id) && changes.length > 0,
        onDisk:!!(node.scene?.stored && !node.scene?.asset)});
    };
    for (let index = line.length - 1; index >= 0; index--) {
      const node = line[index];
      const others = (children.get(node.id) ?? []).filter(child => !onLine.has(child.id))
        .map(child => ({child, tip:newest(children, child)}))
        .sort((a, b) => (b.tip.point?.at ?? 0) - (a.tip.point?.at ?? 0));
      for (const {child, tip} of others) {
        const id = 'branch:' + child.id;
        const members = subtree(children, child).sort((a, b) => (b.point?.at ?? 0) - (a.point?.at ?? 0));
        out.push({kind:'branch', id, fork:node.id, first:child.id, tip:tip.id, count:members.length, label:tip.point?.label ?? 'Changed the scene',
          author:authorOf(tip.point), at:tip.point?.at ?? null, open:open.has(id)});
        if (open.has(id)) for (const member of members) step(member, 'branch', 1, id);
      }
      step(node, index === head ? 'current' : index > head ? 'future' : 'past', 0);
    }
    return out;
  }

  function heightOf(row) {
    if (row.kind === 'branch') return BRANCH;
    return ROW + (row.open ? row.changes.length * CHANGE + OPEN_PAD : 0);
  }

  // "3:42 PM", or "Nov 24" for an older day.
  function when(at, now = Date.now()) {
    if (!Number.isFinite(at)) return '';
    const date = new Date(at), today = new Date(now);
    try {
      return date.toDateString() === today.toDateString()
        ? date.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'})
        : date.toLocaleDateString([], {month:'short', day:'numeric'});
    } catch { return ''; }
  }

  function describe(change) {
    const what = (change.what ?? []).map(word => WHAT[word] ?? word);
    if (change.what?.[0] === 'renamed' && change.from) what[0] = 'renamed from ' + change.from;
    return what.join(', ') || 'changed';
  }

  const SVG = 'http://www.w3.org/2000/svg';
  function icon(document, paths, className) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    for (const d of paths) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }
  const CHEVRON = ['M6 4l4 4-4 4'];
  const BRANCH_ICON = ['M5 3v10', 'M5 8c0-2 2-3 4-3h2', 'M11 3l2 2-2 2'];

  class HistoryPanel {
    // element: the panel (index.html [data-history-panel]). actions: {graph(), childrenOf(nodes),
    // checkout(id), restoreObject(id, name, replacing = []), menu(anchor, items), close(), thumb(row)}.
    constructor(element, actions) {
      this.element = element;
      this.actions = actions;
      this.document = element.ownerDocument;
      this.list = element.querySelector('[data-history-list]');
      this.spacer = element.querySelector('[data-history-spacer]');
      this.count = element.querySelector('[data-history-count]');
      this.open = new Set();
      this.expanded = new Set();
      this.cursor = null;
      this.rows = [];
      this.offsets = [];
      this.drawn = new Map();
      this.list.addEventListener('scroll', () => this.draw());
      this.list.addEventListener('keydown', event => this.key(event));
      element.querySelector('[data-history-close]')?.addEventListener('click', () => this.actions.close?.());
    }

    get visible() { return !this.element.hidden; }

    // Rebuilds the rows from the history (after any change of it) and redraws those in view.
    update() {
      if (!this.visible) return;
      const graph = this.actions.graph();
      if (!graph) return;
      this.rows = rows(graph, {open:this.open, expanded:this.expanded, childrenOf:this.actions.childrenOf});
      this.offsets = [];
      let top = 0;
      for (const row of this.rows) { this.offsets.push(top); top += heightOf(row); }
      this.spacer.style.height = top + 'px';
      // Every step, the branches' too (a closed branch row stands for its steps).
      const branchRows = this.rows.filter(row => row.kind === 'branch');
      const steps = this.rows.filter(row => row.kind === 'step' && row.state !== 'branch').length + branchRows.reduce((sum, row) => sum + row.count, 0);
      const branches = branchRows.length;
      if (this.count) this.count.textContent = steps + (steps === 1 ? ' step' : ' steps') + (branches ? ' · ' + branches + (branches === 1 ? ' branch' : ' branches') : '');
      if (!this.rows.some(row => row.id === this.cursor)) this.cursor = this.rows.find(row => row.state === 'current')?.id ?? null;
      for (const [key, node] of this.drawn) { node.remove(); this.drawn.delete(key); }
      this.draw();
    }

    // Scrolls the scene on screen into view.
    reveal(id = this.rows.find(row => row.state === 'current')?.id) {
      const index = this.rows.findIndex(row => row.id === id);
      if (index < 0) return;
      const top = this.offsets[index], bottom = top + heightOf(this.rows[index]);
      if (top < this.list.scrollTop) this.list.scrollTop = top;
      else if (bottom > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = bottom - this.list.clientHeight;
    }

    draw() {
      const top = this.list.scrollTop, bottom = top + (this.list.clientHeight || 480);
      let first = 0;
      while (first < this.rows.length - 1 && this.offsets[first + 1] <= top) first++;
      first = Math.max(0, first - OVERSCAN);
      let last = first;
      while (last < this.rows.length && this.offsets[last] < bottom) last++;
      last = Math.min(this.rows.length, last + OVERSCAN);
      const wanted = new Set();
      for (let index = first; index < last; index++) {
        const row = this.rows[index], key = row.kind + ':' + row.id;
        wanted.add(key);
        let node = this.drawn.get(key);
        if (!node) {
          node = this.row(row);
          this.drawn.set(key, node);
          this.list.append(node);
        }
        node.style.transform = 'translateY(' + this.offsets[index] + 'px)';
        node.toggleAttribute('data-cursor', row.id === this.cursor);
      }
      for (const [key, node] of this.drawn) if (!wanted.has(key)) { node.remove(); this.drawn.delete(key); }
    }

    row(row) {
      const document = this.document;
      const item = document.createElement('div');
      item.className = 'history-row';
      item.dataset.kind = row.kind;
      item.dataset.id = row.id;
      item.setAttribute('role', 'option');
      if (row.kind === 'branch') {
        item.setAttribute('aria-expanded', String(row.open));
        item.setAttribute('aria-selected', 'false');
        item.title = 'Another branch: ' + row.count + (row.count === 1 ? ' step' : ' steps') + ' made after going back. Open to see them, or click its newest step to switch to it.';
        const twisty = icon(document, CHEVRON, 'history-twisty');
        const glyph = icon(document, BRANCH_ICON, 'history-branch-icon');
        const text = document.createElement('span');
        text.className = 'history-branch-text';
        text.textContent = row.count + (row.count === 1 ? ' step' : ' steps') + ' on another branch · ' + row.label;
        const tip = document.createElement('button');
        tip.type = 'button';
        tip.className = 'history-switch';
        tip.textContent = 'Switch';
        tip.title = 'Go to this branch\'s newest step';
        tip.onclick = event => { event.stopPropagation(); this.actions.checkout(row.tip); };
        item.append(twisty, glyph, text, tip);
        item.onclick = () => this.toggleBranch(row.id);
        return item;
      }
      item.dataset.state = row.state;
      item.style.setProperty('--depth', String(row.depth));
      item.setAttribute('aria-selected', String(row.state === 'current'));
      if (row.group) item.dataset.group = '';
      const thumb = this.actions.thumb?.(row);
      const picture = document.createElement(thumb ? 'img' : 'span');
      picture.className = 'history-thumb';
      if (thumb) { picture.src = thumb; picture.alt = ''; }
      const body = document.createElement('span');
      body.className = 'history-body';
      const label = document.createElement('span');
      label.className = 'history-label';
      label.textContent = row.label;
      const meta = document.createElement('span');
      meta.className = 'history-meta';
      const who = document.createElement('span');
      who.className = 'history-author';
      who.dataset.author = row.author.kind;
      who.textContent = row.author.text;
      const time = document.createElement('span');
      time.textContent = [when(row.at), row.state === 'current' ? 'now on screen' : row.state === 'future' ? 'undone' : '',
        row.changes.length ? row.changes.length + (row.changes.length === 1 ? ' object' : ' objects') : ''].filter(Boolean).join(' · ');
      meta.append(who, time);
      body.append(label, meta);
      item.append(picture, body);
      if (row.changes.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'history-more';
        more.setAttribute('aria-label', row.open ? 'Hide what changed' : 'Show what changed');
        more.setAttribute('aria-expanded', String(row.open));
        more.append(icon(document, CHEVRON, 'history-twisty'));
        more.onclick = event => { event.stopPropagation(); this.toggle(row.id); };
        item.append(more);
      }
      if (row.open) {
        const changes = document.createElement('ul');
        changes.className = 'history-changes';
        for (const change of row.changes) {
          const entry = document.createElement('li');
          entry.dataset.what = change.what?.[0] ?? 'changed';
          const name = document.createElement('b');
          name.textContent = change.name;
          const what = document.createElement('span');
          what.textContent = describe(change);
          entry.append(name, what);
          entry.title = 'Right-click to restore ' + change.name + ' as it was after this step';
          entry.oncontextmenu = event => {
            event.preventDefault();
            event.stopPropagation();
            this.objectMenu(entry, row, change.name);
          };
          changes.append(entry);
        }
        item.append(changes);
      }
      item.onclick = () => { this.cursor = row.id; if (row.state !== 'current') this.actions.checkout(row.id); };
      item.oncontextmenu = event => {
        event.preventDefault();
        this.cursor = row.id;
        this.actions.menu?.(item, [
          {label:row.state === 'current' ? 'This is the scene on screen' : 'Go to this step', disabled:row.state === 'current', run:() => this.actions.checkout(row.id)},
          ...row.changes.filter(change => change.kind !== 'material').slice(0, 12).map(change => ({label:'Restore ' + change.name + ' from here',
            run:() => this.actions.restoreObject(row.id, change.name)}))]);
      };
      return item;
    }

    // An object a step changed: as it was after that step, or as it was before it (that step's
    // change of just this object undone; for an agent's script, one of its sub-steps).
    // A rename is undone by bringing the old name back from the step before and removing the new
    // one, in one restore: the step before has no object of the new name, so restoring just that
    // name would delete the object.
    objectMenu(anchor, row, name) {
      const parent = row.point?.parent;
      const renamed = (row.point?.changes ?? []).find(change => change.name === name && typeof change.from === 'string' && change.from && change.from !== name);
      const undo = renamed ? () => this.actions.restoreObject(parent, renamed.from, [name]) : () => this.actions.restoreObject(parent, name);
      this.actions.menu?.(anchor, [
        {label:'Restore this object from here', run:() => this.actions.restoreObject(row.id, name)},
        ...(parent ? [{label:'Undo just this object\'s change', run:undo}] : [])]);
    }

    toggle(id) {
      if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id);
      this.update();
    }

    toggleBranch(id) {
      if (this.open.has(id)) this.open.delete(id); else this.open.add(id);
      this.cursor = id;
      this.update();
    }

    key(event) {
      const index = this.rows.findIndex(row => row.id === this.cursor);
      const row = this.rows[index];
      const move = to => {
        if (to < 0 || to >= this.rows.length) return;
        this.cursor = this.rows[to].id;
        this.reveal(this.cursor);
        this.draw();
      };
      if (event.key === 'ArrowDown') move(index + 1);
      else if (event.key === 'ArrowUp') move(index - 1);
      else if (event.key === 'Home') move(0);
      else if (event.key === 'End') move(this.rows.length - 1);
      else if (event.key === 'Enter' || event.key === ' ') {
        if (!row) return;
        if (row.kind === 'branch') this.toggleBranch(row.id);
        else if (row.state !== 'current') this.actions.checkout(row.id);
      } else if (event.key === 'ArrowRight' && row) {
        if (row.kind === 'branch' && !row.open) this.toggleBranch(row.id);
        else if (row.kind === 'step' && row.changes.length && !row.open) this.toggle(row.id);
        else return;
      } else if (event.key === 'ArrowLeft' && row) {
        if (row.kind === 'branch' && row.open) this.toggleBranch(row.id);
        else if (row.kind === 'step' && row.open) this.toggle(row.id);
        else if (row.branch) { this.cursor = row.branch; this.toggleBranch(row.branch); }
        else return;
      } else if (event.key === 'Escape') this.actions.close?.();
      else return;
      event.preventDefault();
    }
  }

  const api = {rows, heightOf, when, describe, authorOf, HistoryPanel, ROW, BRANCH, CHANGE};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricHistoryPanel = api;
})(globalThis);
