# Fabric3D desktop privacy notice

This notice describes the public desktop client's data handling. Its scope is
the desktop application; cloud providers and local agent providers also apply
their own privacy terms to requests they process.

## Data on your device

Scene files, autosave checkpoints, conversation history and image references
are stored locally. Account/device credentials use the operating system's
credential store rather than a plaintext application settings file. Removing
stored cloud data does not automatically remove local workspaces or files you
exported.

## Network connections

The client connects to its configured Fabric Cloud server for authentication,
account balances and billing, service availability and cloud requests. A guest
installation uses a device identity; signed-in accounts use account credentials.
Sign-in and account recovery use the authentication service advertised by the
configured server. Checkout and billing management open Stripe pages.

Generation requests send their prompt and the references or assets selected for
that request to the chosen local agent or cloud service. Local agents can also
use their own provider services and may make explicitly delegated Fabric Cloud
requests. Review the policies and configuration of any agent you connect.

Update checks contact the platform's public update endpoint. Opening an example
that has not been downloaded contacts the example-download service. External
image references may contact the image's hosting site when loaded.

## Activity and optional training

The client can report foreground activity, native actions, outcomes and feedback
using conversation IDs and bounded event metadata. These activity events do not
include credentials, prompt text, images or mesh bytes.

Conversation training is a separate, optional account preference. The client
shares eligible conversation text through the training endpoint only after the
server reports consent to the current notice version. This sharing is separate
from processing a generation request. The client additionally removes common
credential patterns, encoded data and local paths before sending training text;
this filtering is not a substitute for avoiding secrets in conversations.

## Controls

Settings → Account exposes the current server consent notice, training
preference, cloud-history export and stored-cloud-data deletion. Withdrawing
training consent stops subsequent client training uploads once the updated
preference is received. Server-side retention and deletion behavior are governed
by the service processing the request.

Use a local agent and native tools for local editing; generation and agent
providers may still require network access according to their configuration.
Native file import/export and direct editing do not themselves require a cloud
generation request.
