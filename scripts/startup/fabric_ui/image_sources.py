# SPDX-License-Identifier: GPL-2.0-or-later
"""Local runtime images and public reference URLs, without provider credentials."""
import base64
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import time
from urllib.parse import urljoin, urlsplit, urlunsplit

from .image_artifacts import LIMIT


def image_mime(raw):
    if raw.startswith(b'\x89PNG\r\n\x1a\n') and raw.endswith(b'IEND\xaeB`\x82'):
        return 'image/png'
    if raw.startswith(b'\xff\xd8\xff') and raw.rstrip().endswith(b'\xff\xd9'):
        return 'image/jpeg'
    if raw[:4] == b'RIFF' and raw[8:12] == b'WEBP' and int.from_bytes(raw[4:8], 'little') + 8 == len(raw):
        return 'image/webp'
    raise ValueError('The response is not a complete PNG, JPEG or WebP image.')


def picture(raw, name, **metadata):
    if not raw or len(raw) > LIMIT:
        raise ValueError('Image is empty or exceeds 50 MB.')
    mime = image_mime(raw)
    return {'id': hashlib.sha256(raw).hexdigest(), 'base64': base64.b64encode(raw).decode(),
            'mime': mime, 'name': name, **metadata}


def codex_home():
    return Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')


def session_folder(identity):
    if not isinstance(identity, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', identity):
        raise ValueError('Invalid runtime session identity.')
    root = (codex_home() / 'generated_images').resolve()
    folder = root / identity
    if folder.is_symlink():
        raise ValueError('Runtime image directories must not be symbolic links.')
    return folder


def read_runtime_file(path, roots):
    path = Path(path)
    if path.is_symlink() or not any(path.resolve().is_relative_to(Path(root).resolve()) for root in roots):
        raise ValueError('Only images produced by this runtime session can be displayed.')
    if not path.is_file() or path.stat().st_size > LIMIT:
        raise ValueError('Runtime image is missing or exceeds 50 MB.')
    return picture(path.read_bytes(), path.name, createdAt=path.stat().st_mtime * 1000)


class RuntimeImages:
    """Watch only this job's session directory; never import another chat's files."""
    def __init__(self, images, started=None):
        self.images = images
        self.started = started if started is not None else time.time()
        self.seen = {}
        self.last_scan = 0

    def prime(self, identity):
        folder = session_folder(identity)
        if folder.is_dir():
            for path in folder.iterdir():
                if path.is_file():
                    stat = path.stat()
                    self.seen[path] = (stat.st_size, stat.st_mtime_ns)

    def collect(self, identity, force=False):
        if not identity or not force and time.monotonic() - self.last_scan < .5:
            return
        self.last_scan = time.monotonic()
        folder = session_folder(identity)
        if not folder.is_dir():return
        for path in sorted(folder.iterdir()):
            if path.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp'} or path.is_symlink():continue
            try:stat = path.stat()
            except OSError:continue
            if stat.st_mtime < self.started - 1:continue
            signature = (stat.st_size, stat.st_mtime_ns)
            if self.seen.get(path) == signature:continue
            try:
                item = read_runtime_file(path, [folder])
            except (OSError, ValueError):
                # Generation can still be writing. A later scan retries it.
                continue
            self.images.register(base64.b64decode(item['base64']), item['mime'], 'Generated image',
                                 'generated', createdAt=item['createdAt'])
            self.seen[path] = signature

    def item(self, item, identity):
        if not isinstance(item, dict):return
        kind = item.get('type', '')
        if kind not in {'image', 'image_generation', 'image_generation_call', 'image_generation_result', 'input_image'}:return
        encoded = item.get('base64') or item.get('result')
        url = item.get('image_url')
        if isinstance(url, str) and url.startswith('data:image/'):
            encoded = url.partition(',')[2]
        if isinstance(encoded, str):
            raw = base64.b64decode(encoded, validate=True)
            value = picture(raw, item.get('name') or 'Generated image')
            self.images.register(raw, value['mime'], value['name'], 'generated')
        path = item.get('path') or item.get('output_file')
        if path and identity:
            value = read_runtime_file(path, [session_folder(identity)])
            self.images.register(base64.b64decode(value['base64']), value['mime'], value['name'], 'generated')


def recover_runtime_images(root, scene_id):
    if not isinstance(scene_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', scene_id):
        raise ValueError('Invalid conversation identity.')
    folder = Path(root) / 'local-agents' / hashlib.sha256(scene_id.encode()).hexdigest() / 'codex'
    result, known = [], set()
    for config in folder.glob('session-*.json'):
        try:
            saved = json.loads(config.read_text())
            for identity in [saved.get('id'), *saved.get('previous_sessions', [])]:
                source = session_folder(identity)
                if not source.is_dir():continue
                for path in sorted(source.iterdir(), key=lambda p: p.stat().st_mtime):
                    if path.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp'}:continue
                    try:item = read_runtime_file(path, [source])
                    except (OSError, ValueError):continue
                    if item['id'] not in known:
                        result.append({**item, 'reference': False, 'role': 'generated'})
                        known.add(item['id'])
        except (OSError, ValueError):
            continue
    return {'images': result}


def public_url(value):
    if not isinstance(value, str) or len(value) > 4096 or re.search(r'[\s\x00-\x1f\x7f\\]', value):
        raise ValueError('Invalid image URL.')
    url = urlsplit(value)
    if url.scheme not in {'https', 'http'} or not url.hostname or url.username or url.password:
        raise ValueError('Only public HTTP or HTTPS image URLs are supported.')
    if url.port not in {None, 80, 443}:
        raise ValueError('Image URLs must use standard web ports.')
    return urlunsplit((url.scheme, url.netloc, url.path or '/', url.query, ''))


def _open_public(url):
    """Connect to a validated public IP, retaining the hostname for TLS/Host."""
    parsed = urlsplit(public_url(url))
    host = parsed.hostname.encode('idna').decode('ascii')
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
        raise ValueError('Reference images must be hosted on the public internet.')
    connection = http.client.HTTPConnection(host, port, timeout=12)
    # Pin the verified address to prevent a second DNS lookup at connect time.
    connection.sock = socket.create_connection((addresses[0][4][0], port), timeout=12)
    try:
        if parsed.scheme == 'https':
            cafile = '/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
            connection.sock = ssl.create_default_context(cafile=cafile).wrap_socket(connection.sock, server_hostname=host)
        connection.request('GET', urlunsplit(('', '', parsed.path or '/', parsed.query, '')),
                           headers={'User-Agent': 'Fabric3D/1', 'Accept': 'image/png,image/jpeg,image/webp', 'Connection': 'close'})
        return connection, connection.getresponse()
    except Exception:
        connection.close()
        raise


def fetch_remote(url):
    original = public_url(url)
    current = original
    for _ in range(5):
        connection, response = _open_public(current)
        try:
            if response.status in {301, 302, 303, 307, 308}:
                destination = response.getheader('Location')
                if not destination:raise ValueError('The image host returned an invalid redirect.')
                current = public_url(urljoin(current, destination))
                continue
            if response.status != 200:
                raise ValueError('Image host returned HTTP ' + str(response.status) + '. Try another source.')
            declared = response.getheader('Content-Length')
            if declared and int(declared) > LIMIT:raise ValueError('Reference image exceeds 50 MB.')
            raw = response.read(LIMIT + 1)
            item = picture(raw, Path(urlsplit(current).path).name or 'Reference image',
                           source=original, sourcePage=None, reference=True, role='reference')
            mime = (response.getheader('Content-Type') or '').split(';')[0].lower()
            if mime and mime not in {item['mime'], 'application/octet-stream', 'binary/octet-stream'}:
                raise ValueError('The image host returned a web page or an incompatible image type.')
            return item
        finally:
            response.close()
            connection.close()
    raise ValueError('The image host redirected too many times.')


def resolve_remote(root, url, retry=False):
    from .ui_commands import atomic_write
    url = public_url(url)
    cache = Path(root) / 'image-cache'
    key = hashlib.sha256(url.encode()).hexdigest()
    metadata, content = cache / (key + '.json'), cache / (key + '.image')
    if metadata.is_file() and not retry:
        try:
            saved = json.loads(metadata.read_text())
            if saved.get('error') and time.time() - saved['time'] < 300:
                raise ValueError(saved['error'])
            if not saved.get('error') and content.is_file():
                return picture(content.read_bytes(), saved['name'], source=url, reference=True, role='reference')
        except (OSError, KeyError, json.JSONDecodeError):pass
    try:
        item = fetch_remote(url)
        atomic_write(content, base64.b64decode(item['base64']))
        atomic_write(metadata, json.dumps({'name': item['name'], 'time': time.time()}).encode())
        return item
    except Exception as error:
        message = str(error)
        atomic_write(metadata, json.dumps({'error': message, 'time': time.time()}).encode())
        raise ValueError(message) from None
