# SPDX-License-Identifier: GPL-2.0-or-later
"""Locate Fabric's shipped Python, independent of shell PATH or system Python."""
from pathlib import Path
import json
import os
import shutil
import signal
import subprocess
import sys


FORCE_STOP = getattr(signal, 'SIGKILL', signal.SIGTERM)
NPM_PACKAGES = {'codex': '@openai/codex', 'claude': '@anthropic-ai/claude-code',
                'gemini': '@google/gemini-cli'}


def launch_agent(command, **options):
    """Keep agent arguments out of cmd.exe, including for known npm shims."""
    if os.name != 'nt':
        return subprocess.Popen(command, start_new_session=True, **options)

    if options.get('text'):
        options.setdefault('encoding', 'utf-8')
    executable = Path(command[0])
    if executable.suffix.lower() in {'.cmd', '.bat'}:
        name = executable.stem.lower()
        package = NPM_PACKAGES.get(name)
        if package is None:
            raise ValueError('Choose an executable or interpreter for this agent profile.')
        root = (executable.parent / 'node_modules' / package).resolve()
        entries = json.loads((root / 'package.json').read_text(encoding='utf-8'))['bin']
        entry = (root / (entries[name] if isinstance(entries, dict) else entries)).resolve()
        if not entry.is_relative_to(root) or not entry.is_file():
            raise ValueError('The agent npm package has no usable CLI entry point.')
        if entry.suffix.lower() == '.exe':
            command = [str(entry), *command[1:]]
        else:
            node = shutil.which('node.exe', path=(options.get('env') or os.environ).get('PATH'))
            if not node:
                raise ValueError('Node.js is required to start this installed agent.')
            command = [node, str(entry), *command[1:]]
    return subprocess.Popen(command, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP |
                            subprocess.CREATE_NO_WINDOW, **options)


def signal_agent(process, sig=signal.SIGTERM):
    if process.poll() is not None:
        return
    if os.name == 'nt':
        taskkill = Path(os.environ.get('SystemRoot', 'C:/Windows')) / 'System32/taskkill.exe'
        try:
            subprocess.run([str(taskkill), '/PID', str(process.pid), '/T', '/F'],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
                           timeout=4)
        except (OSError, subprocess.TimeoutExpired):
            pass
        if process.poll() is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        return
    try:
        os.killpg(process.pid, sig)
    except ProcessLookupError:
        pass
    except PermissionError:
        if process.poll() is None:
            try:
                process.send_signal(sig)
            except ProcessLookupError:
                pass


def python_executable(resource_root=None):
    root=Path(resource_root) if resource_root is not None else Path(__file__).resolve().parents[3]
    names=['python.exe',f'python{sys.version_info.major}.{sys.version_info.minor}','python3']
    for name in names:
        path=root/'python/bin'/name
        if path.is_file() and os.access(path,os.X_OK):return str(path)
    # Portable source tests and development tools run under their own interpreter.
    # An installed release never substitutes a system Python for missing resources.
    if resource_root is None and (root/'source/blender').is_dir() and (root/'CMakeLists.txt').is_file():return sys.executable
    raise RuntimeError('Fabric3D’s bundled Python is missing. Reinstall Fabric3D to restore local agent tools.')


def mcp_command(config):
    return {'command':python_executable(),'args':['-I','-u',str(Path(__file__).with_name('local_mcp.py')),str(config)]}
