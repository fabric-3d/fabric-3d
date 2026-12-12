# Browser testing and rich chat

Chat supports Markdown and formatted HTML: headings, emphasis, lists, tables,
links, images through the existing image resolver, and expandable details. Saved
messages and live replies use the same renderer. HTTP(S) links open in the system
browser, including while the native scene is rendering. Code fences and backticks
remain literal. Scripts, embedded pages, forms, styles and event handlers are not
executed inside chat and cannot invoke the Fabric native bridge.

Generated local `.html`/`.htm` links also open from chat. The native bridge checks
that the file belongs to the current conversation's local-agent folder before
serving it to the system browser through a private local preview. This supports
relative scripts/assets without `file://` origin restrictions. Files from other
conversations, arbitrary system files and executables are not opened.

## Local-agent browser

Codex, Claude Code, Gemini, Antigravity and other registered local agents receive
the browser tools through Fabric's existing MCP server. They do not need a Chrome
extension, access to the user's browser profile, or a browser tool from their
agent host. Their host's permissions still apply to that host's own tools.

In **Settings → Fabric3D → Setup checks**, use **Install browser**, then
**Check browser** to verify the runtime. This optional check does not generate
content or use Fabric hours. It verifies actual keyboard input and PNG capture;
it does not claim a human has visually inspected the image. Agent setup and
ordinary scene work remain usable without installing a browser.

The first `browser_open` also installs the optional pinned Playwright/Chromium
runtime. Fabric uses its bundled Python, downloads hash-verified Python wheels
from PyPI, and uses Playwright's matching browser installer. No system Python,
Node, global pip installation or changes to Chrome settings are required. The
download is shared by app instances, stays outside the application/repository,
and is installed atomically. Cancellation removes incomplete installation files.

| Tool | Purpose |
| --- | --- |
| `browser_status` | Check installation without launching/downloading. |
| `browser_open` | Open an HTTP(S) URL or a generated HTML file in the run folder. |
| `browser_inspect` | Read page text, element refs, title, URL and console errors. |
| `browser_click` | Click a selector/ref or coordinates in the viewport. |
| `browser_type` | Fill a text field using normal input events. |
| `browser_keys` | Press shortcuts or hold/release game keys. |
| `browser_scroll` | Send mouse-wheel input. |
| `browser_wait` | Allow animation/navigation to advance, up to five seconds. |
| `browser_screenshot` | Inspect the rendered viewport, including canvas/WebGL. |
| `browser_reload` | Test saved state by reloading the page. |
| `browser_close` | Release browser processes and retain saved browser state. |

Example game check, using MCP tool arguments:

```json
{"name":"browser_open","arguments":{"path":"game/index.html","headless":true}}
{"name":"browser_click","arguments":{"selector":"canvas"}}
{"name":"browser_keys","arguments":{"keys":["ArrowRight"],"action":"down","duration_ms":800}}
{"name":"browser_inspect","arguments":{}}
{"name":"browser_screenshot","arguments":{}}
{"name":"browser_reload","arguments":{}}
```

Testing runs in a visible browser by default; explicitly request `headless:true`
for background testing. Results identify the mode. Inspect screenshots before
claiming visual verification. DOM inspection and successful input alone do not
verify a game's visual appearance. The screenshot tool supplies a bounded MCP
image plus the original path; use `show_image` with that path to display evidence
in chat. The existing agent image budget applies. Old captures are pruned, while
images explicitly retained in the conversation keep their normal lifetime.

Generated pages are served through a private loopback preview server. Only web
assets inside the run folder are available. Bridge credentials, session files,
hidden profiles and symlinks outside that folder are not served. Local previews
reuse a stable per-conversation/agent origin so localStorage and IndexedDB saves
survive browser shutdown. If that preview port is occupied, the tool reports the
conflict rather than changing the origin and losing access to saved progress.
Requests to other private/local services are blocked; a loopback development
server can be explicitly selected with `browser_open`.

The browser profile is separate from the user's Chrome and Fabric account
profiles. Browser workers receive OS/display configuration without provider or
Fabric credentials. Browser work never runs on Blender's UI thread. Stop, job
completion and app shutdown close workers. No browser runs at normal app startup.
These tools are local-agent capabilities; cloud approved-operation requests do
not receive browser or unrestricted scripting access. Cloud-agent browser work
would need a separate server-side worker.

## Linux dependencies

Desktop Linux may need Chromium system libraries. Fabric reports a startup error
if they are missing; it does not install system packages or request root access
automatically. An administrator can run the bundled worker's
`<runtime-folder> --install-deps` mode to use Playwright's documented Chromium
dependency installer. Use the actual runtime folder under
`<Fabric data folder>/agent-browser/playwright-<version>-<Python/platform tag>`.
See [Playwright browser installation](https://playwright.dev/python/docs/browsers).

## Verification

Run portable regressions:

```sh
npm ci --prefix fabric/tests/dom --ignore-scripts --no-audit --no-fund
node --test fabric/tests/*.test.js fabric/tests/*.test.cjs
python3 fabric/tests/agent_browser_test.py
```

The optional real-browser integration test uses the bundled Python and downloads
the runtime if needed. It walks a three-stop canvas game using held keyboard
input, verifies its camera/progress output, checks localStorage after reload and
worker restart, captures WebGL, and renders the actual chat Markdown/stream code.
It stores screenshots and a JSON result outside Git:

```sh
FABRIC_BROWSER_ROOT="<Fabric data folder>" \
FABRIC_BROWSER_REPORT="<verification output folder>" \
  "<bundled Python>" -I -u fabric/tests/native_agent_browser.py
```
