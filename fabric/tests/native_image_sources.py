"""Real WK thumbnails: recover an actual Codex image, resolve URLs, CLI output and reload."""
import ctypes
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge, view_host, cloud_connection, cloud_sessions, image_sources
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud, fixture_png
assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated profile.'
wk_bridge.PORT=0
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
os.environ['CODEX_HOME']=str(fabric_ui.STORE/'codex-fixture')
fixture=fabric_ui.STORE/'fixture-codex';fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
cloud_connection.find_cli=lambda name:str(fixture) if name=='codex' else None
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'BLENDER'}))
runtime_image=fabric_ui.STORE/'runtime-image.png';runtime_image.write_bytes(fixture_png((40,200,90),(20,80,230)))
os.environ['FABRIC_RUNTIME_IMAGE']=str(runtime_image)
class Response(io.BytesIO):
    def __init__(self,data,status):super().__init__(data);self.status=status
    def getheader(self,key):return 'image/png' if key=='Content-Type' and self.status==200 else None
requests=[]
def fixture_open(url):
    assert url.startswith('https://reference-fixture.example/'),url
    requests.append(url)
    return type('Connection',(),{'close':lambda self:None})(),Response(b'<html>denied</html>',403) if url.endswith('blocked.jpg') else Response(fixture_png(),200)
image_sources._open_public=fixture_open
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
    return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def evaluate(script):
    windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
    window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
    views=send(send(window,'contentView'),'subviews')
    web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
    code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
    send(web,'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
    evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'image-sources',epoch:performance.timeOrigin,ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,images:[...document.querySelectorAll('.chat img.chat-image')].map(i=>i.naturalWidth),references:[...document.querySelectorAll('.reference-chip img')].map(i=>i.naturalWidth),remote:[...document.querySelectorAll('[data-remote-image]')].map(i=>i.innerText),lightbox:document.querySelector('.tl-lightbox[open] img')?.naturalWidth,text:document.querySelector('.transcript')?.innerText}})")
    log=fabric_ui.STORE/'feedback.jsonl'
    if log.exists():
        for line in reversed(log.read_text().splitlines()):
            value=json.loads(line)['entry']
            if value.get('test')=='image-sources':return value
    return {}
phase=0;started=time.monotonic();checks=[];last={};previous_epoch=None
recovery_image=Path(os.environ['FABRIC_RECOVERY_IMAGE']).read_bytes() if os.environ.get('FABRIC_RECOVERY_IMAGE') else fixture_png((230,180,70),(90,50,140))
recovery_width=int.from_bytes(recovery_image[16:20],'big')
def finish(passed,error=None):
    result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'web_requests':requests},indent=2))
    server.close()
    bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.5)
def tick():
    global phase,previous_epoch,last
    try:
        if time.monotonic()-started>95:raise TimeoutError('Phase '+str(phase)+' '+str(last))
        if not wk_bridge.READY:return .2
        last=stats()
        if phase==0:
            if not last.get('ready'):return .2
            text=fabric_ui.new_conversation(bpy.context.scene)
            identity=text['fabric_id']
            folder=image_sources.session_folder('recovered-thread');folder.mkdir(parents=True)
            (folder/'existing-generated.png').write_bytes(recovery_image)
            config=fabric_ui.STORE/'local-agents'/hashlib.sha256(identity.encode()).hexdigest()/'codex';config.mkdir(parents=True)
            (config/'session-dc937b598926.json').write_text(json.dumps({'id':'recovered-thread','model':None,'runtime_model':'fixture-default'}))
            fabric_ui.append_message('You','Generate a Luffy reference')
            fabric_ui.append_message('Fabric','Generated a reference for modeling.')
            fabric_ui.append_message('Fabric','![Verified reference](https://reference-fixture.example/valid.png)\n\n![Blocked reference](https://reference-fixture.example/blocked.jpg)')
            fabric_ui.persist();view_host.publish_conversation();phase=1
        elif phase==1:
            if recovery_width not in last.get('images',[]) or len([w for w in last.get('images',[]) if w>0])<2 or 'HTTP 403' not in last.get('text',''):return .2
            assert len(last.get('references',[]))==0,last
            assert 'Source: https://reference-fixture.example/valid.png' in last['text']
            checks.append('Existing Codex output is recovered; valid URL becomes a thumbnail; HTTP 403 is visible; images are not auto-approved')
            evaluate("[...document.querySelectorAll('.chat img.chat-image')].find(i=>i.naturalWidth==="+str(recovery_width)+").click()");phase=2
        elif phase==2:
            if last.get('lightbox')!=recovery_width:return .2
            checks.append('Recovered thumbnail opens full-size')
            evaluate("document.querySelector('.tl-lightbox-close').click();const image=[...document.querySelectorAll('.chat img.chat-image')].find(i=>i.naturalWidth==="+str(recovery_width)+");[...image.parentElement.querySelectorAll('button')].find(b=>b.textContent==='Use as reference').click()");phase=3
        elif phase==3:
            if not last.get('references') or not all(w>0 for w in last['references']):return .2
            checks.append('Use as reference immediately shows a decoded reference chip')
            evaluate("document.querySelector('[data-workspace-view=simple]').click()");phase=4
        elif phase==4:
            if last.get('view')!='simple' or recovery_width not in last.get('images',[]) or not last.get('references'):return .2
            checks.append('Both view modes retain the recovered and fetched images')
            evaluate("const input=document.querySelector('.composer textarea');input.value='@all Generate a new fixture image';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()");phase=5
        elif phase==5:
            evaluate("(()=>{const q=document.querySelector('dialog[data-cloud-question][open]');const b=q&&[...q.querySelectorAll('button')].find(b=>b.textContent==='Keep cube');if(b)b.click()})()")
            if cloud_sessions.JOBS or 'Local CLI completed its native scene request.' not in last.get('text',''):return .2
            if len([w for w in last.get('images',[]) if w>0])<3:return .2
            assert 'Could not display image' not in last['text'],last
            checks.append('A real CLI/stdio round trip collects built-in image output without a Fabric artifact response')
            evaluate("document.querySelector('[data-workspace-view=blender]').click()");phase=6
        elif phase==6:
            if last.get('view')!='blender':return .2
            assert recovery_width in last['images'] and len([w for w in last['images'] if w>0])>=3 and last['references']
            previous_epoch=last.get('epoch');evaluate('location.reload()');phase=7
        elif phase==7:
            if last.get('epoch')==previous_epoch or not last.get('ready'):return .2
            if recovery_width not in last.get('images',[]) or len([w for w in last.get('images',[]) if w>0])<3 or not last.get('references') or not all(w>0 for w in last['references']):return .2
            assert 'HTTP 403' in last['text']
            assert last['text'].count('Generated a reference for modeling.')==1,last
            assert len(last['remote'])==2,last
            assert requests.count('https://reference-fixture.example/valid.png')==1,requests
            assert requests.count('https://reference-fixture.example/blocked.jpg')==1,requests
            checks.append('Images and active reference survive a fresh renderer document; valid and failed URLs are cached')
            subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_suffix('.png'))],capture_output=True)
            finish(True);return None
        return .2
    except Exception:
        traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
