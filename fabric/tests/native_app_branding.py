"""Inspect the actual macOS bundle identity, app menu and native Quit operator."""
import ctypes
import json
import os
from pathlib import Path
import time
import traceback
import bpy
from fabric_ui import wk_bridge

assert os.environ.get('BLENDER_USER_CONFIG'), 'Use an isolated test profile.'
wk_bridge.PORT=0
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib')
objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
    return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def string(value):return send(value,'UTF8String',returns=ctypes.c_char_p).decode() if value else ''
def nsstring(value):return send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(value.encode()),ctypes.c_void_p))
started=time.monotonic()
def tick():
    if not wk_bridge.READY and time.monotonic()-started<20:return .2
    try:
        bundle=send(klass('NSBundle'),'mainBundle')
        path=string(send(bundle,'bundlePath'))
        names={key:string(send(bundle,'objectForInfoDictionaryKey:',nsstring(key)))
               for key in ['CFBundleName','CFBundleDisplayName','CFBundleExecutable']}
        localized=string(send(send(klass('NSRunningApplication'),'currentApplication'),'localizedName'))
        app=send(klass('NSApplication'),'sharedApplication')
        submenu=send(send(send(app,'mainMenu'),'itemAtIndex:',0),'submenu')
        titles=[string(send(send(submenu,'itemAtIndex:',i),'title')) for i in range(send(submenu,'numberOfItems',returns=ctypes.c_long))]
        assert Path(path).name=='Fabric3D.app',path
        assert all(value=='Fabric3D' for value in names.values()),names
        assert localized=='Fabric3D',localized
        assert 'Quit Fabric3D' in titles and 'Hide Fabric3D' in titles,titles
        assert not any('Blender' in title for title in titles),titles
        rna=bpy.ops.wm.quit_blender.get_rna_type()
        assert rna.name=='Quit Fabric3D' and rna.description=='Quit Fabric3D',(rna.name,rna.description)
        value={'passed':True,'bundle':Path(path).name,'names':names,'localized_name':localized,'app_menu':titles,'native_quit_label':rna.name}
    except Exception:value={'passed':False,'error':traceback.format_exc()}
    result.write_text(json.dumps(value,indent=2))
    def quit_test():bpy.ops.wm.quit_blender();return None
    bpy.app.timers.register(quit_test,first_interval=.3)
    return None
bpy.app.timers.register(tick,first_interval=.5)
