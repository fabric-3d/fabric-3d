# Embedded GUI cloud contract

The GUI is an HTTP client and native Blender executor. It contains no agent
prompts, private skills, provider adapters or Fabric modeling algorithms.

## Connection

Preferences → System → Fabric3D contains the base Cloud URL, which defaults to
`https://akatary.com/fabric3d`. The embedded GUI always uses its bundled public
access key automatically, including for agent discovery and sessions. Saved
personal-token overrides are ignored. All requests send `Authorization: Bearer
<bundled-public-token>`. The server must authorize that key for agent sessions.
Rejected credentials and missing routes remain visible errors. The client never
substitutes a fake agent list. HTTP redirects are rejected for session traffic.

There is no personal-token field in the embedded UI. The bundled key is sent in
request headers, never in the agent prompt/hello.

## Routes

| Method | Path | Response |
| --- | --- | --- |
| GET | `/ready` | `{ "ready": true }` or `{ "ok": true }` |
| GET | `/v1/ui/bootstrap` | `{ "endpoints": { "http_sessions": "/v1/sessions" } }` |
| GET | `/v1/desktop/agents` | `{ "agents": [...] }` |
| POST | `/v1/sessions` | `201 { "id": "...", "transport": "http-poll-v1", "after": 0 }` |
| GET | `/v1/sessions/{id}/events?after={cursor}` | `{ "events": [{ "sequence": 1, "event": {...} }], "after": 1, "done": false }` |
| POST | `/v1/sessions/{id}/messages` | `202 { "accepted": true }` |

Agent display fields: `id`, `name`, `description`, `role`, `enabled`, `hidden`,
`coordinator`, `builtin`. No instructions or skill bodies are needed on the UI.

The session hello contains `prompt`, `agent`, `scene_id`, `conversation`,
`attachments`, `image_library`, `selection`, `selected_regions`, `render_view`,
`tools`, `image_size`, `agent_budgets`, `agent_efforts`, `effort`, `turn_time_s`,
`harness`, `reviewer` and reference-review fields when supplied. Attachments use
`{ "name": "reference.png", "data": "<base64>" }`. The client's own native
scene/GLB snapshots and connection credentials are not sent in the hello.
`client_capabilities` advertises the implemented desktop primitives and limits.

## Events and replies

Supported server events:

- `started`, `progress`: activity/status with optional `agent`, `message`.
- `message`: completed assistant text in `message`, displayed while the run continues.
- `usage`: token usage in `usage`.
- `ui_event`: an existing Fabric UI progress event under `event`.
- `notes_taken`: IDs of user steering notes read by the agent.
- `execute`: `{ "id": "call-id", "tool": "...", "arguments": {...} }`.
- `question`: `{ "id": "question-id", "question": "...", "options": [...], "images": [...] }`.
- `completed`: `summary`, optional `agent`, `generated_images`, `usage`,
  `library_used`, `editor_action`.
- `error`: `message`. `stopped` marks cancellation.

Messages returned by the client:

```json
{"type":"tool_result","id":"call-id","result":{"result":{"output":"..."}}}
{"type":"tool_result","id":"call-id","result":{"error":"actual failure"}}
{"type":"answer","id":"question-id","result":{"answer":"user's reply"}}
{"type":"note","id":1,"message":"user steering"}
{"type":"control","command":"retry_scene_provider","jobId":"..."}
{"type":"stop"}
```

Events must have monotonically increasing contiguous sequence numbers, beginning
at 1. Duplicate replay is ignored and native call IDs are cached within a run.
Safe GET polling retries after temporary disconnects; session creation and
message POSTs are not blindly retried. Keep completed sessions/events long enough
for the client to receive their terminal event. Long native calls renew the
session lease with read-only polling. Session ownership/auth belongs to the server.

## Artifact uploads

Local agents use `upload_artifact` to upload an attachment/library entry, a retained
artifact handle or a file produced in the current runtime session. The client sends
raw file bytes to `POST /v1/artifacts?name=<URL-encoded filename>` with the actual
media type and bundled authorization header. The response must contain an artifact
ID. Uploads are not retried automatically and redirects are rejected. The generic
`fabric_cloud_request` JSON tool rejects artifact uploads and directs the agent to
this binary tool. HTTP 422 errors retain field locations and messages without
including rejected input values or credentials.

## Native executor

Implemented tools: `get_scene_info`, `get_object_info`, `blender_ui_info`,
`blender_operator_info`, `blender_operator`, `blender_ui`,
`execute_blender_code`, `capture_viewport` (`capture_view` alias), `stage_asset`,
`stage_image`, `import_asset`, `export_asset`.

`execute_blender_code` executes intended live edits with standard `bpy`, `bmesh`
and `mathutils`. It returns captured `output` and an optional JSON-compatible
`result` variable. Arbitrary discard/inspect Python is rejected; use structured
inspection tools. Private Fabric helper functions are not injected. The server
must execute those workflows remotely and call the advertised native primitives
for their ordinary Blender steps. Unsupported tools return an explicit error.

Native operations run on Blender's main thread and target the run's owning
scene. Preview geometry updates Simple view during edits; completion/cancellation
returns a native/GLB snapshot to the shared UI. Standard imports support GLB,
glTF, FBX and OBJ; scene export returns base64 GLB.

## Local validation without models

`cloud_fake_server.py` implements the protocol without a model or paid job.
`cloud_sessions_test.py` covers actual HTTP discovery, auth failures, redirects,
replay, reconnects, question replies and cancellation. `native_cloud_chat.py`
drives the actual embedded composer against that fixture and validates a live
native edit, @mentions, visible replies, question answers and cancellation.
`native_cloud_tools.py` covers scene isolation and real GLB export/stage/import.
Run native fixtures with an isolated `BLENDER_USER_CONFIG`.
