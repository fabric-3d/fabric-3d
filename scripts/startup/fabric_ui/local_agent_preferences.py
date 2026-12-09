# SPDX-License-Identifier: GPL-2.0-or-later
"""Local agent controls inside the native Fabric3D System preferences."""
import json
import threading
import time
import bpy
from bpy.props import StringProperty, EnumProperty
from bpy.types import Operator
from . import local_profiles

MESSAGE=''
BUSY=False
CACHE=[]
CHECKED=0


def root():
    import fabric_ui
    return fabric_ui.STORE


def redraw():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type=='PREFERENCES':area.tag_redraw()


def changed(selected=None):
    global CHECKED
    CHECKED=0
    from . import wk_bridge
    if wk_bridge.READY:
        wk_bridge.library().GHOST_FabricWebDeliver(json.dumps({'localAgentsChanged':True,'localAgentSelected':selected}).encode())
    redraw()


def draw(layout):
    global CACHE,CHECKED
    row=layout.row();row.label(text='Local agents');row.operator('fabric.local_agent_edit',text='Add',icon='ADD')
    try:
        if time.monotonic()-CHECKED>1:CACHE=local_profiles.listing(root());CHECKED=time.monotonic()
        for profile in CACHE:
            row=layout.row(align=True)
            op=row.operator('fabric.local_agent_action',text='',icon='CHECKBOX_HLT' if profile['enabled'] else 'CHECKBOX_DEHLT');op.identity=profile['id'];op.action='toggle'
            row.label(text=profile['name'])
            if not profile['available']:row.label(text='Not found',icon='ERROR')
            use=row.row(align=True);use.enabled=profile['enabled'] and profile['available']
            op=use.operator('fabric.local_agent_action',text='Use');op.identity=profile['id'];op.action='use'
            row.operator('fabric.local_agent_edit',text='',icon='GREASEPENCIL').identity=profile['id']
            op=row.operator('fabric.local_agent_action',text='',icon='X');op.identity=profile['id'];op.action='remove'
    except (ValueError,OSError) as error:layout.label(text=str(error),icon='ERROR')
    if MESSAGE:layout.label(text=MESSAGE,icon='INFO')


class FABRIC_OT_local_agent_edit(Operator):
    bl_idname='fabric.local_agent_edit'
    bl_label='Local agent'
    identity:StringProperty(options={'HIDDEN','SKIP_SAVE'})
    agent_name:StringProperty(name='Name',maxlen=64,options={'SKIP_SAVE'})
    executable:StringProperty(name='Executable',subtype='FILE_PATH',options={'SKIP_SAVE'})
    protocol:EnumProperty(name='Protocol',items=[('fabric','Fabric adapter','fabric-local-agent-v1'),('codex','Codex-compatible','Codex exec JSON'),('claude','Claude Code-compatible','Claude stream-json'),('gemini','Gemini-compatible','Gemini stream-json')],options={'SKIP_SAVE'})
    arguments:StringProperty(name='Arguments (JSON)',default='[]',options={'SKIP_SAVE'})
    model:StringProperty(name='Model',maxlen=150,options={'SKIP_SAVE'})

    def value(self):
        program=bpy.path.abspath(self.executable) if self.executable.startswith('//') else self.executable
        previous=next((p for p in local_profiles.profiles(root()) if p['id']==self.identity),None)
        return {**({'id':self.identity} if self.identity else {}),'name':self.agent_name,'executable':program,
            'protocol':self.protocol,'args':json.loads(self.arguments or '[]'),'model':self.model,
            'enabled':previous['enabled'] if previous else True}

    def invoke(self,context,event):
        global MESSAGE
        MESSAGE=''
        if self.identity:
            profile=next((p for p in local_profiles.profiles(root()) if p['id']==self.identity),None)
            if not profile:return {'CANCELLED'}
            self.agent_name=profile['name'];self.executable=profile['executable'];self.protocol=profile['protocol']
            self.arguments=json.dumps(profile['args']);self.model=profile['model']
        return context.window_manager.invoke_props_dialog(self,width=540)

    def draw(self,context):
        col=self.layout.column();col.prop(self,'agent_name');col.prop(self,'executable');col.prop(self,'protocol')
        col.prop(self,'arguments');col.prop(self,'model')
        row=col.row();row.enabled=not BUSY
        op=row.operator('fabric.local_agent_test',text='Testing…' if BUSY else 'Test connection')
        try:op.payload=json.dumps(self.value())
        except (ValueError,TypeError):op.payload='{}'
        if MESSAGE:col.label(text=MESSAGE,icon='INFO')
        if self.protocol=='fabric':col.label(text='Requires a fabric-local-agent-v1 adapter.')

    def execute(self,context):
        global MESSAGE
        try:local_profiles.save(root(),self.value());MESSAGE='Local agent saved.';changed()
        except (ValueError,OSError) as error:MESSAGE=str(error);redraw();return {'CANCELLED'}
        return {'FINISHED'}


class FABRIC_OT_local_agent_test(Operator):
    bl_idname='fabric.local_agent_test'
    bl_label='Test local agent connection'
    payload:StringProperty(options={'HIDDEN','SKIP_SAVE'})

    def execute(self,context):
        global BUSY,MESSAGE
        if BUSY:return {'CANCELLED'}
        try:value=json.loads(self.payload);local_profiles.normalize(value)
        except (ValueError,TypeError):MESSAGE='Enter the name, executable and valid JSON arguments.';return {'CANCELLED'}
        BUSY=True;MESSAGE='Testing…'
        def work():
            global BUSY,MESSAGE
            try:MESSAGE=local_profiles.probe(value)['message']
            except Exception as error:MESSAGE=str(error)
            finally:
                BUSY=False
                from .cloud_sessions import on_main
                on_main(redraw)
        threading.Thread(target=work,daemon=True).start()
        return {'FINISHED'}


class FABRIC_OT_local_agent_action(Operator):
    bl_idname='fabric.local_agent_action'
    bl_label='Local agent'
    bl_description='Manage this local agent; Use selects it for the current conversation'
    identity:StringProperty(options={'HIDDEN','SKIP_SAVE'})
    action:StringProperty(options={'HIDDEN','SKIP_SAVE'})

    def invoke(self,context,event):
        if self.action=='remove':return context.window_manager.invoke_confirm(self,event)
        return self.execute(context)

    def execute(self,context):
        global MESSAGE
        try:
            if self.action=='remove':local_profiles.remove(root(),self.identity);MESSAGE='Local agent removed.';changed()
            elif self.action=='toggle':
                profile=next(p for p in local_profiles.profiles(root()) if p['id']==self.identity)
                local_profiles.save(root(),{**profile,'enabled':not profile['enabled']});MESSAGE='';changed()
            elif self.action=='use':
                profile=local_profiles.get(root(),self.identity)
                if not local_profiles.executable(profile):raise ValueError('Local agent executable not found.')
                changed(self.identity)
            else:raise ValueError('Unknown local agent action.')
        except (ValueError,OSError,StopIteration) as error:MESSAGE=str(error);return {'CANCELLED'}
        return {'FINISHED'}


CLASSES=(FABRIC_OT_local_agent_edit,FABRIC_OT_local_agent_test,FABRIC_OT_local_agent_action)
