// Files dropped on the app: where they go and what Fabric does with them.
//
// Over the 3D viewport a drop imports into the scene, as File > Import does: 3D models land at
// the drop point, images become textured planes facing the view (Blender's "Import Images as
// Planes"; scene_drop_import.py), all in one undo step. Over the Storyboard they become cards;
// anywhere else they attach to the chat, as before.
//
// Plain functions, so Node tests can load them.
(root => {
  // The formats File > Import takes (scene.rs FORMATS; .meshy gets Fabric's export hint there).
  const MODEL = /\.(glb|gltf|blend|blender|obj|stl|fbx|ply|meshy)$/i;
  // The images Blender textures a plane with and Fabric reads (scene.rs).
  const IMAGE = /\.(png|jpe?g|webp)$/i;
  const isModel = file => MODEL.test(file?.name ?? '');
  const isImage = file => IMAGE.test(file?.name ?? '');
  const SUPPORTED = 'Fabric imports 3D models (GLB, glTF, FBX, OBJ, BLEND, STL, PLY) and images (PNG, JPEG, WebP).';

  // Where a drop over `element` goes: 'viewport', 'storyboard' or 'chat' (the default, as before).
  // `view` is the conversation's view: the viewport takes drops in the 3D Editor ('main').
  function zone(element, {page = 'scene', view = 'main'} = {}) {
    if (page !== 'scene' || !element?.closest) return 'chat';
    if (view === 'storyboard' && element.closest('.storyboard')) return 'storyboard';
    if (view === 'main' && element.closest('.stage')) return 'viewport';
    return 'chat';
  }

  // What a viewport drop imports. A .gltf brings its companions (.bin, textures) with it, so
  // with one in the drop every file goes to the model import (scene.rs resolves them by name).
  function sort(files) {
    const list = [...(files ?? [])];
    if (list.some(file => /\.gltf$/i.test(file.name ?? ''))) return {models:list, images:[], unsupported:[]};
    return {
      models:list.filter(isModel),
      images:list.filter(file => !isModel(file) && isImage(file)),
      unsupported:list.filter(file => !isModel(file) && !isImage(file)),
    };
  }

  // A drop on the viewport, decided: {action:'import', models, images, label} or
  // {action:'refuse', reason}. Nothing is imported when a file cannot be.
  function plan(files, {busy = false, editing = false, sceneLoaded = true} = {}) {
    const {models, images, unsupported} = sort(files);
    if (!models.length && !images.length && !unsupported.length) return {action:'refuse', reason:''};
    if (unsupported.length) {
      const names = unsupported.map(file => file.name).join(', ');
      return {action:'refuse', reason:`Cannot import ${names}. ${SUPPORTED}`};
    }
    if (busy) return {action:'refuse', reason:'Fabric is working on this scene. Drop the files again when it finishes.'};
    if (editing) return {action:'refuse', reason:'Leave Edit Mode (Tab) to import files into the scene.'};
    if (!sceneLoaded) return {action:'refuse', reason:'The scene is still loading. Drop the files again in a moment.'};
    return {action:'import', models, images, label:label([...models.filter(isModel), ...images])};
  }

  // The history step's name: "Imported chair.glb", "Imported chair.glb and photo.png", "Imported 4 files".
  function label(files) {
    const names = files.map(file => file.name);
    if (!names.length) return 'Imported files';
    if (names.length === 1) return 'Imported ' + names[0];
    if (names.length === 2) return 'Imported ' + names[0] + ' and ' + names[1];
    return 'Imported ' + names.length + ' files';
  }

  // What the highlight says while files are held over each zone.
  const HINTS = {viewport:'Import into scene', chat:'Attach to chat', storyboard:'Add to Storyboard'};
  const hint = where => HINTS[where] ?? '';

  // Where a ray (Three.js coordinates, Y up) meets the ground at height `floor`, or null when it
  // runs level or upward.
  function groundPoint(origin, direction, floor = 0) {
    const [ox, oy, oz] = origin, [dx, dy, dz] = direction;
    if (!(dy < -1e-6)) return null;
    const t = (floor - oy) / dy;
    if (!(t >= 0)) return null;
    return [ox + dx * t, floor, oz + dz * t];
  }

  // The placement sent with the import (scene.rs `drop_import`): Blender coordinates.
  function placement(spot) {
    const ok = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    if (!spot || !ok(spot.location) || !ok(spot.view) || !ok(spot.up)) return null;
    if (Math.hypot(...spot.view) < 1e-9) return null;
    return {location:[...spot.location], view:[...spot.view], up:[...spot.up]};
  }

  const api = {MODEL, IMAGE, SUPPORTED, isModel, isImage, zone, sort, plan, label, hint, groundPoint, placement};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricDropImport = api;
})(globalThis);
