# Fabric Blender UI

This is the UI from `akatary01/fabric-3d` branch `fabric3d/blender-view`,
ported onto this repository's Blender `main`. The upstream Blender engine and
file format remain intact. `PROVENANCE.json` records the source and target revisions.

The interface includes the Fabric titlebar, Simple/Blender view switch, Paper
palettes and light/dark appearance, shared chat/composer and activity surfaces,
conversation browser, reference board, native Outliner and Properties icon rail.
Layout and Modeling start with the timeline frame grid collapsed and playback
controls visible at the bottom. Window → Toggle Timeline expands/collapses the
frame grid; N opens the initially collapsed native
sidebar. Modeling starts in Object Mode with Select Box. Activity stays in the viewport.
Blender's editors, workspaces, native tools and file menus remain available.
The native conversation list marks running threads with a pulsing icon and
Working label, then shows Needs reply or Stopping as appropriate. These states
follow the thread across scene switches and renames and are never saved into
the document. On macOS, Cmd+V in either prompt view accepts clipboard images,
TIFF screenshots and copied image files as previewable attachments; plain text
still inserts at the caret.
Thread animation redraws the existing tree without rebuilding or reopening it.
Face counts reuse cached values until geometry, visibility, selection or playback
changes, with native topology counting for dense meshes. Native status polling
coalesces requests, sleeps when idle and wakes for conversation changes.
Blender-mode handoffs keep native undo snapshots with lightweight bounds/counts;
the full display GLB and material preparation are deferred until Simple view.
File → Export uses a local file selector and Blender exporters for GLB, glTF,
Blend, FBX, OBJ, STL and PLY. It preserves the open document and does not need
Fabric services. Simple previews retain hidden rig dependencies and evaluated
animation, including retargeted motion.

Switching to Simple view automatically bakes procedural mesh materials to 1024px
PBR textures in a separate Blender process. The viewport shows preparation progress
and updates when the embedded textures are ready. Unchanged previews reuse a local
cache; shader, texture and mesh changes invalidate it. Original materials, UVs and
render settings stay intact. Unsupported shaders retain their original preview
with a visible notice. Strand geometry and lighting can still differ between views.

The macOS shared shell uses WKWebView in the existing Blender window. Its local
presentation bridge handles workspace files and native view changes directly;
it does not require a Rust/Tauri worker. UI records are stored separately under
Blender's versioned `Fabric3D` configuration directory. Binary images and scene
snapshots survive the JSON bridge without losing their bytes.

Embedded agent requests identify the live native scene by conversation ID and
send metadata rather than complete GLB or `.blend` copies. Native undo and
clipboard snapshots stay in the local content-addressed `native-snapshots`
directory; the renderer holds small references. Older saved base64 snapshots
are converted locally as they open. Preview geometry is sampled and compacted
without reducing the native mesh. Failed requests report an unverified scene
state unless a scene update was confirmed.

Chat can use the installed Codex or Claude Code CLI with its existing sign-in,
or Fabric Cloud through its HTTP desktop-session API. Local agents connect to
standard native Blender tools through the bundled stdio MCP bridge. Each backend
keeps a separate CLI session per conversation and model. Provider credentials,
private Fabric skills and modeling algorithms are not packaged in this GUI.
Cloud uses individual guest/account credentials from the OS credential store.
Account provides usage, billing and privacy controls; the matching server contract
is documented in `CLOUD_PROTOCOL.md`.
The prompt picker lists only available backends. Codex-generated images are
collected from their own runtime session and kept with the chat; existing outputs
can be recovered without regeneration. Remote reference images are fetched in the
background, cached locally, and displayed with source attribution and explicit
reference controls. Blocked or invalid sources show a retrieval error.
See [CLOUD_PROTOCOL.md](CLOUD_PROTOCOL.md) for the client/server contract.

## Build on macOS arm64

The GitHub mirror does not host Blender's inherited LFS objects. `.lfsconfig`
downloads those assets from Blender's public server and excludes optional test
fixtures from the default checkout. Git and LFS pushes still target this GitHub
repository. Fabric UI artwork is stored directly in Git.

For an existing clone that failed during LFS checkout:

```sh
git lfs install --local
git -c lfs.url=https://projects.blender.org/blender/blender.git/info/lfs lfs pull --exclude="tests/**"
```

To download the optional Blender test assets, run `git lfs pull --exclude=""`.
Keep new Fabric-specific artwork outside LFS, as the configured download server
only contains upstream Blender assets.

Use Xcode, CMake, Ninja and Git LFS. This checkout uses Blender 5.4 alpha; keep its
pinned library revision rather than the older reference's libraries.

```sh
# GitHub's Blender mirror does not contain the upstream LFS build assets.
git -c lfs.url=https://projects.blender.org/blender/blender.git/info/lfs \
  lfs pull --include='release/**,scripts/**,assets/**'
git submodule update --init --checkout --depth 1 -- lib/macos_arm64
git -C lib/macos_arm64 lfs install --local
git -C lib/macos_arm64 lfs pull
cmake -S . -B ../fabric-build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build ../fabric-build --target blender bf_intern_draco_bridge \
  bf_intern_meshopt_bridge bf_intern_ktx_bridge blender-thumbnailer \
  cycles_osl_shaders --parallel 8
cmake --install ../fabric-build --prefix "$PWD/../fabric-build/bin"
```

The app is produced in `../fabric-build/bin/Fabric3D.app`; its display name is
Fabric3D and its bundle identity is `com.fabric3d.fabric3d`. CMake installs the web
assets and license notices into the bundle. A normal build needs no additional
Fabric service, executable or package step. Other platforms use the native UI
fallback; embedded-shell validation is performed on macOS.

## Checks

```sh
node --test fabric/tests/*.test.js fabric/tests/*.test.cjs
Blender --background --factory-startup --python-exit-code 1 \
  --python fabric/tests/native_clean_layout.py
Blender --background --factory-startup --python-exit-code 1 \
  --python fabric/tests/native_properties_tabs.py
Blender --background --factory-startup --python-exit-code 1 \
  --python fabric/tests/native_ui_state.py
```

The Node suite exercises the actual JavaScript serializer against the Python UI
store, including a large scene, image bytes, undo records, reopening, invalid-write
recovery and path validation. Native fixtures verify layout construction and all
current Properties contexts, including Blender 5.4's Compositor tab.

`native_embedded_ui.py` runs visibly with an isolated `BLENDER_USER_CONFIG` and
a `FABRIC_UI_RESULT` JSON path. It verifies the real shared-renderer handshake,
Simple/Blender switching, one window, composer bounds, scene and selection.
