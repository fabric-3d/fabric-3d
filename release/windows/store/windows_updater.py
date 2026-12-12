# SPDX-License-Identifier: GPL-2.0-or-later
"""Store distribution uses Store updates, never the direct-download EXE updater."""
import os
import sys

CLASSES = ()
STORE_URI = 'ms-windows-store://pdp/?productid=9PFPPW3P2K20'


def draw_menu(self, context):
    self.layout.separator()
    self.layout.operator('fabric.check_windows_updates', text='Microsoft Store Updates…')


def start():
    global CLASSES
    if sys.platform != 'win32' or CLASSES:
        return
    import bpy
    if bpy.app.background:
        return

    class StoreUpdates(bpy.types.Operator):
        bl_idname = 'fabric.check_windows_updates'
        bl_label = 'Open Fabric3D in Microsoft Store'

        def execute(self, context):
            os.startfile(STORE_URI)
            return {'FINISHED'}

    bpy.utils.register_class(StoreUpdates)
    CLASSES = (StoreUpdates,)
    bpy.types.TOPBAR_MT_help.append(draw_menu)


def shutdown():
    global CLASSES
    if not CLASSES:
        return
    import bpy
    bpy.types.TOPBAR_MT_help.remove(draw_menu)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    CLASSES = ()
