# SPDX-License-Identifier: GPL-2.0-or-later
"""Public Fabric Cloud discovery. No personal/provider/admin credentials ship here."""
import glob
import json
import os
from pathlib import Path
import shutil
import ssl
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

URL = 'https://akatary.com/fabric3d'
# Deliberately public, matching the distributed desktop client key.
PUBLIC_TOKEN = 'fpk_oyheu9JPc5sLjssbsn2YNqBbEWdu4fsHlnmUIJdRNTk'
_LOCK = threading.Lock()
_RUNNING = False
_CHECKED = 0
_STATE = {'state': 'checking', 'reachable': False, 'authenticated': False,
          'label': 'Cloud · connecting…', 'detail': 'Checking Fabric Cloud.', 'agents': False}


def find_cli(name):
    """Finder-launched apps do not inherit the terminal's PATH."""
    candidate = shutil.which(name)
    if candidate:
        return candidate
    home = Path.home()
    candidates = [home / '.local/bin' / name, home / '.cargo/bin' / name, home / '.npm-global/bin' / name,
                  Path('/opt/homebrew/bin') / name, Path('/usr/local/bin') / name]
    candidates += [Path(p) for p in sorted(glob.glob(str(home / '.nvm/versions/node/*/bin' / name)), reverse=True)]
    if name == 'codex':
        candidates.append(Path('/Applications/Codex.app/Contents/Resources/codex'))
    return next((str(p) for p in candidates if p.is_file() and os.access(p, os.X_OK)), None)


def configure(url=None, token=None):
    """Called on the UI thread; workers retain an immutable connection tuple."""
    global URL, PUBLIC_TOKEN, _CHECKED, _STATE
    from urllib.parse import urlsplit
    url = (url or 'https://akatary.com/fabric3d').strip().rstrip('/')
    parsed = urlsplit(url)
    if parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Enter an HTTP(S) cloud URL without credentials or a query.')
    token = token.strip() if token else DEFAULT_PUBLIC_TOKEN
    if '\n' in token or '\r' in token:
        raise ValueError('Invalid cloud access token.')
    with _LOCK:
        if (url, token) == (URL, PUBLIC_TOKEN):return
        URL, PUBLIC_TOKEN = url, token
        _CHECKED = 0
        _STATE = {'state': 'checking', 'reachable': False, 'authenticated': False,
                  'agents': False, 'label': 'Cloud · connecting…', 'detail': 'Checking Fabric Cloud.'}


DEFAULT_PUBLIC_TOKEN = PUBLIC_TOKEN


def connection():
    with _LOCK:return URL, PUBLIC_TOKEN


def get_json(route):
    # Use the system trust store on macOS; embedded Python has no OpenSSL CA path.
    cafile = '/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
    url, token = connection()
    request = Request(url + route, headers={'Authorization': 'Bearer ' + token,
                                           'Accept': 'application/json', 'User-Agent': 'Fabric3D/1'})
    with urlopen(request, context=ssl.create_default_context(cafile=cafile), timeout=6) as response:
        return json.load(response)


def probe():
    try:
        ready = get_json('/ready')
        if not isinstance(ready, dict) or not isinstance(ready.get('ready', ready.get('ok')), bool):
            raise ValueError('Unexpected cloud readiness response.')
        connected = ready.get('ready', ready.get('ok'))
        agents, agent_error = False, None
        if connected:
            try:
                bootstrap = get_json('/v1/ui/bootstrap')
                agents = isinstance(bootstrap, dict) and bool(bootstrap.get('endpoints', {}).get('http_sessions'))
            except HTTPError as error:
                agent_error = ('The server rejected bundled public access to agents. Enable public agent access on the server.' if error.code in {401, 403}
                               else 'Cloud agent API is not available on this server.')
            except (URLError, OSError, ValueError, TimeoutError):
                agent_error = 'Could not check the cloud agent API.'
        return {'state': 'connected' if connected else 'unavailable', 'reachable': True,
                'authenticated': True, 'agents': agents,
                'label': ('Cloud connected' if agents else 'Cloud connected · agents unavailable') if connected else 'Cloud · starting',
                'detail': ('Cloud agent API is available.' if agents else agent_error or 'Cloud agent API is not available on this server.') if connected else 'Cloud workers are not ready.',
                'url': URL, 'error': None if connected else 'Cloud workers are not ready.'}
    except HTTPError as error:
        detail = ('Public access was rejected by the cloud.' if error.code in {401, 403}
                  else 'Cloud returned HTTP ' + str(error.code) + '.')
        return {'state': 'authentication_error' if error.code in {401, 403} else 'unavailable',
                'reachable': True, 'authenticated': False, 'agents': False,
                'label': 'Cloud · access rejected' if error.code in {401, 403} else 'Cloud · unavailable',
                'detail': detail, 'error': detail, 'url': URL}
    except (URLError, OSError, ValueError, TimeoutError):
        return {'state': 'offline', 'reachable': False, 'authenticated': False, 'agents': False,
                'label': 'Cloud disconnected', 'detail': 'Could not reach Fabric Cloud. Retrying automatically.',
                'error': 'Could not reach Fabric Cloud.', 'url': URL}


def _refresh():
    global _STATE, _CHECKED, _RUNNING
    try:
        origin = connection()
        result = probe()
        with _LOCK:
            if origin == (URL, PUBLIC_TOKEN):
                _STATE = result
                _CHECKED = time.monotonic()
    finally:
        with _LOCK:
            _RUNNING = False


def status(recheck=False):
    global _RUNNING
    with _LOCK:
        if not _RUNNING and (recheck or time.monotonic() - _CHECKED > 30):
            _RUNNING = True
            threading.Thread(target=_refresh, daemon=True, name='FabricCloudStatus').start()
        return dict(_STATE)
