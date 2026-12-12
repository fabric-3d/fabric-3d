# SPDX-License-Identifier: GPL-2.0-or-later
"""Open validated chat hyperlinks without waiting for a native scene/render lock."""
import re
import hashlib
from pathlib import Path
import threading
from urllib.parse import urlsplit
import webbrowser

PREVIEWS={}
PREVIEW_LOCK=threading.Lock()


def validate(value):
    if not isinstance(value,str) or len(value)>4096 or re.search(r'[\s\x00-\x1f\x7f<>"`\\]',value):raise ValueError('Only HTTP and HTTPS links can be opened.')
    try:
        url=urlsplit(value)
        if url.scheme not in {'http','https'} or not url.hostname or url.username or url.password:raise ValueError()
        url.port
    except ValueError:raise ValueError('Only HTTP and HTTPS links without credentials can be opened.') from None
    return value


def open_url(value):
    if not webbrowser.open(validate(value),new=2):raise RuntimeError('The system browser could not open this link.')


def local_html(path,scene_id,root):
    if not isinstance(scene_id,str) or not 0<len(scene_id)<=128:raise ValueError('Choose the conversation that owns this file.')
    if (not isinstance(path,str) or len(path)>4096 or re.search(r'[\x00-\x1f\x7f]',path)
        or path.startswith('\\\\') or not Path(path).is_absolute()):raise ValueError('Choose an absolute generated HTML path.')
    scope=Path(root)/'local-agents'/hashlib.sha256(scene_id.encode()).hexdigest()
    target=Path(path).resolve()
    if scope.is_symlink() or not target.is_relative_to(scope.resolve()) or not target.is_file() or target.suffix.lower() not in {'.html','.htm'}:
        raise ValueError('This HTML file is not available in the current conversation.')
    return target


def open_local_html(path,scene_id,root):
    from .browser_worker import PreviewServer
    target=local_html(path,scene_id,root)
    folder=(Path(root)/'local-agents'/hashlib.sha256(scene_id.encode()).hexdigest()).resolve()
    with PREVIEW_LOCK:
        server=PREVIEWS.get(folder)
        if server is None:server=PREVIEWS[folder]=PreviewServer(folder,port_name='.html-preview-port')
    if not webbrowser.open(server.url(target),new=2):raise RuntimeError('The system browser could not open this HTML preview.')


def handle(request):
    command=request['command']
    if command not in {'open_external_url','open_local_html'}:return False
    args=request.get('args') or {}
    url=validate(args.get('url')) if command=='open_external_url' else None
    from . import cloud_sessions,wk_bridge
    root=wk_bridge.ui().STORE if command=='open_local_html' else None
    def work():
        try:
            if command=='open_local_html':open_local_html(args.get('path'),args.get('sceneId'),root)
            else:open_url(url)
            cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],None))
        except Exception as error:
            message=str(error);cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],error=message))
    threading.Thread(target=work,daemon=True,name='FabricOpenLink').start()
    return True


def shutdown():
    with PREVIEW_LOCK:servers=list(PREVIEWS.values());PREVIEWS.clear()
    for server in servers:server.close()
