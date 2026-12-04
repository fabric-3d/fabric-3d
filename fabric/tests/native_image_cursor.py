"""Visible images, approvals, native cursor, persistence and collapsed defaults."""
import base64
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge, cloud_sessions, cloud_connection
sys.path.insert(0,str(Path(__file__).parent))
from cloud_fake_server import FakeCloud, fixture_png

assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
wk_bridge.PORT=0
server=FakeCloud(token=cloud_connection.DEFAULT_PUBLIC_TOKEN);server.deny_agents=True
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
fixture=fabric_ui.STORE/'fixture-codex';fixture.write_bytes(Path(__file__).with_name('local_cli_fixture.py').read_bytes());fixture.chmod(0o755)
cloud_connection.find_cli=lambda name:str(fixture) if name=='codex' else None
os.environ['FABRIC_IMAGE_FIXTURE']='1'
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'SIMPLE'}))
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
    evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'images',epoch:performance.timeOrigin,ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,attached:[...document.querySelectorAll('.attachments img')].map(i=>i.naturalWidth),references:[...document.querySelectorAll('.reference-chip img')].map(i=>i.naturalWidth),images:[...document.querySelectorAll('.chat img')].map(i=>i.naturalWidth),question:[...document.querySelectorAll('dialog[data-cloud-question][open] img')].map(i=>i.naturalWidth),lightbox:document.querySelector('.tl-lightbox[open] img')?.naturalWidth,text:document.querySelector('.chat')?.innerText}})")
    log=fabric_ui.STORE/'feedback.jsonl'
    if log.exists():
        for line in reversed(log.read_text().splitlines()):
            value=json.loads(line)['entry']
            if value.get('test')=='images':return value
    return {}
phase=0;start=time.monotonic();checks=[];last={};previous_epoch=None
def finish(passed,error=None):
    result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'window':wk_bridge.window_state()},indent=2))
    def quit_test():bpy.ops.wm.quit_blender();return None
    bpy.app.timers.register(quit_test,first_interval=1)
def tick():
    global phase,last,previous_epoch
    try:
        if time.monotonic()-start>70:raise TimeoutError('Image check phase '+str(phase)+' '+str(last))
        if not wk_bridge.READY:return .2
        last=stats()
        if 'This didn’t work' in last.get('text',''):raise AssertionError(last['text'])
        if phase==0:
            if not last.get('ready') or not bpy.context.screen.get('fabric_closed_panels_v1'):return .2
            assert fabric_ui.native_timeline(bpy.context.window) is not None
            assert all(not a.spaces.active.show_region_ui for a in bpy.context.screen.areas if a.type=='VIEW_3D')
            assert bpy.ops.fabric.timeline_toggle()=={'FINISHED'}
            phase=.05
        elif phase==.05:
            timeline=fabric_ui.native_timeline(bpy.context.window)
            if not timeline:return .2
            assert timeline and timeline.y<max(a.y for a in bpy.context.screen.areas if a.type=='VIEW_3D')
            assert bpy.ops.fabric.timeline_toggle()=={'FINISHED'}
            checks.append('Layout keeps playback controls; frame grid expands and collapses at bottom')
            bpy.context.window.workspace=bpy.data.workspaces['Modeling'];phase=.2
        elif phase==.2:
            if not bpy.context.screen.get('fabric_closed_panels_v1'):return .2
            assert bpy.context.mode=='OBJECT',bpy.context.mode
            tool=bpy.context.workspace.tools.from_space_view3d_mode('OBJECT',create=False)
            assert tool and tool.idname=='builtin.select_box',tool.idname if tool else None
            assert fabric_ui.native_timeline(bpy.context.window) is not None
            view=next(a for a in bpy.context.screen.areas if a.type=='VIEW_3D');assert not view.spaces.active.show_region_ui
            view.spaces.active.show_region_ui=True;fabric_ui.ensure_chat_workspace(force=True);assert view.spaces.active.show_region_ui
            view.spaces.active.show_region_ui=False
            checks.append('Modeling starts in Object Mode/Select Box; manually opened sidebar stays open')
            bpy.context.window.workspace=bpy.data.workspaces['Layout'];phase=.4
        elif phase==.4:
            if bpy.context.window.workspace.name!='Layout':return .2
            image=base64.b64encode(fixture_png((60,180,90),(240,210,70))).decode()
            evaluate("(()=>{const bytes=Uint8Array.from(atob('"+image+"'),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'Attached reference.png',{type:'image/png'}));const input=document.querySelector('[data-attach-input]');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()")
            phase=1
        elif phase==1:
            if 64 not in last.get('attached',[]):return .2
            evaluate("document.querySelector('.attachments img').click()");phase=1.2
        elif phase==1.2:
            if last.get('lightbox')!=64:return .2
            assert 64 in last['attached'];checks.append('attached image thumbnail opens full size without removing it')
            evaluate("document.querySelector('.tl-lightbox-close').click();const input=document.querySelector('.composer textarea');input.value='@all Create a cube and show its reference';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()")
            phase=2
        elif phase==2:
            visual=cloud_sessions.visual_state(bpy.context.scene)
            if not visual or visual.get('object')!='Local Fixture Cube' or visual.get('question'):return .1
            evaluate("document.querySelector('[data-workspace-view=blender]').click()");phase=3
        elif phase==3:
            if last.get('view')!='blender':return .1
            visual=cloud_sessions.visual_state(bpy.context.scene);assert visual and not visual['question'];assert visual['point']==[4,3,2]
            subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_name('agent-cursor.png'))],capture_output=True)
            checks.append('Blender native cursor tracks the active agent and actual object world position')
            phase=4
        elif phase==4:
            if 64 not in last.get('question',[]):return .2
            assert 64 in last.get('images',[])
            checks.append('public image artifact downloads and appears in Blender chat/reference review')
            evaluate("document.querySelector('dialog[data-cloud-question][open] img').click()");phase=4.2
        elif phase==4.2:
            if last.get('lightbox')!=64:return .2
            evaluate("document.querySelector('.tl-lightbox-close').click();[...document.querySelectorAll('dialog[data-cloud-question][open] button')].find(b=>b.textContent==='Use as reference').click()");phase=5
        elif phase==5:
            evaluate("(()=>{const q=document.querySelector('dialog[data-cloud-question][open]');const button=q&&[...q.querySelectorAll('button')].find(b=>b.textContent==='Keep cube');if(button)button.click();})()")
            if cloud_sessions.JOBS:return .2
            if len(last.get('references',[]))<2 or any(w!=64 for w in last['references']):return .2
            assert cloud_sessions.visual_state(bpy.context.scene) is None
            checks.append('approved generated reference becomes active alongside attachment; cursor clears after completion')
            evaluate("document.querySelector('[data-workspace-view=simple]').click()");phase=6
        elif phase==6:
            if last.get('view')!='simple' or len(last.get('references',[]))<2:return .2
            checks.append('image previews and approved references remain visible in Simple view')
            previous_epoch=last.get('epoch')
            evaluate('location.reload()');phase=7
        elif phase==7:
            if not last.get('epoch') or last['epoch']==previous_epoch:return .2
            if not last.get('ready') or len(last.get('references',[]))<2:return .2
            assert all(w==64 for w in last['references'])
            checks.append('reference bytes and approval survive reopening the shared renderer')
            finish(True);return None
        return .2
    except Exception:
        traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
