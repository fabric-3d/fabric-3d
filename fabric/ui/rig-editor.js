(() => {
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  // Radius of a skeleton joint marker on screen, in CSS pixels.
  const JOINT_PIXELS = 4.5;

  window.FabricRigEditor = class {
    constructor(panel, {onPose, onMesh, onError, onAnimation, onView, onReady, onTransform, onLeaveAxis, onVertexEdit, onEditMode, onSelectShape, onXray, onEditHold, onEditConflict, onTopology, onPolygons, polygonStore}) {
      this.panel = panel;
      // Blender's polygons fetched on demand (polygon-store.js), and who hears when they arrive or
      // which meshes still draw triangles.
      this.polygonStore = polygonStore ?? null;
      this.onTopology = onTopology;
      this.onPolygons = onPolygons;
      this.canvas = panel.querySelector('canvas');
      this.status = panel.querySelector('[data-rig-status]');
      this.shapePanel = panel.querySelector('[data-shape-keys]');
      this.shapeList = panel.querySelector('[data-shape-key-list]');
      this.shapeCount = panel.querySelector('[data-shape-key-count]');
      this.onPose = onPose;
      this.onMesh = onMesh;
      this.onError = onError;
      this.onAnimation = onAnimation;
      this.onView = onView;
      this.onLeaveAxis = onLeaveAxis;
      this.onReady = onReady;
      // Commits a gizmo drag: (object name, scene edit) -> a promise of an error message or nothing.
      this.onTransform = onTransform;
      // Edit Mode (edit-mode.js): a confirmed vertex move, and entering or leaving it.
      this.onVertexEdit = onVertexEdit;
      this.onEditMode = onEditMode;
      // The box or circle being drawn (selection.js shapes, canvas pixels) or null; X-ray changed.
      this.onSelectShape = onSelectShape;
      this.onXray = onXray;
      // X-ray (Alt+Z): the meshes draw see-through and selection reaches what is behind.
      this.xray = false;
      // An agent's change to the mesh being edited, held until Edit Mode ends ({name} or null), and
      // the user's moves that no longer fit the agent's version ([entries]).
      this.onEditHold = onEditHold;
      this.onEditConflict = onEditConflict;
      this.held = null;
      this.bones = new Map();
      this.meshes = [];
      this.generation = 0;
      // The revision of the scene on screen (null: nothing), for live updates while agents work.
      this.revision = null;
      this.dirty = false;
      this.work = Promise.resolve();
      this.tags = new WeakMap();
      this.textureCache = new Map();
      this.flashing = new Map();
      this.updateTimes = new WeakMap();
      this.canvas.addEventListener('pointerdown', event => this.start(event), true);
      this.canvas.addEventListener('pointermove', event => this.move(event), true);
      this.canvas.addEventListener('pointerup', event => this.finish(event), true);
      this.canvas.addEventListener('wheel', event => {
        if (!event.shiftKey || !this.controls || this.previewCamera) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!this.drag) this.pan(event);
      }, {capture:true,passive:false});
      this.canvas.addEventListener('pointercancel', () => this.cancel());
      this.canvas.addEventListener('lostpointercapture', () => this.cancel());
      new ResizeObserver(() => this.render()).observe(this.canvas);
      // The floor grid follows the theme ink, so redraw when the appearance or paper changes.
      new MutationObserver(() => this.render()).observe(document.documentElement,{attributes:true,attributeFilter:['style','class']});
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.render());
      // WebKit can discard the displayed frame while the app is obscured.
      // Repaint the existing scene on return; never reload its GLB or camera.
      window.addEventListener('focus', () => this.render());
      document.addEventListener('visibilitychange', () => {
        if(document.visibilityState==='visible')this.render();
      });
    }

    initialize() {
      if (this.renderer) return;
      const {THREE, GLTFLoader, OrbitControls, RoomEnvironment} = window.FabricThree;
      this.THREE = THREE;
      this.loader = this.glbLoader(GLTFLoader);
      this.renderer = new THREE.WebGLRenderer({canvas:this.canvas, antialias:true, alpha:true});
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.__fabricEmbedded?1.5:2));
      this.renderer.setClearColor(0, 0);
      this.toonGradient = new THREE.DataTexture(new Uint8Array([28,115,230]),3,1,THREE.RedFormat);
      this.toonGradient.minFilter = this.toonGradient.magFilter = THREE.NearestFilter;
      this.toonGradient.needsUpdate = true;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.perspective = new THREE.PerspectiveCamera(38,1,.001,10000);
      this.orthographic = new THREE.OrthographicCamera(-1,1,1,-1,.001,10000);
      this.camera = this.perspective;
      this.world = new THREE.Scene();
      const generator = new THREE.PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this.environmentTarget = generator.fromScene(room,.04);
      room.dispose();
      generator.dispose();
      this.world.environment = this.environmentTarget.texture;
      this.fillLight = new THREE.HemisphereLight(0xf0f5ff, 0xa0a0a0);
      this.keyLight = new THREE.DirectionalLight();
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(window.__fabricEmbedded?1024:2048,window.__fabricEmbedded?1024:2048);
      this.keyLight.shadow.bias = -.0004;
      this.keyLight.shadow.radius = 6;
      this.world.add(this.fillLight,this.keyLight,this.keyLight.target);
      // A shadow catcher and a scale-aware grid ground the model without hiding the stage behind it.
      this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.ShadowMaterial({color:0,opacity:.28}));
      this.ground.rotation.x = -Math.PI/2;
      this.ground.receiveShadow = true;
      this.grid = new THREE.Group();
      this.gridMaterial = new THREE.LineBasicMaterial({transparent:true,opacity:.045,depthWrite:false,toneMapped:false});
      this.world.add(this.ground,this.grid);
      this.controls = new OrbitControls(this.camera,this.canvas);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = .08;
      this.controls.addEventListener('change', () => this.render());
      // A pinch zooms like the wheel (viewport.js): WebKit's gesture events dolly the camera.
      globalThis.fabricPinch?.(this.canvas, ratio => {
        if (!this.controls.enabled || !this.controls.enableZoom || this.previewCamera) return;
        this.controls.dollyIn(ratio);
      });
      this.controls.addEventListener('start', () => {
        this.steering = true;
        this.follow = null;
        this.coast();
      });
      this.controls.addEventListener('end', () => this.steering = false);
      // Mouse buttons (owner, Nov 26): a right click opens the menu, Shift+right-drag
      // pans. A plain right-drag does nothing, and a right press that moved never opens
      // the menu. A middle drag orbits, as in Blender (the wheel zooms); while a circle
      // select is on, app.js and edit-mode.js take the middle button to deselect. Alt+left
      // drag orbits too, which is how the box tool (every plain left drag a box) orbits.
      this.controls.mouseButtons = {LEFT:THREE.MOUSE.ROTATE, MIDDLE:THREE.MOUSE.ROTATE, RIGHT:-1};
      this.rightPress = null;
      // A Mac's Control+click is its right click (keys.js): a right press here too, so it opens the
      // menu on release and neither orbits, selects nor draws a box.
      const contextClick = event => !!globalThis.FabricKeys?.contextClick(event);
      this.canvas.addEventListener('pointerdown', event => {
        const control = contextClick(event);
        if (event.button !== 2 && !control) return;
        this.rightPress = {x:event.clientX, y:event.clientY, moved:false, button:event.button};
        this.controls.mouseButtons.RIGHT = event.shiftKey ? THREE.MOUSE.PAN : -1;
        if (control) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, {capture: true});
      this.canvas.addEventListener('pointermove', event => {
        const press = this.rightPress;
        if (press && !press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) press.moved = true;
      }, {capture: true});
      // Windows sends the menu event after the release, Linux and macOS on the press: on
      // the press it waits for the release, so a drag that follows can still cancel it.
      this.canvas.addEventListener('pointerup', event => {
        const press = this.rightPress;
        if (!press || event.button !== press.button) return;
        press.up = true;
        // A Control+click opens the menu on release even if WebKit sent no menu event on the press.
        if ((press.waiting || press.button === 0) && !press.moved) {
          this.rightPress = null;
          const menu = new MouseEvent('contextmenu', {bubbles:true, cancelable:true, clientX:event.clientX, clientY:event.clientY, shiftKey:event.shiftKey, ctrlKey:event.ctrlKey});
          menu.fabricRelease = true;
          this.canvas.dispatchEvent(menu);
        } else if (press.waiting) this.rightPress = null;
      }, {capture: true});
      this.canvas.addEventListener('contextmenu', event => {
        if (event.fabricRelease) return;
        const press = this.rightPress;
        if (press && !press.up) { press.waiting = true; event.preventDefault(); event.stopImmediatePropagation(); return; }
        this.rightPress = null;
        if (press?.moved) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, {capture: true});
      // In an X/Y/Z view, orbiting (a plain, Alt or middle drag) leaves it for the
      // perspective view from the same direction; panning and zooming keep it.
      // Only once the drag really orbits (owner, Nov 26): a click to select keeps the view.
      this.axisPress = null;
      this.canvas.addEventListener('pointerdown', event => {
        this.axisPress = null;
        if (!this.axisView || (event.button !== 0 && event.button !== 1) || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // A press on a gizmo handle (it is hovered, so its axis is set) moves the object instead.
        if (this.gizmo?.controls?.dragging || this.gizmo?.controls?.axis || this.gizmo?.modal) return;
        this.axisPress = {x:event.clientX, y:event.clientY, id:event.pointerId, mask:event.button === 1 ? 4 : 1};
      }, {capture: true});
      this.canvas.addEventListener('pointermove', event => {
        const press = this.axisPress;
        if (!press || event.pointerId !== press.id || !(event.buttons & press.mask)) return;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4) return;
        this.axisPress = null;
        // Box select, circle select and a vertex drag take the left drag; only an orbit leaves.
        if (this.axisView && this.steering && this.controls.enabled && this.controls.enableRotate !== false) this.leaveAxisView();
      }, {capture: true});
      const endAxisPress = () => { this.axisPress = null; };
      this.canvas.addEventListener('pointerup', endAxisPress, {capture: true});
      this.canvas.addEventListener('pointercancel', endAxisPress, {capture: true});
      this.overlay = new THREE.Group();
      this.world.add(this.overlay);
      // Outlines that fade around objects an agent just changed.
      this.flashGroup = new THREE.Group();
      this.world.add(this.flashGroup);
      // Edges are translucent so a dense mesh still shows its fill, and selected meshes draw orange.
      const edges = (Material,color,extra={}) => new Material({color,transparent:true,opacity:.6,depthWrite:false,toneMapped:false,...extra});
      this.edgeMaterials = {
        lines:[edges(THREE.LineBasicMaterial,0x313531),edges(THREE.LineBasicMaterial,0xffa928)],
        skinned:[edges(THREE.MeshBasicMaterial,0x313531,{wireframe:true}),edges(THREE.MeshBasicMaterial,0xffa928,{wireframe:true})],
      };
      this.raycaster = new THREE.Raycaster();
      if (window.FabricTransformGizmo && window.FabricThree.TransformControls) this.gizmo = new window.FabricTransformGizmo.TransformGizmo(this);
      // Tab: the selected mesh's vertices (edit-mode.js); a confirmed move goes to onVertexEdit.
      if (window.FabricEditMode) this.editMode = new window.FabricEditMode.EditMode(this, {
        onEdit:(name, edit, info) => this.onVertexEdit?.(name, edit, info),
      });
    }

    // `asset` is a scene with a GLB, or a live asset while agents work: the scene the job started from
    // plus the incremental updates streamed since (see live-scene.js). Scene work runs one step at a time;
    // a live asset that extends the scene on screen only applies its new updates, in place.
    show(asset, options) {
      const previousAxis=this.options?.cameraAxis;
      this.options = options;
      if (this.target !== asset && this.model && !this.busy) {
        const tag = this.tagOf(asset);
        // Checked first: reading a masked asset's GLB builds it.
        const mask = window.FabricSceneActions?.maskOf?.(asset);
        if (!this.dirty && !asset.live && !this.asset?.live && mask && this.asset?.glb === mask.from) {
          // The scene on screen without some objects (a delete Blender has not committed yet): hidden
          // here, not loaded again; the committed scene replaces them as any new version does.
          this.asset = this.target = asset;
          this.maskHidden = new Set([...(this.maskHidden ?? []), ...mask.names]);
        } else if (!this.dirty && !asset.live && !this.asset?.live && this.asset?.glb === asset.glb) {
          // An agent checkpoint or a finished job can hand over the same GLB in a new asset object.
          this.asset = this.target = asset;
        } else if (tag.revision && tag.revision === this.revision) {
          // A checkpoint or finished scene that is exactly what the live updates built: keep the objects.
          this.asset = this.target = asset;
          if (this.dirty && asset.glb) this.reindex(asset);
        }
      }
      if (this.target === asset && (this.model || this.busy)) {
        if (this.model && !this.busy) {
          if (previousAxis!==options.cameraAxis) this.resetView(options.cameraAxis);
          this.applySceneOps(asset);
          this.sync();
        }
        return;
      }
      this.cancel();
      this.target = asset;
      this.selected = null;
      const token = ++this.generation;
      this.busy = true;
      this.work = this.work.then(async () => {
        if (token === this.generation && options.previewFirst) {
          // Let the lightweight canvas paint before synchronous GLB decoding.
          await new Promise(resolve => setTimeout(resolve, 32));
        }
        await this.reach(asset, token, previousAxis);
        if (token === this.generation && this.asset === asset) this.onReady?.(asset);
      });
      return this.work;
    }

    async reach(asset, token, previousAxis) {
      if (token !== this.generation) return;
      try {
        this.initialize();
        if (asset.live) {
          const from = FabricLive.chainStart(asset, this.revision, !!this.model?.children.length);
          if (from >= 0 && (this.model || from === 0)) {
            // A committed agent change replaces objects: never under the user's drag. It waits for the
            // drag to end; the drag is saved as its own edit and Blender applies it on the new scene.
            await this.untilUserEditEnds(token);
            if (token !== this.generation) return;
            const updates = asset.updates.slice(from);
            const changed = [];
            // A commit changes the scene the streamed operations were applied on: take them back first.
            if (updates.length) this.sceneOps?.revertAll();
            for (const update of updates) {
              if (token !== this.generation) return;
              const applied = await this.applyUpdate(update);
              if (!applied) return;
              changed.push(...applied);
            }
            this.asset = asset;
            this.applySceneOps(asset);
            this.finishUpdates(updates, changed);
            return;
          }
        }
        const source = asset.live ? asset.root : asset;
        const tag = asset.live ? {revision:asset.rootRevision ?? undefined, images:asset.rootImages} : this.tagOf(asset);
        if (!await this.load(source, tag, token, previousAxis, asset)) return;
        // A loaded or merged version has what it has: nothing more is hidden for an earlier mask.
        this.maskHidden = null;
        if (asset.live) {
          // The viewer showed another scene: replay the chain on its root, flashing only the newest change.
          let changed = [];
          for (const update of asset.updates) {
            if (token !== this.generation) return;
            changed = await this.applyUpdate(update);
            if (!changed) return;
          }
          this.asset = asset;
          this.applySceneOps(asset);
          this.finishUpdates(asset.updates.slice(-1), changed);
          return;
        }
        this.asset = asset;
        this.applySceneOps(asset);
        this.status.textContent = this.bones.size?'':'This scene has no skin joints.';
        this.sync();
      } catch (error) {
        if (token !== this.generation) return;
        this.loading = false;
        this.asset = this.target = null;
        this.revision = undefined;
        this.onError(error,asset);
      } finally {
        if (token === this.generation) {
          this.busy = false;
          this.loading = false;
        }
      }
    }

    // Loads a whole scene (or an empty one for a job that starts from nothing) in place of the current one.
    async load(source, tag, token, previousAxis, requested) {
      this.loading = true;
      // A replaced scene stays on screen, textured, until the new one has parsed with its images.
      if (!this.model) this.status.textContent = this.options.animation ? 'Opening animation preview…' : 'Opening 3D preview…';
      let gltf = null, joints = [], nodes = [], bytes = null;
      if (source?.glb) {
        this.parseImages = tag.images ?? null;
        bytes = FabricRigGLB.decode(source.glb).buffer;
        gltf = await this.loader.parseAsync(bytes,'');
        joints = [...new Set((gltf.parser.json.skins || []).flatMap(skin => skin.joints))];
        nodes = await Promise.all(joints.map(index=>gltf.parser.getDependency('node',index)));
        // A newer request for the same chain still starts from this scene.
        if (token !== this.generation && !(this.target?.live && this.target.root === source && requested?.live)) {
          this.release(gltf.scene);
          return false;
        }
      }
      // A gizmo drag on the scene on screen finishes first: replacing its object would cancel it.
      while (this.userEditing() && this.model) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      if (token !== this.generation && !(this.target?.live && this.target.root === source && requested?.live)) {
        if (gltf) this.release(gltf.scene);
        return false;
      }
      // Another version of the same scene (undo, redo, a step of the History panel): only the objects
      // that differ change; the others stay as they are drawn (`mergeVersion`).
      if (gltf && bytes && this.mergeVersion(gltf, bytes, tag, source)) return true;
      // Edit Mode stays on across a whole new scene: the edited unit is kept out of the disposal and
      // weighed against its new version (`arbitrate`); the camera stays where the user put it.
      // Only within one conversation: another conversation's scene ends Edit Mode.
      const editing = this.loadedScene === (this.options.sceneKey ?? null) ? this.editing() : null;
      this.loadedScene = this.options.sceneKey ?? null;
      let kept = null;
      if (editing) {
        const members = new Set();
        editing.root.traverse(object => members.add(object));
        kept = {root:editing.root, entries:this.meshes.filter(entry => members.has(entry.mesh))};
        this.meshes = this.meshes.filter(entry => !members.has(entry.mesh));
        this.model.remove(editing.root);
      }
      const keepView = !!this.model && previousAxis === this.options.cameraAxis || !!kept;
      const logged = new Set((this.editMode?.log ?? []).filter(entry => entry.state !== 'done').map(entry => entry.name));
      // (reconcileLogged keeps to this conversation's moves: edit-mode.js `open`.)
      this.dispose({keepEdit:!!kept});
      this.sceneOps?.forget();
      if (gltf) this.tagNodes(gltf);
      if (gltf && bytes) this.signUnits(gltf, bytes);
      this.model = gltf ? gltf.scene : new this.THREE.Group();
      this.world.add(this.model);
      this.clips = gltf?.animations ?? [];
      this.mixer = new this.THREE.AnimationMixer(this.model);
      this.cameras = gltf?.cameras ?? [];
      const loadedTag = source ? {...tag, ...this.definedTag(source)} : tag;
      this.revision = source ? loadedTag.revision : null;
      this.dirty = false;
      if (!this.options.live) this.pruneTextures();
      const box = this.sceneFrameBounds();
      const previousCenter = this.center, previousExtent = this.extent;
      this.center = box.getCenter(new this.THREE.Vector3());
      this.extent = box.getSize(new this.THREE.Vector3()).length() || 1;
      this.framed = !box.isEmpty();
      for (const camera of [this.perspective,this.orthographic]) {
        camera.near = Math.max(.00001,this.extent/2000);
        camera.far = Math.max(10,this.extent*100);
      }
      this.placeStage(box);
      // An agent's next stage of the same scene keeps the user's camera; a different scene is framed afresh.
      const sameFrame = !!kept || keepView && previousExtent && this.extent < previousExtent*1.5 && this.extent > previousExtent/1.5
        && previousCenter.distanceTo(this.center) < previousExtent*.25;
      if (sameFrame) {
        this.width = null;
        this.render();
      } else this.resetView(this.options.cameraAxis);
      this.setJoints(joints.map((id,index) => ({
        id,bone:nodes[index],name:gltf.parser.json.nodes[id].name || nodes[index].name || 'Joint '+id,
      })));
      this.prepareMeshes(this.model);
      this.loading = false;
      if (kept) {
        const next = this.model.children.find(child => child.userData.fabricUnit === editing.unit) ?? null;
        if (next) this.model.remove(next);
        this.model.add(kept.root);
        this.meshes.push(...kept.entries);
        logged.delete(editing.name);
        this.arbitrate(editing, kept.root, next);
      }
      this.reconcileLogged(logged);
      return true;
    }

    // A scene Fabric saved from what the viewer already shows (an Edit Mode move): it becomes the
    // shown asset without loading its GLB again.
    // Forgets the scene on screen, so the next show() loads its asset again (an unsaved Edit Mode
    // move that Blender refused goes away).
    reload() {
      if (this.busy) return;
      this.asset = this.target = null;
      this.revision = undefined;
    }

    // ---------------------------------------------------------------------------------------
    // Edit Mode and the agent's changes. The owner: "agent changes something, I am kicked out of
    // Edit Mode". A change to another object applies in place; Edit Mode, its selection, its
    // proportional radius and the camera stay. A change to the mesh being edited is held while the
    // user edits (the app shows a note with "Apply now") and applies when Edit Mode ends; the
    // user's moves are then kept on the agent's version (edit-mode.js `reconcile`). A scene the
    // user brought back (undo, redo, their own Blender) applies at once, Edit Mode staying on.

    // The top-level object (the backend's unit) holding `node`.
    unitOf(node) {
      let root = node;
      while (root?.parent && root.parent !== this.model) root = root.parent;
      return root?.parent === this.model ? root : null;
    }

    // The unit being edited: {name, unit, root}, or null.
    editing() {
      const active = this.editMode?.active;
      const root = active && this.unitOf(active.node);
      return root ? {name:active.name, unit:root.userData.fabricUnit, root} : null;
    }

    // Whether a change now on its way comes from an agent (held) or from the user (applied).
    agentChange() {
      return !this.options?.userScene;
    }

    meshNode(root, name) {
      let found = null;
      root?.traverse(object => { if (!found && object.userData.fabricNode === name && object.userData.fabricMeshNode) found = object; });
      return found;
    }

    primitivesOf(node) {
      if (!node) return [];
      return node.isMesh ? [node] : node.children.filter(child => child.isMesh && !child.userData.fabricNode && !child.userData.fabricEditOverlay);
    }

    // Two versions of a mesh with the same vertices in the same places.
    sameGeometry(a, b) {
      const pa = this.primitivesOf(a), pb = this.primitivesOf(b);
      if (!pa.length || pa.length !== pb.length) return false;
      const ga = FabricEditMode.rawGeometry(pa), gb = FabricEditMode.rawGeometry(pb);
      if (ga.topology !== gb.topology) return false;
      for (let i = 0; i < ga.positions.length; i++) if (Math.abs(ga.positions[i] - gb.positions[i]) > 1e-6) return false;
      return true;
    }

    // A new version `next` (a root not in the model; null when the agent removed it) of the unit
    // being edited, whose current root `kept` is in the model. Same vertices: it takes over now and
    // Edit Mode moves onto it. Otherwise the agent's version waits (held) while the user edits.
    arbitrate(edit, kept, next) {
      // The user's own scene (undo, redo, restore) wins over an agent change still held.
      if (!this.agentChange() && this.held) { this.dropHeld(this.held); this.held = null; this.onEditHold?.(null); }
      if (next && !this.agentChange() || next && this.sameGeometry(this.meshNode(kept, edit.name), this.meshNode(next, edit.name))) {
        const state = this.editMode.keep();
        this.editMode.leave({quiet:true});
        this.removeUnit(kept);
        this.model.add(next);
        this.prepareMeshes(next);
        this.reconcileLogged([edit.name]);
        this.editMode.rebind(state);
        // The object gizmo follows the new version (it was on the old one).
        this.gizmo?.sync?.();
        return 'swapped';
      }
      if (!next && !this.agentChange()) {
        this.editMode.leave();
        this.gizmo?.hide?.();
        this.removeUnit(kept);
        this.gizmo?.sync?.();
        return 'removed';
      }
      this.hold(edit, {root:next, removed:!next});
      return 'held';
    }

    // The viewer's prepared entries of `root`'s meshes, taken out of its registry (a held version
    // is not in the scene; its entries go back when it is).
    detachEntries(root) {
      if (!root) return [];
      const members = new Set();
      root.traverse(object => members.add(object));
      const taken = this.meshes.filter(entry => members.has(entry.mesh));
      if (taken.length) this.meshes = this.meshes.filter(entry => !members.has(entry.mesh));
      return taken;
    }

    // A held version no longer needed: its resources go.
    dropHeld(held) {
      if (!held?.root || !this.model) return;
      this.model.add(held.root);
      this.meshes.push(...(held.entries ?? []));
      this.removeUnit(held.root);
      held.root = null;
      held.entries = [];
    }

    hold(edit, {root = undefined, removed = false, ops = false} = {}) {
      const held = this.held?.unit === edit.unit ? this.held : {name:edit.name, unit:edit.unit, root:null, entries:[], removed:false, ops:false};
      if (root !== undefined) {
        if (held.root && held.root !== root) this.dropHeld(held);
        held.root = root;
        held.entries = this.detachEntries(root);
        held.removed = removed;
      }
      if (ops) held.ops = true;
      this.held = held;
      this.onEditHold?.({name:held.name, removed:held.removed});
    }

    // Scene-ops overlay (scene-ops.js): an operation replacing or removing the node being edited.
    // True when it waits (held) instead of applying.
    holdOp(node) {
      if (this.releasing) return false;
      const edit = this.editing();
      if (!edit) return false;
      let inside = false;
      node.traverse(object => { if (object === this.editMode.active.node) inside = true; });
      if (!inside) return false;
      this.hold(edit, {ops:true});
      return true;
    }

    // Applies the held change; with `stay` ("Apply now") Edit Mode moves onto the new version.
    releaseHeld(stay = false) {
      const held = this.held;
      if (!held || !this.model) { this.held = null; return; }
      this.held = null;
      const state = stay ? this.editMode?.keep() : null;
      if (this.editMode?.active) this.editMode.leave({quiet:true});
      const current = this.model.children.find(child => child.userData.fabricUnit === held.unit);
      // The object gizmo may be on the version that goes.
      if (held.root || held.removed) this.gizmo?.hide?.();
      if (held.root || held.removed) {
        if (current) this.removeUnit(current);
        if (held.root) {
          this.model.add(held.root);
          this.meshes.push(...(held.entries ?? []));
          this.prepareMeshes(held.root);
        }
      }
      if (held.ops && this.sceneOps) {
        this.releasing = true;
        try { this.sceneOps.revertAll(); this.applySceneOps(this.asset); } finally { this.releasing = false; }
      }
      this.dirty = true;
      this.onEditHold?.(null);
      this.gizmo?.sync?.();
      this.reconcileLogged([held.name]);
      if (state && this.meshNode(this.model, held.name)) this.editMode.rebind(state);
      else if (state || !stay) this.onEditMode?.(false, null);
      this.sync?.();
      this.render();
    }

    // Edit Mode ended (edit-mode.js): the held change applies.
    afterEditMode() {
      if (this.held && !this.disposing) this.releaseHeld(false);
    }

    // A new version of these meshes is on screen: each open move of them is kept on it (shown,
    // re-based and sent again after Blender's failure, or reported lost). See edit-mode.js.
    reconcileLogged(names) {
      const edit = this.editMode;
      if (!edit?.log?.length || !this.model) return;
      const resend = [], lost = [];
      for (const name of new Set(names)) {
        const entries = edit.open(name);
        if (!entries.length) continue;
        const node = this.meshNode(this.model, name), primitives = this.primitivesOf(node);
        if (!primitives.length || primitives.some(mesh => mesh.isSkinnedMesh)) {
          for (const entry of entries) if (entry.state !== 'lost') { edit.settle(entry, 'lost'); entry.reason = 'gone'; lost.push(entry); }
          continue;
        }
        let geometry = FabricEditMode.rawGeometry(primitives);
        let changed = false;
        const positions = geometry.positions;
        for (const entry of entries) {
          if (entry.state === 'lost') continue;
          const found = FabricEditMode.reconcile(entry, geometry);
          // Where the move put them: Blender's version has it, or the viewer showed it; Blender's
          // own answer (applied, failed) decides, never the positions alone.
          if (found.state === 'done') { if (entry.state === 'applied') edit.settle(entry, 'done'); continue; }
          if (found.state === 'lost') { edit.settle(entry, 'lost'); entry.reason = 'topology'; entry.missing = found.missing; lost.push(entry); continue; }
          // Blender's answer for this move: failed means it was not placed, so it goes again from the
          // agent's positions (`base`); otherwise Blender applies the waiting move itself.
          entry.raw = found.raw;
          entry.topology = geometry.topology;
          entry.base = found.base;
          if (entry.state === 'failed') {
            if (++entry.tries > 3) { edit.settle(entry, 'lost'); entry.reason = 'retries'; lost.push(entry); continue; }
            resend.push({entry, edit:FabricEditMode.editFor(name, geometry, found.raw, found.target)});
          }
          // Shown on this version now, as the user left it.
          for (let k = 0; k < found.raw.length; k++) positions.set(found.target.subarray(k*3, k*3+3), found.raw[k]*3);
          entry.before = found.base;
          entry.after = found.target;
          changed = true;
        }
        if (changed) this.writePositions(primitives, positions);
      }
      for (const {entry, edit: sent} of resend) {
        if (!sent) continue;
        entry.state = 'sent';
        this.editMode.track(sent, entry);
        this.onVertexEdit?.(entry.name, sent, {count:sent.count, rebased:true});
      }
      if (lost.length) this.onEditConflict?.(lost);
    }

    writePositions(primitives, positions) {
      let offset = 0;
      for (const mesh of primitives) {
        const position = mesh.geometry.attributes.position;
        position.array.set(positions.subarray(offset * 3, (offset + position.count) * 3));
        position.needsUpdate = true;
        if (mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
        mesh.geometry.computeBoundingSphere();
        offset += position.count;
      }
      this.dirty = true;
      this.render();
    }

    // Blender could not place a waiting move (user_ops.rs `failed`): it is re-based on the agent's
    // version (now, when one is on screen and not held; else when it arrives or is released).
    moveFailed(sent, error) {
      const entry = this.editMode?.entry(sent);
      if (!entry || entry.state === 'done' || entry.state === 'lost') return;
      entry.state = 'failed';
      entry.error = String(error ?? '');
      if (this.held?.name === entry.name) return;
      if (entry.base) {
        // A version arrived since the move was made: it is re-based from that version's positions.
        if (++entry.tries > 3) { this.editMode.settle(entry, 'lost'); entry.reason = 'retries'; this.onEditConflict?.([entry]); return; }
        const node = this.meshNode(this.model, entry.name), primitives = this.primitivesOf(node);
        if (!primitives.length) return;
        const geometry = FabricEditMode.rawGeometry(primitives);
        const sent2 = FabricEditMode.editFor(entry.name, {...geometry, positions:(() => {
          const positions = geometry.positions.slice();
          for (let k = 0; k < entry.raw.length; k++) positions.set(entry.base.subarray(k*3, k*3+3), entry.raw[k]*3);
          return positions;
        })()}, entry.raw, entry.after);
        if (!sent2) return;
        entry.state = 'sent';
        this.editMode.track(sent2, entry);
        this.onVertexEdit?.(entry.name, sent2, {count:sent2.count, rebased:true});
      }
    }

    // "Re-apply" of a lost move: on the nearest vertices of the mesh as it is now.
    reapply(entry) {
      const node = this.meshNode(this.model, entry.name), primitives = this.primitivesOf(node);
      if (!primitives.length) return 'The mesh is not in the scene any more.';
      const geometry = FabricEditMode.rawGeometry(primitives);
      const radius = Math.max(1e-4, (this.extent || 1) * .02);
      const placed = FabricEditMode.nearestPlacement(entry, geometry, radius);
      if (!placed) return 'None of the moved vertices are near the mesh as it is now.';
      const target = new Float32Array(placed.raw.length * 3);
      for (let k = 0; k < placed.raw.length; k++) for (let c = 0; c < 3; c++)
        target[k*3+c] = geometry.positions[placed.raw[k]*3+c] + placed.after[k*3+c] - placed.before[k*3+c];
      const sent = FabricEditMode.editFor(entry.name, geometry, placed.raw, target);
      if (!sent) return 'Nothing to move.';
      const before = new Float32Array(placed.raw.length * 3);
      for (let k = 0; k < placed.raw.length; k++) before.set(geometry.positions.subarray(placed.raw[k]*3, placed.raw[k]*3+3), k*3);
      const fresh = {name:entry.name, scene:entry.scene ?? null, topology:geometry.topology, raw:placed.raw, before, after:target, count:sent.count,
        state:'sent', tries:0, at:Date.now()};
      this.editMode.settle(entry, 'done');
      this.editMode.log.push(fresh);
      this.editMode.track(sent, fresh);
      const positions = geometry.positions.slice();
      for (let k = 0; k < placed.raw.length; k++) positions.set(target.subarray(k*3, k*3+3), placed.raw[k]*3);
      const editing = this.editMode.active?.name === entry.name ? this.editMode.keep() : null;
      if (editing) this.editMode.leave({quiet:true});
      this.writePositions(primitives, positions);
      if (editing) this.editMode.rebind(editing);
      this.onVertexEdit?.(entry.name, sent, {count:sent.count, rebased:true});
      return '';
    }

    // The agent renamed an object (scene-ops.js): Edit Mode, its held change and the open moves
    // follow the new name, as the run's waiting edits do (user_ops.rs).
    renamed(from, to) {
      const edit = this.editMode;
      if (edit?.active?.name === from) { edit.active.name = to; this.onEditMode?.(true, to); }
      if (this.held?.name === from) this.held.name = to;
      for (const entry of edit?.log ?? []) if (entry.name === from) entry.name = to;
    }

    discard(entry) {
      this.editMode?.settle(entry, 'done');
    }

    adopt(asset) {
      if (!asset || !this.model || this.busy) return;
      this.asset = this.target = asset;
      this.revision = undefined;
    }

    // The operations Blender streamed above the scene on screen (scene-ops.js), applied in place.
    applySceneOps(asset) {
      if (!globalThis.FabricSceneOps || !this.model) return [];
      // The user is dragging: the agent's change waits until the drag ends, then applies (both kept).
      if (this.userEditing()) {
        this.heldOps = asset;
        this.afterUserEdit(() => { const held = this.heldOps; this.heldOps = null; if (held && this.asset === held) this.applySceneOps(held); });
        return [];
      }
      if (!this.sceneOps && !asset?.ops?.length) return [];
      this.sceneOps ??= new FabricSceneOps.Overlay(this);
      const changed = this.sceneOps.reconcile(asset?.ops);
      // Open moves of a mesh an operation replaced are kept on its new version.
      if (!this.releasing && changed.length) {
        const names = [];
        for (const object of changed) object.traverse?.(child => { if (child.userData.fabricMeshNode) names.push(child.userData.fabricNode); });
        if (names.length) this.reconcileLogged(names.filter(name => name !== this.editMode?.active?.name));
      }
      // The overlay is tracked apart from `dirty`, which says the scene differs from its GLB.
      if (changed.length || this.sceneOps.applied.length) this.render?.();
      return changed;
    }

    // A gizmo drag, a G/R/S key transform or an Edit Mode move under way.
    userEditing() {
      return !!(this.gizmo?.drag || this.gizmo?.modal || this.editMode?.modal);
    }

    nextFrame() {
      return new Promise(resolve => (globalThis.requestAnimationFrame ?? (run => setTimeout(run, 16)))(resolve));
    }

    async untilUserEditEnds(token) {
      while (this.userEditing() && token === this.generation) await this.nextFrame();
    }

    afterUserEdit(run) {
      if (this.waitingForEdit) return;
      this.waitingForEdit = true;
      void (async () => {
        while (this.userEditing()) await this.nextFrame();
        this.waitingForEdit = false;
        run();
      })();
    }

    // One streamed change: swap the changed objects in place, delete removed ones and move moved ones.
    async applyUpdate(update) {
      const {THREE} = this;
      const started = performance.now();
      if (!this.model) {
        this.model = new THREE.Group();
        this.world.add(this.model);
        this.clips = [];
        this.mixer = new THREE.AnimationMixer(this.model);
        this.cameras = [];
        this.framed = false;
        this.setJoints([]);
      }
      let gltf = null;
      this.missingImages = new Set();
      // A streamed scene change may replace the mesh being edited: that unit is weighed below
      // (`arbitrate`); everything else changes in place and Edit Mode stays.
      const editing = this.editing();
      let updateBytes = null;
      if (typeof update.glb === 'string') {
        this.parseImages = null;
        updateBytes = FabricRigGLB.decode(update.glb).buffer;
        gltf = await this.loader.parseAsync(updateBytes,'');
        if (this.missingImages.size) {
          this.release(gltf.scene);
          // Keep the visible scene. An invalid revision forces the full checkpoint
          // to load instead of being treated as an already-applied live update.
          console.warn('Live scene texture data missing; using the full checkpoint.',
            update.revision,[...this.missingImages]);
          this.revision = undefined;
          this.status.textContent = 'Restoring preview textures…';
          return null;
        }
        this.tagNodes(gltf);
        this.signUnits(gltf, updateBytes);
      }
      const parsed = performance.now();
      const replaced = new Set(update.removed ?? []);
      for (const unit of update.units ?? []) for (const name of unit.names ?? []) replaced.add(name);
      let skinned = !!gltf?.parser.json.skins?.length;
      const editedReplaced = !!editing && replaced.has(editing.unit);
      for (const child of [...this.model.children]) {
        if (!replaced.has(child.userData.fabricUnit)) continue;
        if (editedReplaced && child === editing.root) continue;
        child.traverse(object => { if (object.isSkinnedMesh || object.isBone) skinned = true; });
        this.removeUnit(child);
      }
      const changed = [];
      let nextEdited = null;
      for (const root of [...(gltf?.scene.children ?? [])]) {
        if (editedReplaced && root.userData.fabricUnit === editing.unit) { nextEdited = root; continue; }
        this.model.add(root);
        this.prepareMeshes(root);
        changed.push(root);
      }
      if (editedReplaced) {
        if (nextEdited) gltf.scene.remove(nextEdited);
        if (this.arbitrate(editing, editing.root, nextEdited) === 'swapped') changed.push(nextEdited);
      }
      // Open moves of the meshes this change replaced are kept on their new versions.
      const changedNames = [];
      for (const root of changed) root.traverse(object => { if (object.userData.fabricMeshNode) changedNames.push(object.userData.fabricNode); });
      this.reconcileLogged(changedNames.filter(name => name !== editing?.name));
      for (const {name,transform} of update.transforms ?? []) {
        const object = this.model.children.find(child => child.userData.fabricUnit === name);
        if (!object || !transform) continue;
        if (Array.isArray(transform.matrix)) {
          object.matrix.fromArray(transform.matrix).decompose(object.position,object.quaternion,object.scale);
        } else {
          object.position.fromArray(transform.translation ?? [0,0,0]);
          object.quaternion.fromArray(transform.rotation ?? [0,0,0,1]);
          object.scale.fromArray(transform.scale ?? [1,1,1]);
        }
        changed.push(object);
      }
      if (skinned) {
        // Joint ids index the full GLB; until the job's scene arrives they are only for the overlay.
        const bones = [];
        this.model.traverse(object => {
          if (object.isSkinnedMesh) for (const bone of object.skeleton.bones) if (!bones.includes(bone)) bones.push(bone);
        });
        this.setJoints(bones.map((bone,id) => ({id,bone,name:bone.userData.fabricNode || bone.name || 'Joint '+id})));
      }
      if (gltf?.cameras?.length || changed.length) {
        this.cameras = [];
        this.model.traverse(object => { if (object.isCamera) this.cameras.push(object); });
      }
      this.stopAnimation();
      this.mixer?.uncacheRoot(this.model);
      this.dirty = true;
      this.revision = update.revision;
      this.refreshStage();
      this.updateTimes.set(update,{parseMs:parsed-started,applyMs:performance.now()-started});
      return changed;
    }

    finishUpdates(updates, changed) {
      this.status.textContent = '';
      this.sync();
      if (changed.length) {
        this.lastChanged = changed;
        this.highlight(changed);
        if (this.options.follow) this.frameObjects(changed);
      }
      // "Visible" is the frame after the swap has been drawn.
      requestAnimationFrame(() => {
        const visibleAt = Date.now();
        const log = globalThis.__fabricLiveUpdates ??= [];
        for (const update of updates) {
          const times = this.updateTimes.get(update) ?? {};
          const entry = {seq:update.seq,summary:update.summary,committedAt:update.committedAt,visibleAt,
            latencyMs:Number.isFinite(update.committedAt)?visibleAt-update.committedAt:null,
            parseMs:times.parseMs,applyMs:times.applyMs,bytes:update.bytes??0,backendMs:update.timing?.totalMs};
          log.push(entry);
          if (log.length > 200) log.shift();
          console.debug('Live update visible',entry);
        }
      });
    }

    // Face shape keys (GLB morph targets, from rig_face): one slider per name,
    // applied to every mesh that has it. Sliders only preview; nothing is saved.
    refreshShapeKeys() {
      if (!this.shapePanel) return;
      const names = new Map();
      this.model.traverse(object => {
        if (!object.isMesh || !object.morphTargetDictionary) return;
        for (const [name,index] of Object.entries(object.morphTargetDictionary)) {
          // A cloth or soft-body bake's per-frame keys play on the timeline, not as sliders.
          if (name.startsWith('SimCache·')) continue;
          if (!names.has(name)) names.set(name,[]);
          names.get(name).push([object,index]);
        }
      });
      this.shapeTargets = names;
      const list = [...names.keys()];
      this.shapePanel.hidden = !list.length || !!this.options?.animation;
      if (this.shapeCount) this.shapeCount.textContent = list.length ? String(list.length) : '';
      if (this.shapeList.dataset.names === list.join('|')) return;
      this.shapeList.dataset.names = list.join('|');
      this.shapeList.replaceChildren(...list.map(name => {
        const label = document.createElement('label');
        const text = document.createElement('span');
        text.textContent = name;
        text.title = name;
        const slider = document.createElement('input');
        Object.assign(slider,{type:'range',min:'0',max:'1',step:'0.01',value:'0'});
        slider.setAttribute('aria-label',name);
        slider.addEventListener('input',() => {
          for (const [mesh,index] of this.shapeTargets.get(name) ?? []) mesh.morphTargetInfluences[index] = Number(slider.value);
          this.render();
        });
        label.append(text,slider);
        return label;
      }));
    }

    // The new bounds after an update move the floor and clip planes, never the user's camera.
    refreshStage() {
      this.refreshShapeKeys();
      const box = this.sceneFrameBounds();
      if (box.isEmpty()) return;
      this.center = box.getCenter(new this.THREE.Vector3());
      this.extent = box.getSize(new this.THREE.Vector3()).length() || 1;
      for (const camera of [this.perspective,this.orthographic]) {
        camera.near = Math.max(.00001,this.extent/2000);
        camera.far = Math.max(10,this.extent*100);
      }
      this.placeStage(box);
      if (!this.framed) this.resetView(this.options.cameraAxis);
      else this.width = null;
      this.framed = true;
    }

    // A distant sky and a wide landscape must not shrink the subjects to dots.
    // These flags are authored scene extras; explicit object framing still
    // includes a selected terrain or background.
    sceneFrameBounds() {
      const meshes = [];
      const flag = (object, key) => {
        for (let node = object; node; node = node.parent) if (node.userData?.[key]) return true;
        return false;
      };
      this.model?.traverse(object => {
        if (object.isMesh && !flag(object, 'fabric_background')) meshes.push(object);
      });
      const subjects = meshes.filter(object => !flag(object, 'fabric_environment'));
      const box = new this.THREE.Box3();
      for (const mesh of subjects.length ? subjects : meshes) box.expandByObject(mesh);
      return box;
    }

    removeUnit(object) {
      const members = new Set();
      object.traverse(child => members.add(child));
      const kept = [];
      for (const entry of this.meshes) {
        if (!members.has(entry.mesh)) {
          kept.push(entry);
          continue;
        }
        this.flashing.delete(entry);
        const {mesh,materials,neutral,unlit,neutralUnlit,toon,neutralToon,multiple,source} = entry;
        mesh.material = multiple?materials:materials[0];
        for (const material of [...neutral,...unlit,...neutralUnlit,...toon,...neutralToon,...source]) material.dispose();
        if (entry.edges) {
          entry.edges.geometry.dispose();
          entry.edges.removeFromParent();
        }
        this.dropPolygonLines(entry);
      }
      this.meshes = kept;
      this.model.remove(object);
      this.release(object);
    }

    // Each top-level object's content (its nodes, their meshes' bytes, materials and images), so the
    // next version of the scene can keep the objects that did not change (`mergeVersion`).
    signUnits(gltf, bytes) {
      for (const [unit, signature] of FabricGlbUnits.unitSignatures(gltf.parser.json, bytes)) {
        const root = gltf.scene.children.find(child => child.userData.fabricUnit === unit);
        if (!root) continue;
        root.userData.fabricSignature = signature;
        // As loaded: a unit moved or reshaped on screen since (a drag, a streamed change) is not.
        root.userData.fabricLoaded = this.unitState(root);
      }
    }

    // A unit's on-screen state: its transforms and visibility, and its meshes' geometry versions.
    unitState(root) {
      const parts = [];
      root.traverse(object => {
        parts.push([...object.position.toArray(), ...object.quaternion.toArray(), ...object.scale.toArray()].map(value => Math.round(value * 1e6)).join(','), object.visible ? 1 : 0);
        const position = object.geometry?.attributes?.position;
        if (position) parts.push(position.version);
      });
      return parts.join('|');
    }

    // Another version of the scene on screen: the objects whose content is the same stay (drawn,
    // selected, their GPU buffers kept); only the changed, added and removed ones are swapped. Not
    // for rigs or animation (their skeletons and clips span objects), Edit Mode, or another scene.
    // Returns false when the whole scene loads instead.
    mergeVersion(gltf, bytes, tag, source) {
      if (!this.model || this.options.live || this.loadedScene !== (this.options.sceneKey ?? null)) return false;
      if (this.editing() || this.bones.size || this.clips?.length || gltf.animations?.length || gltf.parser.json.skins?.length) return false;
      if (this.model.children.some(child => !child.userData.fabricSignature)) return false;
      this.tagNodes(gltf);
      this.signUnits(gltf, bytes);
      // Streamed operations shown on top go first: the units are then as they were loaded.
      this.sceneOps?.revertAll?.();
      const old = new Map(this.model.children.map(child => [child.userData.fabricUnit, child]));
      const incoming = [...gltf.scene.children];
      if (incoming.some(root => !root.userData.fabricSignature)) return false;
      const changed = [], kept = new Set(), stays = new Map();
      this.gizmo?.hide();
      for (const root of incoming) {
        const before = old.get(root.userData.fabricUnit);
        if (before && before.userData.fabricSignature === root.userData.fabricSignature
          && before.userData.fabricLoaded === this.unitState(before)) {
          kept.add(before);
          stays.set(root, before);
          gltf.scene.remove(root);
          this.release(root);
          continue;
        }
        if (before) this.removeUnit(before);
        this.model.add(root);
        this.prepareMeshes(root);
        changed.push(root);
      }
      for (const child of [...this.model.children]) if (!kept.has(child) && !changed.includes(child)) this.removeUnit(child);
      this.sceneOps?.forget();
      this.cameras = (gltf.cameras ?? []).map(camera => this.constructor.keptCounterpart(camera, stays));
      this.revision = {...tag, ...this.definedTag(source)}.revision;
      this.dirty = false;
      this.loadedScene = this.options.sceneKey ?? null;
      this.mergedUnits = {kept:kept.size, changed:changed.length};
      // For diagnostics and the preview harness: what the last version change kept and swapped.
      globalThis.__fabricLastMerge = {...this.mergedUnits, at:Date.now()};
      this.refreshStage();
      this.loading = false;
      this.render();
      return true;
    }

    // The object on screen for `object` of a newly loaded version: in a unit kept from the version
    // before (`stays`: the new root, released, to the root still drawn), the one at the same place
    // in the kept unit (same signature, so the same structure); otherwise `object` itself.
    static keptCounterpart(object, stays) {
      const path = [];
      let node = object;
      while (node?.parent) { path.push(node.parent.children.indexOf(node)); node = node.parent; }
      const kept = stays.get(node);
      if (!kept) return object;
      let found = kept;
      for (const index of path.reverse()) found = found?.children?.[index];
      return found ?? object;
    }

    // Each object remembers its glTF node name, and each top-level object the unit key the backend uses.
    tagNodes(gltf) {
      const json = gltf.parser.json, counts = new Map();
      gltf.scene.traverse(object => {
        const id = gltf.parser.associations.get(object)?.nodes;
        if (id == null) return;
        object.userData.fabricNode = json.nodes[id]?.name ?? '';
        if (json.nodes[id]?.mesh != null) object.userData.fabricMeshNode = true;
      });
      for (const root of gltf.scene.children) {
        const id = gltf.parser.associations.get(root)?.nodes;
        const base = (id != null && json.nodes[id]?.name) || 'node '+id;
        const seen = (counts.get(base) ?? 0) + 1;
        counts.set(base,seen);
        root.userData.fabricUnit = seen === 1 ? base : base+'#'+seen;
      }
    }

    prepareMeshes(root) {
      root.traverse(mesh=>{
        if (!mesh.isMesh || mesh.userData.fabricPrepared) return;
        mesh.userData.fabricPrepared = true;
        let name = '';
        for (let node=mesh; node && node!==this.model; node=node.parent) {
          if (node.userData.fabricMeshNode) {
            name = node.userData.fabricNode || node.name;
            break;
          }
        }
        mesh.userData.fabricName = name || mesh.name;
        mesh.castShadow = mesh.receiveShadow = true;
        const multiple = Array.isArray(mesh.material);
        const source = multiple?mesh.material:[mesh.material];
        const materials = source.map(material=>material.clone());
        const neutral = source.map(material=>new this.THREE.MeshStandardMaterial({
          color:0xa0a4a4,roughness:.85,side:material.side
        }));
        const unlit = source.map(material=>new this.THREE.MeshBasicMaterial({
          color:material.color??0xffffff,map:material.map,vertexColors:material.vertexColors,
          side:material.side,transparent:material.transparent,opacity:material.opacity,
          alphaMap:material.alphaMap,alphaTest:material.alphaTest,depthWrite:material.depthWrite,
          toneMapped:false
        }));
        const neutralUnlit=source.map(material=>new this.THREE.MeshBasicMaterial({
          color:0xa0a4a4,side:material.side,toneMapped:false
        }));
        const toon = source.map(material=>new this.THREE.MeshToonMaterial({
          color:material.color??0xffffff,map:material.map,vertexColors:material.vertexColors,
          gradientMap:this.toonGradient,side:material.side,transparent:material.transparent,
          opacity:material.opacity,alphaMap:material.alphaMap,alphaTest:material.alphaTest,
          depthWrite:material.depthWrite
        }));
        const neutralToon = toon.map(material=>{
          const plain=material.clone();
          plain.map=null;
          plain.vertexColors=false;
          return plain;
        });
        mesh.material = multiple?materials:materials[0];
        this.meshes.push({mesh,source,materials,neutral,unlit,neutralUnlit,toon,neutralToon,multiple});
      });
    }

    setJoints(entries) {
      this.release(this.overlay);
      this.selectedJointMaterial?.dispose();
      this.jointMaterial?.dispose();
      this.overlay.clear();
      this.bones.clear();
      // A unit sphere scaled every frame to a constant size on screen (see render), so joints stay
      // small dots however large the scene around the rig is.
      const marker = new this.THREE.SphereGeometry(1,10,8);
      this.jointMaterial = new this.THREE.MeshBasicMaterial({color:0x79dbc8,depthTest:false});
      this.selectedJointMaterial = new this.THREE.MeshBasicMaterial({color:0xffc56f,depthTest:false});
      for (const {id,bone,name} of entries) {
        if (!bone) continue;
        const dot = new this.THREE.Mesh(marker,this.jointMaterial);
        dot.renderOrder = 10;
        this.overlay.add(dot);
        this.bones.set(id,{id,bone,dot,name,restPosition:bone.position.clone(),restRotation:bone.quaternion.clone()});
      }
      this.links = new this.THREE.LineSegments(new this.THREE.BufferGeometry(),
        new this.THREE.LineBasicMaterial({color:0x79dbc8,depthTest:false,transparent:true,opacity:.82}));
      this.links.renderOrder = 9;
      this.links.frustumCulled = false;
      this.links.geometry.setAttribute('position',new this.THREE.BufferAttribute(new Float32Array(this.bones.size*6),3));
      this.overlay.add(this.links);
    }

    // After live updates the objects match the finished scene, but joint ids and camera order index
    // that scene's GLB: rebuild them by node name from its JSON chunk, without reloading anything.
    reindex(asset) {
      let json;
      try { json = FabricRigGLB.documentOf(asset.glb); } catch { return; }
      const byName = new Map();
      this.model.traverse(object => {
        const name = object.userData.fabricNode;
        if (name != null && !byName.has(name)) byName.set(name,object);
      });
      const joints = [...new Set((json.skins || []).flatMap(skin => skin.joints))];
      this.setJoints(joints.map(id => ({id,bone:byName.get(json.nodes[id]?.name),name:json.nodes[id]?.name || 'Joint '+id})));
      this.cameras = (json.cameras || []).map((_,index) => {
        const node = json.nodes?.find(item => item.camera === index);
        const object = node && byName.get(node.name);
        return object?.isCamera ? object : object?.children.find(child => child.isCamera);
      }).filter(Boolean);
      this.dirty = false;
    }

    // The scene the job started from, as the backend hashed it; updates name this revision as their base.
    tagAsset(asset, revision, images) {
      if (!asset || typeof revision !== 'string') return;
      this.tags.set(asset,{revision,images});
      if (this.asset === asset && this.target === asset && this.model && !this.busy && !this.dirty) {
        this.revision = revision;
        this.registerImages(images);
      }
    }

    definedTag(asset) {
      const tag = this.tagOf(asset), defined = {};
      if (tag.revision !== undefined) defined.revision = tag.revision;
      if (tag.images) defined.images = tag.images;
      return defined;
    }

    tagOf(asset) {
      const tag = this.tags.get(asset);
      return {
        revision:typeof asset?.revision === 'string' ? asset.revision : tag?.revision,
        images:asset?.imageHashes ?? asset?.image_hashes ?? tag?.images ?? null,
      };
    }

    // The image cache runs before GLTFLoader's own texture extensions: a WebP or AVIF texture names
    // its image only inside EXT_texture_webp / EXT_texture_avif, and a live update replaces an image
    // the viewport already holds with a placeholder that only the cache can resolve.
    glbLoader(GLTFLoader) {
      const loader = new GLTFLoader();
      loader.pluginCallbacks.unshift(parser => this.imagePlugin(parser));
      return loader;
    }

    // Textures by image hash, so an update can name an image the viewport already holds instead of sending it.
    previewTexture(texture) {
      const image=texture?.image;
      if(!window.__fabricEmbedded||!image||texture.isDataTexture||texture.isCompressedTexture||Math.max(image.width||0,image.height||0)<=2048)return texture;
      try{
        this.previewImages??=new WeakMap();
        let canvas=this.previewImages.get(image);
        if(!canvas){
          canvas=document.createElement('canvas');
          const scale=2048/Math.max(image.width,image.height);
          canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
          const context=canvas.getContext('2d');if(!context)return texture;
          context.drawImage(image,0,0,canvas.width,canvas.height);
          this.previewImages.set(image,canvas);
        }
        // A display-only Source preserves the full image in the native scene/export.
        texture.source=new this.THREE.Source(canvas);texture.needsUpdate=true;
      }catch{} // Unsupported image types retain their original texture.
      return texture;
    }

    imagePlugin(parser) {
      const table = this.parseImages, editor = this;
      return {
        name:'FABRIC_image_cache',
        loadTexture(index) {
          const json = parser.json, def = json.textures?.[index];
          const extension = Object.keys(def?.extensions ?? {})
            .find(name => def.extensions[name]?.source != null && parser.plugins?.[name]?.loadTexture);
          const source = extension ? def.extensions[extension].source : def?.source;
          if (source == null) return null;
          const image = json.images?.[source] ?? {};
          const hash = image.extras?.fabric_image ?? table?.[source] ?? null;
          const cached = hash ? editor.textureCache.get(hash) : null;
          if (cached) return Promise.resolve(editor.reuseTexture(cached,json,def));
          if (image.extras?.fabric_cached) {
            editor.missingImages?.add(hash ?? image.name ?? source);
            return Promise.resolve(null);
          }
          const load = extension ? parser.plugins[extension].loadTexture(index) : parser.loadTexture(index);
          return Promise.resolve(load).then(texture => {
            if (texture) {
              editor.previewTexture(texture);
              texture.userData.fabricImageIndex = source;
              if (hash && !image.extras?.fabric_cached) {
                texture.userData.fabricImage = hash;
                if (!editor.textureCache.has(hash)) editor.textureCache.set(hash,texture);
              }
            }
            if (!texture && hash) editor.missingImages?.add(hash);
            return texture;
          });
        },
      };
    }

    reuseTexture(cached, json, def) {
      const {THREE} = this;
      // A clone shares the image source, so the GPU copy is shared too.
      const texture = cached.clone();
      const sampler = json.samplers?.[def.sampler] ?? {};
      const filters = {9728:THREE.NearestFilter,9729:THREE.LinearFilter,9984:THREE.NearestMipmapNearestFilter,
        9985:THREE.LinearMipmapNearestFilter,9986:THREE.NearestMipmapLinearFilter,9987:THREE.LinearMipmapLinearFilter};
      const wraps = {33071:THREE.ClampToEdgeWrapping,33648:THREE.MirroredRepeatWrapping,10497:THREE.RepeatWrapping};
      texture.flipY = false;
      texture.magFilter = filters[sampler.magFilter] ?? THREE.LinearFilter;
      texture.minFilter = filters[sampler.minFilter] ?? THREE.LinearMipmapLinearFilter;
      texture.wrapS = wraps[sampler.wrapS] ?? THREE.RepeatWrapping;
      texture.wrapT = wraps[sampler.wrapT] ?? THREE.RepeatWrapping;
      texture.generateMipmaps = texture.minFilter !== THREE.NearestFilter && texture.minFilter !== THREE.LinearFilter;
      texture.userData = {...cached.userData};
      return texture;
    }

    registerImages(images) {
      if (!Array.isArray(images) || !this.model) return;
      this.model.traverse(object => {
        for (const material of [object.material].flat().filter(Boolean)) {
          for (const value of Object.values(material)) {
            const index = value?.isTexture ? value.userData.fabricImageIndex : undefined;
            const hash = index != null ? images[index] : null;
            if (!hash || value.userData.fabricImage) continue;
            value.userData.fabricImage = hash;
            if (!this.textureCache.has(hash)) this.textureCache.set(hash,value);
          }
        }
      });
    }

    // Outside agent work, keep only the textures the scene on screen uses.
    pruneTextures() {
      const used = new Set();
      this.model?.traverse(object => {
        for (const material of [object.material].flat().filter(Boolean)) {
          for (const value of Object.values(material)) if (value?.isTexture) used.add(value);
        }
      });
      for (const [hash,texture] of this.textureCache) {
        if (used.has(texture)) continue;
        texture.dispose();
        this.textureCache.delete(hash);
      }
    }

    // A short glow on the changed objects and a fading outline around them.
    highlight(objects) {
      const {THREE} = this;
      const now = performance.now();
      const members = new Set();
      for (const object of objects) object.traverse(child => members.add(child));
      for (const entry of this.meshes) if (members.has(entry.mesh)) this.flashing.set(entry,now);
      for (const object of objects) {
        const box = new THREE.Box3().setFromObject(object);
        if (box.isEmpty()) continue;
        const outline = new THREE.Box3Helper(box,0x4fd1c5);
        outline.material.transparent = true;
        outline.material.depthWrite = false;
        outline.material.toneMapped = false;
        outline.userData.started = now;
        this.flashGroup.add(outline);
      }
      if (!this.flashFrame) this.flashFrame = requestAnimationFrame(() => this.animateFlash());
    }

    animateFlash() {
      this.flashFrame = 0;
      const now = performance.now(), duration = 1400;
      const color = this.flashColor ??= new this.THREE.Color(0x4fd1c5);
      for (const [entry,started] of this.flashing) {
        const t = (now-started)/duration;
        const strength = t >= 1 ? 0 : (1-t)**2*.7;
        for (const material of [entry.mesh.material].flat()) {
          const base = material.userData.fabricBase;
          if (!base) continue;
          if (material.emissive && base.emissive) material.emissive.copy(base.emissive).lerp(color,strength);
          else if (material.color && base.color) material.color.copy(base.color).lerp(color,strength*.6);
        }
        if (t >= 1) this.flashing.delete(entry);
      }
      for (const outline of [...this.flashGroup.children]) {
        const t = (now-outline.userData.started)/duration;
        if (t >= 1) {
          outline.geometry.dispose();
          outline.material.dispose();
          this.flashGroup.remove(outline);
        } else outline.material.opacity = .85*(1-t)**1.5;
      }
      this.render();
      if (this.flashing.size || this.flashGroup.children.length) this.flashFrame = requestAnimationFrame(() => this.animateFlash());
    }

    // Follow agent: glide the camera to frame what changed. Any orbit, pan or zoom cancels the glide.
    frameObjects(objects) {
      if (!this.controls || this.previewCamera || !objects?.length) return;
      const {THREE} = this;
      const box = new THREE.Box3();
      for (const object of objects) if (object.parent) box.expandByObject(object);
      if (box.isEmpty()) return;
      const camera = this.camera;
      const center = box.getCenter(new THREE.Vector3());
      const radius = Math.max(box.getSize(new THREE.Vector3()).length()/2,(this.extent||1)*.04);
      const direction = camera.position.clone().sub(this.controls.target).normalize();
      const distance = camera.isPerspectiveCamera
        ? radius/Math.sin(THREE.MathUtils.degToRad(camera.fov)/2)*1.1
        : camera.position.distanceTo(this.controls.target);
      const from = {target:this.controls.target.clone(),position:camera.position.clone(),zoom:camera.zoom};
      const to = {target:center,position:center.clone().addScaledVector(direction,distance),
        zoom:camera.isOrthographicCamera ? clamp((this.extent||1)*.67/(radius*1.25),.05,40) : camera.zoom};
      const glide = {};
      this.follow = glide;
      const started = performance.now(), duration = 700;
      const step = () => {
        if (this.follow !== glide) return;
        const t = Math.min(1,(performance.now()-started)/duration);
        const eased = t<.5 ? 2*t*t : 1-(-2*t+2)**2/2;
        this.controls.target.lerpVectors(from.target,to.target,eased);
        camera.position.lerpVectors(from.position,to.position,eased);
        camera.zoom = from.zoom+(to.zoom-from.zoom)*eased;
        camera.updateProjectionMatrix();
        this.controls.update();
        this.render();
        if (t < 1) requestAnimationFrame(step);
        else this.follow = null;
      };
      requestAnimationFrame(step);
    }

    // Frames the scene objects with these names (the chat's "Show <object>").
    frameNamed(names) {
      const wanted = new Set(names), found = [];
      this.model?.traverse?.(object => { if (object.isMesh && (wanted.has(object.name) || wanted.has(object.userData?.name) || wanted.has(object.parent?.name))) found.push(object); });
      if (found.length) this.frameObjects(found);
      return found.length;
    }

    followLatest() {
      if (this.lastChanged?.length) this.frameObjects(this.lastChanged.filter(object => object.parent));
    }

    placeStage(box) {
      const {THREE} = this;
      const radius = Math.max(this.extent/2,1e-3);
      this.ground.scale.set(1000,1000,1);
      this.ground.position.set(0,-.001,0);
      for (const lines of this.grid.children) lines.geometry.dispose();
      this.grid.clear();
      const step = 1;
      const size = 8;
      for (const divisions of [Math.round(size/step)]) {
        const helper = new THREE.GridHelper(size,divisions);
        helper.material.dispose();
        helper.material = this.gridMaterial;
        this.grid.add(helper);
      }
      this.grid.position.set(0,0,0);
      const shadow = this.keyLight.shadow.camera;
      shadow.left = shadow.bottom = -radius*2;
      shadow.right = shadow.top = radius*2;
      shadow.near = radius*.1;
      shadow.far = radius*10;
      shadow.updateProjectionMatrix();
      // glTF parts are often double-sided, so offset along the normal to keep them from shadowing themselves.
      this.keyLight.shadow.normalBias = radius*.01;
      this.keyLight.target.position.copy(this.center);
      this.stageRadius = radius;
    }

    coast() {
      if (this.coasting) return;
      this.coasting = true;
      const step = () => {
        // OrbitControls keeps easing after the pointer lifts; update until the motion settles.
        if (this.controls && !this.panel.hidden && (this.controls.update() || this.steering)) {
          requestAnimationFrame(step);
        } else this.coasting = false;
      };
      requestAnimationFrame(step);
    }

    release(scene) {
      const resources = new Set();
      scene?.traverse(object=>{
        if (object.geometry) resources.add(object.geometry);
        if (object.skeleton) resources.add(object.skeleton);
        const materials = Array.isArray(object.material)?object.material:[object.material];
        for (const material of materials.filter(Boolean)) {
          resources.add(material);
          for (const value of Object.values(material)) {
            // Textures kept by image hash stay for the next update that names them.
            if (value?.isTexture && this.textureCache.get(value.userData.fabricImage) !== value) resources.add(value);
          }
        }
      });
      for (const resource of resources) resource.dispose();
    }

    dispose({keepEdit = false} = {}) {
      this.disposing = true;
      if (!keepEdit) this.editMode?.leave();
      this.disposing = false;
      if (!keepEdit && this.held) { this.dropHeld(this.held); this.held = null; this.onEditHold?.(null); }
      this.gizmo?.hide();
      this.stopAnimation();
      this.mixer?.uncacheRoot(this.model);
      this.mixer = null;
      this.cameras = [];
      if (this.model) {
        for (const {mesh,materials,neutral,unlit,neutralUnlit,toon,neutralToon,multiple} of this.meshes) {
          // Release the textured resources even if the neutral materials are active.
          mesh.material = multiple?materials:materials[0];
          for (const material of [...neutral,...unlit,...neutralUnlit,...toon,...neutralToon]) material.dispose();
        }
        this.world.remove(this.model);
        this.release(this.model);
      }
      for (const {source} of this.meshes) for (const material of source) material.dispose();
      this.clearPolygonEdges();
      this.release(this.overlay);
      this.selectedJointMaterial?.dispose();
      this.jointMaterial?.dispose();
      this.overlay?.clear();
      this.model = null;
      this.links = null;
      this.meshes = [];
      this.bones.clear();
      this.flashing.clear();
      for (const outline of this.flashGroup?.children ?? []) {
        outline.geometry.dispose();
        outline.material.dispose();
      }
      this.flashGroup?.clear();
      this.lastChanged = null;
      this.follow = null;
    }

    unload() {
      this.hide();
      this.generation++;
      this.loading = false;
      this.busy = false;
      this.asset = this.target = null;
      this.maskHidden = null;
      this.revision = null;
      this.dirty = false;
      this.options = null;
      this.clips = [];
      this.selected = null;
      this.dispose();
      for (const texture of this.textureCache.values()) texture.dispose();
      this.textureCache.clear();
      this.previewImages=new WeakMap();
      this.renderer?.renderLists.dispose();
    }

    hide() {
      this.stopAnimation();
      this.cancel();
      this.gizmo?.hide();
      this.panel.hidden = true;
    }

    resetView(axis) {
      if (!this.camera || !this.center) return;
      this.camera=axis?this.orthographic:this.perspective;
      this.controls.object=this.camera;
      this.camera.zoom=1;
      this.width=null;
      // Drop any orbit momentum so the new view does not drift.
      this.controls.enableDamping=false;
      this.controls.update();
      this.controls.enableDamping=true;
      const directions = {x:[1,0,0], y:[0,0,1], z:[0,1,0]};
      const direction = new this.THREE.Vector3(...(directions[axis] || [.85,.55,1.45]));
      this.camera.up.set(0,axis==='z'?0:1,axis==='z'?-1:0);
      this.controls.target.copy(this.center);
      this.camera.position.copy(this.center).add(direction.normalize().multiplyScalar(this.extent*1.6));
      this.controls.enableRotate = true;
      this.axisView = axis || null;
      this.controls.update();
      this.render();
    }

    /** Leaves an X/Y/Z view for perspective, keeping the direction and distance. */
    leaveAxisView() {
      if (!this.axisView) return;
      const ortho = this.camera, target = this.controls.target.clone();
      const offset = ortho.position.clone().sub(target);
      this.axisView = null;
      this.camera = this.perspective;
      this.camera.zoom = 1;
      this.camera.up.set(0, 1, 0);
      // The same direction, at the distance that shows what the orthographic view showed.
      const shown = (ortho.top - ortho.bottom) / (ortho.zoom || 1);
      const distance = shown / (2 * Math.tan(this.THREE.MathUtils.degToRad(this.camera.fov) / 2));
      if (Math.abs(offset.clone().normalize().y) > 0.999) offset.add(new this.THREE.Vector3(0, 0, offset.length() * 0.01));
      this.camera.position.copy(target).add(offset.normalize().multiplyScalar(distance));
      this.camera.updateProjectionMatrix();
      this.controls.object = this.camera;
      this.controls.update();
      this.onLeaveAxis?.();
      this.render();
    }

    pan(event) {
      const height = this.canvas.clientHeight;
      if (!height) return;
      const [x,y] = fabricPanDelta(event,height);
      const camera = this.camera;
      camera.updateMatrixWorld();
      const visibleHeight = camera.isOrthographicCamera
        ? (camera.top-camera.bottom)/camera.zoom
        : 2*camera.position.distanceTo(this.controls.target)*Math.tan(this.THREE.MathUtils.degToRad(camera.fov)/2)/camera.zoom;
      const scale = visibleHeight/height;
      const offset = new this.THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0).multiplyScalar(x*scale);
      const vertical = new this.THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
      offset.addScaledVector(vertical,-y*scale);
      camera.position.add(offset);
      this.controls.target.add(offset);
      this.controls.update();
      this.render();
    }

    sync() {
      if (this.options.animation) {
        this.onAnimation(this.asset,this.clips,this.cameras.map(camera=>camera.name));
      } else {
        this.stopAnimation();
      }
      if (!this.drag && !this.options.animation) this.applyPose(this.options.pose);
      const skeleton = !this.options.animation && this.options.display === 'Skeleton';
      this.overlay.visible = skeleton;
      if (this.shapePanel) this.shapePanel.hidden = !this.shapeTargets?.size || !!this.options.animation;
      this.status.textContent = skeleton
        ? (this.bones.get(this.selected)?.name ?? 'Drag a joint to pose the mesh.')
        : '';
      const selectedNames = new Set(this.options.selection);
      const deleted=new Set([...(this.options.deletedObjects??[]),...(this.maskHidden??[])]);
      const textured = this.options.textures !== false;
      const {style:shading,exposure,tint,lighting,intensity}=this.options.look;
      this.fillLight.intensity=lighting.fill*intensity;
      this.keyLight.intensity=lighting.power*intensity;
      this.keyLight.color.set(lighting.color);
      this.keyLight.position.set(...lighting.key).normalize()
        .multiplyScalar((this.stageRadius??1)*4.4).add(this.center??new this.THREE.Vector3());
      // RoomEnvironment carries far more light than the old studio sky; scale it to keep the presets balanced.
      this.world.environmentIntensity=lighting.environment*intensity*.4;
      const wireframe=this.options.display==='Mesh';
      if (wireframe) this.showTopology(selectedNames);
      else {
        for (const {edges,polygons} of this.meshes) {
          if (edges) edges.visible=false;
          if (polygons) polygons.object.visible=false;
        }
        this.reportTopology([]);
      }
      this.ground.visible=!wireframe&&shading!=='unlit';
      this.ground.material.opacity=.28*clamp(lighting.power*intensity/1.35,0,1);
      const tintColor=new this.THREE.Color(tint??0xffffff);
      const clayColor=new this.THREE.Color(0xc18a6b);
      const neutralColor=new this.THREE.Color(0xa0a4a4);
      const selectionColor=new this.THREE.Color(0xffa928);
      this.renderer.toneMappingExposure=2**exposure;
      for (const {mesh,source,materials,neutral,unlit,neutralUnlit,toon,neutralToon,multiple} of this.meshes) {
        mesh.visible=!deleted.has(mesh.userData.fabricName)&&!mesh.userData.fabricOpHidden;
        const selected = selectedNames.has(mesh.userData.fabricName);
        let active = textured?materials:neutral;
        // Mesh display fills faces flat, like the unlit look, so the edges read on top.
        if(shading==='unlit'||wireframe)active=textured?unlit:neutralUnlit;
        else if(shading==='toon')active=textured?toon:neutralToon;
        else if(shading==='clay')active=neutral;
        mesh.material = multiple?active:active[0];
        active.forEach((material,i)=>{
          if(material.color){
            const base=shading==='clay'?clayColor:textured?(source[i].color??0xffffff):neutralColor;
            material.color.set(base).multiply(tintColor);
            if(shading==='unlit'||material.toneMapped===false)material.color.multiplyScalar(2**exposure);
            if(selected&&!material.emissive)material.color.lerp(selectionColor,.5);
          }
          const flat = shading==='flat';
          if (material.isMeshStandardMaterial && !!material.flatShading!==flat) {
            material.flatShading=flat;
            material.needsUpdate=true;
          }
          // Push the faces back so the edge lines on the same surface win the depth test.
          material.polygonOffset = wireframe;
          material.polygonOffsetFactor = material.polygonOffsetUnits = wireframe?1:0;
          if (material.emissive) {
            const original = textured&&shading!=='clay'?source[i]:null;
            if (original?.emissive) material.emissive.copy(original.emissive);
            else material.emissive.setHex(0);
            if (selected) material.emissive.lerp(new this.THREE.Color(0xffa928),.52);
            const intensity = original?.emissiveIntensity ?? 1;
            material.emissiveIntensity = selected ? Math.max(1,intensity) : intensity;
          }
          // The look before any change highlight, which fades back to it.
          material.userData.fabricBase = {color:material.color?.clone(),emissive:material.emissive?.clone()};
        });
      }
      this.setTransforms(this.options.overrides, false);
      this.gizmo?.sync();
      this.render();
    }

    // Puts objects (by name) at viewport transforms ({position, quaternion, scale},
    // parent-relative): gizmo moves Blender has not confirmed yet, or a revert.
    // The object being dragged keeps following the pointer.
    setTransforms(transforms, render = true) {
      if (!transforms?.size || !this.model || !this.gizmo) return;
      for (const [name, transform] of transforms) {
        const object = this.gizmo.findObject(name);
        if (!object || object === this.gizmo.drag?.object || !transform) continue;
        object.position.fromArray(transform.position);
        object.quaternion.fromArray(transform.quaternion);
        object.scale.fromArray(transform.scale);
        object.updateMatrixWorld(true);
      }
      if (render) this.render();
    }

    // The preview mesh (scene_worker.py viewport_meshes) Blender sent for an object, by name.
    previewMesh(name) {
      const meshes = this.asset?.meshes ?? [];
      if (this.previewIndex?.meshes !== meshes) this.previewIndex = {meshes, byName:new Map(meshes.map(mesh => [mesh.name, mesh]))};
      return this.previewIndex.byName.get(name) ?? null;
    }

    // Blender's polygons on the viewer's triangles for mesh `name`: the one source every view that
    // draws edges uses (the Mesh display here, Edit Mode's edges, edge and face select). A GLB has
    // only triangles; topology.js `bindPolygons` matches the scene preview's polygons to them.
    //   state 'polygons'   binding (polygon and real edges per triangle), counts as Blender has them
    //         'triangles'  an all-triangle mesh: its triangles are its polygons
    //         'unknown'    no preview describes these triangles: views draw triangles and say so
    // It is bound once per version of the triangles and of the preview. A binding is keyed by the
    // viewer's vertex indices, so vertex moves (Edit Mode, an agent's live update, a move Blender has
    // not answered yet) keep it; when a preview stops matching, the last binding of the same
    // triangle list carries on. A new triangle list with no matching preview is 'unknown' until
    // Blender's next scene arrives.
    polygonTopology(name) {
      const node = this.meshNode(this.model, name), primitives = this.primitivesOf(node);
      if (!node || !primitives.length || !window.FabricEditMode || !window.FabricTopology) return null;
      const preview = this.previewMesh(name), {source, known, loading} = this.polygonSourceOf(name, preview);
      const geometries = primitives.map(mesh => mesh.geometry);
      this.polygonBindings ??= new Map();
      const cached = this.polygonBindings.get(name);
      // A preview names the mesh's version (`topology.key`): a new scene result with the same version
      // (an edit elsewhere, an undo) keeps the binding and its drawn lines.
      const key = preview?.topology?.key;
      const identity = key ? key + '|' + (known ? 'known' : source?.positions ? 'fetched' : source ? 'inline' : loading ? 'loading' : 'none') : source;
      if (cached && cached.node === node && cached.identity === identity && cached.geometries.length === geometries.length
        && cached.geometries.every((geometry, i) => geometry === geometries[i])) return cached;
      const raw = FabricEditMode.rawGeometry(primitives);
      let result;
      if (known) result = {state:'triangles', counts:known.counts ?? null};
      // While a new version's polygons load, the last binding of the same triangles carries on (a
      // vertex move keeps the polygons); a new triangle list draws triangles until they arrive.
      else if (!source && loading && cached?.state === 'polygons' && cached.topology === raw.topology)
        result = {state:'polygons', binding:cached.binding, counts:cached.counts, carried:true};
      else if (!source) result = {state:'unknown', loading};
      else if (FabricTopology.allTriangles(source)) result = {state:'triangles', counts:FabricTopology.previewPolygons(source)?.counts ?? null};
      // The same version of the mesh (its key hashes Blender's positions and transform) on a new copy
      // of the same triangles: a commit that rebuilt this object's unit. The binding is by index.
      else if (key && cached?.state === 'polygons' && !cached.carried && cached.identity === identity && cached.topology === raw.topology)
        result = {state:'polygons', binding:cached.binding, counts:cached.counts};
      else {
        node.updateMatrixWorld(true);
        // A skinned mesh's vertices are in its bind space, which need not be the node's world.
        const matrices = [node.matrixWorld, ...primitives.filter(mesh => mesh.isSkinnedMesh).map(mesh => mesh.bindMatrix),
          new this.THREE.Matrix4()];
        let binding = null;
        for (const matrix of matrices) if ((binding = FabricTopology.bindPolygons(raw.positions, raw.triangles, matrix.elements, source))) break;
        // A sheared world matrix (non-uniform scale up a rotated hierarchy) the GLB holds only nearly:
        // matched in the object's own space, which both sides have exactly. The local source is kept
        // with the fetched one, so its polygons are counted once.
        if (!binding && source.local) {
          source.localSource ??= {...source, positions:source.local};
          binding = FabricTopology.bindPolygons(raw.positions, raw.triangles, this.localMatrix(node, primitives).elements, source.localSource);
        }
        if (binding) result = {state:'polygons', binding, counts:binding.counts};
        else if (cached?.state === 'polygons' && cached.topology === raw.topology)
          result = {state:'polygons', binding:cached.binding, counts:cached.counts, carried:true};
        else result = {state:'unknown'};
      }
      const offsets = [0];
      for (const mesh of primitives) offsets.push(offsets[offsets.length - 1] + mesh.geometry.attributes.position.count);
      Object.assign(result, {name, node, source, known, identity, geometries, primitives, offsets, topology:raw.topology, triangles:raw.triangles});
      this.polygonBindings.set(name, result);
      return result;
    }

    // Where mesh `name`'s polygons come from. A scene preview's `topology` (scene_worker.py
    // viewport_meshes) names the version of the mesh the GLB carries: an all-triangle mesh needs no
    // polygons (`known`: its counts), a small one carries them in the preview (`inline`), any other
    // is fetched once per version from Blender (polygon-store.js) while its triangles are drawn
    // (`loading`). Older previews are their own source (`base` when modifiers changed the mesh).
    polygonSourceOf(name, preview) {
      const info = preview?.topology;
      if (!info) return {source:preview?.base ?? preview ?? null};
      if (FabricTopology.allTriangles(info)) return {known:info};
      if (info.inline) return {source:preview};
      const store = this.polygonStore;
      const found = store?.get(info.key);
      if (found?.positions) return {source:found};
      if (found || !store) return {source:null};
      const ask = store.request(name, info.key);
      ask.then(answer => { if (answer) this.polygonsArrived(); });
      return {source:null, loading:true};
    }

    // Fetched polygons are here: views that drew triangles meanwhile redraw with them.
    polygonsArrived() {
      if (this.polygonsQueued) return;
      this.polygonsQueued = true;
      queueMicrotask(() => {
        this.polygonsQueued = false;
        if (!this.model || !this.options) return;
        if (this.options.display === 'Mesh') this.showTopology(new Set(this.options.selection));
        if (this.editMode?.active && this.editMode.syncPolygons()) this.editMode.overlays();
        this.onPolygons?.();
        this.render();
      });
    }

    // From a node's primitives' geometry to the node's own space: the primitives' transforms below it.
    localMatrix(node, primitives) {
      const first = primitives[0];
      if (!first || first === node) return new this.THREE.Matrix4();
      node.updateMatrixWorld(true);
      return new this.THREE.Matrix4().copy(node.matrixWorld).invert().multiply(first.matrixWorld);
    }

    // A polygon topology's boundary edges for one of its primitives, in that primitive's indices.
    polygonLines(topology, primitive) {
      if (!topology.lines) {
        // Per binding: a reused binding (same triangles) reuses its edges.
        const edges = topology.binding.allEdges ??= FabricTopology.boundaryEdges(topology.binding, topology.triangles);
        const {offsets} = topology, parts = topology.primitives.map(() => []);
        for (let i = 0; i < edges.length; i += 2) {
          let p = 0;
          while (edges[i] >= offsets[p + 1]) p++;
          parts[p].push(edges[i] - offsets[p], edges[i + 1] - offsets[p]);
        }
        topology.lines = new Map(topology.primitives.map((mesh, p) =>
          [mesh, (offsets[p + 1] > 65535 ? Uint32Array : Uint16Array).from(parts[p])]));
      }
      return topology.lines.get(primitive) ?? null;
    }

    // The Mesh display draws every edge on screen, so the wire is the real topology at any density:
    // Blender's polygon edges (polygonTopology) on the GLB's own vertex buffer, so they follow vertex
    // moves, transforms and skinning; triangle edges for all-triangle meshes, and, saying so
    // (onTopology), for meshes whose polygons are not known yet.
    showTopology(selected) {
      const {THREE} = this;
      const unknown = new Set();
      for (const entry of this.meshes) {
        const name = entry.mesh.userData.fabricName;
        if (this.options.deletedObjects?.includes(name) || this.maskHidden?.has(name)) {
          if (entry.edges) entry.edges.visible = false;
          if (entry.polygons) entry.polygons.object.visible = false;
          continue;
        }
        const {mesh} = entry, source = mesh.geometry;
        const topology = this.polygonTopology(name);
        const polygons = topology?.state === 'polygons';
        if (topology?.state === 'unknown') unknown.add(name);
        if (polygons && entry.polygons?.topology !== topology) {
          this.dropPolygonLines(entry);
          const index = this.polygonLines(topology, mesh);
          let object;
          if (mesh.isSkinnedMesh) {
            // Lines cannot skin: a wireframe of degenerate triangles (a, b, b) on the same skeleton
            // draws each edge once and follows the pose.
            const geometry = new THREE.BufferGeometry();
            for (const [key, attribute] of Object.entries(source.attributes)) geometry.setAttribute(key, attribute);
            const triangles = new (index instanceof Uint32Array ? Uint32Array : Uint16Array)(index.length / 2 * 3);
            for (let i = 0, k = 0; i < index.length; i += 2) { triangles[k++] = index[i]; triangles[k++] = index[i+1]; triangles[k++] = index[i+1]; }
            geometry.setIndex(new THREE.BufferAttribute(triangles, 1));
            object = new THREE.SkinnedMesh(geometry);
            object.bindMode = mesh.bindMode;
            object.bind(mesh.skeleton, mesh.bindMatrix);
          } else {
            const geometry = new THREE.BufferGeometry();
            // Share the vertex buffer with the mesh; only the edge index is new.
            geometry.setAttribute('position', source.getAttribute('position'));
            geometry.setIndex(new THREE.BufferAttribute(index, 1));
            object = new THREE.LineSegments(geometry);
          }
          object.raycast = () => {};
          object.userData.fabricPolygonEdges = true;
          mesh.add(object);
          entry.polygons = {topology, object};
        }
        if (!polygons && entry.polygons) this.dropPolygonLines(entry);
        if (!polygons && !entry.edges) {
          if (mesh.isSkinnedMesh) {
            // Lines cannot skin; a wireframe copy on the same skeleton follows the pose.
            entry.edges = new THREE.SkinnedMesh(source);
            entry.edges.bindMode = mesh.bindMode;
            entry.edges.bind(mesh.skeleton,mesh.bindMatrix);
          } else {
            const position = source.getAttribute('position');
            const geometry = new THREE.BufferGeometry();
            // Share the vertex buffer with the mesh; only the edge index is new.
            geometry.setAttribute('position',position);
            geometry.setIndex(new THREE.BufferAttribute(
              FabricTopology.uniqueEdges(source.index?.array ?? null,position.count),1));
            entry.edges = new THREE.LineSegments(geometry);
          }
          entry.edges.raycast = () => {};
          mesh.add(entry.edges);
        }
        const look = object => this.edgeMaterials[object.isSkinnedMesh?'skinned':'lines'][+selected.has(name)];
        if (entry.edges) {
          entry.edges.visible = !polygons;
          entry.edges.material = look(entry.edges);
        }
        if (entry.polygons) {
          entry.polygons.object.visible = true;
          entry.polygons.object.material = look(entry.polygons.object);
        }
      }
      this.reportTopology([...unknown].sort());
    }

    // Tells the app which meshes draw triangles because their polygons are not known (only when
    // that changes).
    reportTopology(unknown) {
      const key = unknown.join('\n');
      if (this.unknownTopology === key) return;
      this.unknownTopology = key;
      this.onTopology?.(unknown);
    }

    dropPolygonLines(entry) {
      if (!entry.polygons) return;
      const {object} = entry.polygons;
      object.removeFromParent();
      // The attributes are the mesh's own: only the edge index is this geometry's.
      object.geometry.setIndex(null);
      entry.polygons = null;
    }

    clearPolygonEdges() {
      for (const entry of this.meshes ?? []) this.dropPolygonLines(entry);
      this.polygonBindings = new Map();
    }

    applyPose(pose) {
      for (const joint of this.bones.values()) {
        const transform = pose[joint.id];
        if (transform) {
          joint.bone.position.fromArray(transform.translation);
          joint.bone.quaternion.fromArray(transform.rotation);
        } else {
          joint.bone.position.copy(joint.restPosition);
          joint.bone.quaternion.copy(joint.restRotation);
        }
      }
    }

    stopAnimation() {
      this.mixer?.stopAllAction();
      this.playing = null;
      this.setPreviewCamera('');
    }

    setPreviewCamera(index) {
      const camera = index === '' ? null : this.cameras?.[Number(index)];
      if (camera === this.previewCamera) return;
      this.previewCamera = camera;
      if (this.controls) this.controls.enabled = !camera;
      this.render();
    }

    // The camera the viewport is drawn from, in Three.js world space, for a Cycles render.
    // `size` is the drawn area in device pixels; a scene camera keeps its letterboxed aspect.
    viewSpec() {
      if (!this.model || !this.camera || !this.width || !this.height) return null;
      const ratio = window.devicePixelRatio || 1;
      const preview = this.previewCamera;
      if (preview) {
        const aspect = preview.isPerspectiveCamera ? preview.aspect :
          (preview.right-preview.left)/(preview.top-preview.bottom);
        const w = Math.min(this.width,this.height*aspect), h = Math.min(this.height,this.width/aspect);
        return {camera:preview.name,size:[w*ratio,h*ratio]};
      }
      const camera = this.camera, {MathUtils} = this.THREE;
      const spec = {
        position:camera.position.toArray(),target:this.controls.target.toArray(),up:camera.up.toArray(),
        near:camera.near,far:camera.far,size:[this.width*ratio,this.height*ratio]
      };
      if (camera.isOrthographicCamera) spec.orthoHeight = (camera.top-camera.bottom)/camera.zoom;
      else spec.fov = 2*MathUtils.radToDeg(Math.atan(Math.tan(MathUtils.degToRad(camera.fov)/2)/camera.zoom));
      return spec;
    }

    // Screen corners, in canvas pixels, of the bounds of the meshes named `name`, for the agent pointer.
    screenCorners(name) {
      if (!this.model || !this.width || !this.height) return null;
      const box = new this.THREE.Box3();
      for (const {mesh} of this.meshes) if (mesh.userData.fabricName === name) box.expandByObject(mesh);
      if (box.isEmpty()) return null;
      const corners = [];
      for (const x of [box.min.x,box.max.x]) for (const y of [box.min.y,box.max.y]) for (const z of [box.min.z,box.max.z]) {
        corners.push(this.toScreen(new this.THREE.Vector3(x,y,z)));
      }
      return corners;
    }

    // A Blender-space point (Z up) on screen: glTF exports it as (x, z, -y).
    projectScenePoint([x,y,z]) {
      if (!this.model || !this.width || !this.height) return [this.canvas.clientWidth/2,this.canvas.clientHeight/2];
      return this.toScreen(new this.THREE.Vector3(x,z,-y));
    }

    toScreen(point) {
      point.project(this.previewCamera || this.camera);
      return [(point.x+1)/2*this.width,(1-point.y)/2*this.height];
    }

    seekAnimation(name, time) {
      const clip = this.clips?.find(item => item.name === name);
      if (!this.options?.animation || !clip || !this.mixer) return;
      if (this.playing !== clip) {
        this.mixer.stopAllAction();
        this.playing = clip;
        this.mixer.clipAction(clip).reset().play().paused = true;
      }
      this.mixer.clipAction(clip).time = Math.min(time, clip.duration);
      this.mixer.update(0);
      this.render();
    }

    render() {
      if (!this.renderer || this.panel.hidden) return;
      const width=this.canvas.clientWidth,height=this.canvas.clientHeight;
      if (!width || !height) return;
      if (this.width!==width||this.height!==height) {
        this.width=width;
        this.height=height;
        this.renderer.setSize(width,height,false);
        const aspect=width/height;
        if (this.camera.isOrthographicCamera) {
          const vertical=this.extent*.67;
          const horizontal=vertical*aspect;
          Object.assign(this.camera,{left:-horizontal,right:horizontal,top:vertical,bottom:-vertical});
        } else this.camera.aspect=aspect;
        this.camera.updateProjectionMatrix();
      }
      if (this.model && this.links && this.overlay.visible) {
        this.model.updateMatrixWorld(true);
        const positions=this.links.geometry.getAttribute('position');
        const parent=new this.THREE.Vector3();
        let count=0;
        // World units per screen pixel at a point, for the camera this frame renders with.
        const view=this.previewCamera || this.camera, pixels=Math.max(this.canvas.clientHeight||0,1);
        const toCamera=new this.THREE.Vector3();
        const worldPerPixel=point => view.isOrthographicCamera
          ? (view.top-view.bottom)/(view.zoom||1)/pixels
          : 2*Math.tan(this.THREE.MathUtils.degToRad(view.fov)/2)*Math.max(toCamera.subVectors(point,view.getWorldPosition(new this.THREE.Vector3())).length(),1e-6)/pixels;
        for (const joint of this.bones.values()) {
          joint.bone.getWorldPosition(joint.dot.position);
          const active=joint.id===this.selected;
          joint.dot.material=active?this.selectedJointMaterial:this.jointMaterial;
          joint.dot.scale.setScalar(JOINT_PIXELS*(active?1.55:1)*worldPerPixel(joint.dot.position));
          if (joint.bone.parent?.isBone) {
            joint.bone.parent.getWorldPosition(parent);
            positions.setXYZ(count++,parent.x,parent.y,parent.z);
            const point=joint.dot.position;
            positions.setXYZ(count++,point.x,point.y,point.z);
          }
        }
        positions.needsUpdate=true;
        this.links.geometry.setDrawRange(0,count);
      }
      const camera = this.previewCamera;
      const ink = getComputedStyle(this.panel).color;
      if (ink !== this.ink) {
        this.ink = ink;
        this.gridMaterial.color.setStyle(ink);
      }
      // Scene cameras preview what the render sees, so leave the editor floor out of them.
      this.grid.visible = !camera;
      const groundVisible = this.ground.visible;
      if (camera) this.ground.visible = false;
      this.renderer.setViewport(0,0,width,height);
      if (camera) {
        const aspect = camera.isPerspectiveCamera ? camera.aspect :
          (camera.right-camera.left)/(camera.top-camera.bottom);
        const w = Math.min(width,height*aspect), h = Math.min(height,width/aspect);
        this.renderer.clear();
        this.renderer.setViewport((width-w)/2,(height-h)/2,w,h);
      }
      this.applyXray();
      this.renderer.render(this.world,camera || this.camera);
      this.ground.visible = groundVisible;
      if (this.pins?.length) this.placePins();
      // Live Cycles follows every redraw: orbiting, resizing and animation scrubbing.
      this.onView?.();
    }

    pick(clientX,clientY) {
      if (!this.model) return null;
      const rect=this.canvas.getBoundingClientRect();
      this.raycaster.setFromCamera({
        x:(clientX-rect.left)/rect.width*2-1,
        y:1-(clientY-rect.top)/rect.height*2
      },this.camera);
      for (const {mesh} of this.meshes) if (mesh.isSkinnedMesh) mesh.boundingSphere=null;
      return this.raycaster.intersectObjects(this.meshes.filter(item=>item.mesh.visible).map(item=>item.mesh),false)[0]?.object.userData.fabricName??null;
    }

    // "Point at this": the spot under the pointer on the mesh as drawn (a
    // skinned mesh in its pose), in Blender coordinates, with the bone whose
    // skin weights move it most.
    pointAt(clientX,clientY) {
      if (!this.model || !window.FabricPointing) return null;
      const P=window.FabricPointing, {Vector3}=this.THREE;
      const rect=this.canvas.getBoundingClientRect();
      this.raycaster.setFromCamera({x:(clientX-rect.left)/rect.width*2-1,y:1-(clientY-rect.top)/rect.height*2},this.camera);
      // The pose as drawn: bone matrices as the last frame, bounds from the posed vertices.
      for (const {mesh} of this.meshes) if (mesh.isSkinnedMesh) {mesh.skeleton.update();mesh.boundingSphere=null;}
      const hit=this.raycaster.intersectObjects(this.meshes.filter(item=>item.mesh.visible).map(item=>item.mesh),false)[0];
      if (!hit?.face) return null;
      const mesh=hit.object, face=[hit.face.a,hit.face.b,hit.face.c];
      mesh.updateMatrixWorld(true);
      const corners=face.map(index=>mesh.getVertexPosition(index,new Vector3()).applyMatrix4(mesh.matrixWorld).toArray());
      const eye=hit.point.clone().sub(this.raycaster.ray.direction).toArray();
      const normal=P.faceNormal(corners[0],corners[1],corners[2],eye);
      let bone=null;
      const {skinIndex,skinWeight}=mesh.geometry.attributes;
      if (mesh.isSkinnedMesh && skinIndex && skinWeight) {
        const weights=face.map(index=>[[skinIndex.getX(index),skinIndex.getY(index),skinIndex.getZ(index),skinIndex.getW(index)],
          [skinWeight.getX(index),skinWeight.getY(index),skinWeight.getZ(index),skinWeight.getW(index)]]);
        bone=P.boneOf(weights,mesh.skeleton.bones.map(joint=>joint.userData.fabricNode||joint.name));
      }
      return P.pin({object:mesh.userData.fabricName,position:P.toBlender(hit.point.toArray()),normal:P.toBlender(normal),bone});
    }

    // Where files dropped at the pointer land (drop-import.js), in Blender coordinates: the
    // surface under it, else the ground, else the depth the view orbits; with the view's
    // direction and up, which an image plane faces.
    dropAt(clientX,clientY) {
      if (!this.camera || !window.FabricDropImport) return null;
      const rect=this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const {Vector3}=this.THREE, D=window.FabricDropImport;
      this.camera.updateMatrixWorld(true);
      this.raycaster.setFromCamera({x:(clientX-rect.left)/rect.width*2-1,y:1-(clientY-rect.top)/rect.height*2},this.camera);
      const ray=this.raycaster.ray;
      let point=null;
      if (this.model) {
        for (const {mesh} of this.meshes) if (mesh.isSkinnedMesh) {mesh.skeleton.update();mesh.boundingSphere=null;}
        point=this.raycaster.intersectObjects(this.meshes.filter(item=>item.mesh.visible).map(item=>item.mesh),false)[0]?.point.toArray()??null;
      }
      point??=D.groundPoint(ray.origin.toArray(),ray.direction.toArray(),this.model?this.ground.position.y:0);
      if (!point) {
        const depth=this.controls?.target ? this.controls.target.distanceTo(ray.origin) : 5;
        point=ray.origin.clone().addScaledVector(ray.direction,depth).toArray();
      }
      const view=this.camera.getWorldDirection(new Vector3()).toArray();
      const up=new Vector3(0,1,0).applyQuaternion(this.camera.quaternion).toArray();
      const P=window.FabricPointing;
      return {location:P.toBlender(point),view:P.toBlender(view),up:P.toBlender(up)};
    }

    // The user's pins: small numbered markers over the spots, kept in place
    // as the view turns. Clicking one removes it (onRemove(index)).
    showPins(points,onRemove) {
      this.pins=points??[];
      this.onPinRemove=onRemove;
      if (!this.pinLayer) {
        this.pinLayer=document.createElement('div');
        this.pinLayer.className='pin-layer';
        this.panel.append(this.pinLayer);
      }
      this.pinLayer.replaceChildren(...this.pins.map((point,index)=>{
        const marker=document.createElement('button');
        marker.type='button';
        marker.className='point-pin';
        marker.textContent=String(index+1);
        marker.setAttribute('aria-label','Remove point '+(index+1)+' on '+point.object);
        marker.title='Point '+(index+1)+' · on '+point.object+' · click to remove';
        marker.onpointerdown=event=>event.stopPropagation();
        marker.onclick=event=>{event.stopPropagation();this.onPinRemove?.(index)};
        return marker;
      }));
      this.placePins();
    }

    placePins() {
      if (!this.pinLayer || !this.camera || !this.THREE) return;
      const rect=this.canvas.getBoundingClientRect(), {Vector3}=this.THREE;
      this.camera.updateMatrixWorld?.(true);
      [...this.pinLayer.children].forEach((marker,index)=>{
        const point=this.pins[index];
        const at=new Vector3(...window.FabricPointing.toThree(point.position)).project(this.camera);
        marker.hidden=!this.model||Math.abs(at.z)>1;
        marker.style.left=((at.x+1)/2*rect.width)+'px';
        marker.style.top=((1-at.y)/2*rect.height)+'px';
      });
    }

    // ---- Selection ---------------------------------------------------------
    // X-ray on or off (Alt+Z, the toolbar): see-through meshes, selection through them.
    setXray(on) {
      this.xray = !!on;
      this.render();
      this.onXray?.(this.xray);
      if (this.editMode?.active) this.onEditMode?.(true, this.editMode.active.name);
    }
    toggleXray() { this.setXray(!this.xray); }

    // Each drawn mesh's materials see-through in X-ray, as they were otherwise.
    applyXray() {
      for (const {mesh} of this.meshes) {
        for (const material of [mesh.material].flat()) {
          if (!material) continue;
          const saved = material.userData.fabricXray;
          if (this.xray && !saved) {
            material.userData.fabricXray = {transparent:material.transparent, opacity:material.opacity, depthWrite:material.depthWrite};
            Object.assign(material, {transparent:true, opacity:Math.min(material.opacity, .4), depthWrite:false});
            material.needsUpdate = true;
          } else if (!this.xray && saved) {
            Object.assign(material, saved);
            delete material.userData.fabricXray;
            material.needsUpdate = true;
          }
        }
      }
    }

    // Draws the visible meshes alone, each with `material(mesh, index)`, into a target the size
    // of the canvas, and reads back the part `rect` covers ({left, top, right, bottom}, canvas
    // pixels; all of it without one): RGBA bytes, row 0 at the bottom, and where the part starts.
    offscreen(material, rect = null) {
      const {THREE} = this, renderer = this.renderer;
      const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
      if (!renderer || !width || !height || !this.model) return null;
      this.pickTarget ??= new THREE.WebGLRenderTarget(1, 1);
      if (this.pickTarget.width !== width || this.pickTarget.height !== height) this.pickTarget.setSize(width, height);
      const LAYER = 30, camera = this.camera, mask = camera.layers.mask;
      const swapped = [];
      this.meshes.forEach(({mesh}, index) => {
        mesh.layers.enable(LAYER);
        swapped.push([mesh, mesh.material]);
        mesh.material = material(mesh, index);
      });
      const background = this.world.background, color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
      camera.layers.set(LAYER);
      this.world.background = null;
      renderer.setRenderTarget(this.pickTarget);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear();
      renderer.render(this.world, camera);
      renderer.setRenderTarget(null);
      renderer.setClearColor(color, alpha);
      this.world.background = background;
      camera.layers.mask = mask;
      for (const [mesh, original] of swapped) { mesh.material = original; mesh.layers.disable(LAYER); }
      const left = rect ? Math.max(0, Math.floor(rect.left)) : 0, top = rect ? Math.max(0, Math.floor(rect.top)) : 0;
      const right = rect ? Math.min(width, Math.ceil(rect.right) + 1) : width, bottom = rect ? Math.min(height, Math.ceil(rect.bottom) + 1) : height;
      const w = Math.max(1, right - left), h = Math.max(1, bottom - top);
      const bytes = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(this.pickTarget, left, height - top - h, w, h, bytes);
      return {width:w, height:h, bytes, left, top};
    }

    // What the depth buffer depends on: the camera, the canvas, which meshes show and their shapes.
    depthSignature() {
      const camera = this.camera;
      camera.updateMatrixWorld?.();
      return [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, this.canvas.clientWidth, this.canvas.clientHeight,
        this.generation, this.revision, this.shapeVersion | 0, ...this.meshes.map(({mesh}) => mesh.visible ? 1 : 0)].join();
    }

    // The view distance to the nearest drawn surface at each canvas pixel in `bounds` (with a
    // pixel around it; all of the canvas without), Infinity where nothing is: what "visible"
    // means for selection (selection.js), from the GPU. Kept while the view and the meshes stay.
    depthBuffer(bounds = null) {
      const key = bounds ? [bounds.left, bounds.top, bounds.right, bounds.bottom].map(Math.round).join() : 'all';
      const signature = this.depthSignature();
      if (this.depthCache?.signature === signature && (this.depthCache.key === key || this.depthCache.key === 'all')) return this.depthCache;
      const {THREE} = this;
      this.depthMaterial ??= new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking, side:THREE.DoubleSide});
      const rect = bounds && {left:bounds.left - 2, top:bounds.top - 2, right:bounds.right + 2, bottom:bounds.bottom + 2};
      const drawn = this.offscreen(() => this.depthMaterial, rect);
      if (!drawn) return null;
      const {width, height, bytes} = drawn, camera = this.camera, data = new Float32Array(width * height);
      const near = camera.near, far = camera.far, ortho = !!camera.isOrthographicCamera;
      for (let y = 0; y < height; y++) {
        const row = (height - 1 - y) * width * 4;
        for (let x = 0; x < width; x++) {
          const at = row + x * 4, r = bytes[at], g = bytes[at+1], b = bytes[at+2], a = bytes[at+3];
          // three's unpackRGBAToDepth (RGBADepthPacking): r, g, b, a carry ever finer parts.
          const d = r / 256 + g / 65536 + b / 16777216 + a / 4278190080;
          data[y * width + x] = (r & g & b & a) === 255 ? Infinity
            : ortho ? near + d * (far - near) : near * far / (far - d * (far - near));
        }
      }
      return this.depthCache = {signature, key, width, height, scale:1, data, left:drawn.left, top:drawn.top};
    }

    // Which meshes the camera sees inside a canvas shape (box or circle): an id per mesh drawn
    // on the GPU, the ids inside read back. In X-ray, every mesh with a vertex inside or under
    // the shape's centre.
    objectsIn(shape) {
      const sel = window.FabricSelection, names = new Set();
      if (!this.model || this.options.animation) return names;
      if (!this.xray) {
        const {THREE} = this;
        this.idMaterials ??= [];
        const drawn = this.offscreen((mesh, index) => {
          const material = this.idMaterials[index] ??= new THREE.MeshBasicMaterial({toneMapped:false, side:THREE.DoubleSide});
          // Id + 1 in the red, green and blue bytes (white is nothing).
          material.color.setRGB(((index + 1) & 255) / 255, (((index + 1) >> 8) & 255) / 255, (((index + 1) >> 16) & 255) / 255, THREE.LinearSRGBColorSpace);
          return material;
        }, sel.bounds(shape));
        if (drawn) {
          const {width, height, bytes} = drawn, ids = new Int32Array(width * height);
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const at = ((height - 1 - y) * width + x) * 4;
            const id = bytes[at] | (bytes[at+1] << 8) | (bytes[at+2] << 16);
            ids[y * width + x] = bytes[at+3] === 255 && id !== 0xffffff ? id - 1 : -1;
          }
          for (const id of sel.idsInside({width, height, scale:1, ids, left:drawn.left ?? 0, top:drawn.top ?? 0}, shape)) {
            const mesh = this.meshes[id]?.mesh;
            if (mesh?.visible) names.add(mesh.userData.fabricName);
          }
          return names;
        }
      }
      const {Matrix4, Vector3} = this.THREE, rect = {width:this.canvas.clientWidth, height:this.canvas.clientHeight};
      this.model.updateMatrixWorld(true);
      this.camera.updateMatrixWorld(true);
      const projection = new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      const v = new Vector3(), box = sel.bounds(shape);
      const centre = shape.radius !== undefined ? {x:shape.x, y:shape.y} : {x:(box.left + box.right) / 2, y:(box.top + box.bottom) / 2};
      for (const {mesh} of this.meshes) {
        const name = mesh.userData.fabricName;
        if (!mesh.visible || names.has(name)) continue;
        const count = mesh.geometry.attributes.position.count, screen = new Float32Array(count * 2);
        let hit = false;
        for (let i = 0; i < count && !hit; i++) {
          mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).applyMatrix4(projection);
          screen[i*2] = (v.x + 1) / 2 * rect.width; screen[i*2+1] = (1 - v.y) / 2 * rect.height;
          if (Math.abs(v.z) <= 1 && sel.inside(shape, screen[i*2], screen[i*2+1])) hit = true;
        }
        if (!hit) {
          // A face larger than the shape: the shape's centre lies on it.
          const index = mesh.geometry.index?.array;
          const corner = k => index ? index[k] : k, total = index ? index.length : count;
          for (let t = 0; t + 2 < total && !hit; t += 3) {
            const [a, b, c] = [corner(t), corner(t+1), corner(t+2)];
            const [ax, ay, bx, by, cx, cy] = [screen[a*2], screen[a*2+1], screen[b*2], screen[b*2+1], screen[c*2], screen[c*2+1]];
            const area = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
            if (!area) continue;
            const s = ((bx-centre.x)*(cy-centre.y) - (by-centre.y)*(cx-centre.x)) / area, u = ((cx-centre.x)*(ay-centre.y) - (cy-centre.y)*(ax-centre.x)) / area;
            hit = s >= 0 && u >= 0 && s + u <= 1;
          }
        }
        if (hit) names.add(name);
      }
      return names;
    }

    start(event) {
      if (event.button!==0 || !this.model || this.options.animation || globalThis.FabricKeys?.contextClick(event)) return;
      this.clickStart={x:event.clientX,y:event.clientY};
      if (this.options.locked || event.shiftKey || this.options.display!=='Skeleton') return;
      const rect=this.canvas.getBoundingClientRect();
      let nearest=null,distance=18;
      for (const joint of this.bones.values()) {
        const point=joint.dot.position.clone().project(this.camera);
        if (Math.abs(point.z)>1) continue;
        const x=rect.left+(point.x+1)*rect.width/2;
        const y=rect.top+(1-point.y)*rect.height/2;
        const radius=Math.hypot(event.clientX-x,event.clientY-y);
        if (radius<distance) { nearest=joint;distance=radius; }
      }
      if (!nearest) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      this.canvas.focus();
      this.canvas.setPointerCapture(event.pointerId);
      this.controls.enabled=false;
      this.selected=nearest.id;
      this.status.textContent=nearest.name;
      this.drag={joint:nearest,x:event.clientX,y:event.clientY,
        position:nearest.bone.position.clone(),rotation:nearest.bone.quaternion.clone(),changed:false};
      this.render();
    }

    move(event) {
      if (!this.drag) return;
      event.stopImmediatePropagation();
      const {joint,x,y,position,rotation}=this.drag;
      const delta=(event.clientX-x)-(event.clientY-y);
      const pixels=Math.abs(delta)>2?delta:0;
      const axis=new this.THREE.Vector3().setComponent(this.options.axis,1);
      if (this.options.mode==='move') {
        const scale=this.extent/Math.max(this.width,100);
        const limit=this.extent*4;
        joint.bone.position.copy(position).addScaledVector(axis,clamp(pixels*scale,-limit,limit));
      } else {
        const radians=clamp(pixels*.012,-Math.PI*2,Math.PI*2);
        joint.bone.quaternion.copy(rotation).multiply(new this.THREE.Quaternion().setFromAxisAngle(axis,radians)).normalize();
      }
      this.drag.changed=pixels!==0;
      this.render();
    }

    finish(event) {
      const click=this.clickStart;
      this.clickStart=null;
      if (!this.drag) {
        // A press on a gizmo handle moves the object; it does not change the selection.
        if (this.gizmo?.consumes()) return;
        // In Edit Mode a click selects vertices (edit-mode.js), not objects.
        if (this.editMode?.active) return;
        if (click && event.button===0 && Math.hypot(event.clientX-click.x,event.clientY-click.y)<5) {
          this.selected=null;
          this.onMesh(this.pick(event.clientX,event.clientY),event.shiftKey);
        }
        return;
      }
      const {joint,changed}=this.drag;
      this.drag=null;
      this.controls.enabled=true;
      if (changed) {
        this.onPose(joint.id,{
          translation:joint.bone.position.toArray(),
          rotation:joint.bone.quaternion.toArray(),
          scale:joint.bone.scale.toArray()
        });
      }
    }

    cancel() {
      this.clickStart=null;
      if (!this.drag) return;
      const {joint,position,rotation}=this.drag;
      this.drag=null;
      joint.bone.position.copy(position);
      joint.bone.quaternion.copy(rotation);
      this.controls.enabled=true;
      this.render();
    }
  };
})();
