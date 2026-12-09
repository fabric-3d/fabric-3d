# SPDX-License-Identifier: GPL-2.0-or-later
"""User-owned local CLI profiles. Cloud tool requests cannot create or select commands."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import tempfile
import threading

PROTOCOL = 'fabric-local-agent-v1'
PROTOCOLS = {'fabric', 'codex', 'claude', 'gemini', 'antigravity', 'acp'}
LOCK = threading.RLock()
PROBING = threading.Lock()
ACTIVE_PROBE = None
PROBE_TIMEOUT = 8
KEYS = {'id', 'name', 'protocol', 'executable', 'args', 'model', 'enabled'}


def normalize(value):
    if not isinstance(value, dict) or set(value)-KEYS:raise ValueError('Unknown local agent fields.')
    if any(key in value and not isinstance(value[key],str) for key in ['id','name','protocol','executable','model']):raise ValueError('Local agent fields must be text.')
    result = {'id':value.get('id') or secrets.token_hex(16), 'name':str(value.get('name', '')).strip(),
        'protocol':value.get('protocol', 'fabric'), 'executable':str(value.get('executable', '')).strip(),
        'args':value.get('args', []), 'model':value.get('model') or '', 'enabled':value.get('enabled', True)}
    if not re.fullmatch(r'[a-f0-9]{32}', result['id']):raise ValueError('Invalid local agent ID.')
    if not result['name'] or len(result['name'])>64 or any(ord(c)<32 for c in result['name']):raise ValueError('Enter a name of up to 64 characters.')
    if result['protocol'] not in PROTOCOLS:raise ValueError('Choose a supported agent protocol.')
    if not result['executable'] or len(result['executable'])>4096 or any(c in result['executable'] for c in '\0\r\n'):raise ValueError('Choose the local CLI executable.')
    args=result['args']
    if not isinstance(args, list) or len(args)>32 or any(not isinstance(a,str) or len(a)>4096 or '\0' in a for a in args) or len(json.dumps(args))>16384:
        raise ValueError('Arguments must be a JSON array of up to 32 strings.')
    if not isinstance(result['model'],str) or (result['model'] and not re.fullmatch(r'[\w.:/\[\]-]{1,150}', result['model'])):raise ValueError('Enter a model ID without spaces.')
    if not isinstance(result['enabled'],bool):raise ValueError('Invalid enabled setting.')
    return result


def executable(profile):
    from .cloud_connection import find_cli
    program=profile['executable']
    path=Path(program).expanduser()
    if not path.is_absolute():
        if '/' in program or '\\' in program:return None
        found=find_cli(program)
        if not found:return None
        path=Path(found)
    return str(path) if path.is_file() and os.access(path,os.X_OK) else None


def fingerprint(profile):
    value={k:profile[k] for k in ['protocol','executable','args']}
    return hashlib.sha256(json.dumps(value,sort_keys=True).encode()).hexdigest()[:16]


def profiles(root):
    path=Path(root)/'local-agent-profiles.json'
    with LOCK:
        if not path.exists():return []
        if path.stat().st_size>256000:raise ValueError('Local agent profiles file is too large.')
        value=json.loads(path.read_text())
        if not isinstance(value,list) or len(value)>64:raise ValueError('Invalid local agent profiles file.')
        result=[normalize(item) for item in value]
        if len({p['id'] for p in result})!=len(result):raise ValueError('Duplicate local agent IDs.')
        return result


def listing(root):
    return [{**p,'available':bool(executable(p))} for p in profiles(root)]


def get(root, identity):
    value=next((p for p in profiles(root) if p['id']==identity),None)
    if not value:raise ValueError('This local agent was removed. Choose another agent.')
    if not value['enabled']:raise ValueError('This local agent is disabled.')
    return value


def save(root, value):
    from .ui_commands import atomic_write
    profile=normalize(value)
    with LOCK:
        items=profiles(root)
        if not any(p['id']==profile['id'] for p in items) and len(items)>=64:raise ValueError('Remove a local agent before adding another.')
        items=[profile if p['id']==profile['id'] else p for p in items] if any(p['id']==profile['id'] for p in items) else [*items,profile]
        atomic_write(Path(root)/'local-agent-profiles.json',json.dumps(items,ensure_ascii=False).encode())
    return {**profile,'available':bool(executable(profile))}


def remove(root, identity):
    from .ui_commands import atomic_write
    with LOCK:
        items=[p for p in profiles(root) if p['id']!=identity]
        atomic_write(Path(root)/'local-agent-profiles.json',json.dumps(items,ensure_ascii=False).encode())
    return listing(root)


def environment(program):
    env=dict(os.environ)
    env['PATH']=os.pathsep.join(dict.fromkeys([str(Path(program).parent),str(Path(program).resolve().parent),'/opt/homebrew/bin','/usr/local/bin',env.get('PATH','')]))
    return env


def terminate(process, sig=signal.SIGTERM):
    try:os.killpg(process.pid,sig)
    except ProcessLookupError:pass
    except (AttributeError,PermissionError):
        if process.poll() is None:process.terminate()


def probe(value):
    global ACTIVE_PROBE
    profile=normalize(value);program=executable(profile)
    if not program:raise ValueError('Executable not found or not executable. Select the CLI program, not an app bundle.')
    if not PROBING.acquire(blocking=False):raise RuntimeError('An agent test is already running.')
    try:
        # No scene MCP bridge, account credentials or model request is supplied.
        with tempfile.TemporaryDirectory(prefix='fabric-agent-probe-') as folder:
            command=[program,*profile['args']]
            payload=(json.dumps({'type':'initialize','protocol':PROTOCOL})+'\n').encode() if profile['protocol']=='fabric' else b''
            acp=profile['protocol'] in {'antigravity','acp'}
            if acp:
                if profile['protocol']=='antigravity':command+=['acp']
                payload=(json.dumps({'jsonrpc':'2.0','id':1,'method':'initialize','params':{'protocolVersion':1,'clientCapabilities':{},'clientInfo':{'name':'fabric3d','version':'1.0'}}})+'\n').encode()
            elif profile['protocol']!='fabric':command+=['--version']
            process=subprocess.Popen(command,cwd=folder,env=environment(program),stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,stderr=subprocess.STDOUT,start_new_session=True)
            with LOCK:ACTIVE_PROBE=process
            output=bytearray();overflow=threading.Event()
            def read():
                while True:
                    chunk=process.stdout.read1(4096)
                    if not chunk:break
                    if len(output)+len(chunk)>65536:overflow.set();terminate(process);break
                    output.extend(chunk)
            reader=threading.Thread(target=read,daemon=True);reader.start()
            try:
                process.stdin.write(payload);process.stdin.close()
                try:code=process.wait(timeout=PROBE_TIMEOUT)
                except subprocess.TimeoutExpired:raise RuntimeError('Agent test timed out after 8 seconds.') from None
                reader.join(timeout=1)
                if overflow.is_set():raise RuntimeError('Agent test returned too much output.')
                if reader.is_alive():raise RuntimeError('Agent test did not close its output stream.')
                if code:raise RuntimeError('Agent test failed. Check the executable and arguments.')
                if profile['protocol']=='fabric' or acp:
                    events=[]
                    for line in bytes(output).splitlines():
                        try:events.append(json.loads(line))
                        except ValueError:continue
                    if acp:
                        ready=next((e for e in events if isinstance(e,dict) and e.get('id')==1),{})
                        result=ready.get('result') or {}
                        if result.get('protocolVersion')!=1:raise RuntimeError('The agent did not confirm ACP v1 compatibility.')
                        caps=result.get('agentCapabilities') or {}
                        return {'ok':True,'message':'Agent connected.','capabilities':{'images':(caps.get('promptCapabilities') or {}).get('image') is True,'resume':caps.get('loadSession') is True}}
                    ready=next((e for e in events if isinstance(e,dict) and e.get('type')=='ready'),{})
                    if ready.get('protocol')!=PROTOCOL:raise RuntimeError('The agent did not confirm fabric-local-agent-v1 compatibility.')
                    caps=ready.get('capabilities') or {}
                    return {'ok':True,'message':'Adapter connected.','capabilities':{k:caps.get(k) is True for k in ['images','resume']}}
                return {'ok':True,'message':'CLI found. Sign-in is checked when a request runs.'}
            finally:
                with LOCK:
                    if ACTIVE_PROBE is process:ACTIVE_PROBE=None
                terminate(process)
                try:process.wait(timeout=1)
                except subprocess.TimeoutExpired:terminate(process,signal.SIGKILL);process.wait(timeout=1)
                if reader.is_alive():terminate(process,signal.SIGKILL)
                reader.join(timeout=1)
                if not reader.is_alive():process.stdout.close()
                if not process.stdin.closed:process.stdin.close()
    finally:PROBING.release()


def shutdown():
    with LOCK:process=ACTIVE_PROBE
    if process is not None:terminate(process,signal.SIGKILL)
