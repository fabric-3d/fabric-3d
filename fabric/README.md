# Fabric Blender UI

This is the UI from `akatary01/fabric-3d` branch `fabric3d/blender-view`,
ported onto this repository's Blender `main`. The upstream Blender engine and
file format remain intact. `PROVENANCE.json` records the source and target revisions.

The interface includes the Fabric titlebar, Simple/Blender view switch, Paper
palettes and light/dark appearance, shared chat/composer and activity surfaces,
conversation browser, reference board, native Outliner and Properties icon rail.
The default native layout uses a full-height viewport and no bottom timeline or
status bar. Blender's editors, workspaces, native tools and file menus remain available.

The macOS shared shell uses WKWebView in the existing Blender window. Its local
presentation bridge handles workspace files and native view changes directly;
it does not require a Rust/Tauri worker. UI records are stored separately under
Blender's versioned `Fabric3D` configuration directory. Binary images and scene
snapshots survive the JSON bridge without losing their bytes.

AI execution, provider sign-in, cloud deployment, agent definitions and Fabric's
private modeling algorithms are outside this UI port. AI actions report that
services are not included. Native modeling and rendering remain Blender operations.

## Build on macOS arm64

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

The app is produced in `../fabric-build/bin/Blender.app`; its display name is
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
