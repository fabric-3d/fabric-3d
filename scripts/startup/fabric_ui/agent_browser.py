# SPDX-License-Identifier: GPL-2.0-or-later
"""On-demand, isolated browser testing for local agents. No Blender/UI thread work."""
from collections import deque
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import platform
import queue
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

VERSION='1.66.0'
WORKER=Path(__file__).with_name('browser_worker.py')
REQUIREMENTS=Path(__file__).with_name('assets')/'browser-requirements.txt'
ACTIVE=set()
INSTALLERS=set()
ACTIVE_LOCK=threading.Lock()


def definitions(tool):
    """Only local-agent MCP advertises these tools; cloud native dispatch cannot."""
    selector={'type':'string','description':'CSS selector, or a ref from the latest browser_inspect.'}
    tools=[
        tool('browser_status','Check Fabric browser availability without launching or downloading anything.'),
        tool('browser_open','Open a generated HTML file in this run folder, or an HTTP(S) page in Fabric’s isolated browser. First use installs the optional browser runtime. This does not control the user’s Chrome or Fabric’s chat webview.',
            {'url':{'type':'string'},'path':{'type':'string'},'headless':{'type':'boolean','default':False}}),
        tool('browser_inspect','Inspect current page text, interactive element refs, URL, title and recent console errors. Canvas visuals require browser_screenshot.'),
        tool('browser_click','Click a live element/ref or viewport coordinates. Inspect or capture first.',
            {'selector':selector,'x':{'type':'number'},'y':{'type':'number'},'button':{'type':'string','enum':['left','right','middle']}}),
        tool('browser_type','Fill a text field/ref and trigger normal input events.',{'selector':selector,'text':{'type':'string'}},['selector','text']),
        tool('browser_keys','Send real keyboard input. Use down/up for held game keys or press for shortcuts; duration_ms releases held keys automatically. Does not teleport or edit game state.',
            {'keys':{'type':'array','items':{'type':'string'},'minItems':1,'maxItems':8},'action':{'type':'string','enum':['press','down','up']},'duration_ms':{'type':'integer','minimum':0,'maximum':5000}},['keys']),
        tool('browser_scroll','Scroll with real mouse-wheel input.',{'x':{'type':'number'},'y':{'type':'number'}},['y']),
        tool('browser_wait','Let animation or navigation run before inspection, bounded to 5 seconds.',{'milliseconds':{'type':'integer','minimum':0,'maximum':5000}},['milliseconds']),
        tool('browser_screenshot','Capture the actual browser viewport, including canvas/WebGL. Returns a bounded image preview and a path usable by show_image. Headless verification is explicitly identified.'),
        tool('browser_reload','Reload the current page to test saved state and recovery. Browser storage persists in this conversation/agent’s separate browser profile.'),
        tool('browser_close','Close Fabric’s browser and release its processes. Saved browser storage is retained for this conversation.'),
    ]
    for entry in tools:entry['inputSchema']['additionalProperties']=False
    return tools


def environment():
    # Browser children receive OS/display settings, never Fabric/cloud credentials.
    names={'PATH','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR',
           'DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','LANG','LC_ALL',
           'SSL_CERT_FILE','SSL_CERT_DIR','NODE_EXTRA_CA_CERTS','HTTP_PROXY','HTTPS_PROXY','NO_PROXY'}
    return {key:value for key,value in os.environ.items() if key.upper() in names}


def stop_process(process):
    if not process:return
    if os.name=='nt' and process.poll() is not None:return
    try:
        if os.name=='nt':
            subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
        else:os.killpg(process.pid,signal.SIGTERM)
    except ProcessLookupError:return
    try:process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        process.kill();process.wait(timeout=2)


@contextmanager
def installation_lock(path,stopped):
    path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    with path.open('a+b') as stream:
        stream.seek(0);stream.write(b'0');stream.flush()
        deadline=time.monotonic()+900
        while True:
            if stopped.is_set():raise RuntimeError('Browser setup stopped.')
            try:
                stream.seek(0)
                if os.name=='nt':
                    import msvcrt
                    msvcrt.locking(stream.fileno(),msvcrt.LK_NBLCK,1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
                break
            except (BlockingIOError,OSError):
                if time.monotonic()>deadline:raise TimeoutError('Another Fabric3D instance is installing the browser. Try again when it finishes.')
                stopped.wait(.2)
        try:yield
        finally:
            stream.seek(0)
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(stream.fileno(),msvcrt.LK_UNLCK,1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(),fcntl.LOCK_UN)


class Runtime:
    def __init__(self,root):
        self.root=Path(root)/'agent-browser'
        tag=f'{sys.implementation.cache_tag}-{platform.system().lower()}-{platform.machine().lower()}'
        self.folder=self.root/f'playwright-{VERSION}-{tag}'
        self.fingerprint=hashlib.sha256(REQUIREMENTS.read_bytes()).hexdigest()

    def status(self):
        try:
            record=json.loads((self.folder/'ready.json').read_text())
            binaries=[path for pattern in ['chromium-*/chrome-*/chrome','chromium-*/chrome-*/chrome.exe',
                'chromium-*/chrome-*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']
                for path in (self.folder/'browsers').glob(pattern)]
            installed=(record.get('requirements')==self.fingerprint and (self.folder/'site/playwright/__init__.py').is_file()
                and any(path.is_file() for path in binaries))
        except (OSError,ValueError):installed=False
        return {'installed':installed,'version':VERSION,'state':'installed' if installed else 'not_installed',
            'message':'Browser installed · check to verify it can run' if installed else 'Browser testing is optional. Install when needed.'}

    def command(self,*args):
        from .local_runtime import python_executable
        return [python_executable(),'-I','-u',str(WORKER),str(self.folder),*map(str,args)]

    def run_install(self,args,env,stopped,progress):
        output=deque(maxlen=12)
        with tempfile.TemporaryFile(mode='w+b') as log:
            process=subprocess.Popen(args,stdout=log,stderr=subprocess.STDOUT,env=env,start_new_session=os.name!='nt',
                **({'creationflags':subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {}))
            with ACTIVE_LOCK:INSTALLERS.add(process)
            start=time.monotonic()
            try:
                while process.poll() is None:
                    if stopped.wait(.15):raise RuntimeError('Browser setup stopped.')
                    if time.monotonic()-start>600:raise TimeoutError('Browser download timed out. Check your connection and retry.')
                if process.returncode:
                    log.seek(0,2);size=log.tell();log.seek(max(0,size-3000))
                    output.extend(log.read().decode(errors='replace').splitlines())
                    raise RuntimeError('Browser installation failed: '+'\n'.join(output)[-1500:])
            finally:
                stop_process(process)
                with ACTIVE_LOCK:INSTALLERS.discard(process)

    def ensure(self,stopped=None,progress=lambda message:None):
        stopped=stopped or threading.Event()
        if self.status()['installed']:return self.status()
        progress('Preparing browser runtime…')
        with installation_lock(self.root/'install.lock',stopped):
            if self.status()['installed']:return self.status()
            for orphan in self.root.glob('install-*'):
                if orphan.is_dir() and not orphan.is_symlink():shutil.rmtree(orphan)
            from .local_runtime import python_executable
            stage=Path(tempfile.mkdtemp(prefix='install-',dir=self.root))
            try:
                env=environment()
                progress('Downloading verified browser components…')
                args=[python_executable(),'-I','-m','pip','--isolated','install','--disable-pip-version-check','--no-input',
                    '--no-compile','--only-binary=:all:','--require-hashes','--index-url','https://pypi.org/simple',
                    '--target',str(stage/'site'),'-r',str(REQUIREMENTS)]
                cert=Path('/etc/ssl/cert.pem')
                if cert.is_file():args+=['--cert',str(cert)];env.setdefault('NODE_EXTRA_CA_CERTS',str(cert))
                self.run_install(args,env,stopped,progress)
                progress('Downloading Chromium…')
                self.run_install([python_executable(),'-I','-u',str(WORKER),str(stage),'--install'],env,stopped,progress)
                if stopped.is_set():raise RuntimeError('Browser setup stopped.')
                (stage/'ready.json').write_text(json.dumps({'version':VERSION,'requirements':self.fingerprint}))
                if self.folder.exists():shutil.rmtree(self.folder)
                stage.replace(self.folder)
            finally:
                if stage.exists():shutil.rmtree(stage,ignore_errors=True)
        return self.status()


class BrowserSession:
    """A single worker owns Playwright's thread and all browser state for a job."""
    def __init__(self,root,folder,stopped=None,progress=lambda message:None):
        self.runtime=Runtime(root);self.folder=Path(folder).resolve();self.stopped=stopped or threading.Event();self.progress=progress
        self.process=None;self.events=queue.Queue();self.errors=deque(maxlen=12);self.lock=threading.Lock();self.identity=0
        self.close_lock=threading.Lock()
        self.headless=False

    def start(self,headless=False):
        self.runtime.ensure(self.stopped,self.progress)
        if self.stopped.is_set():raise RuntimeError('Browser request stopped.')
        self.headless=headless
        self.folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.process=subprocess.Popen(self.runtime.command(self.folder,'--headless' if headless else '--visible'),
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=environment(),start_new_session=os.name!='nt',
            **({'creationflags':subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {}))
        process=self.process;events=self.events
        def read():
            try:
                for line in process.stdout:
                    try:events.put(json.loads(line))
                    except ValueError:pass
            except (OSError,ValueError):pass
            finally:events.put(None)
        def errors():
            try:
                for line in process.stderr:self.errors.append(line.strip()[:500])
            except (OSError,ValueError):pass
        self.readers=[threading.Thread(target=read,daemon=True),threading.Thread(target=errors,daemon=True)]
        for reader in self.readers:reader.start()
        with ACTIVE_LOCK:ACTIVE.add(self)

    def call(self,name,args=None):
        args={} if args is None else args
        if not isinstance(args,dict):raise ValueError('Browser arguments must be an object.')
        from .browser_worker import validate
        validate(name,args)
        if name=='browser_status':return {**self.runtime.status(),'running':bool(self.process and self.process.poll() is None)}
        if name=='browser_close':self.close();return {'closed':True}
        with self.lock:
            if self.stopped.is_set():raise RuntimeError('Browser request stopped.')
            if self.process is None or self.process.poll() is not None:
                if name!='browser_open':raise RuntimeError('Open a page with browser_open first.')
                self.close();self.start(args.get('headless',False))
            process=self.process;events=self.events
            if process is None:raise RuntimeError('Browser request stopped.')
            self.identity+=1;identity=self.identity
            raw=json.dumps({'id':identity,'command':name,'args':args})
            if len(raw)>100000:raise ValueError('Browser request is too large.')
            try:process.stdin.write(raw+'\n');process.stdin.flush()
            except (OSError,ValueError):self.close();raise RuntimeError('Browser disconnected. Open it again to continue.') from None
            deadline=time.monotonic()+45
            while time.monotonic()<deadline:
                if self.stopped.is_set():self.close();raise RuntimeError('Browser request stopped.')
                try:value=events.get(timeout=.1)
                except queue.Empty:continue
                if value is None:
                    detail='\n'.join(self.errors)[-1200:];self.close()
                    raise RuntimeError('Browser could not run. '+detail+' On Linux, Chromium system libraries may need installation; see Fabric browser testing docs.')
                if value.get('id')!=identity:continue
                if value.get('error'):raise RuntimeError(value['error'])
                return value['result']
            self.close();raise TimeoutError('Browser operation timed out; the browser was closed. Open it again to retry.')

    def close(self):
        with self.close_lock:self._close()

    def _close(self):
        process,self.process=self.process,None
        if process:
            try:
                if process.poll() is None:
                    process.stdin.write(json.dumps({'id':0,'command':'browser_close','args':{}})+'\n');process.stdin.flush()
                    process.wait(timeout=3)
            except (OSError,ValueError,subprocess.TimeoutExpired):pass
            stop_process(process)
            for reader in getattr(self,'readers',[]):reader.join(timeout=.5)
            for stream in (process.stdin,process.stdout,process.stderr):
                if stream:stream.close()
        self.events=queue.Queue()
        with ACTIVE_LOCK:ACTIVE.discard(self)


def shutdown():
    for service in list(CHECKS.values()):service.stopped.set()
    with ACTIVE_LOCK:sessions=list(ACTIVE);installers=list(INSTALLERS)
    for process in installers:stop_process(process)
    for session in sessions:session.close()


CHECKS={}
CHECKS_LOCK=threading.Lock()


class BrowserCheck:
    def __init__(self,root):
        self.root=Path(root);self.runtime=Runtime(root);self.lock=threading.Lock();self.stopped=threading.Event()
        self.state={'state':'pending','message':'Browser testing · optional','busy':False}

    def snapshot(self):
        with self.lock:return {**self.runtime.status(),**self.state}

    def update(self,**values):
        with self.lock:self.state.update(values)

    def begin(self,install=False):
        with self.lock:
            if self.state['busy']:return {**self.runtime.status(),**self.state}
            self.stopped.clear();self.state.update(state='running',message='Checking browser…',busy=True,error=None)
        def work():
            try:
                if install:self.runtime.ensure(self.stopped,lambda message:self.update(message=message))
                if not self.runtime.status()['installed']:raise RuntimeError('Install the optional browser to run this check.')
                self.runtime.root.mkdir(parents=True,exist_ok=True,mode=0o700)
                with tempfile.TemporaryDirectory(prefix='check-',dir=self.runtime.root) as directory:
                    folder=Path(directory)
                    (folder/'check.html').write_text('<!doctype html><title>Fabric browser check</title><button id="focus">Focus</button><p id="result">Waiting</p><canvas width="160" height="80"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillStyle="#2e906f";c.fillRect(0,0,160,80);document.addEventListener("keydown",e=>{if(e.key==="ArrowRight")document.querySelector("#result").textContent="Input verified"})</script>')
                    browser=BrowserSession(self.root,folder,self.stopped)
                    try:
                        self.update(message='Checking browser input and capture…')
                        browser.call('browser_open',{'path':'check.html','headless':True})
                        browser.call('browser_click',{'selector':'#focus'})
                        browser.call('browser_keys',{'keys':['ArrowRight']})
                        value=browser.call('browser_inspect')
                        if 'Input verified' not in value.get('text',''):raise RuntimeError('Browser keyboard input was not received.')
                        capture=browser.call('browser_screenshot')
                        if not Path(capture['path']).read_bytes().startswith(b'\x89PNG\r\n\x1a\n'):raise RuntimeError('The browser did not return a valid screenshot.')
                    finally:browser.close()
                self.update(state='passed',message='Browser ready · input and screenshot capture verified',error=None)
            except Exception as error:self.update(state='failed',message='Browser check failed',error=str(error))
            finally:self.update(busy=False)
        threading.Thread(target=work,daemon=True,name='FabricBrowserCheck').start()
        return self.snapshot()


def handle(request):
    command=request['command']
    if command not in {'browser_setup_status','browser_setup_check','browser_setup_cancel'}:return False
    from . import wk_bridge
    root=wk_bridge.ui().STORE
    with CHECKS_LOCK:service=CHECKS.setdefault(str(root),BrowserCheck(root))
    if command=='browser_setup_check':value=service.begin((request.get('args') or {}).get('install') is True)
    elif command=='browser_setup_cancel':service.stopped.set();value=service.snapshot()
    else:value=service.snapshot()
    wk_bridge.deliver(request['id'],value)
    return True
