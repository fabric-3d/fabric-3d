"""Opt-in real Chromium integration test; run with Fabric3D's bundled Python.

FABRIC_BROWSER_ROOT points to the native Fabric data root. Installs the optional
runtime only if absent. FABRIC_BROWSER_REPORT is an output folder outside Git.
"""
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import types
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(ROOT/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
runtime=importlib.import_module('fabric_ui.local_runtime');runtime.python_executable=lambda:sys.executable
browser=importlib.import_module('fabric_ui.agent_browser')
data=Path(os.environ['FABRIC_BROWSER_ROOT']);report=Path(os.environ['FABRIC_BROWSER_REPORT']).resolve();report.mkdir(parents=True,exist_ok=True)
folder=report/'pages';folder.mkdir(exist_ok=True)
shutil.rmtree(folder/'.browser-profile',ignore_errors=True)  # This fixture's prior test state only.
checks=[]

(folder/'game.html').write_text('''<!doctype html><meta charset="utf-8"><title>Fabric input-driven browser test</title>
<style>body{background:#202a32;color:#e5edf1;font:18px system-ui;padding:30px}canvas{display:block;margin:18px 0;border:1px solid #73838d}input,button{font:inherit;margin-right:10px}h1{font-size:24px}</style>
<h1>Input-driven route, camera and recovery</h1><label>Name <input id="name"></label><button id="save">Save name</button><p id="name-status"></p>
<canvas id="game" tabindex="0" width="900" height="220"></canvas><p id="status"></p><canvas id="gpu" width="220" height="100"></canvas><p id="gpu-status"></p>
<script>
const input=document.querySelector('#name'),out=document.querySelector('#name-status');input.value=localStorage.getItem('name')||'';out.textContent='Saved name: '+input.value;
document.querySelector('#save').onclick=()=>{localStorage.setItem('name',input.value);out.textContent='Saved name: '+input.value};
const canvas=document.querySelector('#game'),ctx=canvas.getContext('2d'),status=document.querySelector('#status');
let x=Number(localStorage.getItem('route-x')||0),direction=0,last=performance.now();
document.addEventListener('keydown',e=>{if(document.activeElement!==canvas)return;if(e.key==='ArrowRight')direction=1;if(e.key==='ArrowLeft')direction=-1});
document.addEventListener('keyup',()=>direction=0);window.addEventListener('blur',()=>direction=0);
function frame(now){const dt=Math.min((now-last)/1000,.05);last=now;x=Math.max(0,Math.min(240,x+direction*120*dt));
localStorage.setItem('route-x',String(x));const stop=Math.min(3,Math.floor(x/60)),camera=Math.max(0,x-50);
status.textContent='Stops reached: '+stop+'/3 · Camera follows: '+Math.round(camera)+' · Position: '+Math.round(x);
ctx.fillStyle='#26343c';ctx.fillRect(0,0,900,220);ctx.strokeStyle='#72868f';ctx.beginPath();ctx.moveTo(0,160);ctx.lineTo(900,160);ctx.stroke();
for(let i=1;i<=3;i++){ctx.fillStyle=stop>=i?'#76c9a3':'#f0bb72';ctx.fillRect(60*i*3-camera*3,80,8,80);ctx.fillText('Stop '+i,60*i*3-camera*3-10,65)}
ctx.fillStyle='#83bef0';ctx.fillRect(x*3-camera*3,125,25,35);requestAnimationFrame(frame)}requestAnimationFrame(frame);
const gl=document.querySelector('#gpu').getContext('webgl');if(gl){gl.clearColor(.16,.62,.42,1);gl.clear(gl.COLOR_BUFFER_BIT);document.querySelector('#gpu-status').textContent='WebGL canvas ready'}else document.querySelector('#gpu-status').textContent='WebGL unavailable';
</script>''')

session=browser.BrowserSession(data,folder,progress=lambda message:print(message,flush=True))
try:
    value=session.call('browser_open',{'path':'game.html','headless':True})
    assert value['mode']=='headless'
    session.call('browser_type',{'selector':'#name','text':'Browser input verified'})
    session.call('browser_click',{'selector':'#save'})
    session.call('browser_click',{'selector':'#game'})
    for stop in range(1,4):
        session.call('browser_keys',{'keys':['ArrowRight'],'action':'down','duration_ms':650})
        value=session.call('browser_inspect')
        assert f'Stops reached: {stop}/3' in value['text'],value
        checks.append(f'Reached stop {stop} with held keyboard input')
    assert 'WebGL canvas ready' in value['text'],value
    capture=session.call('browser_screenshot');shutil.copy2(capture['path'],report/'game-route.png')
    value=session.call('browser_reload')
    assert 'Stops reached: 3/3' in value['text'] and 'Saved name: Browser input verified' in value['text'],value
    checks.append('Reload restored route and form saves')
    before=value['url'].split('/')[2]
    session.call('browser_close')
    value=session.call('browser_open',{'path':'game.html','headless':True})
    session.call('browser_wait',{'milliseconds':150})
    value=session.call('browser_inspect')
    assert 'Stops reached: 3/3' in value['text'] and 'Saved name: Browser input verified' in value['text'],value
    assert value['url'].split('/')[2]==before
    checks.append('Closing and reopening worker preserved the same origin and saves')
finally:session.close()

for name in ['markdown.js','stream.js','style.css','redesign.css']:shutil.copy2(ROOT/'fabric/ui'/name,folder/name)
(folder/'chat.html').write_text('''<!doctype html><meta charset="utf-8"><title>Fabric rich chat verification</title><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="redesign.css">
<style>body{margin:0;background:#253641}#fabric-review{display:block;--ink:#dce7ed;--muted:#9fafba;--line:#435762;--accent:#a9c6df;padding:24px;width:660px;color:var(--ink);font:14px/1.6 system-ui;background:#253641}.chat-markdown{font-size:14px}</style>
<main id="fabric-review"><div class="transcript"><article class="chat-turn"><header>Fabric · Formatted HTML</header><div class="chat-markdown" id="saved"></div></article></div><p id="security"></p></main>
<script src="markdown.js"></script><script src="stream.js"></script><script>
const sample='<h2>Scene review</h2><p><strong>Ready</strong> for review. <em>Materials and lighting</em> checked.</p><ul><li>Camera is positioned</li><li>Textures are connected</li></ul><table><tr><th>Part</th><th>Status</th></tr><tr><td>Character</td><td>Ready</td></tr></table><p><a href="https://fabric3d.ai">Open Fabric3D</a></p><details open><summary>Notes</summary><p>Both saved and streamed messages support formatted HTML.</p></details><img src=x onerror="window.unsafe=true"><script>window.unsafe=true<'+ '/script>';
document.querySelector('#saved').append(FabricMarkdown.render(sample,document));
const row=FabricStream.element(document);document.querySelector('.transcript').append(row);
FabricStream.update(row,{agent:'fabric',text:'<p><b>Live reply:</b> <a href="https://fabric3d.ai/docs">Documentation</a></p>',streaming:false,steps:[]},node=>node.textContent='Fabric · Streamed HTML',null,source=>FabricMarkdown.render(source,document,{cache:false}));
document.querySelector('#security').textContent=window.unsafe?'Unsafe script ran':'Formatting verified · active HTML blocked';
</script>''')
session=browser.BrowserSession(data,folder)
try:
    value=session.call('browser_open',{'path':'chat.html','headless':True})
    assert 'Formatting verified · active HTML blocked' in value['text']
    assert 'Scene review' in value['text'] and 'Live reply:' in value['text']
    assert any(element['tag']=='a' and element['label']=='Documentation' for element in value['elements'])
    assert not value['errors'],value['errors']
    capture=session.call('browser_screenshot');shutil.copy2(capture['path'],report/'rich-chat.png')
    checks.append('Real Chromium rendered saved and streamed HTML; active payload did not execute')
finally:session.close()

local=importlib.import_module('fabric_ui.local_agents')
images=importlib.import_module('fabric_ui.agent_images')
owner=local.LocalJob.__new__(local.LocalJob)
owner.backend='codex';owner.args={'agent':'fabric'};owner.channel=None;owner.folder=folder
owner.stopped=threading.Event();owner.browser_lock=threading.Lock();owner.bridge_token='integration-only-private-token'
owner.browser=browser.BrowserSession(data,folder,owner.stopped);owner.agent_images=images.AgentImages(folder/'.agent-previews')
endpoint=owner.broker()
config=folder/'bridge-integration.json';config.write_text(json.dumps({'url':endpoint,'token':owner.bridge_token}));config.chmod(0o600)
bridge=subprocess.Popen([sys.executable,'-I','-u',str(ROOT/'scripts/startup/fabric_ui/local_mcp.py'),str(config)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
serial=0
def rpc(method,params=None):
    global serial
    serial+=1;bridge.stdin.write(json.dumps({'jsonrpc':'2.0','id':serial,'method':method,'params':params or {}})+'\n');bridge.stdin.flush()
    reply=json.loads(bridge.stdout.readline());assert not reply.get('error'),reply
    return reply['result']
try:
    with patch.object(local.cloud_sessions,'emit'):
        rpc('initialize',{'protocolVersion':'2024-11-05'})
        names={tool['name'] for tool in rpc('tools/list')['tools']}
        assert {'browser_open','browser_keys','browser_screenshot','capture_viewport'}<=names
        value=rpc('tools/call',{'name':'browser_open','arguments':{'path':'game.html','headless':True}})
        assert not value.get('isError'),value
        capture=rpc('tools/call',{'name':'browser_screenshot','arguments':{}})
        assert not capture.get('isError'),capture
        assert any(item['type']=='image' for item in capture['content'])
        metadata=json.loads(next(item['text'] for item in capture['content'] if item['type']=='text'))
        assert metadata['path'] and metadata['mode']=='headless'
        value=rpc('tools/call',{'name':'browser_close','arguments':{}});assert not value.get('isError'),value
        checks.append('Actual stdio MCP advertised tools and returned screenshot metadata plus bounded image content')
finally:
    owner.browser.close();bridge.stdin.close();bridge.wait(timeout=5);bridge.stdout.close();bridge.stderr.close()
    owner.server.shutdown();owner.server.server_close();config.unlink(missing_ok=True)

assert not browser.ACTIVE
(report/'results.json').write_text(json.dumps({'passed':True,'mode':'headless','checks':checks,'screenshots':['game-route.png','rich-chat.png']},indent=2)+'\n')
print(json.dumps({'passed':True,'checks':checks,'report':str(report)},indent=2),flush=True)
