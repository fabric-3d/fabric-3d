"""Visible native conversation switching plus background-baked Three.js materials."""
import ctypes
import json
import os
from pathlib import Path
import subprocess
import time
import traceback
import bpy
import fabric_ui
from fabric_ui import material_bake, view_host, wk_bridge
assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated profile.'
wk_bridge.PORT=0
material_bake.RESOLUTION=128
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
    evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'material-handoff',hidden:document.hidden,chats:window.__handoffChats&&[...window.__handoffChats.values()].map(c=>({id:c.sceneId,busy:c.busy,job:!!c.job,deleted:c.deletedObjects,loaded:c.sceneLoaded,revision:c.nativeRevision})),ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),view:document.getElementById('fabric-review').dataset.hostView,text:document.querySelector('.transcript')?.innerText,notice:document.querySelector('[data-material-bake]')?.innerText,noticeHidden:document.querySelector('[data-material-bake]')?.hidden,prepared:window.__bakedMaterials,progress:window.__bakeProgress}})")
    log=fabric_ui.STORE/'feedback.jsonl'
    if log.exists():
        for line in reversed(log.read_text().splitlines()):
            value=json.loads(line)['entry']
            if value.get('test')=='material-handoff':return value
    return {}
phase=0;started=time.monotonic();checks=[];last={};first=None;second=None;obj=None;original=None

def finish(passed,error=None):
    result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last},indent=2))
    material_bake.shutdown()
    bpy.app.timers.register(lambda: bpy.ops.wm.quit_blender() and None,first_interval=.5)

def tick():
    global phase,first,second,obj,original,last
    try:
        if time.monotonic()-started>65:raise TimeoutError('Phase '+str(phase)+' '+str(last))
        if not wk_bridge.READY:return .2
        last=stats()
        if phase==0:
            if not last.get('ready'):return .2
            evaluate("window.__handoffChats=new Map();const merge=FabricWorkspace.mergeNativeMessages;FabricWorkspace.mergeNativeMessages=(chat,...args)=>{window.__handoffChats.set(chat.sceneId,chat);return merge(chat,...args)}")
            first=fabric_ui.new_conversation(bpy.context.scene)
            first.name='.fabric:First native chat'
            bpy.context.scene['fabric_chat']=first.name
            fabric_ui.append_message('You','FIRST_TRANSCRIPT_MARKER');fabric_ui.persist()
            second=fabric_ui.new_conversation()
            second.name='.fabric:Second native chat';bpy.context.scene['fabric_chat']=second.name
            fabric_ui.append_message('You','SECOND_TRANSCRIPT_MARKER');fabric_ui.persist()
            bpy.ops.fabric.conversation_open(conversation=first.name);phase=1
        elif phase==1:
            if 'FIRST_TRANSCRIPT_MARKER' not in last.get('text',''):return .2
            assert 'SECOND_TRANSCRIPT_MARKER' not in last['text']
            bpy.ops.fabric.conversation_open(conversation=second.name);phase=2
        elif phase==2:
            if 'SECOND_TRANSCRIPT_MARKER' not in last.get('text',''):return .2
            assert 'FIRST_TRANSCRIPT_MARKER' not in last['text']
            evaluate("window.__handoffChats.get("+json.dumps(first['fabric_id'])+").busy=true")
            bpy.ops.fabric.conversation_open(conversation=first.name);phase=3
        elif phase==3:
            if 'FIRST_TRANSCRIPT_MARKER' not in last.get('text',''):return .2
            assert 'SECOND_TRANSCRIPT_MARKER' not in last['text']
            checks.append('Native conversation changes update the transcript in both directions, including stale busy flags')
            # Existing active conversation receives messages without changing identity.
            fabric_ui.append_message('Fabric','SAME_CHAT_NEW_MESSAGE');fabric_ui.persist();view_host.publish_conversation();phase=4
        elif phase==4:
            if 'SAME_CHAT_NEW_MESSAGE' not in last.get('text',''):return .2
            checks.append('A refreshed native conversation renders its new messages')
            obj=bpy.context.scene.objects['Cube']
            material=bpy.data.materials.new('Procedural preview');material.use_nodes=True
            tree=material.node_tree
            noise=tree.nodes.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=4
            ramp=tree.nodes.new('ShaderNodeValToRGB');ramp.color_ramp.elements[0].color=(.7,.05,.02,1);ramp.color_ramp.elements[1].color=(.02,.2,.7,1)
            tree.links.new(noise.outputs['Fac'],ramp.inputs['Fac']);tree.links.new(ramp.outputs['Color'],tree.nodes.get('Principled BSDF').inputs['Base Color'])
            obj.data.materials.clear();obj.data.materials.append(material);original=obj.active_material
            evaluate("(()=>{const prototype=window.FabricRigEditor.prototype;const original=prototype.load;prototype.load=async function(...args){const value=await original.apply(this,args);const materials=[];this.model?.traverse(node=>{for(const material of [].concat(node.material||[]))if(material.name.includes('Simple baked'))materials.push({name:material.name,width:material.map?.image?.width,roughness:!!material.roughnessMap,metallic:!!material.metalnessMap})});if(materials.length)window.__bakedMaterials=materials;return value};window.__bakeProgress=[];const notice=document.querySelector('[data-material-bake]');new MutationObserver(()=>{if(!notice.hidden)window.__bakeProgress.push(notice.innerText)}).observe(notice,{childList:true,subtree:true,attributes:true});document.querySelector('[data-workspace-view=simple]').click()})()")
            phase=5
        elif phase==5:
            if last.get('view')!='simple' or not last.get('prepared'):return .2
            assert last['prepared'][0]['width']==128,last
            assert last['prepared'][0]['roughness'] and last['prepared'][0]['metallic']
            assert any('Preparing materials' in entry for entry in last.get('progress',[])),last
            if not last.get('noticeHidden'):return .2
            assert obj.active_material==original
            checks.append('Switching to Simple shows progress and loads baked textures into the real Three.js material')
            subprocess.run(['/usr/sbin/screencapture','-x','-l',str(wk_bridge.window_state()['window']),str(result.with_suffix('.png'))],capture_output=True)
            evaluate("document.querySelector('[data-workspace-view=blender]').click()");phase=6
        elif phase==6:
            if last.get('view')!='blender':return .2
            assert obj.active_material==original
            checks.append('Returning to Blender keeps the original procedural material')
            finish(True);return None
        return .2
    except Exception:
        traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
