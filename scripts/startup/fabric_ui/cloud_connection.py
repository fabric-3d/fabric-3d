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

from .cloud_origin import DEFAULT_URL,normalize_url

URL = DEFAULT_URL
# Optional explicit local/test connection override; the GUI never sets a token.
_TOKEN_OVERRIDE = None
_LOCK = threading.Lock()
_RUNNING = False
_CHECKED = 0
_GENERATION=0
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
    global URL, _TOKEN_OVERRIDE, _CHECKED, _STATE
    url = normalize_url(url)
    token = token.strip() if token else (_TOKEN_OVERRIDE if url==URL else None)
    if token and ('\n' in token or '\r' in token):
        raise ValueError('Invalid cloud access token.')
    with _LOCK:
        if (url, token) == (URL, _TOKEN_OVERRIDE):return
        URL, _TOKEN_OVERRIDE = url, token
        _CHECKED = 0
        _STATE = {'state': 'checking', 'reachable': False, 'authenticated': False,
                  'agents': False, 'label': 'Cloud · connecting…', 'detail': 'Checking Fabric Cloud.'}


def connection():
    with _LOCK:return URL, _TOKEN_OVERRIDE


def get_json(route):
    from .cloud_sessions import Client
    with Client().open(route,timeout=6) as response:return json.load(response)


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
                agents = isinstance(bootstrap, dict) and bool(bootstrap.get('endpoints', {}).get('http_sessions')) and bootstrap.get('execution',{}).get('agent_runs_available',True) is True
            except HTTPError as error:
                agent_error = ('Sign in again to connect cloud agents.' if error.code in {401, 403}
                               else 'Cloud agent API is not available on this server.')
            except (URLError, OSError, ValueError, TimeoutError):
                agent_error = 'Could not check the cloud agent API.'
        return {'state': 'connected' if connected else 'unavailable', 'reachable': True,
                'authenticated': True, 'agents': agents,
                'label': ('Cloud connected' if agents else 'Cloud connected · agents unavailable') if connected else 'Cloud · starting',
                'detail': ('Cloud agent API is available.' if agents else agent_error or 'Cloud agent API is not available on this server.') if connected else 'Cloud workers are not ready.',
                'url': URL, 'error': None if connected else 'Cloud workers are not ready.'}
    except HTTPError as error:
        detail = ('Cloud access was rejected. Sign in again from Account.' if error.code in {401, 403}
                  else 'Cloud returned HTTP ' + str(error.code) + '.')
        return {'state': 'authentication_error' if error.code in {401, 403} else 'unavailable',
                'reachable': True, 'authenticated': False, 'agents': False,
                'label': 'Cloud · access rejected' if error.code in {401, 403} else 'Cloud · unavailable',
                'detail': detail, 'error': detail, 'url': URL}
    except RuntimeError as error:
        from .cloud_auth import CloudError
        authentication=isinstance(error,CloudError) and error.status in {401,403}
        return {'state':'authentication_error' if authentication else 'unavailable','reachable':isinstance(error,CloudError),
                'authenticated':False,'agents':False,'label':'Cloud · sign in' if authentication else 'Cloud · unavailable',
                'detail':str(error),'error':str(error),'url':URL}
    except (URLError, OSError, ValueError, TimeoutError):
        return {'state': 'offline', 'reachable': False, 'authenticated': False, 'agents': False,
                'label': 'Cloud disconnected', 'detail': 'Could not reach Fabric Cloud. Retrying automatically.',
                'error': 'Could not reach Fabric Cloud.', 'url': URL}


def _refresh():
    global _STATE, _CHECKED, _RUNNING
    try:
        origin = connection()
        with _LOCK:generation=_GENERATION
        result = probe()
        with _LOCK:
            if origin == (URL, _TOKEN_OVERRIDE) and generation==_GENERATION:
                _STATE = result
                _CHECKED = time.monotonic()
    finally:
        with _LOCK:
            _RUNNING = False


def invalidate():
    global _GENERATION,_CHECKED,_STATE
    with _LOCK:
        _GENERATION+=1;_CHECKED=0
        _STATE={**_STATE,'state':'checking','authenticated':False,'agents':False,'label':'Cloud · connecting…'}
    from .cloud_sessions import invalidate_registry
    invalidate_registry()


def publish(value,origin):
    global _STATE,_CHECKED
    with _LOCK:
        if origin==URL:_STATE=dict(value);_CHECKED=time.monotonic()


def status(recheck=False):
    global _RUNNING
    with _LOCK:
        if not _RUNNING and (recheck or time.monotonic() - _CHECKED > 30):
            _RUNNING = True
            threading.Thread(target=_refresh, daemon=True, name='FabricCloudStatus').start()
        return dict(_STATE)
