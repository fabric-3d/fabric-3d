"""Exercise the actual AppKit buttons, web File menu and embedded Preferences."""
import ctypes
import json
import os
from pathlib import Path
import time
import subprocess
import traceback
import bpy
import fabric_ui
from fabric_ui import wk_bridge
wk_bridge.PORT = 0  # Isolate this test without changing the normal renderer origin.

assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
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
def windows():
    app = send(klass('NSApplication'), 'sharedApplication')
    array = send(app, 'windows')
    return [send(array, 'objectAtIndex:', i) for i in range(send(array, 'count', returns=ctypes.c_ulong))
            if send(send(array, 'objectAtIndex:', i), 'isKindOfClass:', klass('BlenderWindow'), returns=ctypes.c_bool)]
def main_window():
    number = wk_bridge.window_state()['window']
    return next(window for window in windows() if send(window, 'windowNumber', returns=ctypes.c_long) == number)
def evaluate(script):
    views = send(send(main_window(), 'contentView'), 'subviews')
    web = next(send(views, 'objectAtIndex:', i) for i in range(send(views, 'count', returns=ctypes.c_ulong))
               if send(send(views, 'objectAtIndex:', i), 'isKindOfClass:', klass('WKWebView'), returns=ctypes.c_bool))
    code = send(klass('NSString'), 'stringWithUTF8String:', ctypes.cast(ctypes.c_char_p(script.encode()), ctypes.c_void_p))
    send(web, 'evaluateJavaScript:completionHandler:', code, None, returns=None)

class Point(ctypes.Structure):
    _fields_=[('x',ctypes.c_double),('y',ctypes.c_double)]

phase = 0
migration_tested = False
brush_tested = False
first_conversation = second_conversation = None
start = time.monotonic()
checks = []
def tick():
    global phase, migration_tested, brush_tested, first_conversation, second_conversation
    try:
        if time.monotonic()-start > 60:raise TimeoutError('Native controls check timed out, phase '+str(phase))
        state_path=fabric_ui.STORE/'renderer-state.json'
        if not wk_bridge.READY or not state_path.exists():return .2
        state=json.loads(state_path.read_text())
        window=main_window()
        if phase==0:
            layout=(state.get('nativeLayout') or {}).get('chat')
            if not layout or 'right' not in layout or not state.get('nativeLayout',{}).get('activity'):return .2
            assert wk_bridge.window_state()['native_titlebar']
            assert state['composer']['w'] < state['chat']['w']-20,state
            assert state['composer']['h'] < state['chat']['h']*.4,state
            assert state['activity']['display']!='none' and state['activity']['h']>=28,state
            assert state['activity']['x']+state['activity']['w'] <= state['chat']['x']+1,state
            view=next(a for a in bpy.context.screen.areas if a.type=='VIEW_3D')
            timeline=next((a for a in bpy.context.screen.areas if a.type=='DOPESHEET_EDITOR' and a.ui_type=='TIMELINE'),None)
            assert timeline is not None,'Playback controls must remain visible.'
            assert timeline.y < view.y and timeline.height < view.height,(timeline.y,timeline.height,view.y,view.height)
            if not migration_tested:
                x=int(view.x+view.width/2);y=int(view.y)
                with bpy.context.temp_override(area=view):
                    assert 'FINISHED' in bpy.ops.screen.area_swap(cursor=(x,y))
                bpy.context.screen['fabric_playback_v2']=False
                fabric_ui.ensure_chat_workspace(force=True)
                migration_tested=True
                return .4
            if not view.spaces.active.show_region_ui:
                view.spaces.active.show_region_ui=True
                return .4
            for kind in range(3):
                button=send(window,'standardWindowButton:',kind)
                assert button and not send(button,'isHidden',returns=ctypes.c_bool)
                assert send(button,'isEnabled',returns=ctypes.c_bool)
            props=next(a for a in bpy.context.screen.areas if a.type=='PROPERTIES')
            nav=next(r for r in props.regions if r.type=='NAVIGATION_BAR')
            content=next(r for r in props.regions if r.type=='WINDOW')
            assert nav.width > 20 and nav.height > 20,(nav.width,nav.height)
            sidebar=next(r for r in view.regions if r.type=='UI')
            assert 0 <= props.x-nav.x-nav.width <= 20,(props.x,nav.x,nav.width)
            footer=next(r for r in view.regions if r.type=='CHANNELS')
            content_view=next(r for r in view.regions if r.type=='WINDOW')
            assert content_view.y>=footer.y+footer.height-1,(content_view.y,footer.y,footer.height)
            if not brush_tested:
                with bpy.context.temp_override(area=view):bpy.ops.object.mode_set(mode='SCULPT')
                if not view.spaces.active.show_region_asset_shelf:
                    with bpy.context.temp_override(area=view):bpy.ops.screen.region_toggle(region_type='ASSET_SHELF')
                brush_tested=True
                return .5
            if bpy.context.object.mode=='SCULPT':
                shelf=next(r for r in view.regions if r.type=='ASSET_SHELF')
                if shelf.height>1:assert shelf.y>=footer.y+footer.height-1,(shelf.y,footer.y,footer.height)
                with bpy.context.temp_override(area=view):bpy.ops.object.mode_set(mode='OBJECT')
            assert content.width >= props.width-4, (content.width,props.width)
            checks.append('native titlebar and all traffic lights; original chat geometry')
            evaluate("document.querySelector('[data-file-menu]').click()")
        elif phase==1:
            if not state.get('fileMenu') or state['fileMenu']['hidden']:return .2
            assert state['fileMenu']['visibility']=='visible'
            checks.append('web File menu opens in Blender view')
            evaluate("document.querySelector('[data-settings]').click()")
        elif phase==2:
            if len(bpy.context.window_manager.windows)!=2:return .2
            preference=next(w for w in windows() if w!=window)
            assert fabric_ui.settings().bl_rna.properties['paper_palette'].type=='ENUM'
            assert len(fabric_ui.PAPER_ITEMS)==6 and all(item[3]>0 for item in fabric_ui.PAPER_ITEMS)
            assert not send(preference,'styleMask',returns=ctypes.c_ulong)&1
            children=send(send(preference,'contentView'),'subviews')
            bar=next(send(children,'objectAtIndex:',i) for i in range(send(children,'count',returns=ctypes.c_ulong))
                     if send(send(children,'objectAtIndex:',i),'isKindOfClass:',klass('FabricPopupTitlebar'),returns=ctypes.c_bool))
            button=send(send(bar,'subviews'),'objectAtIndex:',0)
            assert send(button,'isEnabled',returns=ctypes.c_bool)
            send(button,'performClick:',None,returns=None)
        elif phase==3:
            if len(bpy.context.window_manager.windows)!=1:return .2
            checks.append('Settings opens square custom Preferences; custom close button closes it')
            send(window,'miniaturize:',None,returns=None)
        elif phase==4:
            if not send(window,'isMiniaturized',returns=ctypes.c_bool):return .2
            send(window,'deminiaturize:',None,returns=None)
        elif phase==5:
            if send(window,'isMiniaturized',returns=ctypes.c_bool):return .2
            checks.append('minimize and restore')
            cfg=fabric_ui.settings();cfg.paper_palette='Sky';cfg.dark=True;fabric_ui.apply_theme(True)
            panel=tuple(bpy.context.preferences.themes[0].user_interface.panel_back)
            assert max(abs(a-b) for a,b in zip(panel[:3],(36/255,50/255,61/255)))<.01,panel
            checks.append('Sky theme panel bodies match the native background')
            checks.append('compact prompt, persistent activity, restored rail clear of sidebar, bottom timeline and saved layout repair')
            set_size=ctypes.CFUNCTYPE(None,ctypes.c_void_p,ctypes.c_void_p,Point)(('objc_msgSend',objc))
            set_size(window,objc.sel_registerName(b'setContentSize:'),Point(1000,740))
        elif phase==6:
            layout=(state.get('nativeLayout') or {}).get('chat')
            native=wk_bridge.window_state()
            if native['width']!=1000 or abs(state['chat']['x']+state['chat']['w']+layout['right']-1000)>1:return .2
            assert abs(state['chat']['y']+state['chat']['h']+layout['bottom']-740)<1,state
            assert state['themeStyle']['scheme']=='dark' and state['themeStyle']['paper']=='Sky',state['themeStyle']
            checks.append('native draw bounds stay anchored; native and web theme match')
            subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_name('viewport-layout.png'))],capture_output=True)
            evaluate("document.querySelector('[data-workspace-view=simple]').click()")
        elif phase==7:
            if state['mode']!='simple':return .2
            first_conversation=bpy.context.scene['fabric_simple_id']
            bpy.ops.fabric.conversation_new()
            second_conversation=bpy.context.scene['fabric_simple_id']
        elif phase==8:
            if first_conversation not in state.get('conversationIds',[]) or second_conversation not in state.get('conversationIds',[]):return .2
            text=next(t for t in bpy.data.texts if t.get('fabric_id')==first_conversation)
            bpy.data.texts.remove(text)
        elif phase==9:
            if first_conversation in state.get('conversationIds',[]):return .2
            assert second_conversation in state.get('conversationIds',[]),state
            checks.append('deleting inactive native conversation removes its Simple DOM row')
            bpy.ops.mesh.primitive_cube_add()
            bpy.ops.ed.undo_push(message='Isolated save-confirmation test')
            bpy.ops.wm.quit_blender('INVOKE_DEFAULT')
        elif phase==10:
            if not state.get('nativePopups') or not state.get('clip'):return .2
            assert wk_bridge.window_state()['simple']
            views=send(send(window,'contentView'),'subviews')
            web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong))
                     if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
            x,y,w,h=state['nativePopups'][-1]
            height=wk_bridge.window_state()['height']
            point=Point(x+w/2,y+h/2 if send(web,'isFlipped',returns=ctypes.c_bool) else height-y-h/2)
            hit=ctypes.CFUNCTYPE(ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,Point)(('objc_msgSend',objc))
            assert not hit(web,objc.sel_registerName(b'hitTest:'),point),'WebKit intercepted the native save confirmation'
            checks.append('Simple view save confirmation is visible and native buttons receive clicks')
            result.write_text(json.dumps({'passed':True,'checks':checks,'window':wk_bridge.window_state()},indent=2))
            bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=4)
            return None
        phase+=1
        return .6
    except Exception:
        result.write_text(json.dumps({'passed':False,'phase':phase,'checks':checks,'error':traceback.format_exc()},indent=2))
        bpy.ops.wm.quit_blender()
        return None
bpy.app.timers.register(tick,first_interval=1)
