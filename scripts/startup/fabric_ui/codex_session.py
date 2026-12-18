# SPDX-License-Identifier: GPL-2.0-or-later
"""One warm local Codex process. A turn exclusively owns the process and tool bridge."""
import atexit
import json
import os
from pathlib import Path
import queue
import re
import signal
import subprocess
import tempfile
import threading
import time

from . import cloud_sessions, local_runtime

IDLE_SECONDS = 90
_lock = threading.Lock()
_idle = None


def _stamp(path):
    try:
        st = path.stat()
        return st.st_ino, st.st_mtime_ns, st.st_size
    except OSError:
        return None


def _key(job):
    from .image_sources import codex_home
    home = codex_home()
    return (job.folder.resolve(), job.model, job.effort, job.executable,
            _stamp(Path(job.executable)), home, _stamp(home/'auth.json'), _stamp(home/'config.toml'))


def shutdown():
    global _idle
    with _lock:
        old, _idle = _idle, None
    if old:
        old.close()


atexit.register(shutdown)


def _expire(server):
    global _idle
    with _lock:
        if _idle is not server or server.deadline > time.monotonic():
            return
        _idle = None
    server.close()


def acquire(job, binding, env):
    """A failed handshake can fall back to exec. Never retry a submitted turn."""
    global _idle
    from .ui_commands import atomic_write
    key = _key(job)
    with _lock:
        server, _idle = _idle, None
    if server:
        server.timer.cancel()
        if (server.key != key or server.process.poll() is not None
                or server.deadline <= time.monotonic()):
            server.close()
            server = None
    if server is None:
        server = Server(key)
    try:
        atomic_write(server.bridge, binding.read_bytes())
        if server.process is None:
            server.start(job, env)
        job.process = server.process
        return server
    except (OSError, RuntimeError, ValueError):
        job.process = None
        server.close()
        return None


class Server:
    def __init__(self, key):
        self.key = key
        self.directory = tempfile.TemporaryDirectory(prefix='fabric-agent-')
        self.bridge = Path(self.directory.name)/'active.json'
        self.process = self.reader = self.thread = self.timer = None
        self.events = queue.Queue(maxsize=256)
        self.identity = 0

    def start(self, job, env):
        from .local_agents import launch_args
        args = launch_args('codex', job.executable, job.folder, self.bridge, effort=job.effort)
        overrides = [part for i, flag in enumerate(args) if flag == '-c' for part in args[i:i+2]]
        command = [job.executable, *(job.profile or {}).get('args', []), 'app-server', '--stdio', *overrides]
        options = dict(cwd=job.folder, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, text=True, encoding='utf-8', errors='replace')
        if hasattr(local_runtime, 'launch_agent'):
            self.process = local_runtime.launch_agent(command, **options)
        else:
            self.process = subprocess.Popen(command, start_new_session=True, **options)
        job.process = self.process
        self.reader = threading.Thread(target=self.read, name='FabricCodexEvents', daemon=True)
        self.reader.start()
        self.rpc(job, 'initialize', {'clientInfo': {'name': 'fabric3d', 'version': '1.0'}})
        self.write({'method': 'initialized'})
        self.model = job.model
        if not self.model:
            models = self.rpc(job, 'model/list', {'includeHidden': False, 'limit': 100}).get('data', [])
            self.model = next((m.get('model') or m.get('id') for m in models
                               if m.get('isDefault') and not m.get('hidden')), None)
            if not self.model or not re.fullmatch(r'[\w./:-]{1,150}', self.model):
                raise RuntimeError('Local model list unavailable.')

    def read(self):
        try:
            for line in self.process.stdout:
                try:
                    data = json.loads(line)
                except ValueError:
                    continue
                if isinstance(data, dict):
                    self.events.put(data)
        finally:
            self.events.put(None)

    def write(self, message):
        self.process.stdin.write(json.dumps(message) + '\n')
        self.process.stdin.flush()

    def send(self, method, params):
        self.identity += 1
        self.write({'method': method, 'id': self.identity, 'params': params})
        return self.identity

    def receive(self, job, deadline):
        if job.stopped.is_set():
            raise RuntimeError('Stopped.')
        if deadline and time.monotonic() >= deadline:
            raise RuntimeError('Local agent time limit reached. Native changes are kept.')
        try:
            data = self.events.get(timeout=.08)
        except queue.Empty:
            return {}
        if data is None:
            raise RuntimeError('Codex disconnected before confirming completion. Native changes are kept.')
        if 'method' in data and 'id' in data:
            self.write({'id': data['id'], 'error': {'code': -32601, 'message': 'Unsupported request'}})
            return {}
        return data

    def rpc(self, job, method, params, seconds=12):
        number = self.send(method, params)
        deadline = time.monotonic() + seconds
        while True:
            data = self.receive(job, deadline)
            if data.get('id') != number:
                continue
            if data.get('error'):
                raise RuntimeError('Local Codex could not start this session.')
            return data.get('result') or {}

    def connect(self, job, resume):
        if self.thread:
            return self.thread == resume
        params = dict(cwd=str(job.folder), model=self.model, sandbox='workspace-write',
                      approvalPolicy='never')
        if resume:
            params['threadId'] = resume
        try:
            result = self.rpc(job, 'thread/resume' if resume else 'thread/start', params, 35)
        except (OSError, RuntimeError):
            return False
        identity = (result.get('thread') or {}).get('id')
        if not isinstance(identity, str) or not re.fullmatch(r'[\w-]{1,128}', identity, re.ASCII):
            return False
        if resume and resume != identity:
            return False
        # Codex may register this new workspace while opening the thread.
        # Compare future changes against the resulting config, before any turn.
        self.key = self.key[:-1] + (_key(job)[-1],)
        self.thread = identity
        return True

    def close(self):
        from .local_agents import signal_process
        if self.timer:
            self.timer.cancel()
        if self.process:
            signal_process(self.process)
            try:
                self.process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                signal_process(self.process, getattr(local_runtime, 'FORCE_STOP', getattr(signal, 'SIGKILL', 9)))
                self.process.wait(timeout=2)
            while self.reader and self.reader.is_alive():
                try:
                    self.events.get_nowait()
                except queue.Empty:
                    self.reader.join(.1)
                    break
            self.process.stdin.close()
            if not self.reader or not self.reader.is_alive():
                self.process.stdout.close()
        self.directory.cleanup()

    def release(self, reusable):
        global _idle
        self.bridge.unlink(missing_ok=True)
        if not reusable or self.process.poll() is not None:
            self.close()
            return
        self.deadline = time.monotonic() + IDLE_SECONDS
        self.timer = threading.Timer(IDLE_SECONDS, _expire, (self,))
        self.timer.daemon = True
        with _lock:
            old, _idle = _idle, self
            self.timer.start()
        if old:
            old.close()

    def run(self, job, prompt, images):
        job.session = self.thread
        job.save_session(self.model)
        items = [{'type': 'localImage', 'path': str(p)} for p in images]
        items.append({'type': 'text', 'text': prompt, 'text_elements': []})
        params = dict(threadId=self.thread, input=items)
        if job.effort:
            params['effort'] = job.effort
        if job.stopped.is_set():
            return
        turn = self.rpc(job, 'turn/start', params, 45).get('turn', {}).get('id')
        if not turn:
            raise RuntimeError('Codex did not confirm the start of the turn.')
        job.live_turn = True
        job.local_event('Thinking', live=True)
        limit = job.args.get('turnTimeS')
        deadline = time.monotonic()+limit if limit else None
        pending = {}
        usage = {}
        final = ''
        public_item, partial, last_public = '', '', 0
        try:
            while True:
                while not job.followups.empty():
                    text, ack = job.followups.get_nowait()
                    if not ack.set_running_or_notify_cancel():
                        continue
                    number = self.send('turn/steer', dict(threadId=self.thread, expectedTurnId=turn,
                                       input=[{'type': 'text', 'text': text, 'text_elements': []}]))
                    pending[number] = ack
                data = self.receive(job, deadline)
                if not data:
                    job.runtime_images.collect(self.thread)
                    continue
                ack = pending.pop(data.get('id'), None)
                if ack:
                    accepted = (data.get('result') or {}).get('turnId') == turn
                    ack.set_result('accepted' if accepted else 'queued' if data.get('error') else 'unknown')
                    continue
                method = data.get('method')
                args = data.get('params') or {}
                if args.get('threadId') != self.thread or args.get('turnId', turn) != turn:
                    continue
                item = args.get('item') or {}
                kind = item.get('type')
                if method == 'item/started':
                    if kind == 'agentMessage':
                        public_item = item.get('id') if item.get('phase') == 'commentary' else ''
                        partial = ''
                    label = {'reasoning': 'Thinking', 'agentMessage': 'Writing a response',
                             'commandExecution': 'Running a local command', 'fileChange': 'Editing project files',
                             'webSearch': 'Searching the web', 'imageGeneration': 'Generating an image',
                             'contextCompaction': 'Condensing conversation history'}.get(kind)
                    if kind == 'mcpToolCall':
                        label = 'Using ' + str(item.get('tool') or 'a tool').replace('_', ' ')[:80]
                    if label:
                        job.local_event(label)
                elif method == 'item/agentMessage/delta':
                    # Stream public commentary only. Never display raw reasoning, outputs or argv.
                    if public_item and args.get('itemId') == public_item:
                        partial = (partial + str(args.get('delta') or ''))[-500:]
                        if time.monotonic() - last_public >= .25:
                            job.local_event(partial, partial=True)
                            last_public = time.monotonic()
                elif method == 'item/completed':
                    if kind == 'agentMessage' and item.get('text'):
                        if item.get('phase') == 'commentary':
                            job.local_event(item['text'][:500])
                        else:
                            final = item['text']
                    elif kind == 'imageGeneration':
                        job.parse({'type':'item.completed','item':{**item,'type':'image_generation'}})
                    elif kind in ('commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'):
                        job.local_event('Reviewing results')
                elif method == 'thread/tokenUsage/updated':
                    last = (args.get('tokenUsage') or {}).get('last') or {}
                    usage = {'input_tokens': last.get('inputTokens', 0), 'output_tokens': last.get('outputTokens', 0),
                             'cached_input_tokens': last.get('cachedInputTokens', 0)}
                elif method == 'error':
                    job.local_event('Reconnecting to Codex' if args.get('willRetry') else 'Checking Codex response')
                elif method == 'turn/completed' and args.get('turn', {}).get('id') == turn:
                    ended = args['turn']
                    if ended.get('status') != 'completed':
                        raise RuntimeError((ended.get('error') or {}).get('message') or 'Codex did not complete this turn.')
                    if not final:
                        raise RuntimeError('Codex finished without a reply.')
                    job.live_turn = False
                    job.local_event('Finishing the response', live=False)
                    job.stream(final)
                    job.parse({'type': 'turn.completed', 'usage': usage})
                    return
        finally:
            job.live_turn = False
            for ack in pending.values():
                ack.set_result('unknown')
            while not job.followups.empty():
                _, ack = job.followups.get_nowait()
                if ack.set_running_or_notify_cancel():
                    ack.set_result('queued')
