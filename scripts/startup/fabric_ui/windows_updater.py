# SPDX-License-Identifier: GPL-2.0-or-later
"""WinSparkle's signed update UI; installer handoff runs on Blender's main thread."""
import atexit
import base64
import ctypes
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import tempfile

FEED = 'https://cloud.fabric3d.ai/updates/windows/x64/appcast.xml'
PUBLIC_KEY = 'OcUfE8Vmvny2HVuDSUP7EmNKjM0gDFRKy8nHhhiw/0s='
SDK_SHA256 = '6037df37fc263bd1650a1c4949681a9d40ffe991d01f35892a406cb5d103c976'
LIBRARY = None
CALLBACK = None
ERROR = None
CLASSES = ()
INSTALLERS = queue.Queue()
INSTALLING = False


def configuration(folder):
    value = json.loads((Path(folder) / 'fabric-updater.json').read_text())
    if value.get('feed') != FEED or value.get('public_key') != PUBLIC_KEY:
        raise ValueError('Unexpected Windows update feed or signing key.')
    if not re.fullmatch(r'[1-9][0-9]{0,19}', str(value.get('build', ''))):
        raise ValueError('Windows update build must be a positive numeric version.')
    if len(base64.b64decode(value['public_key'], validate=True)) != 32:
        raise ValueError('Invalid Windows update public key.')
    return value


def configure(dll, config, installer_callback):
    def bind(name, args, result=None):
        fn = getattr(dll, 'win_sparkle_' + name)
        fn.argtypes = args
        fn.restype = result
        return fn
    bind('set_app_details', [ctypes.c_wchar_p] * 3)('Fabric Studio LLC', 'Fabric3D', config['version'])
    bind('set_app_build_version', [ctypes.c_wchar_p])(str(config['build']))
    bind('set_appcast_url', [ctypes.c_char_p])(config['feed'].encode('ascii'))
    if bind('set_eddsa_public_key', [ctypes.c_char_p], ctypes.c_int)(config['public_key'].encode('ascii')) != 1:
        raise RuntimeError('WinSparkle rejected the update signing key.')
    bind('set_registry_path', [ctypes.c_char_p])(b'Software\\Fabric3D\\Updates')
    bind('set_update_check_interval', [ctypes.c_int])(21600)
    bind('set_user_run_installer_callback', [type(installer_callback)])(installer_callback)
    bind('get_automatic_check_for_updates', [], ctypes.c_int)
    bind('set_automatic_check_for_updates', [ctypes.c_int])
    bind('check_update_with_ui', [])
    bind('cleanup', [])
    bind('init', [])()


def received_installer(path):
    # WinSparkle calls this only after checking the archive's Ed25519 signature.
    # Its worker thread must never touch Blender, save scenes, or launch Setup.
    try:
        # Keep the signed bytes before WinSparkle releases its temporary file.
        INSTALLERS.put(str(stage_installer(path)))
    except Exception:
        return -1
    return 1


def stage_installer(source):
    source = Path(source)
    with source.open('rb') as stream:
        if stream.read(2) != b'MZ':
            raise ValueError('The verified update is not a Windows installer.')
    folder = Path(tempfile.mkdtemp(prefix='Fabric3D-update-'))
    destination = folder / 'Fabric3D-Setup.exe'
    try:
        shutil.copyfile(source, destination)
    except BaseException:
        shutil.rmtree(folder)
        raise
    return destination


def poll():
    global INSTALLING, ERROR
    try:
        path = INSTALLERS.get_nowait()
    except queue.Empty:
        return .25
    if INSTALLING:
        return .25
    try:
        from . import autosave
        if autosave.CLOSING:
            raise RuntimeError('Fabric3D is already saving for shutdown. Retry the update after reopening.')
        installer = Path(path)
        # Setup waits for this PID to exit before touching installed files. A
        # failed save leaves the app open and makes Setup time out safely.
        subprocess.Popen([str(installer), '/FABRICPID=' + str(os.getpid())], close_fds=True)
        INSTALLING = True
        autosave.begin_close()
    except Exception as error:
        ERROR = str(error)
        print('Fabric3D update handoff failed:', error)
    return .25


def draw_menu(self, context):
    self.layout.separator()
    self.layout.operator('fabric.check_windows_updates', text='Check for Fabric3D Updates…')
    enabled = bool(LIBRARY and LIBRARY.win_sparkle_get_automatic_check_for_updates())
    self.layout.operator('fabric.toggle_windows_updates', text='Automatically Check for Updates', icon='CHECKBOX_HLT' if enabled else 'CHECKBOX_DEHLT')


def start():
    global LIBRARY, CALLBACK, ERROR, CLASSES
    if sys.platform != 'win32' or LIBRARY:
        return
    import bpy
    if bpy.app.background:
        return
    class CheckUpdates(bpy.types.Operator):
        bl_idname = 'fabric.check_windows_updates'
        bl_label = 'Check for Fabric3D Updates'
        def execute(self, context):
            if not LIBRARY:
                self.report({'ERROR'}, ERROR or 'This build has no updater. Install an updater-enabled Fabric3D release.')
                return {'CANCELLED'}
            LIBRARY.win_sparkle_check_update_with_ui()
            return {'FINISHED'}
    class ToggleUpdates(bpy.types.Operator):
        bl_idname = 'fabric.toggle_windows_updates'
        bl_label = 'Automatically Check for Updates'
        def execute(self, context):
            if not LIBRARY:
                self.report({'ERROR'}, ERROR or 'The Windows updater is unavailable.')
                return {'CANCELLED'}
            LIBRARY.win_sparkle_set_automatic_check_for_updates(not LIBRARY.win_sparkle_get_automatic_check_for_updates())
            return {'FINISHED'}
    CLASSES = (CheckUpdates, ToggleUpdates)
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.TOPBAR_MT_help.append(draw_menu)
    try:
        folder = Path(bpy.app.binary_path).parent
        config = configuration(folder)
        callback_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_wchar_p)
        CALLBACK = callback_type(received_installer)
        dll = ctypes.CDLL(str(folder / 'WinSparkle.dll'), winmode=0x1100)
        configure(dll, config, CALLBACK)
        LIBRARY = dll
        atexit.register(cleanup_library)
        bpy.app.timers.register(poll, first_interval=.25, persistent=True)
    except Exception as error:
        ERROR = str(error)
        print('Fabric3D Windows updater is unavailable:', error)


def cleanup_library():
    global LIBRARY
    if LIBRARY:
        LIBRARY.win_sparkle_cleanup()
        LIBRARY = None


def shutdown():
    global CALLBACK, CLASSES
    if sys.platform != 'win32':
        return
    import bpy
    if bpy.app.timers.is_registered(start):
        bpy.app.timers.unregister(start)
    cleanup_library()
    CALLBACK = None
    if bpy.app.timers.is_registered(poll):
        bpy.app.timers.unregister(poll)
    if CLASSES:
        bpy.types.TOPBAR_MT_help.remove(draw_menu)
        for cls in reversed(CLASSES):
            bpy.utils.unregister_class(cls)
        CLASSES = ()
