"""Actual embedded composer → fake HTTP agent → live native bpy → chat reply."""
import ctypes
import json
import os
from pathlib import Path
import sys
import time
import traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge, cloud_sessions, cloud_connection
sys.path.insert(0, str(Path(__file__).parent))
from cloud_fake_server import FakeCloud, TOKEN

assert os.environ.get('BLENDER_USER_CONFIG'), 'Run with an isolated profile.'
wk_bridge.PORT = 0
server = FakeCloud()
fabric_ui.STORE.mkdir(parents=True, exist_ok=True)
backend = os.environ.get('FABRIC_TEST_AGENT', 'fabric_cloud')
if backend in {'codex', 'claude'}:
    fixture = fabric_ui.STORE / 'fixture-agent'
    fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
    cloud_connection.find_cli = lambda name: str(fixture) if name == backend else None
    os.environ['FABRIC_FIXTURE_ARGS'] = str(fabric_ui.STORE / 'cli-args.jsonl')
    server.deny_agents = True  # Local CLI discovery works while the edit transport remains available.
else:cloud_connection.find_cli = lambda name: None
expected_agent = {'codex': 'Codex', 'claude': 'Claude', 'fabric_cloud': 'Fabric Cloud'}[backend]
object_name = 'Cloud Fixture Cube' if backend == 'fabric_cloud' else 'Local Fixture Cube'
expected_reply = 'Created the native test cube.' if backend == 'fabric_cloud' else 'Local CLI completed its native scene request.'
(fabric_ui.STORE / 'preferences.json').write_text(json.dumps({'cloud_url': server.url, 'cloud_token': 'stale-override-must-be-ignored', 'view_mode': 'SIMPLE'}))
result = Path(os.environ['FABRIC_UI_RESULT'])
objc = ctypes.CDLL('/usr/lib/libobjc.A.dylib')
objc.objc_getClass.restype = ctypes.c_void_p
objc.objc_getClass.argtypes = [ctypes.c_char_p]
objc.sel_registerName.restype = ctypes.c_void_p
objc.sel_registerName.argtypes = [ctypes.c_char_p]
def send(target, selector, *args, returns=ctypes.c_void_p):
    signature = ctypes.CFUNCTYPE(returns, ctypes.c_void_p, ctypes.c_void_p, *[ctypes.c_void_p for _ in args])
    return signature(('objc_msgSend', objc))(target, objc.sel_registerName(selector.encode()), *args)
def klass(name):return objc.objc_getClass(name.encode())
def evaluate(script):
    app = send(klass('NSApplication'), 'sharedApplication')
    windows = send(app, 'windows')
    window = next(send(windows, 'objectAtIndex:', i) for i in range(send(windows, 'count', returns=ctypes.c_ulong))
                  if send(send(windows, 'objectAtIndex:', i), 'windowNumber', returns=ctypes.c_long) == wk_bridge.window_state()['window'])
    views = send(send(window, 'contentView'), 'subviews')
    web = next(send(views, 'objectAtIndex:', i) for i in range(send(views, 'count', returns=ctypes.c_ulong))
               if send(send(views, 'objectAtIndex:', i), 'isKindOfClass:', klass('WKWebView'), returns=ctypes.c_bool))
    code = send(klass('NSString'), 'stringWithUTF8String:', ctypes.cast(ctypes.c_char_p(script.encode()), ctypes.c_void_p))
    send(web, 'evaluateJavaScript:completionHandler:', code, None, returns=None)

phase, started, last_stats = 0, time.monotonic(), None
checks = []
def stats():
    path = fabric_ui.STORE / 'ui-workspace/feedback-settings.json'
    # feedback_append is the same native invoke transport used by the app.
    evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'cloud-chat',question:!!document.querySelector('dialog[data-cloud-question][open]'),text:document.querySelector('.chat')?.innerText,agent:document.querySelector('[data-conversation-agent]')?.innerText,menu:document.querySelector('.context-menu:not([hidden])')?.innerText,mentions:document.querySelector('#agent-suggestions')?.innerText,ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done')}})")
    log = fabric_ui.STORE / 'feedback.jsonl'
    if log.exists():
        lines = [json.loads(line)['entry'] for line in log.read_text().splitlines()]
        return next((entry for entry in reversed(lines) if entry.get('test') == 'cloud-chat'), {})
    return {}
def submit():
    evaluate("(()=>{const input=document.querySelector('.composer textarea');input.value='@all Create a native test cube';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit();})()")
def finish(passed, error=None):
    result.write_text(json.dumps({'passed': passed, 'backend': backend, 'checks': checks, 'error': error,
                                  'requests': [(method,path) for method,path,_ in server.requests],
                                  'window': wk_bridge.window_state()}, indent=2))
    def quit_test():
        bpy.ops.wm.quit_blender()
        return None
    bpy.app.timers.register(quit_test, first_interval=1)

def tick():
    global phase, last_stats
    try:
        if time.monotonic() - started > 55:raise TimeoutError('Cloud GUI check timed out, phase '+str(phase)+' stats='+str(last_stats))
        if not wk_bridge.READY:return .2
        last_stats = stats()
        if phase >= 2 and 'This didn’t work' in last_stats.get('text', ''):
            raise AssertionError('Composer request failed: ' + last_stats['text'])
        if phase == 0:
            if not last_stats.get('ready') or expected_agent not in last_stats.get('agent', ''):return .2
            evaluate("document.querySelector('[data-conversation-agent]').click()")
            phase = .5
        elif phase == .5:
            menu = last_stats.get('menu') or ''
            if expected_agent not in menu:return .2
            for unavailable in {'Codex', 'Claude', 'Fabric Cloud'} - {expected_agent}:
                assert unavailable not in menu, menu
            checks.append('prompt dropdown only lists available backends')
            evaluate("document.querySelector('[data-conversation-agent]').click()")
            evaluate("(()=>{const input=document.querySelector('.composer textarea');input.value='@a';input.focus();input.setSelectionRange(2,2);input.dispatchEvent(new Event('input',{bubbles:true}));})()")
            phase = 1
        elif phase == 1:
            if '@all' not in last_stats.get('mentions', ''):return .2
            checks.append('actual @mention suggestions and selected ' + expected_agent)
            protected=[auth for _,path,auth in server.requests if path.startswith('/v1/sessions') or path=='/v1/desktop/agents']
            assert protected and all(auth=='Bearer '+server.token for auth in protected)
            checks.append('native credentials authenticate without exposing a token to the renderer')
            submit();phase = 2
        elif phase == 2:
            if not last_stats.get('question'):return .2
            obj = bpy.context.scene.objects.get(object_name)
            assert obj and tuple(round(v) for v in obj.location) == ((3,2,1) if backend == 'fabric_cloud' else (4,3,2))
            assert len([o for o in bpy.context.scene.objects if o.name.startswith(object_name)]) == 1
            assert ('I updated the open Blender scene.' if backend == 'fabric_cloud' else 'Connected to the actual Fabric native tool bridge.') in last_stats.get('text', '')
            checks.append('agent tool executes bpy in the live native scene')
            evaluate("[...document.querySelectorAll('dialog[data-cloud-question] button')].find(b=>b.textContent==='Keep cube').click()")
            phase = 3
        elif phase == 3:
            if cloud_sessions.JOBS or expected_reply not in last_stats.get('text', ''):return .2
            assert not last_stats.get('question')
            checks.append('question answer returns through session messages; final reply is in actual chat')
            submit();phase = 4
        elif phase == 4:
            if not last_stats.get('question'):return .2
            evaluate("[...document.querySelectorAll('dialog[data-cloud-question] button')].find(b=>b.textContent==='Stop request').click()")
            phase = 5
        elif phase == 5:
            if cloud_sessions.JOBS or last_stats.get('question'):return .2
            if backend == 'fabric_cloud':assert any(m.get('type') == 'stop' for s in server.sessions.values() for m in s['messages'])
            else:
                launches = [json.loads(line) for line in (fabric_ui.STORE/'cli-args.jsonl').read_text().splitlines()]
                assert ('resume' if backend == 'codex' else '--resume') in launches[1]['args']
                checks.append('local CLI resumes this conversation on its next request')
            assert len([o for o in bpy.context.scene.objects if o.name.startswith(object_name)]) == 2
            checks.append('Stop request cancels the selected backend and keeps native scene changes')
            finish(True);return None
        return .2
    except Exception:
        traceback.print_exc();finish(False, traceback.format_exc());return None
bpy.app.timers.register(tick, first_interval=.5)
