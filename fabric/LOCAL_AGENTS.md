# Custom local agents

Open **Settings → System → Fabric3D → Local agents**, then **Add**. Enter a
name and the CLI executable, select its protocol, and optionally set arguments
(as a JSON array) and a default model. **Test connection** starts a bounded probe
in the background. Save the profile, then select it from the prompt picker or
press **Use** beside its entry in Settings. Use changes the current conversation;
messages and scene history are preserved. Other conversations keep their choice.

Codex-compatible, Claude Code-compatible, and Gemini-compatible profiles reuse
those CLIs' launch and streaming adapters. The executable must accept that CLI's
flags and output format. A protocol choice does not translate an unrelated CLI.
Arguments are passed as separate argv entries, never through a shell. For a Python
wrapper, select the Python executable and put the wrapper's absolute path first
in the arguments array. Existing CLI authentication remains with the CLI. Fabric
does not add provider API-key fields or copy sign-in credentials into profiles.

The CLI probe uses `--version`; it verifies the program can start, without a
model request. Actual account access and scene-tool execution are verified during
a real request. Missing and disabled programs are excluded from the picker. A
removed profile stays identified in old chats and requires an explicit new choice.

Profiles live in `local-agent-profiles.json` in Fabric's local configuration
store, with user-only file permissions. They survive app updates. Conversation
sessions are separated by profile, program/arguments/protocol, and model. Renaming
a profile retains its identity; changing its command does not reuse an incompatible
session. Running jobs retain their original configuration if a profile changes.

## Fabric adapter protocol

A custom CLI can use the `fabric-local-agent-v1` interface instead of imitating
another provider. The process receives one JSON line on stdin, then EOF. Write
protocol events as JSON lines on stdout and diagnostics to stderr. Confirm the
protocol before calling scene tools. Finish with a successful result and exit 0;
a partial reply or process exit alone is not a completed request.

For **Test connection**, stdin is:

```json
{"type":"initialize","protocol":"fabric-local-agent-v1"}
```

Respond and exit without generating content or executing scene work:

```json
{"type":"ready","protocol":"fabric-local-agent-v1","capabilities":{"images":true,"resume":true}}
```

For actual requests, stdin contains:

```json
{
  "type": "run",
  "protocol": "fabric-local-agent-v1",
  "prompt": "The user's request",
  "instructions": "Fabric scene and tool instructions",
  "model": null,
  "resume": null,
  "context": {"sceneId":"owning-conversation-id"},
  "attachments": [{"name":"reference.png"}],
  "mcp": {"command":"/path/to/python3","args":["/path/to/local_mcp.py","/private/run/bridge.json"]}
}
```

Launch that MCP stdio server as a child using the supplied command and arguments.
Use MCP initialization, tools/list, and tools/call normally. Scene edits use the
existing Fabric tools and main-thread executor. `view_attachment` returns attached
images as MCP image content. `request_user` waits for the user's actual answer;
`get_user_notes` returns steering. The bridge belongs to this run: do not retain
it or move credentials into prompts, telemetry, or global configuration.
The local scripting boundary remains separate from approved cloud operations.

Example stdout sequence:

```jsonl
{"type":"ready","protocol":"fabric-local-agent-v1","capabilities":{"images":true,"resume":true}}
{"type":"session","id":"stable-session-id"}
{"type":"activity","message":"Inspecting the scene"}
{"type":"text","text":"I inspected the scene. "}
{"type":"text","text":"Here is the result."}
{"type":"result","status":"success","usage":{"total_tokens":123,"cached_input_tokens":0}}
```

Text is appended by default; `"delta":false` replaces the current reply.
`{"type":"turn"}` starts a new reply after tool work. A successful result can
also contain `summary`. Report failure with `{"type":"error","message":"…"}`
or a result whose status is not `success`. Never emit success before tool results
have been checked. Session IDs may contain letters, numbers, underscores and
hyphens, with a maximum length of 128 characters.

The adapter supplies its own model integration and MCP client. Fabric does not
provide a model implementation for arbitrary executables. Keep the adapter and
its MCP child in the same process group: Stop sends termination to that group.
Do not daemonize work that must stop with a conversation.

## Publishing the GUI update

No cloud model API change is required. A new signed/notarized app and signed
appcast deliver the feature through the existing updater. The operator must
publish the immutable installer before atomically publishing the new feed.
See [UPDATES.md](UPDATES.md). Local profiles and conversation data are outside
the application bundle and are retained during replacement.
