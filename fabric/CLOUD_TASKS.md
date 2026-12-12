# Cloud tasks

Fabric Cloud keeps a task working across replies until it finishes or needs
input, usage, or recovery. Local agents keep their existing behavior.

The desktop displays Cloud status and executes only the versioned, validated
native operations it already supports. It contains no Cloud planner, agent
instructions, task supervisor, or private algorithms. Cloud requests cannot
select local Python or the local-agent browser bridge.

## Desktop contract

`GET /v1/desktop/protocol` advertises `task_protocol: 1`. A compatible desktop
adds the same version to `client_capabilities` when creating a session. Older
servers and clients continue to use the existing session transport.

- Creation uses an account-scoped idempotency key saved before the request.
- `GET /v1/sessions/{id}` returns public task status and the result.
- Polling can return `task_state` or `task_paused`. Paused is not completed.
- An explicit Resume message reuses the same session with an idempotent request
  ID. Reconnecting to an active task does not submit another goal.
- Stop is saved before network delivery. Cancel-creation also prevents a delayed
  initial request from starting the task.

The native journal is scoped to the verified account, server and conversation.
It stores request IDs, cursors and native results, without credentials. Large
results use files rather than duplicated in-memory strings. Each native action
records an intent before execution and its result before sending a reply.
Replayed requests reuse that result. An interrupted action with an unknown
outcome is reported for review and is not executed again automatically.

Completed results remain recoverable until chat history saves successfully.
Closing the app detaches the desktop; it does not stop a durable Cloud task.
The task may wait for the desktop to reopen. Offline Stop is delivered when
the user reconnects. Recovery controls appear inline in chat.

## Validation

The same Python and JavaScript adapter serves macOS and Windows. The
`Fabric Cloud adapter` GitHub workflow runs its HTTP, SQLite, reconnect, Stop,
replay, inline UI and Windows resource checks on both operating systems.
These checks do not contact paid model services.

`fabric/tests/native_cloud_task.py` additionally exercises real native import
and replay against a local HTTP fixture. Run it in a separate app process with
an isolated `BLENDER_USER_CONFIG`, factory startup, auto-execution disabled and
`--python-exit-code 1`. It does not use the current user scene.

The workflow and native smoke test do not establish that an interactive
WebView2 session has been visually tested. Release verification must record
that separately.
