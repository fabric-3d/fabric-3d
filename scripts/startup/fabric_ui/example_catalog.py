# SPDX-License-Identifier: GPL-2.0-or-later
"""Signed public example metadata; no Blender, account credentials or scene data."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
from pathlib import Path, PurePosixPath
import re
import ssl
import sys
import tempfile
import threading
import time
from urllib.request import Request, HTTPRedirectHandler, build_opener, HTTPSHandler

URL = 'https://cloud.fabric3d.ai/examples/v1/catalog.json'
PREFIX = 'https://cloud.fabric3d.ai/examples/v1/'
DOMAIN = b'Fabric3D example catalog v1\n'
MAX_BYTES = 1024 * 1024
REFRESH_SECONDS = 15 * 60
CACHE_LOCK = threading.Lock()
PUBLIC_EXPONENT = 65537
PUBLIC_MODULUS = int(
    'E5514DCA60202D7C06AB9806ABA276B6250763F0963188E4E84C2AFB0EFA676D'
    'ED8B5552C826FB02408909D127AC91634BFE4B6E299320F1967271BA9A69D35BF'
    '687296753FB618EC58B9A0C8285B933362E1FF61AD5E57B1168692AECF3EA481'
    'F8748C89C14BC56D65FE867E9B65A9647DBFFAFB2E07FC56807BBBC0543CE978'
    'F2E6E5C62C06A409237F6E7BD3FD712A9A3D5D0CFFE545AF36181D6B98CBF8C9'
    '27EA1FDF40552DB30C3390CAB9C8D1BBC00CCC0E8C89631FD9976215A2A3E5D88A'
    'F780A2107C351E8E1BCB06091B3732EA0CC2148D98B6A29A668F17BB376F2888'
    '6DB4388CF0B687742E313F73DFF156273C8517D2456C0BAA024DEDECB153EAB0'
    '0784E209824FC053FD99B6FC111D47F239D61034A3A6BE9A0C35D3B18CB5C1D4C'
    'EAFAE57FE29B8498CF8985F5BA44AC262B5A436917E6B0673807536EE930FFB56B'
    '15C173D571649AD2151128D72339147633C005CB3737A9C37C2F4EFF79FCBB46A6'
    '2E3C4BDB4713555A9A04EE53FFC96D7D160152712EC1CC06AEC45171', 16)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False,
                      allow_nan=False).encode('utf-8')


def verify_signature(payload, signature):
    """RFC 8017 8.2.2/9.2, RSA-3072/SHA-256, exact PKCS#1 v1.5 encoding.

    Public-key verification only. OpenSSL performs all private-key operations
    in the offline publisher; the desktop needs no extra native dependency.
    """
    size = (PUBLIC_MODULUS.bit_length() + 7) // 8
    if size != 384 or len(signature) != size:
        raise ValueError('Invalid catalog signature size.')
    number = int.from_bytes(signature, 'big')
    if number >= PUBLIC_MODULUS:
        raise ValueError('Invalid catalog signature representative.')
    digest = bytes.fromhex('3031300d060960864801650304020105000420') + hashlib.sha256(DOMAIN + payload).digest()
    expected = b'\x00\x01' + b'\xff' * (size - len(digest) - 3) + b'\x00' + digest
    actual = pow(number, PUBLIC_EXPONENT, PUBLIC_MODULUS).to_bytes(size, 'big')
    if not hmac.compare_digest(actual, expected):
        raise ValueError('Catalog signature verification failed.')


def _positive(value):
    return type(value) is int and 0 < value < 2**63


def validate(value, remote=False):
    if not isinstance(value, dict) or type(value.get('version')) is not int or value['version'] != 1:
        raise ValueError('Unsupported examples catalog.')
    if set(value) - {'version', 'revision', 'examples'}:
        raise ValueError('Unknown catalog fields.')
    revision = value.get('revision', 0)
    if type(revision) is not int or revision < int(remote):
        raise ValueError('Invalid catalog revision.')
    entries = value.get('examples')
    if not isinstance(entries, list) or not 1 <= len(entries) <= 64:
        raise ValueError('Invalid catalog entries.')
    seen = set()
    fields = {'key', 'title', 'file', 'scene', 'conversation', 'description', 'bytes',
              'unpacked_bytes', 'sha256', 'url', 'files'}
    for item in entries:
        if not isinstance(item, dict) or set(item) != fields:
            raise ValueError('Invalid example fields.')
        key = item['key']
        if not isinstance(key, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', key) or key in seen:
            raise ValueError('Invalid or duplicate example key.')
        seen.add(key)
        for name in ['title', 'scene', 'description']:
            if not isinstance(item[name], str) or not 0 < len(item[name]) <= 2000:
                raise ValueError('Invalid example text.')
        sha = item['sha256']
        if not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{64}', sha):
            raise ValueError('Invalid example checksum.')
        if item['url'] != PREFIX + key + '-' + sha[:16] + '.zip':
            raise ValueError('Unsupported example download URL.')
        if not _positive(item['bytes']) or not _positive(item['unpacked_bytes']):
            raise ValueError('Invalid example size.')
        files = item['files']
        if not isinstance(files, dict) or not 2 <= len(files) <= 8192:
            raise ValueError('Invalid example files.')
        for name, record in files.items():
            path = PurePosixPath(name)
            if path.is_absolute() or '..' in path.parts or '\\' in name:
                raise ValueError('Unsafe example file path.')
            if name not in {item['file'], item['conversation']} and not re.fullmatch(r'blobs/[0-9a-f]{64}', name):
                raise ValueError('Unexpected example file.')
            if not isinstance(record, dict) or set(record) != {'bytes', 'sha256'} or not _positive(record['bytes']):
                raise ValueError('Invalid example file record.')
            if not isinstance(record['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', record['sha256']):
                raise ValueError('Invalid example file checksum.')
            if name.startswith('blobs/') and record['sha256'] != name[6:]:
                raise ValueError('Invalid attachment identity.')
        for field, extension in [('file', '.blend'), ('conversation', '.json')]:
            name = item[field]
            if not isinstance(name, str) or not re.fullmatch(r'[a-z0-9-]+' + re.escape(extension), name) or name not in files:
                raise ValueError('Missing example scene or conversation.')
        if sum(record['bytes'] for record in files.values()) != item['unpacked_bytes']:
            raise ValueError('Example file sizes do not match.')
    return {**value, 'revision': revision}


def decode(raw):
    if len(raw) > MAX_BYTES:
        raise ValueError('Examples catalog is too large.')
    envelope = json.loads(raw)
    if (not isinstance(envelope, dict) or set(envelope) != {'version', 'payload', 'signature'}
            or type(envelope['version']) is not int or envelope['version'] != 1):
        raise ValueError('Invalid signed catalog envelope.')
    payload = base64.b64decode(envelope['payload'], validate=True)
    signature = base64.b64decode(envelope['signature'], validate=True)
    verify_signature(payload, signature)
    value = json.loads(payload)
    if canonical(value) != payload:
        raise ValueError('Catalog payload is not canonical.')
    return validate(value, remote=True)


def read_cached(path):
    with Path(path).open('rb') as stream:
        return decode(stream.read(MAX_BYTES + 1))


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch():
    cafile = '/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
    context = ssl.create_default_context(cafile=cafile)
    request = Request(URL, headers={'User-Agent': 'Fabric3D Examples', 'Accept': 'application/json',
                                   'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache'})
    deadline=time.monotonic()+4
    with build_opener(_NoRedirect(), HTTPSHandler(context=context)).open(request, timeout=2) as response:
        read=getattr(response,'read1',response.read)
        chunks=[];size=0
        while True:
            if time.monotonic()>deadline:raise TimeoutError('Catalog download timed out.')
            block=read(min(64*1024,MAX_BYTES+1-size))
            if not block:break
            size+=len(block)
            if size>MAX_BYTES:raise ValueError('Examples catalog is too large.')
            chunks.append(block)
    return b''.join(chunks)


@contextmanager
def _cache_lock(root):
    """Coordinate cache revisions between app instances, on the worker only."""
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with CACHE_LOCK:
        fd=os.open(str(root/'catalog.lock'),os.O_CREAT|os.O_RDWR,0o600)
        try:
            if sys.platform=='win32':
                import msvcrt
                if os.fstat(fd).st_size==0:os.write(fd,b'0')
                os.lseek(fd,0,os.SEEK_SET);msvcrt.locking(fd,msvcrt.LK_LOCK,1)
            else:
                import fcntl
                fcntl.flock(fd,fcntl.LOCK_EX)
            try:yield
            finally:
                if sys.platform=='win32':os.lseek(fd,0,os.SEEK_SET);msvcrt.locking(fd,msvcrt.LK_UNLCK,1)
                else:fcntl.flock(fd,fcntl.LOCK_UN)
        finally:os.close(fd)


class Catalog:
    def __init__(self, root, bundled, download=fetch, clock=time.monotonic):
        self.root = Path(root)
        self.path = self.root / 'catalog.json'
        self.value = validate(json.loads(Path(bundled).read_bytes()))
        self.download = download
        self.clock = clock
        self.next_refresh = 0
        self.error = None
        self.future = None
        self.executor = None
        self.lock = threading.Lock()
        self.closed = False
        try:
            cached = read_cached(self.path)
            if cached['revision'] >= self.value['revision']:
                self.value = cached
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            pass

    def current(self):
        with self.lock:
            return self.value

    def refresh(self):
        """One bounded background request per interval, shared by all GUI callers."""
        with self.lock:
            if self.closed or self.clock() < self.next_refresh:
                return self.future if self.future and not self.future.done() else None
            if self.future and not self.future.done():
                return self.future
            self.next_refresh = self.clock() + REFRESH_SECONDS
            if self.executor is None:
                self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='fabric-catalog')
            self.future = self.executor.submit(self._refresh)
            return self.future

    def _refresh(self):
        try:
            raw = self.download()
            value = decode(raw)
            with _cache_lock(self.root):
                with self.lock:
                    if self.closed:return False
                    old = self.value
                try:
                    saved=read_cached(self.path)
                    if saved['revision']>old['revision']:old=saved
                except (OSError,ValueError,TypeError,KeyError,RecursionError):pass
                with self.lock:
                    self.value=old
                if value['revision'] < old['revision']:
                    raise ValueError('Refusing an older examples catalog.')
                if value['revision'] == old['revision']:
                    if canonical(value) != canonical(old):
                        raise ValueError('Catalog content changed without a new revision.')
                    with self.lock:self.error = None
                    return False
                self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
                fd, name = tempfile.mkstemp(prefix='.catalog-', dir=self.root)
                try:
                    with os.fdopen(fd, 'wb') as stream:
                        stream.write(raw)
                        stream.flush()
                        os.fsync(stream.fileno())
                    os.replace(name, self.path)
                finally:
                    Path(name).unlink(missing_ok=True)
                with self.lock:
                    if self.closed:return False
                    self.value = value
                    self.error = None
                return True
        except Exception as error:
            with self.lock:
                self.error = str(error)
                self.next_refresh = min(self.next_refresh, self.clock() + 30)
            return False

    def shutdown(self):
        with self.lock:
            self.closed = True
            executor = self.executor
        if executor:
            executor.shutdown(wait=False, cancel_futures=True)
