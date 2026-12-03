# SPDX-License-Identifier: GPL-2.0-or-later
"""Local presentation/storage commands for the embedded Fabric interface.

This module does not start a worker, contact a service, run a model, or load
Fabric's private tools. Blender remains the owner of native scene operations.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import tempfile
import time

UNAVAILABLE = 'AI services are not included in this UI-only build.'
IDENTIFIER = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')
HASH = re.compile(r'[0-9a-f]{64}\Z')


def decode(value):
    if isinstance(value, dict):
        if set(value) == {'__fabric_binary__'}:
            return base64.b64decode(value['__fabric_binary__'], validate=True)
        return {key: decode(item) for key, item in value.items()}
    if isinstance(value, list):
        return [decode(item) for item in value]
    return value


def binary(value):
    return {'__fabric_binary__': base64.b64encode(value).decode('ascii')}


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix='.write-', dir=path.parent)
    try:
        with os.fdopen(handle, 'wb') as stream:
            stream.write(data)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class UIStore:
    def __init__(self, root):
        self.root = Path(root) / 'ui-workspace'

    def path(self, identifier, kind):
        if not IDENTIFIER.fullmatch(str(identifier)):
            raise ValueError('Invalid conversation identity.')
        if kind not in {'scene', 'asset', 'undo', 'redo', 'renders', 'offline', 'conversation', 'history', 'legacy', 'native-history'}:
            raise ValueError('Invalid workspace record type.')
        return self.root / 'scenes' / identifier / (kind + '.json')

    def read_json(self, path, default=None):
        return json.loads(path.read_bytes()) if path.is_file() else default

    def write_json(self, path, value):
        atomic_write(path, json.dumps(value, ensure_ascii=False).encode())

    def workspace(self, command, args, options):
        if command == 'workspace_open':
            index = self.root / 'index.json'
            return {'migration': True, 'index': index.read_text() if index.is_file() else None,
                    'deleted': self.read_json(self.root / 'deleted.json', [])}
        if command == 'workspace_save_index':
            value = json.loads(args)
            if not isinstance(value, dict) or not isinstance(value.get('projects', []), list):
                raise ValueError('Invalid workspace index.')
            deleted = options.get('headers', {}).get('fabric-deleted', '').split(',')
            previous = set(self.read_json(self.root / 'deleted.json', []))
            previous.update(item for item in deleted if IDENTIFIER.fullmatch(item))
            self.write_json(self.root / 'deleted.json', sorted(previous))
            self.write_json(self.root / 'index.json', value)
            return {'generation': time.time_ns(), 'kept': []}
        if command == 'workspace_write_scene':
            headers = options.get('headers', {})
            path = self.path(headers.get('fabric-scene'), headers.get('fabric-kind'))
            json.loads(args)  # Reject incomplete JSON before replacing the last saved record.
            atomic_write(path, args)
            return hashlib.sha256(args).hexdigest()
        if command == 'workspace_read_scene':
            path = self.path(args.get('id'), args.get('kind'))
            if not path.is_file():
                raise FileNotFoundError('missing')
            return binary(path.read_bytes())
        if command == 'workspace_put_blob':
            if not isinstance(args, bytes):
                raise ValueError('Expected a binary workspace body.')
            digest = hashlib.sha256(args).hexdigest()
            atomic_write(self.root / 'blobs' / digest, args)
            return digest
        if command in {'workspace_read_blob', 'workspace_keep_blobs'}:
            hashes = [args.get('hash')] if command == 'workspace_read_blob' else args.get('hashes', [])
            if not all(isinstance(item, str) and HASH.fullmatch(item) for item in hashes):
                raise ValueError('Invalid workspace content hash.')
            present = [item for item in hashes if (self.root / 'blobs' / item).is_file()]
            if command == 'workspace_keep_blobs':
                return [item for item in hashes if item not in present]
            if not present:
                raise FileNotFoundError('missing')
            return binary((self.root / 'blobs' / hashes[0]).read_bytes())
        if command == 'workspace_clear_scenes':
            # Drop only the view's cached records; native .blend data is separate.
            shutil.rmtree(self.root / 'scenes', ignore_errors=True)
            return None
        raise ValueError('Unsupported workspace command: ' + command)


def dispatch(request, root=None):
    if root is None:
        from . import wk_bridge
        root = wk_bridge.ui().STORE
    store = UIStore(root)
    command = request['command']
    args = decode(request.get('args') or {})
    options = decode(request.get('options') or {})
    if command.startswith('workspace_'):
        return store.workspace(command, args, options)
    if command == 'service_status':
        return {'ui_only': True, 'native_host': True, 'codex': False, 'claude': False,
                'managed': False, 'configured': False, 'image_service': False, 'clear_models': False}
    if command == 'agents_list':
        return {'agents': [], 'error': UNAVAILABLE}
    if command == 'dev_settings':
        return {'providers': [], 'default': None}
    if command == 'openrouter_status':
        return {'configured': False, 'available': False}
    if command == 'blender_window_available':
        return False  # Both views already belong to this Blender window.
    if command == 'blender_detached_status':
        return None
    if command == 'blender_status':
        import bpy
        return {'ready': True, 'version': bpy.app.version_string, 'message': ''}
    if command == 'app_version':
        import bpy
        commit = bpy.app.build_hash.decode('ascii', errors='replace')
        return {'version': bpy.app.version_string, 'commit': commit}
    if command == 'hardware_info':
        return {'tier': 'auto', 'treat_as': 'auto',
                'facts': {'cpu': platform.processor(), 'threads': os.cpu_count(),
                          'os': platform.platform(), 'architecture': platform.machine()}}
    if command == 'disk_status':
        usage = shutil.disk_usage(Path(root).anchor)
        return {'projects': {'free': usage.free, 'path': str(root)},
                'temp': {'free': shutil.disk_usage(tempfile.gettempdir()).free,
                         'path': tempfile.gettempdir()}, 'fabric_temp': {'items': 0, 'bytes': 0, 'in_use_bytes': 0}}
    if command in {'feedback_settings', 'feedback_set_consent'}:
        path = store.root / 'feedback-settings.json'
        value = store.read_json(path, {'consent': False, 'include': False, 'configured': False})
        if command == 'feedback_set_consent':
            value.update(consent=bool(args.get('send')), include=bool(args.get('include')))
            store.write_json(path, value)
        return value
    if command in {'startup_mark', 'renderer_started', 'renderer_heartbeat', 'renderer_closing',
                   'scene_session_focus', 'scene_user_editing', 'live_sync_applied'}:
        return None
    if command in {'diagnostics_read', 'diagnostics_clear', 'feedback_append'}:
        path = Path(root) / ('feedback.jsonl' if command == 'feedback_append' else 'renderer-startup.log')
        if command == 'diagnostics_read':
            return {'path': str(path), 'entries': path.read_text().splitlines()[-400:] if path.is_file() else []}
        if command == 'diagnostics_clear':
            atomic_write(path, b'')
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('a') as stream:
                stream.write(json.dumps({'time': time.time(), 'entry': args.get('entry')}) + '\n')
        return None
    if command in {'conversation_library_has', 'conversation_library_put'}:
        folder = store.path(args.get('conversationId'), 'conversation').parent / 'library'
        if command == 'conversation_library_has':
            return [name for name in args.get('files', []) if Path(name).name == name and (folder / name).is_file()]
        saved = []
        for item in args.get('files', []):
            data = base64.b64decode(item['data'], validate=True)
            extension = str(item.get('extension', 'bin')).lstrip('.')
            if not re.fullmatch(r'[A-Za-z0-9]{1,12}', extension):
                raise ValueError('Invalid attachment extension.')
            name = hashlib.sha256(data).hexdigest() + '.' + extension
            if not name or Path(name).name != name:
                raise ValueError('Invalid attachment filename.')
            atomic_write(folder / name, data)
            saved.append(name)
        return saved
    if command in {'history_record', 'history_snapshot', 'history_scene'}:
        path = store.path(args.get('conversation'), 'native-history')
        history = store.read_json(path, {'entries': [], 'assets': {}})
        if command == 'history_record':
            history['entries'].append(args.get('entry'))
        elif command == 'history_snapshot':
            key = hashlib.sha256(json.dumps(args.get('asset'), sort_keys=True).encode()).hexdigest()
            history['assets'][key] = args.get('asset')
            store.write_json(path, history)
            return key
        else:
            if args.get('key') not in history['assets']:
                raise FileNotFoundError('History snapshot is unavailable.')
            return history['assets'][args['key']]
        store.write_json(path, history)
        return None
    if command in {'edit_scene', 'copy_scene_objects', 'paste_scene_objects', 'native_scene_history'}:
        from . import view_host
        handlers = {'edit_scene': view_host.edit_scene, 'copy_scene_objects': view_host.copy_objects,
                    'paste_scene_objects': view_host.paste_objects, 'native_scene_history': view_host.restore_scene}
        return handlers[command](args)
    if command == 'open_external_url':
        from urllib.parse import urlsplit
        if urlsplit(args.get('url', '')).scheme not in {'https', 'http'}:
            raise ValueError('Only web links can be opened.')
        import bpy
        bpy.ops.wm.url_open(url=args['url'])
        return None
    if command in {'generate_scene', 'agents_save', 'agents_restore', 'agents_delete',
                   'agents_enable', 'save_dev_settings', 'test_custom_api', 'save_openrouter_key',
                   'check_custom_api_images', 'fabric_account', 'connection_status', 'conversation_title'}:
        raise RuntimeError(UNAVAILABLE)
    raise RuntimeError('This control needs Fabric services. Native Blender tools remain available.')
