# Fabric desktop cloud contract

The public client follows the server’s `docs/accounts.md`, `docs/desktop.md`,
and `GET /v1/desktop/protocol`. Private algorithms, prompts and workers remain
on the server. Deploy the matching account and desktop protocol together.

## Account connection

The default base URL is `https://akatary.com/fabric3d`. No shared access key ships
in the GUI. An installation enrolls or resumes through `POST /v1/auth/guest`
with a persistent random UUID and secret. Access, refresh and device credentials
are kept in the OS credential store, never renderer storage. A cross-process lock
covers credential reads, single-use refresh and atomic persistence. An ambiguous
refresh cannot replay its token; a guest resumes the same installation, and a
member signs in again.

Settings → Account uses native preferences controls for sign-in, usage, Upgrade,
credits and collapsed privacy/usage details. Welcome offers Google, email and
guest access. Email registration/sign-in and password reset are native forms in
Account. Password fields use runtime-only getters/setters, clear on submission
or leaving Account, and never enter renderer storage, preferences or scene files.
Google authorization uses the system browser. Email verification/recovery links
use a loopback PKCE callback, with new passwords entered back in Account.
`POST /v1/auth/link` converts a guest without replacing their conversation,
scene or consumed allowance; returning accounts use `/v1/auth/exchange`.

`GET /v1/me` supplies authoritative balances and privacy state. Included Fabric
hours are cost-weighted usage, not elapsed clock time. Free includes 20/month,
limited to 5/week; monthly plans are $50/100, $100/220 and $200/480 hours.
The server catalog separately advertises $25/50, $50/120 and $100/250 credit
packs and their availability. Purchased credits carry over. Reserved usage is
not subtracted again from the balance returned by the server.

Guests sign in before purchasing. Checkout sends `kind`, `product`, `purpose`
(`personal` or `business`) and a stable UUID `request_id`; the portal and Checkout
open only verified Stripe URLs in the system browser. Scan to pay displays a locally generated QR of the same
verified checkout URL, allowing Apple Pay, Google Pay or card payment on a phone.
It does not generate an Apple wallet authorization token. Returning or keeping
Account open refreshes `/v1/me`; redirects never unlock usage.
A typed HTTP 402 preserves the prompt and attachments and offers plans/credits
and an explicit retry. Refreshing balances never retries generation.

Training permission is separate, optional and off by default. The current notice
and version come from `/v1/auth/config`. Consent can be withdrawn through
`PUT /v1/me/consent`. History export and confirmed cloud-data deletion use
`GET /v1/me/export` and `DELETE /v1/me/data`; local scenes remain open.
Only new local conversation text after consent is eligible for upload, with
UUID message IDs and timezone-aware timestamps. Existing history is not backfilled.
Telemetry sends only typed events, IDs and bounded durations—no credentials,
message content, images or mesh bytes. Native foreground heartbeats work in
both views. Direct jobs/tools send `X-Fabric-Conversation`; agent sessions use
the same stable `scene_id` throughout the conversation.

## Restricted execution

Before creating a cloud run, the client checks the published protocol and sends
`client_capabilities.desktop_protocol: 1` and its implemented `native_tools`.
Incoming execute/question envelopes require `desktop_protocol: 1`. Unknown
fields, unsupported versions, commands, operators and operator properties are
rejected before the main-thread queue. Validation errors are structured. There
is no cloud Python fallback and no payload field selecting a local executor.

Cloud commands are `get_scene_info`, `get_object_info`, `blender_ui_info`,
`blender_operator_info`, `blender_operator`, `blender_ui`, `capture_viewport`,
`export_asset` and `import_asset`. The reviewed operator/property allowlist is
implemented in `desktop_contract.py` from the server’s published contract.
Local user/Codex/Claude scripting has a separate `execute_local` entry point.

Cloud edits check the scene revision captured for that session or its latest
inspection. A conflicting edit returns `revision_conflict`; it cannot overwrite
a newer user edit. Exports require exact existing objects or the current
selection. GLB/binary FBX imports add geometry, materials, rigs and animation,
preserve selection and unrelated objects, and create an undo boundary. Import
failures remove newly created objects. External-resource GLBs, disguised files
and `.blend` handoffs are rejected; script execution is disabled during import.
This protocol does not support replacing an arbitrary live `.blend` scene.

Request IDs replay their cached result only for the identical request. Reusing
an ID with different content returns `replay_conflict`. Sequence gaps fail
explicitly. Only safe GET polling retries after transport disconnects; POST
creation and generation are never blindly replayed.

Uploads send raw bytes to `POST /v1/artifacts?name=<encoded filename>` with
individual authorization. Binary downloads, JSON requests and uploads share
the same refresh-aware transport. Redirects never forward credentials.

## Validation

Local fixtures cover account linking, credential rotation, ambiguous refresh,
consent withdrawal, checkout, typed 402 errors, rejected scripting, malformed
requests, protocol mismatches, replay and real native GLB application. Native
WKWebView fixtures exercise the actual account/composer flow without calling
models, Supabase or Stripe. Use an isolated `BLENDER_USER_CONFIG` for fixtures.
