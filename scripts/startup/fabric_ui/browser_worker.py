# SPDX-License-Identifier: GPL-2.0-or-later
"""Private JSONL browser worker. No Fabric bridge, account cookies or native tools."""
from collections import deque
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import ipaddress
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import socket
import sys
import threading
import time
from urllib.parse import quote,unquote,urlsplit

ASSET_TYPES={'.html','.htm','.css','.js','.mjs','.json','.wasm','.png','.jpg','.jpeg','.gif','.webp','.avif','.svg',
    '.ico','.glb','.gltf','.bin','.obj','.mtl','.mp3','.ogg','.wav','.mp4','.webm','.woff','.woff2','.ttf','.otf','.map','.txt'}
PRIVATE_NAMES=re.compile(r'^(?:bridge-|mcp-|session-|gemini-|AGENTS\.|ready\.json|response\.json)',re.I)
FIELDS={
    'browser_open':{'url','path','headless'},'browser_inspect':set(),'browser_click':{'selector','x','y','button'},
    'browser_type':{'selector','text'},'browser_keys':{'keys','action','duration_ms'},'browser_scroll':{'x','y'},
    'browser_wait':{'milliseconds'},'browser_screenshot':set(),'browser_reload':set(),'browser_close':set(),'browser_status':set(),
}
DNS={}


def web_url(value):
    if not isinstance(value,str) or len(value)>4096 or re.search(r'[\s\x00-\x1f\x7f<>"`\\]',value):raise ValueError('Use an absolute HTTP or HTTPS URL.')
    try:
        url=urlsplit(value)
        if url.scheme not in {'http','https'} or not url.hostname or url.username or url.password:raise ValueError()
        port=url.port
    except ValueError:raise ValueError('Use an absolute HTTP or HTTPS URL without credentials.') from None
    return url


def number(value,minimum,maximum,name):
    if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or not minimum<=value<=maximum:
        raise ValueError(f'{name} must be between {minimum} and {maximum}.')
    return value


def validate(name,args):
    if name not in FIELDS or not isinstance(args,dict) or set(args)-FIELDS[name]:raise ValueError('Unsupported browser command or arguments.')
    if name=='browser_open':
        if sum(bool(args.get(key)) for key in ['url','path'])!=1:raise ValueError('Choose either a URL or a local HTML path.')
        if args.get('url'):web_url(args['url'])
        if args.get('path') and (not isinstance(args['path'],str) or len(args['path'])>4096):raise ValueError('Supply an HTML file path.')
        if 'headless' in args and type(args['headless']) is not bool:raise ValueError('headless must be true or false.')


def public_host(host):
    try:return ipaddress.ip_address(host).is_global
    except ValueError:pass
    if host=='localhost' or '.' not in host or host.endswith(('.local','.internal','.localhost')):return False
    cached=DNS.get(host)
    if cached and time.monotonic()-cached[0]<30:return cached[1]
    try:
        addresses=socket.getaddrinfo(host,None,type=socket.SOCK_STREAM)
        allowed=bool(addresses) and all(ipaddress.ip_address(record[4][0]).is_global for record in addresses)
    except (OSError,ValueError):allowed=False
    if len(DNS)>=256:DNS.clear()
    DNS[host]=(time.monotonic(),allowed)
    return allowed


class PreviewServer:
    def __init__(self,folder,port_name='.browser-preview-port'):
        self.folder=Path(folder).resolve();self.token=secrets.token_urlsafe(24)
        owner=self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                path=urlsplit(self.path).path
                prefix='/'+owner.token+'/'
                if not path.startswith(prefix):self.send_error(404);return
                try:
                    relative=unquote(path[len(prefix):])
                    target=(owner.folder/relative).resolve()
                    parts=Path(relative).parts
                    if (not target.is_relative_to(owner.folder) or any(p.startswith('.') or PRIVATE_NAMES.match(p) for p in parts)
                        or target.suffix.lower() not in ASSET_TYPES or not target.is_file()):raise ValueError()
                    size=target.stat().st_size
                    self.send_response(200);self.send_header('Content-Type',mimetypes.guess_type(target.name)[0] or 'application/octet-stream')
                    self.send_header('Content-Length',str(size));self.send_header('X-Content-Type-Options','nosniff');self.end_headers()
                    with target.open('rb') as stream:
                        while chunk:=stream.read(65536):self.wfile.write(chunk)
                except (OSError,ValueError):
                    try:self.send_error(404)
                    except OSError:pass
        # A stable origin keeps localStorage/IndexedDB saves usable after the
        # worker closes. Never silently choose a new origin for an existing game.
        port_file=self.folder/port_name
        try:port=int(port_file.read_text())
        except (OSError,ValueError):port=0
        if port and not 1024<=port<=65535:raise ValueError('The saved preview port is invalid.')
        try:self.server=ThreadingHTTPServer(('127.0.0.1',port),Handler)
        except OSError:raise RuntimeError('This conversation’s preview port is in use. Close its other browser test and retry; saved game storage has been preserved.') from None
        port_file.write_text(str(self.server.server_port));self.server.daemon_threads=True
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.origin=f'http://127.0.0.1:{self.server.server_port}'

    def url(self,path):
        target=Path(path)
        if not target.is_absolute():target=self.folder/target
        target=target.resolve()
        if not target.is_relative_to(self.folder) or not target.is_file() or target.suffix.lower() not in {'.html','.htm'}:
            raise ValueError('Choose an HTML file inside this local agent run folder.')
        relative=target.relative_to(self.folder)
        if any(p.startswith('.') or PRIVATE_NAMES.match(p) for p in relative.parts):raise ValueError('That path is private to the local agent connection.')
        return self.origin+'/'+self.token+'/'+quote(relative.as_posix(),safe='/')

    def close(self):self.server.shutdown();self.server.server_close()


class Browser:
    def __init__(self,folder,headless=False):
        from playwright.sync_api import sync_playwright
        self.folder=Path(folder).resolve();self.headless=headless;self.refs={};self.errors=deque(maxlen=12);self.held=set();self.server=None
        self.allow_local=set()
        self.playwright=sync_playwright().start()
        try:
            self.context=self.playwright.chromium.launch_persistent_context(str(self.folder/'.browser-profile'),
                headless=headless,viewport={'width':1280,'height':800},device_scale_factor=1,
                accept_downloads=False,service_workers='block',chromium_sandbox=True)
            self.context.set_default_timeout(10000);self.context.set_default_navigation_timeout(25000)
            self.context.route('**/*',self.route)
            self.context.on('page',self.new_page)
            self.page=self.context.pages[0] if self.context.pages else self.context.new_page()
            self.new_page(self.page)
        except Exception:
            self.playwright.stop();raise

    def new_page(self,page):
        self.page=page;self.refs={}
        page.on('pageerror',lambda error:self.errors.append(str(error)[:1000]))
        page.on('console',lambda message:self.errors.append(message.text[:1000]) if message.type=='error' else None)
        page.on('dialog',lambda dialog:dialog.dismiss())
        page.on('download',lambda download:download.cancel())
        # Only a few live pages are useful for a single testing task.
        for old in self.context.pages[:-4]:
            if old is not page:old.close()

    def route(self,route):
        try:
            raw=route.request.url
            if raw.startswith(('data:','blob:')):route.continue_();return
            url=web_url(raw);origin=f'{url.scheme}://{url.netloc}'
            if origin not in self.allow_local and not public_host(url.hostname.lower()):route.abort('blockedbyclient');return
            route.continue_()
        except Exception:route.abort('blockedbyclient')

    def inspect(self):
        page=self.page;self.refs={}
        controls=[]
        for index,handle in enumerate(page.locator('a,button,input,textarea,select,[role="button"],canvas').element_handles()[:100]):
            if not handle.is_visible():continue
            ref=f'e{index+1}';self.refs[ref]=handle
            value=handle.evaluate('(e)=>({tag:e.tagName.toLowerCase(),type:e.getAttribute("type"),label:(e.getAttribute("aria-label")||e.innerText||e.getAttribute("placeholder")||e.getAttribute("alt")||"").slice(0,200)})')
            controls.append({'ref':ref,**value})
        return {'url':page.url,'title':page.title(),'text':page.locator('body').evaluate('(e)=>e.innerText.slice(0,16000)',timeout=5000),
            'elements':controls,'errors':list(self.errors),'mode':'headless' if self.headless else 'visible',
            'verification':'DOM inspected; use browser_screenshot to inspect rendered visuals.'}

    def target(self,value):
        if not isinstance(value,str) or not 0<len(value)<=1000:raise ValueError('Supply a selector or an element ref from browser_inspect.')
        if re.fullmatch(r'e\d+',value):
            if value not in self.refs:raise ValueError('That element ref is stale. Run browser_inspect again.')
            return self.refs[value]
        return self.page.locator(value)

    def command(self,name,args):
        validate(name,args)
        if name=='browser_open':
            if sum(bool(args.get(key)) for key in ['url','path'])!=1:raise ValueError('Choose either a URL or a local HTML path.')
            if 'headless' in args and (not isinstance(args['headless'],bool) or args['headless']!=self.headless):
                raise ValueError('Close the browser before changing its headless setting.')
            if args.get('path'):
                if not self.server:self.server=PreviewServer(self.folder)
                raw=self.server.url(args['path']);self.allow_local.add(self.server.origin)
            else:
                raw=args['url'];url=web_url(raw)
                # Explicit local development targets are allowed; other local
                # services remain blocked to pages and their subresources.
                if url.hostname in {'127.0.0.1','localhost','::1'}:self.allow_local.add(f'{url.scheme}://{url.netloc}')
            self.refs={};self.release_keys();self.page.goto(raw,wait_until='domcontentloaded')
            return self.inspect()
        if name=='browser_inspect':return self.inspect()
        if name=='browser_click':
            button=args.get('button','left')
            if button not in {'left','right','middle'}:raise ValueError('Choose a valid mouse button.')
            if args.get('selector'):
                if 'x' in args or 'y' in args:raise ValueError('Choose a selector or coordinates, not both.')
                self.target(args['selector']).click(button=button)
            else:self.page.mouse.click(number(args.get('x'),0,1279,'x'),number(args.get('y'),0,799,'y'),button=button)
        elif name=='browser_type':
            text=args.get('text')
            if not isinstance(text,str) or len(text)>20000:raise ValueError('Text must be a string of up to 20,000 characters.')
            self.target(args.get('selector')).fill(text)
        elif name=='browser_keys':
            keys=args.get('keys');action=args.get('action','press');duration=args.get('duration_ms',0)
            if not isinstance(keys,list) or not 1<=len(keys)<=8 or not all(isinstance(key,str) and re.fullmatch(r'[\w+ -]{1,60}',key) for key in keys):
                raise ValueError('Supply one to eight keyboard key names.')
            number(duration,0,5000,'duration_ms')
            if action not in {'press','down','up'}:raise ValueError('Choose press, down or up.')
            if duration and action!='down':raise ValueError('duration_ms is only supported for held keys (action down).')
            try:
                for key in keys:
                    if action=='down':self.page.keyboard.down(key);self.held.add(key)
                    elif action=='up':self.page.keyboard.up(key);self.held.discard(key)
                    else:self.page.keyboard.press(key)
                if duration:self.page.wait_for_timeout(duration)
            finally:
                if duration:
                    for key in keys:self.page.keyboard.up(key);self.held.discard(key)
        elif name=='browser_scroll':self.page.mouse.wheel(number(args.get('x',0),-10000,10000,'x'),number(args.get('y'),-10000,10000,'y'))
        elif name=='browser_wait':self.page.wait_for_timeout(number(args.get('milliseconds'),0,5000,'milliseconds'))
        elif name=='browser_screenshot':
            directory=self.folder/'browser-captures';directory.mkdir(exist_ok=True)
            # Keep disk/memory bounded, as with the other agent image tools.
            previous=sorted(directory.glob('*.png'),key=lambda path:path.stat().st_mtime)
            for path in previous[:-19]:path.unlink(missing_ok=True)
            path=directory/(secrets.token_hex(12)+'.png')
            self.page.screenshot(path=str(path),type='png',animations='allow',timeout=15000)
            return {'path':str(path),'mime':'image/png','mode':'headless' if self.headless else 'visible',
                'verification':'Captured actual rendered browser viewport. Inspect this image before claiming visual verification.',
                'url':self.page.url,'width':1280,'height':800}
        elif name=='browser_reload':self.release_keys();self.refs={};self.page.reload(wait_until='domcontentloaded');return self.inspect()
        elif name=='browser_close':return {'closed':True}
        return {'completed':True,'url':self.page.url,'mode':'headless' if self.headless else 'visible'}

    def release_keys(self):
        for key in list(self.held):
            try:self.page.keyboard.up(key)
            except Exception:pass
        self.held.clear()

    def close(self):
        self.release_keys()
        try:self.context.close()
        finally:
            self.playwright.stop()
            if self.server:self.server.close()


def main():
    runtime=Path(sys.argv[1]).resolve()
    sys.path.insert(0,str(runtime/'site'))
    os.environ['PLAYWRIGHT_BROWSERS_PATH']=str(runtime/'browsers')
    if sys.argv[2] in {'--install','--install-deps'}:
        from playwright.__main__ import main as install
        operation='install-deps' if sys.argv[2]=='--install-deps' else 'install'
        sys.argv=['playwright',operation,'chromium'];install();return
    folder=Path(sys.argv[2]).resolve();headless='--headless' in sys.argv[3:];browser=None
    try:
        for line in sys.stdin:
            request={}
            try:
                if len(line)>100000:raise ValueError('Browser request is too large.')
                request=json.loads(line)
                if not isinstance(request,dict):raise ValueError('Browser request must be an object.')
                validate(request.get('command'),request.get('args',{}))
                if request.get('command')=='browser_close':
                    value={'closed':True}
                else:
                    if browser is None:browser=Browser(folder,headless)
                    value=browser.command(request.get('command'),request.get('args',{}))
                reply={'id':request.get('id'),'result':value}
            except Exception as error:reply={'id':request.get('id') if isinstance(request,dict) else None,'error':str(error)[:2000]}
            print(json.dumps(reply),flush=True)
            if isinstance(request,dict) and request.get('command')=='browser_close':break
    finally:
        if browser:browser.close()


if __name__=='__main__':main()
