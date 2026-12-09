# SPDX-License-Identifier: GPL-2.0-or-later
"""Private, expiring setup invitations. A native Connect action approves registration."""
import json
import os
from pathlib import Path
import secrets
import shutil
import stat
import time
from . import local_profiles

LIFETIME=3600
KINDS=[('antigravity','Antigravity','Connect through Antigravity CLI'),('codex','Codex','Connect through Codex CLI'),
       ('claude','Claude Code','Connect through Claude Code'),('gemini','Gemini CLI','Connect through Gemini CLI'),
       ('acp','Other ACP agent','Connect an Agent Client Protocol agent'),('fabric','Other agent','Connect with a Fabric adapter')]


def create(root,name,protocol):
    if protocol not in local_profiles.PROTOCOLS:raise ValueError('Choose an agent.')
    if not isinstance(name,str) or not name.strip() or len(name)>64 or any(ord(c)<32 for c in name):raise ValueError('Enter a name of up to 64 characters.')
    identity=secrets.token_hex(16);folder=Path(root)/'local-agent-setup'/identity
    folder.mkdir(parents=True,mode=0o700)
    value={'id':identity,'token':secrets.token_hex(32),'name':name.strip(),'protocol':protocol,
           'folder':str(folder),'expires':time.time()+LIFETIME}
    program={'antigravity':'/absolute/path/to/agy','codex':'/absolute/path/to/codex','claude':'/absolute/path/to/claude','gemini':'/absolute/path/to/gemini'}.get(protocol,'/absolute/path/to/your-agent')
    profile={'name':value['name'],'protocol':protocol,'executable':program,'args':[],'model':'','enabled':True}
    envelope={'setup':identity,'token':value['token'],'profile':profile}
    guide='''# Connect this local agent to Fabric3D

Locate the real installed command-line executable for this agent and verify it can start without generating content. Use an absolute executable path. Reuse the CLI's own sign-in; never copy credentials into the response, configuration, prompts or logs. If no supported CLI is installed, tell the user what is missing rather than providing a placeholder or pretending to connect.

Write response.json beside this file using the exact envelope below, replacing the executable and optional argument/model values. Write a temporary file and atomically rename it. Do not edit Fabric3D's profile registry or other settings. The user will review and press Connect in Fabric3D; writing the response alone does not enable execution. Do not run a model request, modify a scene or launch the supplied executable with generation flags as a setup test.

'''+json.dumps(envelope,indent=2)+'''

Arguments are a JSON array of separate argv entries, not a shell command. Do not add credentials, environment fields or an id to the profile. Leave model empty to use the agent's default. Antigravity uses protocol antigravity and Fabric launches `executable <args> acp`; args normally stays empty. Check `agy acp --help` and use an existing interactive `agy` sign-in. Do not modify the user's global MCP configuration. Generic ACP agents use protocol acp and args includes the command's ACP mode arguments (if needed). Fabric provides an ACP v1 session with its own MCP server and handles streaming, cancellation and user permission requests. Codex/Claude/Gemini profiles must accept that CLI's native protocol and flags; an unrelated editor executable is not a compatible CLI.

Fabric's MCP uses a bundled Python runtime. No system Python installation is required. Fabric supplies the actual MCP command and per-run configuration at execution time. Do not hardcode a path to the app, a bridge address, an access token, or a Python interpreter into the agent's global settings.

For protocol fabric only: build a local adapter if this agent lacks ACP or a compatible CLI. Read one JSON line from stdin then EOF. During a connection test it receives {"type":"initialize","protocol":"fabric-local-agent-v1"}; respond {"type":"ready","protocol":"fabric-local-agent-v1"} and exit 0, without generation. Actual input has type run, protocol, prompt, instructions, model, resume, context, attachments (names), and mcp {command,args}. Start the supplied stdio MCP server as a child; use MCP initialize/tools/list/tools/call. Emit the same ready event before tool work, then JSONL events: {"type":"session","id":"stable-id"}, {"type":"text","text":"reply chunk"}, {"type":"activity","message":"..."}, and {"type":"result","status":"success"} only after checking tool results. Use {"type":"turn"} for a fresh reply and {"type":"error","message":"..."} on failure. Resume the supplied session ID. View images with view_attachment; ask questions with request_user; read get_user_notes for steering. Keep the adapter and MCP child in the same process group so Stop terminates both. Use an installed agent runtime, not extracted provider credentials or a substitute model proxy.
'''
    from .ui_commands import atomic_write
    atomic_write(folder/'instructions.md',guide.encode())
    return value


def prompt(value):
    path=str(Path(value['folder'])/'instructions.md')
    return 'Connect yourself as a local agent to Fabric3D on this computer. Read '+json.dumps(path)+', follow its setup instructions, and write the requested response.json. Use your real installed CLI and existing sign-in. Do not claim you are connected until Fabric3D confirms it. Tell me when to return to Fabric3D and press Connect.'


def candidate(value):
    if time.time()>value['expires']:raise ValueError('Setup expired. Copy a new setup prompt.')
    path=Path(value['folder'])/'response.json'
    if not path.exists():return None
    if path.is_symlink():raise ValueError('The setup response must be a regular file.')
    fd=os.open(path,os.O_RDONLY|getattr(os,'O_NOFOLLOW',0)|getattr(os,'O_NONBLOCK',0))
    with os.fdopen(fd,'rb') as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):raise ValueError('The setup response must be a regular file.')
        raw=stream.read(24001)
    if len(raw)>24000:raise ValueError('The setup response is too large.')
    try:reply=json.loads(raw)
    except ValueError:raise ValueError('The agent is still writing its setup response. Try again.') from None
    if not isinstance(reply,dict) or set(reply)!={'setup','token','profile'}:raise ValueError('Invalid setup response.')
    if reply['setup']!=value['id'] or not isinstance(reply['token'],str) or not secrets.compare_digest(reply['token'],value['token']):raise ValueError('This response belongs to a different setup.')
    profile=reply['profile']
    if not isinstance(profile,dict) or 'id' in profile or profile.get('protocol')!=value['protocol']:raise ValueError('The response must match the selected agent.')
    normalized=local_profiles.normalize({**profile,'id':value['id']})
    if normalized['name']!=value['name'] or not normalized['enabled']:raise ValueError('The response must keep the chosen name and enable the agent.')
    return normalized


def discard(value):
    if value:shutil.rmtree(value['folder'],ignore_errors=True)
