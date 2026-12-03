// The viewport's transform gizmo: move, rotate and scale the selected object with
// Three.js TransformControls, or Blender-style with the keyboard (G, R, S, then
// the mouse, X Y Z and typed numbers), or by typing exact values in the N panel.
// Each drag, confirmed key transform or typed value is one scene edit to Blender.
// Blender is Z up and the viewport shows the glTF export, which is Y up: a Blender
// point (x, y, z) is drawn at (x, z, -y), so edits convert back with (x, -z, y).
(() => {
  const MODES = {g:'translate', r:'rotate', s:'scale'};
  const LABELS = {translate:'Move', rotate:'Rotate', scale:'Scale'};
  // Blender axis -> the viewport axis it is drawn along.
  const VIEW_AXIS = {x:'X', y:'Z', z:'Y'};
  // Blender axis -> its direction in the viewport, and the viewport component of a scale.
  const AXIS_VECTORS = {x:[1,0,0], y:[0,0,-1], z:[0,1,0]};
  const SCALE_INDEX = {x:0, y:2, z:1};
  const AXES = ['x','y','z'];
  const EPSILON = 1e-7;
  // Shift: a tenth of the pointer's movement. Ctrl: these steps.
  const FINE = .1;
  const ROTATE_STEP = 5*Math.PI/180;
  const SCALE_STEP = .1;
  // A uniform scale started on (or near) the pivot measures from this radius on
  // screen, so a millimetre of mouse is a small change, not a doubling.
  const SCALE_RADIUS = 60;

  const toBlender = ([x,y,z]) => [x, -z, y];
  const toView = ([x,y,z]) => [x, z, -y];
  const clean = value => Math.abs(value) < 1e-12 ? 0 : Number(value.toFixed(9));

  // A world-space change from a drag, as the scene edit that repeats it in Blender.
  // `start` and `end` hold the object's world position and quaternion ([x,y,z,w])
  // and its own scale, all in viewport (Y-up) space. Null when nothing changed.
  function editFromDrag(mode, start, end) {
    if (mode === 'translate') {
      const delta = toBlender(end.position.map((value,i) => value-start.position[i]));
      return delta.some(value => Math.abs(value) > EPSILON) ? {action:'move', delta:delta.map(clean)} : null;
    }
    if (mode === 'rotate') {
      // The world rotation that carries the start orientation to the end: end * inverse(start).
      const [ax,ay,az,aw] = end.quaternion, [bx,by,bz,bw] = [-start.quaternion[0],-start.quaternion[1],-start.quaternion[2],start.quaternion[3]];
      let x = aw*bx+ax*bw+ay*bz-az*by, y = aw*by-ax*bz+ay*bw+az*bx, z = aw*bz+ax*by-ay*bx+az*bw, w = aw*bw-ax*bx-ay*by-az*bz;
      if (w < 0) [x,y,z,w] = [-x,-y,-z,-w];
      const sine = Math.hypot(x,y,z);
      const angle = 2*Math.atan2(sine, w);
      if (angle < EPSILON || sine < 1e-12) return null;
      const axis = toBlender([x/sine, y/sine, z/sine]).map(value => clean(Math.max(-1, Math.min(1, value))));
      return {action:'rotate', axis, angle:clean(angle)};
    }
    if (mode === 'scale') {
      const ratio = end.scale.map((value,i) => value/start.scale[i]);
      if (!ratio.every(Number.isFinite) || ratio.every(value => Math.abs(value-1) < EPSILON)) return null;
      // The object's own axes map like world ones: viewport (x, y, z) scale is Blender (x, z, y).
      return {action:'scale', factor:[ratio[0], ratio[2], ratio[1]].map(clean)};
    }
    return null;
  }

  // What a key does to the gizmo: Blender's G, R and S pick the mode (and start a
  // key transform when the 3D view has the pointer or focus); X, Y and Z restrict
  // to that axis (the same key again clears it); N shows the exact values; Esc
  // cancels a drag, then clears the restriction, then the selection.
  function keyCommand(key, {dragging=false, axis=null}={}) {
    const lower = String(key).toLowerCase();
    if (lower === 'escape') {
      if (dragging) return {type:'cancel'};
      return axis ? {type:'axis', axis:null} : {type:'deselect'};
    }
    if (dragging) return null;
    if (MODES[lower]) return {type:'mode', mode:MODES[lower]};
    if (VIEW_AXIS[lower]) return {type:'axis', axis:axis === lower ? null : lower};
    if (lower === 'n') return {type:'panel'};
    return null;
  }

  // A key during a key transform (G, R or S): {state, action}. X, Y and Z
  // constrain to that world axis, the same key again to the object's own axis,
  // and a third time clears it; Shift+X keeps the other two axes. Digits, '.',
  // '-' and Backspace type an exact value. Enter confirms and Esc cancels.
  function modalKey(state, key, {shift=false}={}) {
    const lower = String(key).toLowerCase();
    if (lower === 'escape') return {state, action:'cancel'};
    if (lower === 'enter') return {state, action:'confirm'};
    if (AXES.includes(lower)) {
      let next;
      if (shift) {
        const again = state.axis === lower && state.exclude;
        next = {...state, axis:again ? null : lower, exclude:!again, space:'global'};
      } else if (state.axis !== lower || state.exclude) next = {...state, axis:lower, exclude:false, space:'global'};
      else if (state.space === 'global') next = {...state, space:'local'};
      else next = {...state, axis:null, exclude:false, space:'global'};
      return {state:next, action:'update'};
    }
    if (/^[0-9]$/.test(lower) || ((lower === '.' || lower === ',') && !state.typed.includes('.'))) {
      return {state:{...state, typed:state.typed+(lower === ',' ? '.' : lower)}, action:'update'};
    }
    if (lower === '-') {
      const typed = state.typed.startsWith('-') ? state.typed.slice(1) : '-'+state.typed;
      return {state:{...state, typed}, action:'update'};
    }
    if (lower === 'backspace') return {state:{...state, typed:state.typed.slice(0,-1)}, action:'update'};
    if (MODES[lower] && MODES[lower] !== state.mode) return {state:{...state, mode:MODES[lower], typed:''}, action:'mode'};
    return {state, action:null};
  }

  // The typed number, or null while nothing usable is typed ('', '-', '.').
  function typedValue(typed) {
    if (!/\d/.test(typed ?? '')) return null;
    const value = Number(typed);
    return Number.isFinite(value) ? value : null;
  }

  // A uniform scale factor from the pointer's distance to the pivot on screen:
  // its distance over the start distance (Blender's S), measured from at least
  // SCALE_RADIUS so a drag that starts on the pivot handle is not a jump.
  function scaleRatio(startDistance, distance, radius = SCALE_RADIUS) {
    const reference = Math.max(startDistance, radius);
    return Math.max(.001, (reference + distance - startDistance)/reference);
  }

  // A move snap step that suits the scene: a tenth of its size's power of ten.
  function moveStep(extent) {
    const size = Number.isFinite(extent) && extent > 0 ? extent : 1;
    return 10 ** (Math.floor(Math.log10(size)) - 1);
  }

  const snap = (value, step) => Math.round(value/step)*step;

  // A short reading of a number for the status line.
  const reading = value => {
    const text = Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(3);
    return text === '-0.000' ? '0.000' : text;
  };

  // Keys typed into a field, or with a modifier held, belong to someone else.
  function ignoresKey(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return true;
    const target = event.target;
    if (target?.closest?.('textarea,input,select,[contenteditable]')) return true;
    return !!(target?.isContentEditable);
  }

  // Which viewport axes the gizmo shows for a Blender axis restriction.
  function axisVisibility(axis) {
    const only = axis ? VIEW_AXIS[axis] : null;
    return {showX:!only || only === 'X', showY:!only || only === 'Y', showZ:!only || only === 'Z'};
  }

  // Why the gizmo may not change the object now, or '' when it may.
  function blockReason(options, object) {
    if (options?.live && !options?.liveEdits) return 'An agent is changing the scene. Wait for it to finish to move objects.';
    if (options?.locked) return 'The scene is updating. Wait for the change to finish.';
    let skinned = false;
    object?.traverse?.(child => { if (child.isSkinnedMesh) skinned = true; });
    if (skinned) return 'Rigged meshes follow their skeleton. Pose them with the joints instead.';
    return '';
  }

  // The object's own (parent-relative) viewport transform as Blender shows it in
  // its N panel: location, XYZ Euler rotation in degrees and scale. Blender's
  // XYZ Euler turns about X, then Y, then Z, which is Three.js order 'ZYX'.
  function blenderValues(THREE, {position, quaternion, scale}) {
    const [x,y,z] = toBlender(position), [qx,qy,qz] = toBlender(quaternion.slice(0,3));
    const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(qx,qy,qz,quaternion[3]).normalize(), 'ZYX');
    return {location:[x,y,z], rotation:[euler.x,euler.y,euler.z].map(angle => angle*180/Math.PI), scale:[scale[0],scale[2],scale[1]]};
  }

  // The inverse: N panel values back to the object's viewport transform.
  function viewValues(THREE, {location, rotation, scale}) {
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation.map(angle => angle*Math.PI/180), 'ZYX'));
    const [qx,qy,qz] = toView([turn.x,turn.y,turn.z]);
    return {position:toView(location), quaternion:[qx,qy,qz,turn.w], scale:[scale[0],scale[2],scale[1]]};
  }

  class TransformGizmo {
    constructor(editor, {document:doc=globalThis.document}={}) {
      const {TransformControls} = globalThis.FabricThree ?? window.FabricThree;
      this.editor = editor;
      this.document = doc;
      this.mode = 'translate';
      this.axis = null;
      this.blocked = '';
      this.drag = null;
      this.modal = null;
      this.pointer = null;
      this.hover = false;
      this.keys = {shift:false, ctrl:false};
      this.controls = new TransformControls(editor.camera, editor.canvas);
      this.controls.setSpace('world');
      this.helper = this.controls.getHelper();
      this.recolor();
      this.enlargeUniformHandle();
      editor.world.add(this.helper);
      this.controls.detach();
      this.controls.addEventListener('change', () => editor.render());
      this.controls.addEventListener('dragging-changed', event => {
        if (editor.controls) editor.controls.enabled = !event.value && !editor.previewCamera;
      });
      this.controls.addEventListener('mouseDown', () => this.begin());
      // A listener that throws inside TransformControls leaves it "dragging"
      // forever (the next drag moves the object without telling Blender), so
      // the end of a drag never throws into it.
      this.controls.addEventListener('mouseUp', () => {
        try { void this.end()?.catch?.(error => console.error('Gizmo edit failed', error)); }
        catch (error) { console.error('Gizmo edit failed', error); }
      });
      this.controls.addEventListener('objectChange', () => this.adjustDrag());
      // Before OrbitControls sees the press: a press on a handle drags the gizmo, not the camera.
      editor.canvas.addEventListener?.('pointerdown', event => {
        this.controls.camera = editor.camera;
        this.track(event);
        if (this.modal) {
          // A key transform ends with a click: left confirms, any other button cancels.
          event.preventDefault?.();
          event.stopImmediatePropagation?.();
          this.finishModal(event.button === 0);
          return;
        }
        if (event.button === 0 && this.controls.enabled && this.controls.object && this.controls.axis !== null && editor.controls) {
          editor.controls.enabled = false;
        }
      }, true);
      editor.canvas.addEventListener?.('pointermove', event => {
        this.controls.camera = editor.camera;
        this.track(event);
      }, true);
      editor.canvas.addEventListener?.('pointerenter', () => { this.hover = true; });
      editor.canvas.addEventListener?.('pointerleave', () => { this.hover = false; });
      // The right click that cancels a key transform opens no menu.
      editor.canvas.addEventListener?.('contextmenu', event => {
        if (!this.modal && !this.recent) return;
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
      }, true);
      // A key transform follows the pointer anywhere on the page, button or not.
      globalThis.addEventListener?.('pointermove', event => { if (this.modal) this.track(event); }, true);
      globalThis.addEventListener?.('keydown', event => this.modalKeyEvent(event, true), true);
      globalThis.addEventListener?.('keyup', event => this.modalKeyEvent(event, false), true);
      doc?.addEventListener?.('keydown', event => this.key(event));
      this.toolbar = doc?.querySelector?.('[data-transform-tools]') ?? null;
      for (const button of this.toolbar?.querySelectorAll('[data-transform-mode]') ?? []) {
        button.addEventListener('click', () => this.setMode(button.dataset.transformMode));
      }
      this.status = doc?.querySelector?.('[data-transform-status]') ?? null;
      this.panel = doc?.querySelector?.('[data-transform-panel]') ?? null;
      this.panelToggle = doc?.querySelector?.('[data-transform-panel-toggle]') ?? null;
      this.panelToggle?.addEventListener('click', () => this.togglePanel());
      this.panel?.addEventListener('submit', event => event.preventDefault());
      for (const input of this.panel?.querySelectorAll('[data-transform-field]') ?? []) {
        input.addEventListener('change', () => this.commitField(input.dataset.transformField, Number(input.dataset.index), input.value));
        input.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.refreshPanel(true); input.blur(); }
        });
      }
      this.applyAxis();
    }

    // Blender colours its axes X red, Y green, Z blue. The viewport's up axis (its Y) is
    // Blender's Z, so swap green and blue on the handles to keep Blender's colours.
    recolor() {
      const seen = new Set();
      this.helper.traverse(object => {
        for (const material of [object.material].flat().filter(Boolean)) {
          if (seen.has(material) || !material.color) continue;
          seen.add(material);
          const {r,g,b} = material.color;
          if (g > .5 && r < .5 && b < .5) material.color.setRGB(r,b,g);
          else if (b > .5 && r < .5 && g < .5) material.color.setRGB(r,b,g);
        }
      });
    }

    // The scale gizmo's centre cube scales all axes together. Stock it is a
    // tenth of the gizmo; make it, and the area that picks it, easy to grab.
    enlargeUniformHandle() {
      const root = this.controls._gizmo;
      for (const [group, factor] of [[root?.gizmo?.scale, 2.4], [root?.picker?.scale, 1.7]]) {
        group?.traverse?.(object => {
          if (object.name !== 'XYZ' || !object.geometry) return;
          object.geometry = object.geometry.clone();
          object.geometry.scale(factor, factor, factor);
        });
      }
    }

    get object() { return this.controls.object ?? null; }

    // True while a press belongs to the gizmo, so a click on a handle does not reselect.
    consumes() {
      return !!this.modal || !!this.recent
        || !!(this.controls.enabled && this.controls.object && (this.controls.dragging || this.controls.axis !== null));
    }

    findObject(name) {
      let found = null;
      this.editor.model?.traverse(object => {
        if (!found && object.userData.fabricMeshNode && (object.userData.fabricNode || object.name) === name) found = object;
      });
      return found;
    }

    // Follows the viewport: one selected object in the 3D editor gets the gizmo.
    sync() {
      const {editor} = this, options = editor.options;
      // Edit Mode (edit-mode.js) moves vertices with its own handles; the object's gizmo rests.
      if (editor.editMode?.active) {
        if (this.drag) this.cancel();
        if (this.controls.object) this.controls.detach();
        this.helper.visible = false;
        this.refreshPanel();
        return;
      }
      const eligible = !editor.panel?.hidden && options && !options.animation && options.display !== 'Skeleton'
        && !editor.previewCamera && options.selection?.length === 1;
      const object = eligible ? this.findObject(options.selection[0]) : null;
      if (this.drag && this.drag.object !== object) this.cancel();
      this.controls.camera = editor.camera;
      if (object && this.controls.object !== object) this.controls.attach(object);
      else if (!object && this.controls.object) this.controls.detach();
      this.name = object ? options.selection[0] : null;
      this.blocked = object ? blockReason(options, object) : '';
      if (this.blocked && this.drag) this.cancel();
      this.controls.enabled = !this.blocked && !this.modal;
      this.helper.visible = !!object && !this.modal;
      this.syncToolbar();
      this.refreshPanel();
    }

    hide() {
      this.cancel();
      this.controls.detach();
      this.name = null;
      this.syncToolbar();
      this.refreshPanel();
    }

    syncToolbar() {
      // The block reason is the canvas tooltip while a selected object cannot move.
      if (this.editor.canvas) this.editor.canvas.title = this.controls.object ? this.blocked : '';
      const toolbar = this.toolbar;
      if (!toolbar) return;
      toolbar.hidden = !this.controls.object;
      toolbar.title = this.blocked
        || 'G move · R rotate · S scale (then move the mouse, X Y Z axis, type a number, click or Enter) · N exact values · Shift fine · Ctrl snap · Esc cancel';
      for (const button of toolbar.querySelectorAll('[data-transform-mode]')) {
        button.setAttribute('aria-pressed', String(button.dataset.transformMode === this.mode));
        button.disabled = !!this.blocked;
        const key = {translate:'G', rotate:'R', scale:'S'}[button.dataset.transformMode];
        button.title = this.blocked || `${LABELS[button.dataset.transformMode]} (${key})`;
      }
      const note = toolbar.querySelector('[data-transform-note]');
      if (note) {
        note.hidden = !this.blocked && !this.axis;
        note.textContent = this.blocked ? 'Locked' : this.axis ? this.axis.toUpperCase()+' only' : '';
        note.title = this.blocked;
      }
    }

    setMode(mode) {
      if (!LABELS[mode] || this.drag) return;
      this.mode = mode;
      this.axis = null;
      this.controls.setMode(mode);
      this.applyAxis();
      this.syncToolbar();
      this.editor.render();
    }

    setAxis(axis) {
      if (this.drag) return;
      this.axis = axis;
      this.applyAxis();
      this.syncToolbar();
      this.editor.render();
    }

    applyAxis() {
      Object.assign(this.controls, axisVisibility(this.axis));
    }

    // Does the 3D view have the pointer or the keyboard focus?
    viewFocused() {
      if (this.hover) return true;
      const active = this.document?.activeElement;
      return !!(active && active !== this.document?.body
        && (active === this.editor.canvas || this.editor.panel?.contains?.(active)));
    }

    key(event) {
      // A viewport on another page (no layout box) takes no keys.
      if (this.modal || this.editor.panel?.hidden || this.editor.canvas?.offsetParent === null || ignoresKey(event)) return;
      if (this.document?.querySelector?.('dialog[open]')) return;
      const command = keyCommand(event.key, {dragging:!!this.drag, axis:this.axis});
      if (!command) return;
      // N works whenever its button shows: an object selected (any tool) or Edit Mode,
      // even with no transform tool and so no gizmo attached.
      if (command.type === 'panel' && !this.controls.object && !this.editor.editMode?.active) return;
      if (command.type !== 'panel' && !this.controls.object) return;
      if (command.type === 'panel') {
        if (!this.panel) return;
        event.preventDefault();
        event.stopPropagation();
        this.togglePanel();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (command.type === 'mode') {
        // In the 3D view, G, R and S start a key transform, as in Blender.
        if (!this.blocked && this.viewFocused()) this.startModal(command.mode);
        else this.setMode(command.mode);
      }
      else if (command.type === 'axis') this.setAxis(command.axis);
      else if (command.type === 'cancel') this.cancel();
      else if (command.type === 'deselect') this.editor.onMesh?.(null, false);
    }

    snapshot(object) {
      const {THREE} = this.editor;
      object.updateMatrixWorld(true);
      return {
        position:object.getWorldPosition(new THREE.Vector3()).toArray(),
        quaternion:object.getWorldQuaternion(new THREE.Quaternion()).toArray(),
        scale:object.scale.toArray(),
        local:{position:object.position.clone(), quaternion:object.quaternion.clone(), scale:object.scale.clone()},
      };
    }

    // Where the pointer is, in canvas pixels.
    track(event) {
      if (!Number.isFinite(event?.clientX)) return;
      const box = this.editor.canvas?.getBoundingClientRect?.() ?? {left:0, top:0};
      this.pointer = {x:event.clientX - box.left, y:event.clientY - box.top};
      if (this.modal) this.modalPointer(this.pointer.x, this.pointer.y, {shift:!!event.shiftKey, ctrl:!!(event.ctrlKey || event.metaKey)});
      else if (this.drag) Object.assign(this.keys, {shift:!!event.shiftKey, ctrl:!!(event.ctrlKey || event.metaKey)});
    }

    size() {
      const canvas = this.editor.canvas;
      return {width:canvas?.clientWidth || 1, height:canvas?.clientHeight || 1};
    }

    // A world point (THREE.Vector3) in canvas pixels.
    screen(point) {
      const {width, height} = this.size();
      const ndc = point.clone().project(this.editor.camera);
      return {x:(ndc.x+1)/2*width, y:(1-ndc.y)/2*height};
    }

    ray(pixel) {
      const {THREE, camera} = this.editor;
      const {width, height} = this.size();
      this.raycaster ??= new THREE.Raycaster();
      this.raycaster.setFromCamera(new THREE.Vector2(pixel.x/width*2-1, 1-pixel.y/height*2), camera);
      return this.raycaster.ray;
    }

    begin() {
      const object = this.controls.object;
      if (!object || this.blocked || this.modal) return;
      const start = this.snapshot(object);
      const pivot = this.screen(new this.editor.THREE.Vector3(...start.position));
      const pointer = this.pointer ?? pivot;
      this.drag = {object, name:this.name, mode:this.mode, start, axis:this.controls.axis,
        pivot, pointer:{...pointer}, last:{...pointer}, effective:{...pointer},
        raw:{position:object.position.clone(), quaternion:object.quaternion.clone(), scale:object.scale.clone()},
        fine:{position:object.position.clone(), quaternion:object.quaternion.clone(), scale:object.scale.clone()}};
      this.showStatus();
    }

    // TransformControls has just moved the object to follow the pointer. Shift
    // makes that movement a tenth as large, Ctrl snaps the change to steps, and
    // the centre cube of the scale gizmo scales by the pointer's distance to the
    // pivot on screen instead of the stock, far too sensitive, ratio.
    adjustDrag() {
      const drag = this.drag;
      if (!drag || this.modal || drag.object !== this.controls.object) return;
      const {THREE} = this.editor, object = drag.object, {shift, ctrl} = this.keys;
      const pointer = this.pointer ?? drag.last;
      const step = shift ? FINE : 1;
      drag.effective = {x:drag.effective.x + (pointer.x-drag.last.x)*step, y:drag.effective.y + (pointer.y-drag.last.y)*step};
      drag.last = {...pointer};
      const raw = {position:object.position.clone(), quaternion:object.quaternion.clone(), scale:object.scale.clone()};
      const start = drag.start.local;
      if (drag.mode === 'scale' && drag.axis === 'XYZ') {
        const from = Math.hypot(drag.pointer.x-drag.pivot.x, drag.pointer.y-drag.pivot.y);
        const to = Math.hypot(drag.effective.x-drag.pivot.x, drag.effective.y-drag.pivot.y);
        let ratio = scaleRatio(from, to);
        if (ctrl) ratio = Math.max(SCALE_STEP, snap(ratio, SCALE_STEP));
        object.scale.copy(start.scale).multiplyScalar(ratio);
      } else {
        // The fine value follows the stock one by the step of each change.
        const fine = drag.fine;
        fine.position.addScaledVector(raw.position.clone().sub(drag.raw.position), step);
        fine.scale.addScaledVector(raw.scale.clone().sub(drag.raw.scale), step);
        const change = raw.quaternion.clone().multiply(drag.raw.quaternion.clone().invert());
        fine.quaternion.premultiply(new THREE.Quaternion().slerp(change, step)).normalize();
        object.position.copy(fine.position);
        object.quaternion.copy(fine.quaternion);
        object.scale.copy(fine.scale);
        if (ctrl) this.snapObject(drag);
      }
      drag.raw = raw;
      object.updateMatrixWorld(true);
      this.showStatus();
    }

    // Ctrl: the drag's change in whole steps (Blender units, 5°, or 10%).
    snapObject(drag) {
      const {THREE} = this.editor, object = drag.object, start = drag.start;
      object.updateMatrixWorld(true);
      if (drag.mode === 'translate') {
        const unit = moveStep(this.editor.extent);
        const now = object.getWorldPosition(new THREE.Vector3()).toArray();
        const delta = toBlender(now.map((value,i) => value-start.position[i])).map(value => snap(value, unit));
        this.placeWorld(object, new THREE.Vector3(...start.position).add(new THREE.Vector3(...toView(delta))));
      } else if (drag.mode === 'rotate') {
        const now = object.getWorldQuaternion(new THREE.Quaternion());
        const change = now.multiply(new THREE.Quaternion(...start.quaternion).invert());
        const angle = 2*Math.acos(Math.min(1, Math.abs(change.w)));
        if (angle < EPSILON) return;
        const sign = change.w < 0 ? -1 : 1;
        const axis = new THREE.Vector3(change.x*sign, change.y*sign, change.z*sign).normalize();
        this.turnWorld(object, start, axis, snap(angle, ROTATE_STEP));
      } else {
        const base = start.local.scale;
        object.scale.set(...['x','y','z'].map(key => base[key]*Math.max(SCALE_STEP, snap(object.scale[key]/base[key], SCALE_STEP))));
      }
    }

    // Puts the object's origin at a world point.
    placeWorld(object, point) {
      object.position.copy(object.parent ? object.parent.worldToLocal(point.clone()) : point);
      object.updateMatrixWorld(true);
    }

    // The start orientation turned by `angle` about a world axis.
    turnWorld(object, start, axis, angle) {
      const {THREE} = this.editor;
      const world = new THREE.Quaternion().setFromAxisAngle(axis, angle).multiply(new THREE.Quaternion(...start.quaternion));
      const parent = object.parent ? object.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      object.quaternion.copy(parent.invert().multiply(world)).normalize();
      object.updateMatrixWorld(true);
    }

    restore(object, {local}) {
      object.position.copy(local.position);
      object.quaternion.copy(local.quaternion);
      object.scale.copy(local.scale);
      object.updateMatrixWorld(true);
      this.editor.render();
    }

    // Esc mid-drag: put the object back and end the drag without an edit.
    cancel() {
      if (this.modal) return this.finishModal(false);
      const drag = this.drag;
      if (!drag) return;
      this.drag = null;
      this.restore(drag.object, drag.start);
      if (this.controls.dragging) this.controls.pointerUp(null);
      if (this.editor.controls) this.editor.controls.enabled = !this.editor.previewCamera;
      this.showStatus();
    }

    // One drag is one edit. The app shows it at once and saves it to Blender with the
    // other moves of the next pause (move-queue.js); a refused edit puts the object back.
    end() {
      const drag = this.drag;
      this.drag = null;
      this.showStatus();
      if (!drag) return null;
      return this.commit(drag);
    }

    // Sends one finished change of `object` (from `start`) as its edit. `now`: save
    // it to Blender at once instead of after the pause (a typed or key transform).
    commit({object, name, mode, start}, {now = false} = {}) {
      const end = this.snapshot(object);
      const edit = editFromDrag(mode, start, end);
      this.refreshPanel();
      if (!edit) return null;
      // The object's own (parent-relative) transforms around the drag, to show or restore it later.
      const local = ({local:{position, quaternion, scale}}) => ({position:position.toArray(), quaternion:quaternion.toArray(), scale:scale.toArray()});
      let answer;
      try {
        answer = this.editor.onTransform?.(name, edit, {before:local(start), after:local(end)}, {now})
          ?? 'Transform edits are unavailable.';
      } catch (error) {
        console.error('Could not save the transform', error);
        answer = 'Could not save the transform. '+(error?.message ?? error);
      }
      return Promise.resolve(answer).then(error => {
        if (error && object.parent) this.restore(object, start);
        this.refreshPanel();
        return {edit, error:error || null};
      });
    }

    // ---- Key transforms (G, R, S) ---------------------------------------------

    startModal(mode) {
      const object = this.controls.object;
      if (!object || this.blocked || this.drag || this.modal || !LABELS[mode]) return false;
      if (this.mode !== mode) this.setMode(mode);
      const {THREE} = this.editor;
      const start = this.snapshot(object);
      const pivot = this.screen(new THREE.Vector3(...start.position));
      const {width, height} = this.size();
      const pointer = this.pointer ?? {x:width/2, y:height/2};
      this.drag = {object, name:this.name, mode, start};
      this.modal = {mode, axis:null, exclude:false, space:'global', typed:'', object, name:this.name, start, pivot,
        pointer:{...pointer}, last:{...pointer}, effective:{...pointer}, angle:0, shift:false, ctrl:false};
      this.controls.enabled = false;
      this.helper.visible = false;
      if (this.editor.controls) this.editor.controls.enabled = false;
      this.applyModal();
      return true;
    }

    // The pointer moved during a key transform (canvas pixels).
    modalPointer(x, y, {shift = this.modal?.shift, ctrl = this.modal?.ctrl} = {}) {
      const modal = this.modal;
      if (!modal) return;
      const step = shift ? FINE : 1;
      const before = modal.effective;
      modal.effective = {x:before.x + (x-modal.last.x)*step, y:before.y + (y-modal.last.y)*step};
      modal.last = {x, y};
      modal.shift = !!shift;
      modal.ctrl = !!ctrl;
      if (modal.mode === 'rotate') {
        // Screen angle about the pivot, y up, added up so a full circle is a full turn.
        const a = [before.x-modal.pivot.x, modal.pivot.y-before.y], b = [modal.effective.x-modal.pivot.x, modal.pivot.y-modal.effective.y];
        if (Math.hypot(...a) > 1e-6 && Math.hypot(...b) > 1e-6) modal.angle += Math.atan2(a[0]*b[1]-a[1]*b[0], a[0]*b[0]+a[1]*b[1]);
      }
      this.applyModal();
    }

    // Keys while a key transform runs go to it first (capture phase), and none
    // reach the app's own shortcuts (H hide, Delete, Ctrl+Z…) until it ends.
    modalKeyEvent(event, down) {
      const modal = this.modal;
      if (!modal) return;
      if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Meta') {
        modal.shift = !!event.shiftKey;
        modal.ctrl = !!(event.ctrlKey || event.metaKey);
        this.applyModal();
        return;
      }
      if (!down) return;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.code === 'NumpadEnter' ? 'Enter' : event.key;
      const {state, action} = modalKey(modal, key, {shift:!!event.shiftKey});
      this.modalCommand(state, action);
    }

    // Applies one modalKey result.
    modalCommand(state, action) {
      const modal = this.modal;
      if (!modal || !action) return;
      if (action === 'cancel') return this.finishModal(false);
      if (action === 'confirm') return this.finishModal(true);
      if (action === 'mode') {
        // Switching G, R, S mid-transform starts the new one from the original transform.
        this.restore(modal.object, modal.start);
        Object.assign(modal, {mode:state.mode, axis:null, exclude:false, space:'global', typed:'', angle:0,
          pointer:{...modal.last}, effective:{...modal.last}});
        this.drag.mode = state.mode;
        this.mode = state.mode;
        this.controls.setMode(state.mode);
        this.syncToolbar();
      } else Object.assign(modal, {axis:state.axis, exclude:state.exclude, space:state.space, typed:state.typed});
      this.applyModal();
    }

    // The constrained direction in the viewport for a Blender axis: the world axis, or the object's own.
    direction(axis, space, start) {
      const {THREE} = this.editor;
      const vector = new THREE.Vector3(...AXIS_VECTORS[axis]);
      if (space === 'local') vector.applyQuaternion(new THREE.Quaternion(...start.quaternion));
      return vector.normalize();
    }

    // The point under `pixel` on a plane through `origin` with `normal`, or null.
    onPlane(pixel, origin, normal) {
      const {THREE} = this.editor;
      return this.ray(pixel).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin), new THREE.Vector3());
    }

    // How far along the line (origin, direction) the point nearest the pointer's ray is.
    alongLine(pixel, origin, direction) {
      const ray = this.ray(pixel);
      const w = origin.clone().sub(ray.origin);
      const b = direction.dot(ray.direction), d = direction.dot(w), e = ray.direction.dot(w);
      const denominator = 1 - b*b;
      if (denominator < 1e-6) return null;
      return (b*e - d)/denominator;
    }

    viewNormal(origin) {
      const {THREE, camera} = this.editor;
      return camera.isOrthographicCamera ? camera.getWorldDirection(new THREE.Vector3()).negate()
        : camera.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
    }

    // Puts the object where the key transform says, from its start transform.
    applyModal() {
      const modal = this.modal;
      if (!modal) return;
      const {THREE} = this.editor;
      const {object, start} = modal;
      this.restore(object, start);
      const origin = new THREE.Vector3(...start.position);
      const typed = typedValue(modal.typed);
      const axis = modal.axis, exclude = modal.exclude;
      let text;
      if (modal.mode === 'translate') {
        let delta = new THREE.Vector3(), amount = null;
        const along = axis && !exclude ? this.direction(axis, modal.space, start) : null;
        if (typed !== null) {
          // A typed distance is along the constraint, or Blender X without one.
          const direction = along ?? this.direction(exclude ? AXES.find(other => other !== axis) : 'x', modal.space, start);
          delta = direction.multiplyScalar(typed);
          amount = typed;
        } else if (along) {
          const from = this.alongLine(modal.pointer, origin, along), to = this.alongLine(modal.effective, origin, along);
          amount = from === null || to === null ? 0 : to - from;
          if (modal.ctrl) amount = snap(amount, moveStep(this.editor.extent));
          delta = along.clone().multiplyScalar(amount);
        } else {
          const normal = exclude ? this.direction(axis, modal.space, start) : this.viewNormal(origin);
          let from = this.onPlane(modal.pointer, origin, normal), to = this.onPlane(modal.effective, origin, normal);
          if (!from || !to) {
            // Edge-on plane: move in the view plane instead.
            const facing = this.viewNormal(origin);
            from = this.onPlane(modal.pointer, origin, facing); to = this.onPlane(modal.effective, origin, facing);
          }
          if (from && to) delta = to.sub(from);
          if (exclude) delta.projectOnPlane(normal);
          if (modal.ctrl) {
            const unit = moveStep(this.editor.extent);
            delta = new THREE.Vector3(...toView(toBlender(delta.toArray()).map(value => snap(value, unit))));
          }
        }
        this.placeWorld(object, origin.clone().add(delta));
        const [x, y, z] = toBlender(delta.toArray());
        text = amount !== null && along ? reading(amount) : `X ${reading(x)}  Y ${reading(y)}  Z ${reading(z)}`;
      } else if (modal.mode === 'rotate') {
        const turnAxis = axis ? this.direction(axis, modal.space, start) : this.viewNormal(origin);
        // A counter-clockwise turn on screen turns about an axis that points at the viewer.
        const facing = turnAxis.dot(this.viewNormal(origin)) >= 0 ? 1 : -1;
        let angle = typed !== null ? typed*Math.PI/180 : modal.angle*facing;
        if (modal.ctrl && typed === null) angle = snap(angle, ROTATE_STEP);
        this.turnWorld(object, start, turnAxis, angle);
        text = `${reading(angle*180/Math.PI)}°`;
      } else {
        let ratio;
        if (typed !== null) ratio = Math.max(.001, typed);
        else {
          const from = Math.hypot(modal.pointer.x-modal.pivot.x, modal.pointer.y-modal.pivot.y);
          const to = Math.hypot(modal.effective.x-modal.pivot.x, modal.effective.y-modal.pivot.y);
          ratio = scaleRatio(from, to);
          if (modal.ctrl) ratio = Math.max(SCALE_STEP, snap(ratio, SCALE_STEP));
        }
        // An axis scales along the object's own axis (a world axis on a turned object would shear it).
        const factors = [1,1,1];
        for (const name of AXES) if (!axis || (exclude ? name !== axis : name === axis)) factors[SCALE_INDEX[name]] = ratio;
        object.scale.set(start.local.scale.x*factors[0], start.local.scale.y*factors[1], start.local.scale.z*factors[2]);
        object.updateMatrixWorld(true);
        text = `×${reading(ratio)}`;
      }
      const constraint = !axis ? '' : (exclude ? 'not '+axis.toUpperCase() : axis.toUpperCase()+(modal.space === 'local' ? ' local' : ''));
      modal.text = [LABELS[modal.mode], constraint, modal.typed ? `[${modal.typed}]` : text].filter(Boolean).join(' · ');
      this.showStatus();
      this.editor.render();
    }

    // Left click or Enter confirms (one edit, saved at once); right click or Esc puts the object back.
    finishModal(confirm) {
      const modal = this.modal;
      if (!modal) return null;
      this.modal = null;
      this.drag = null;
      // The click that ended it must not also select or orbit: the gizmo keeps the
      // press until it is released (rig-editor.js asks consumes()).
      this.recent = true;
      const release = () => setTimeout(() => { this.recent = false; }, 0);
      if (globalThis.addEventListener) globalThis.addEventListener('pointerup', release, {capture:true, once:true});
      setTimeout(() => { this.recent = false; }, 1500)?.unref?.();
      this.controls.enabled = !this.blocked;
      this.helper.visible = !!this.controls.object;
      if (this.editor.controls) this.editor.controls.enabled = !this.editor.previewCamera;
      this.showStatus();
      if (!confirm) {
        this.restore(modal.object, modal.start);
        this.refreshPanel();
        return null;
      }
      return this.commit({object:modal.object, name:modal.name, mode:modal.mode, start:modal.start}, {now:true});
    }

    // The small line over the viewport while something is being transformed.
    showStatus() {
      const status = this.status;
      if (!status) return;
      let text = '';
      // The keys (confirm, cancel, Shift, Ctrl) are in the key hints under the viewport (key-hints.js).
      if (this.modal) text = this.modal.text;
      else if (this.drag) {
        const object = this.drag.object, start = this.drag.start, end = this.snapshot(object);
        if (this.drag.mode === 'translate') {
          const delta = toBlender(end.position.map((value,i) => value-start.position[i]));
          text = `Move · X ${reading(delta[0])}  Y ${reading(delta[1])}  Z ${reading(delta[2])}`;
        } else if (this.drag.mode === 'rotate') {
          const edit = editFromDrag('rotate', start, end);
          text = `Rotate · ${reading(edit ? edit.angle*180/Math.PI : 0)}°`;
        } else {
          // Viewport (x, y, z) scale is Blender (x, z, y).
          const ratio = end.scale.map((value,i) => value/start.scale[i]), [x, y, z] = [ratio[0], ratio[2], ratio[1]];
          text = Math.abs(x-y) < 1e-6 && Math.abs(y-z) < 1e-6 ? `Scale · ×${reading(x)}` : `Scale · X ×${reading(x)}  Y ×${reading(y)}  Z ×${reading(z)}`;
        }
      }
      status.hidden = !text;
      status.textContent = text;
    }

    // ---- Exact values (N) -----------------------------------------------------

    togglePanel(open = this.panel?.hidden) {
      if (!this.panel) return;
      this.panelOpen = !!open;
      this.panelToggle?.setAttribute('aria-pressed', String(this.panelOpen));
      this.refreshPanel(true);
    }

    // The selected object's values in Blender's terms; a field being typed in keeps its text.
    refreshPanel(all = false) {
      const panel = this.panel;
      if (!panel) return;
      const editMode = !!this.editor.editMode?.active;
      const editing = editMode ? this.editor.editMode.median() : undefined;
      if (editMode && !editing) {
        // Edit Mode with nothing selected: the panel still opens on N and says so.
        panel.hidden = !this.panelOpen;
        if (this.panelToggle) this.panelToggle.hidden = false;
        if (panel.hidden) return;
        for (const input of panel.querySelectorAll('[data-transform-field]')) { input.disabled = true; input.value = ''; }
        const name = panel.querySelector('[data-transform-name]');
        if (name) name.textContent = 'No vertices selected';
        return;
      }
      if (editing) {
        // Edit Mode: the selection's median, like Blender's N panel.
        panel.hidden = !this.panelOpen;
        if (this.panelToggle) this.panelToggle.hidden = false;
        if (panel.hidden) return;
        const location = toBlender(editing.world.toArray());
        const active = this.document?.activeElement;
        for (const input of panel.querySelectorAll('[data-transform-field]')) {
          const median = input.dataset.transformField === 'location';
          input.disabled = !median;
          if (!median || (!all && input === active)) continue;
          input.value = String(Number(location[Number(input.dataset.index)].toFixed(4)) || 0);
        }
        const name = panel.querySelector('[data-transform-name]');
        if (name) name.textContent = 'Median · ' + editing.count.toLocaleString('en-US') + ' vertices';
        return;
      }
      const object = this.controls.object;
      panel.hidden = !this.panelOpen || !object;
      if (this.panelToggle) this.panelToggle.hidden = !object;
      if (panel.hidden) return;
      const {THREE} = this.editor;
      const values = blenderValues(THREE, {position:object.position.toArray(), quaternion:object.quaternion.toArray(), scale:object.scale.toArray()});
      const active = this.document?.activeElement;
      for (const input of panel.querySelectorAll('[data-transform-field]')) {
        input.disabled = !!this.blocked;
        if (!all && input === active) continue;
        const value = values[input.dataset.transformField][Number(input.dataset.index)];
        const digits = input.dataset.transformField === 'rotation' ? 2 : 4;
        input.value = String(Number(value.toFixed(digits)) || 0);
      }
      const name = panel.querySelector('[data-transform-name]');
      if (name) name.textContent = this.name ?? '';
    }

    // A typed value: the object takes it at once and it is saved to Blender as one edit.
    commitField(group, index, text) {
      const object = this.controls.object;
      const value = Number(String(text).replace(',', '.'));
      const editMode = this.editor.editMode;
      if (editMode?.active) {
        const median = editMode.median();
        if (group !== 'location' || !median || !Number.isFinite(value) || editMode.modal) { this.refreshPanel(true); return null; }
        const location = toBlender(median.world.toArray());
        location[index] = value;
        const edit = editMode.setMedian(location);
        this.refreshPanel(true);
        return edit;
      }
      if (!object || this.blocked || this.drag || this.modal || !Number.isFinite(value) || !['location','rotation','scale'].includes(group)) {
        this.refreshPanel(true);
        return null;
      }
      if (group === 'scale' && Math.abs(value) < .001) {
        this.refreshPanel(true);
        return null;
      }
      const {THREE} = this.editor;
      const start = this.snapshot(object);
      const values = blenderValues(THREE, {position:object.position.toArray(), quaternion:object.quaternion.toArray(), scale:object.scale.toArray()});
      values[group][index] = value;
      const local = viewValues(THREE, values);
      if (group === 'location') object.position.fromArray(local.position);
      else if (group === 'rotation') object.quaternion.fromArray(local.quaternion).normalize();
      else object.scale.fromArray(local.scale);
      object.updateMatrixWorld(true);
      this.editor.render();
      const mode = {location:'translate', rotation:'rotate', scale:'scale'}[group];
      return this.commit({object, name:this.name, mode, start}, {now:true});
    }
  }

  const gizmo = {TransformGizmo, editFromDrag, keyCommand, modalKey, typedValue, scaleRatio, moveStep, ignoresKey, axisVisibility,
    blockReason, toBlender, toView, blenderValues, viewValues};
  if (typeof module !== 'undefined' && module.exports) module.exports = gizmo;
  else window.FabricTransformGizmo = gizmo;
})();
