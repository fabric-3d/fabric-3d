# SPDX-License-Identifier: GPL-2.0-or-later
"""Public backend identity, independent of its network hostname."""
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit

DEFAULT_URL='https://cloud.fabric3d.ai'
LEGACY_URL='https://akatary.com/fabric3d'


def normalize_url(value=None):
    url=(value or DEFAULT_URL).strip().rstrip('/')
    parsed=urlsplit(url)
    if parsed.scheme not in {'http','https'} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Enter an HTTP(S) cloud URL without credentials or a query.')
    # Validate the port as well, but leave other server origins/paths intact.
    port=parsed.port
    if parsed.scheme=='https' and port in {None,443}:
        if ((parsed.hostname=='akatary.com' and parsed.path=='/fabric3d') or
            (parsed.hostname=='cloud.fabric3d.ai' and not parsed.path)):
            return DEFAULT_URL
    return url


def credential_origin(origin):
    # Keep the original credential account AND lock filename. A new default
    # hostname must not enroll a second installation or split refresh rotation.
    return LEGACY_URL if normalize_url(origin)==DEFAULT_URL else origin


def migrate_preferences(path):
    """Change only the old public default, preserving all custom settings."""
    path=Path(path)
    if not path.is_file():return False
    value=json.loads(path.read_text())
    origin=value.get('cloud_url')
    if not isinstance(origin,str) or origin==DEFAULT_URL or normalize_url(origin)!=DEFAULT_URL:return False
    value['cloud_url']=DEFAULT_URL
    temporary=None
    try:
        with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',prefix=path.name+'.',suffix='.tmp',dir=path.parent,delete=False) as stream:
            temporary=Path(stream.name);json.dump(value,stream,ensure_ascii=False)
        os.replace(temporary,path)
    finally:
        if temporary:temporary.unlink(missing_ok=True)
    return True
