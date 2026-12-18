# Custom local agents

Local agents inspect and edit the live scene directly through native MCP tools.
Transforms, assembly, materials, camera/light setup and ordinary Blender work do
not require a Fabric Cloud edit session. Native edits remain scoped to their
owning conversation and use the existing main-thread and workspace handling.

For generated web pages and games, local agents also have an on-demand,
isolated [browser testing connection](BROWSER_TESTING.md) through the same MCP
server. It supports real mouse/keyboard input, canvas/WebGL screenshots and
saved-state recovery without depending on the agent host's browser extension.

Fabric Cloud supplies hosted models and specialized Fabric workflows. The local
agent can call public model APIs or delegate a specific workflow with
`fabric_cloud_edit`. Delegation sends only attachments explicitly selected in
`artifacts`, using an attachment/library ID, exact filename or retained image
handle. The whole image library is not attached automatically. Cloud commands
still use the separate approved-operation dispatcher; local Python tools are
never exposed to cloud payloads.

Open **Settings → Local Agents**, then press **+** at the upper right. Choose
an agent and name, copy the setup prompt, and give it to that agent on the same
computer. The prompt points to private setup instructions. The agent locates its
CLI and prepares a response; it does not become registered or start generation.
Return to Fabric3D, review the executable, and press **Connect**. Fabric tests the
connection in the background and adds it to the list and current prompt picker.
Setup invitations expire after one hour and are removed on connection or cancel.

Each row shows the saved agent and availability, with enable, Use, edit and remove
controls. Editing exposes the executable, protocol, optional argv array and model
for advanced configuration. **Use** changes the current conversation; messages
and scene history are preserved. Other conversations keep their choice.

## Live local turns

With a compatible Codex CLI, Fabric keeps one local process available for 90
seconds after a successful request. A follow-up in the same conversation can
reuse the thread, model and process. The bridge uses a new credential for each
turn and is unavailable between turns. Changing the scene, CLI profile, model,
effort or account settings starts a separate process. Expired processes can
resume a saved thread. Older CLIs can still run through the one-shot adapter.

During a local request the chat shows the current action, elapsed time and public
agent updates. **Full log** lists completed steps. **Send follow-up** steers a
running Codex turn. **Queue follow-up** sends the message after the current
request finishes on backends without live steering. Stop restores unsent
messages to the draft. If delivery is uncertain, check the draft before sending
again. The interface does not show private reasoning or raw command output.

## Antigravity and ACP

Antigravity uses the installed `agy acp` command and its existing sign-in. The
Antigravity editor launcher alone is not an ACP CLI. Fabric3D supplies its scene
MCP server per session, streams replies and tool activity, resumes supported
sessions, forwards per-action permission choices to the user, and stops the agent
process group on cancellation. It does not change global Antigravity settings or
extract provider credentials. Other ACP v1 executables can use **Other ACP agent**;
their arguments must include the command's ACP mode switch if needed.

Default models remain the agent's choice. Explicit model selection requires an
ACP model configuration option advertised by the agent. Unsupported protocols or
failed/incomplete turns are errors and never fall back to Python or another agent.
History replay while loading is not appended to the current reply. Images use
negotiated ACP image support or the native `view_attachment` tool.

Fabric3D's MCP server uses the Python runtime shipped inside the application on
macOS, Windows and Linux. It runs in isolated mode and needs no system Python,
pip packages or PATH entry. An installed app with missing runtime resources shows
a repair error rather than silently choosing another Python. Local model/agent
programs still supply their own runtime and authentication.

References: [Antigravity ACP](https://antigravity.google/docs/cli/acp/) and
[ACP v1](https://agentclientprotocol.com/protocol/v1/overview).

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
