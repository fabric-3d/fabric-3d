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
No confirmation modal is opened. A waiting badge marks conversations that need
input. Download & open verifies the bundle, caches it locally, and creates a
separate conversation. Cached examples open offline. Cancellation and failed
downloads preserve the current work. After downloading, the entry opens as an
ordinary conversation. Assets, histories and private source manifests stay
outside Git and installers.

## Server catalog

The GUI refreshes `https://cloud.fabric3d.ai/examples/v1/catalog.json` in the
background at startup and when an example is opened, at most once every 15
minutes. A verified local cache and the bundled catalog keep examples available
offline. No account credentials or scene data are sent with catalog requests.

The catalog envelope contains a base64 canonical JSON payload and its RSA-3072 /
SHA-256 signature. The GUI pins the catalog's public key, validates every entry,
rejects older revisions, and verifies ZIP sizes and all file hashes before
opening a scene. The private catalog signing key stays on the publisher's Mac,
outside the repository and application. It is separate from application signing
and OTA signing. Back up that private key securely; replacing the pinned public
key requires another GUI update.

After this GUI update, example content changes require only server publication.
Keep an example's `key` stable to replace its downloadable scene and conversation.
Existing downloaded conversations and user edits are preserved. A confirmation
already displayed keeps the exact package and size that the user saw.

## Prepare and sign

1. Use `fabric/tools/prepare_examples.py` to export the desired native scene,
   conversation and attachments. Source manifests and user histories stay out
   of Git. Use the conversation's persistent ID to verify the model source;
   the native scene name may differ from its conversation title.
2. Run `fabric/tools/package_examples.py` to create immutable, hash-named ZIPs
   and the unsigned catalog. Keep all entries that should remain available.
3. Increment the revision and sign with the offline key:

```sh
python3 fabric/tools/sign_example_catalog.py \
  --catalog catalog-unsigned.json --revision 2 \
  --previous catalog-previous-signed.json \
  --key /private/path/catalog-key.pem --output catalog.json
```

`--previous` verifies the prior signature and requires an increased revision.
The signing tool verifies its output against the public key embedded in the GUI.
Upload the signed `catalog.json` and new ZIPs; never upload the private key.

## Publish

The public directory is `/srv/fabric3d-examples/v1`. The first deployment uses
`fabric/tools/publish_example_catalog.py --configure-apache` as root to install
the public GET/HEAD route with a graceful Apache reload. The backend process and
website presentation are unchanged. Use `--owner akatary` for the publication
directory so later updates do not require root or a server restart.

```sh
python3 publish_example_catalog.py \
  --catalog /staging/catalog.json --verifier /staging/example_catalog.py \
  --source /staging --source /home/akatary/.local/share/fabric-3d-examples/v1 \
  --destination /srv/fabric3d-examples/v1
```

The publisher verifies the signed catalog, archive contents, sizes and hashes,
retains historical packages for older GUIs, and replaces the catalog atomically
after the packages are ready. `--check-only` validates without publishing.
Keep the verifier and publisher from the reviewed GUI source revision.

After publishing, verify public GET, HEAD and a Range request, then use the GUI
downloader against the live catalog. The first GUI release with this mechanism
must be distributed normally; earlier builds cannot read the remote catalog.
