# Fabric3D development

Fabric3D combines direct 3D editing with Fabric Cloud and installed local agents.
`PROVENANCE.json` records the source revisions.

Upstream updates follow [the Blender maintenance process](UPSTREAM.md): a weekly
read-only comparison and merge simulation, reviewed integrations, portable PR
checks, and a native macOS validation gate before release.

Fabric3D uses one native 3D viewport with its own chat, conversations, references,
activity bar, account settings, and light/dark Paper themes. Layout and Modeling
keep playback controls visible while the timeline starts collapsed. The native
sidebar starts closed. Modeling starts in Object Mode with Select Box; overlays
start off and Material Preview starts on in Layout and Modeling. Specialized
workspaces keep their native display settings and selected Properties context.

Native edits retain small per-scene object, material, image and action references.
Texture Paint, Shading and Animation follow those targets on workspace entry,
while respecting pinned editors and saved manual choices. The bindings are part
of scene checkpoints; idle checks do not copy or scan mesh/texture contents.
Rendering includes a setup viewport, Outliner and native settings alongside its
image editor. Local agents use `render_scene` for native background rendering,
verified output, progress and cancellation. Render files reopen with their owning
conversation. Native rendering locks scene edits; queued native calls and web
conversation changes resume afterward while chat, progress and Stop stay live.
The cloud dispatcher retains its reviewed operation allowlist.

The macOS chat shell uses WKWebView inside the application window. Legacy native
chat and activity controls have been removed; Windows/Linux must host the same
Fabric interface. Those ports are not release-ready yet.

macOS release builds include signed automatic updates through Sparkle. Updates
download in the background and install on quit after Fabric saves the workspace.
The application menu provides manual checks and an automatic-update toggle.
See [UPDATES.md](UPDATES.md) for release signing, hosting and validation.

Scene history, autosave checkpoints, image references and native undo snapshots
stay local. File exports use the native exporters without a cloud request.

Downloadable examples use a signed server catalog with offline caching. Example
scenes and conversations can be updated without another GUI release after the
initial catalog-enabled update. See [EXAMPLES.md](EXAMPLES.md) for publication.

Embedded agent requests identify the live native scene by conversation ID and
send metadata rather than complete GLB or `.blend` copies. Native undo and
clipboard snapshots stay in the local content-addressed `native-snapshots`
directory; the renderer holds small references. Older saved base64 snapshots
are converted locally as they open. Preview geometry is sampled and compacted
without reducing the native mesh. Failed requests report an unverified scene
state unless a scene update was confirmed.

Chat can use the installed Codex, Claude Code or Gemini CLI with its existing sign-in,
or Fabric Cloud through its HTTP desktop-session API. Local agents connect to
standard native tools through the bundled stdio MCP bridge. Each backend
keeps a separate CLI session per conversation and model. Provider credentials,
private Fabric skills and modeling algorithms are not packaged in this GUI.
Cloud uses individual guest/account credentials from the OS credential store.
Account provides usage, billing and privacy controls; the matching server contract
is documented in `CLOUD_PROTOCOL.md`.
Gemini uses its existing CLI account and configured model, with an optional model ID
in Config or the conversation picker. Install Gemini CLI 0.73 or later and run
`gemini` once in Terminal to sign in. Its Fabric session exposes only Fabric MCP
tools; personal Gemini settings and credentials are preserved. No server change
is required for this local backend.
Custom local agents can be added, tested and managed in System preferences, then
selected per conversation. [LOCAL_AGENTS.md](LOCAL_AGENTS.md) documents compatible
CLI profiles and the Fabric adapter protocol.
The prompt picker lists only available backends. Codex-generated images are
collected from their own runtime session and kept with the chat; existing outputs
can be recovered without regeneration. Remote reference images are fetched in the
background, cached locally, and displayed with source attribution and explicit
reference controls. Blocked or invalid sources show a retrieval error.
See [CLOUD_PROTOCOL.md](CLOUD_PROTOCOL.md) for the client/server contract.


## Service configuration

The public backend is `https://cloud.fabric3d.ai`. Saved settings that name the
previous public endpoint migrate automatically; custom server URLs are preserved.
Both public hostnames share the original OS credential-storage account and refresh
lock, retaining device identity, account identity, balances and guest history.

Identity-provider URLs and publishable keys are read from `/v1/auth/config` for
Google, email, verification and recovery. They are not hardcoded in the client.
Checkout and billing portal links come from the authenticated backend. A browser
return does not grant credits: the client refreshes server-owned entitlements.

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
Fabric service, executable or package step. Windows/Linux support is being developed using the same Fabric interface.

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

`native_only_ui.py` runs visibly with an isolated `BLENDER_USER_CONFIG` and
a `FABRIC_UI_RESULT` JSON path. It verifies the Fabric interface handshake,
one native viewport, conversation switching, scene preservation and storyboard access.

## Public links

When a user asks for a shareable link, local agents can call `publish_share` with
an output path and an explicit list of relative page assets. Files must belong to
the current conversation. HTML pages run on the dedicated content host; models,
scenes and documents receive a download page. The agent checks anonymous
reachability before reporting a link ready. `revoke_share` disables an owned link.
Chat displays a small Copy link action beside returned share URLs.

Cloud provides authenticated `/v1/shares` creation, listing and revocation, plus
`/v1/shares/{id}/inspect`. `/v1/shares/config` advertises availability and the
content origin; credentials are sent only to the API. Publishing is unavailable
until the server enables sharing and configures HTTPS on its separate host.
Only selected files are uploaded. Existing upload and artifact limits still apply.
Static HTML/assets are supported; a share does not start a custom backend server.
