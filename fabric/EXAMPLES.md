# Scene conversations and downloadable examples

File → Import → Blender scene as conversation (.blend) appends a scene to a
new chat. Files containing several scenes prompt for the scene to import.
The current scene, other chats, and the workspace path stay intact. Importing
disables embedded-script auto-run.

File → Export → Blender scene with conversation (.blend) exports a copy through
an isolated worker, including chat history and referenced images. The open
workspace is not replaced.

Example conversations appear as lightweight entries in the conversation tree.
Their scene geometry and chat history download only after confirmation.
Click a label to see a short description and the download size in chat.
No confirmation modal is opened. A waiting badge marks conversations that need input. Download & open
verifies the bundle, caches it locally, and creates a separate conversation.
Cached examples open offline. Cancellation and failed downloads preserve the
current work. After downloading, the entry opens as an ordinary conversation.

Only `scripts/startup/fabric_ui/assets/examples.json` ships with the app. This
catalog pins the immutable download URLs, sizes, and SHA256 checksums. Example
assets, histories and private source manifests stay outside Git and installers.

Use `fabric/tools/prepare_examples.py` to curate local source scenes, then
`fabric/tools/package_examples.py` to make bundles and the catalog. Publish the
reviewed bundles at the URLs in the catalog before publishing a GUI update.
