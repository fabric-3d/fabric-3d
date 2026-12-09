# SPDX-License-Identifier: GPL-2.0-or-later
"""Dedicated Local Agents preferences and agent-assisted connection setup."""
import json
import threading
import time
import bpy
from bpy.props import StringProperty, EnumProperty
from bpy.types import Operator,Panel
from . import local_profiles,local_agent_setup

MESSAGE=''
BUSY=False
CACHE=[]
CHECKED=0
ADDING=False
INVITATION=None
PREVIEW=None


def setup_changed(self,context):
    global INVITATION,PREVIEW,MESSAGE
    local_agent_setup.discard(INVITATION);INVITATION=None;PREVIEW=None
    MESSAGE=''


def shutdown():
    global INVITATION,PREVIEW,ADDING
    ADDING=False;local_agent_setup.discard(INVITATION);INVITATION=None;PREVIEW=None
    if bpy.app.timers.is_registered(poll_setup):bpy.app.timers.unregister(poll_setup)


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
    global CACHE,CHECKED,PREVIEW
    cfg=bpy.context.window_manager.fabric
    row=layout.row();row.label(text='Local Agents')
    add=row.row();add.alignment='RIGHT';add.enabled=not BUSY and not ADDING
    add.operator('fabric.local_agent_setup',text='',icon='ADD',emboss=False).action='begin'
    layout.separator()
    try:
        if time.monotonic()-CHECKED>1:CACHE=local_profiles.listing(root());CHECKED=time.monotonic()
        if not CACHE and not ADDING:layout.label(text='No local agents',icon='INFO')
        for profile in CACHE:
            row=layout.row(align=False)
            op=row.operator('fabric.local_agent_action',text='',icon='CHECKBOX_HLT' if profile['enabled'] else 'CHECKBOX_DEHLT');op.identity=profile['id'];op.action='toggle'
            row.label(text=profile['name'])
            state=row.row();state.alignment='RIGHT'
            state.label(text='Disabled' if not profile['enabled'] else 'Available' if profile['available'] else 'Not found',icon='CHECKMARK' if profile['enabled'] and profile['available'] else 'INFO')
            use=row.row(align=True);use.alignment='RIGHT';use.enabled=profile['enabled'] and profile['available']
            op=use.operator('fabric.local_agent_action',text='Use');op.identity=profile['id'];op.action='use'
            row.operator('fabric.local_agent_edit',text='',icon='GREASEPENCIL').identity=profile['id']
            op=row.operator('fabric.local_agent_action',text='',icon='X');op.identity=profile['id'];op.action='remove'
    except (ValueError,OSError) as error:layout.label(text=str(error),icon='ERROR')
    if ADDING:
        if not bpy.app.timers.is_registered(poll_setup):bpy.app.timers.register(poll_setup,first_interval=1)
        layout.separator()
        box=layout.box();row=box.row();row.label(text='Connect an agent')
        cancel=row.row();cancel.alignment='RIGHT';cancel.enabled=not BUSY
        cancel.operator('fabric.local_agent_setup',text='',icon='X',emboss=False).action='cancel'
        fields=box.column();fields.enabled=not BUSY;fields.use_property_split=True
        fields.prop(cfg,'local_agent_setup_name');fields.prop(cfg,'local_agent_setup_protocol')
        box.label(text='Give the setup prompt to your agent, then connect.')
        row=box.row();row.enabled=not BUSY
        row.operator('fabric.local_agent_setup',text='Copy setup prompt',icon='COPYDOWN').action='copy'
        PREVIEW=None
        if INVITATION:
            try:PREVIEW=local_agent_setup.candidate(INVITATION)
            except (ValueError,OSError) as error:box.label(text=str(error),icon='INFO')
        if PREVIEW:
            box.label(text='Ready to connect',icon='CHECKMARK')
            # Show the exact launch command before the native Connect action.
            import textwrap
            width=max(25,int(bpy.context.region.width/9))
            for line in textwrap.wrap(PREVIEW['executable'],width=width):box.label(text=line)
            if PREVIEW['args']:
                for line in textwrap.wrap('Arguments: '+json.dumps(PREVIEW['args']),width=width):box.label(text=line)
        connect=row.row();connect.enabled=bool(PREVIEW)
        connect.operator('fabric.local_agent_setup',text='Connecting…' if BUSY else 'Connect',icon='LINKED').action='connect'
    if MESSAGE:layout.label(text=MESSAGE,icon='INFO')


class FABRIC_PT_local_agents(Panel):
    bl_label='Local Agents'
    bl_space_type='PREFERENCES'
    bl_region_type='WINDOW'
    bl_context='local_agents'
    bl_options={'HIDE_HEADER'}

    def draw(self,context):draw(self.layout)


def poll_setup():
    if not ADDING or bpy.context.preferences.active_section!='LOCAL_AGENTS' or not any(a.type=='PREFERENCES' for w in bpy.context.window_manager.windows for a in w.screen.areas):return None
    redraw()
    return 1.0


class FABRIC_OT_local_agent_setup(Operator):
    bl_idname='fabric.local_agent_setup'
    bl_label='Connect local agent'
    bl_description='Give a setup prompt to your agent, then review and connect it'
    action:StringProperty(options={'HIDDEN','SKIP_SAVE'})

    def execute(self,context):
        global ADDING,INVITATION,PREVIEW,MESSAGE,BUSY
        cfg=context.window_manager.fabric
        try:
            if BUSY:return {'CANCELLED'}
            if self.action=='begin':
                ADDING=True;MESSAGE=''
                if not bpy.app.timers.is_registered(poll_setup):bpy.app.timers.register(poll_setup,first_interval=1)
            elif self.action=='cancel':
                ADDING=False;local_agent_setup.discard(INVITATION);INVITATION=None;PREVIEW=None;MESSAGE=''
            elif self.action=='copy':
                if not INVITATION or time.time()>INVITATION['expires']:
                    local_agent_setup.discard(INVITATION)
                    INVITATION=local_agent_setup.create(root(),cfg.local_agent_setup_name,cfg.local_agent_setup_protocol)
                context.window_manager.clipboard=local_agent_setup.prompt(INVITATION);MESSAGE='Setup prompt copied.'
            elif self.action=='connect':
                if not INVITATION:raise ValueError('Copy the setup prompt first.')
                value=local_agent_setup.candidate(INVITATION)
                if not value:raise ValueError('Waiting for your agent to finish setup.')
                if value!=PREVIEW:raise ValueError('Review the updated connection, then press Connect.')
                invitation=INVITATION;BUSY=True;MESSAGE='Connecting…'
                def work():
                    try:local_profiles.probe(value);error=None
                    except Exception as exc:error=str(exc)
                    from .cloud_sessions import on_main
                    def finish():
                        global ADDING,INVITATION,PREVIEW,MESSAGE,BUSY
                        BUSY=False
                        if INVITATION is not invitation:return
                        try:
                            if error:raise ValueError(error)
                            if local_agent_setup.candidate(invitation)!=value:raise ValueError('The connection changed. Review it and try again.')
                            local_profiles.save(root(),value)
                            local_agent_setup.discard(invitation);INVITATION=None;PREVIEW=None;ADDING=False
                            MESSAGE='Agent connected.';changed(value['id'])
                        except (ValueError,OSError) as exc:MESSAGE=str(exc);redraw()
                    on_main(finish)
                threading.Thread(target=work,daemon=True).start()
            else:raise ValueError('Unknown setup action.')
        except (ValueError,OSError) as error:MESSAGE=str(error);redraw();return {'CANCELLED'}
        redraw();return {'FINISHED'}


class FABRIC_OT_local_agent_edit(Operator):
    bl_idname='fabric.local_agent_edit'
    bl_label='Local agent'
    identity:StringProperty(options={'HIDDEN','SKIP_SAVE'})
    agent_name:StringProperty(name='Name',maxlen=64,options={'SKIP_SAVE'})
    executable:StringProperty(name='Executable',subtype='FILE_PATH',options={'SKIP_SAVE'})
    protocol:EnumProperty(name='Agent',items=local_agent_setup.KINDS,options={'SKIP_SAVE'})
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


CLASSES=(FABRIC_PT_local_agents,FABRIC_OT_local_agent_setup,FABRIC_OT_local_agent_edit,FABRIC_OT_local_agent_test,FABRIC_OT_local_agent_action)
