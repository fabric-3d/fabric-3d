# SPDX-License-Identifier: GPL-2.0-or-later
"""Original Fabric workspace, rendered by Blender's native editor and UI system."""
import base64
import json
from pathlib import Path
import shutil
import uuid
import bpy
from bpy.props import StringProperty, EnumProperty, BoolProperty
from bpy.types import Header, Menu, Operator, Panel

PROJECTS = None


def ui():
    import fabric_ui
    return fabric_ui


def projects():
    global PROJECTS
    if PROJECTS is None:
        try:
            data = json.loads((ui().STORE / 'projects.json').read_text())
            PROJECTS = [p for p in data if isinstance(p, dict) and p.get('id') and p.get('name')]
        except (OSError, ValueError, TypeError):
            PROJECTS = []
    return PROJECTS


def save_projects():
    path = ui().STORE / 'projects.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(projects(), ensure_ascii=False))
    path.chmod(0o600)
    ui().redraw()


def conversation_matches(text, query):
    if not query:
        return True
    try:
        saved = json.loads(text.as_string())
        return query in text.name[8:].casefold() or any(query in str(m.get('text', '')).casefold()
                                                     for m in saved.get('messages', []))
    except ValueError:
        return query in text.name.casefold()


def conversation_rows(layout, texts, context):
    active = ui().active_text()
    for text in texts:
        row = layout.row(align=True)
        row.scale_y = 1.4
        row.context_pointer_set('fabric_conversation', text)
        row.operator('fabric.conversation_open', text=text.name[8:],
                     depress=text == active, emboss=text == active).conversation = text.name
        options = row.row(align=True)
        options.ui_units_x = 1
        options.emboss = 'NONE'
        options.menu('FABRIC_MT_conversation_actions', text='', icon='THREE_DOTS')


class FABRIC_OT_project(Operator):
    bl_idname = 'fabric.project'
    bl_label = 'Project'
    action: EnumProperty(items=[('NEW', 'New project', ''), ('RENAME', 'Rename project', ''),
                               ('TOGGLE', 'Expand project', ''), ('DELETE', 'Remove project', '')])
    project: StringProperty()
    name: StringProperty(name='Name', default='New project')

    def invoke(self, context, event):
        item = next((p for p in projects() if p['id'] == self.project), None)
        if self.action == 'TOGGLE':
            return self.execute(context)
        if self.action == 'DELETE':
            return context.window_manager.invoke_confirm(self, event, title='Remove project?',
                    message='Its conversations will remain in Conversations.', confirm_text='Remove')
        if item:
            self.name = item['name']
        return context.window_manager.invoke_props_dialog(self, width=300)

    def draw(self, context):
        self.layout.prop(self, 'name')

    def execute(self, context):
        item = next((p for p in projects() if p['id'] == self.project), None)
        if self.action == 'NEW':
            if not self.name.strip():
                return {'CANCELLED'}
            projects().append({'id': uuid.uuid4().hex, 'name': self.name.strip(), 'expanded': True})
        elif item and self.action == 'RENAME':
            item['name'] = self.name.strip() or item['name']
        elif item and self.action == 'TOGGLE':
            item['expanded'] = not item.get('expanded', True)
        elif item and self.action == 'DELETE':
            for text in bpy.data.texts:
                if text.get('fabric_project') == item['id']:
                    text['fabric_project'] = ''
            projects().remove(item)
        save_projects()
        return {'FINISHED'}


class FABRIC_OT_conversation_manage(Operator):
    bl_idname = 'fabric.conversation_manage'
    bl_label = 'Conversation'
    action: EnumProperty(items=[('RENAME', 'Rename', ''), ('MOVE', 'Move to project', ''),
                               ('DELETE', 'Move to Trash', ''), ('RESTORE', 'Restore', '')])
    conversation: StringProperty()
    name: StringProperty(name='Name')
    project: StringProperty()

    def invoke(self, context, event):
        text = bpy.data.texts.get(self.conversation)
        if text is None:
            return {'CANCELLED'}
        if self.action == 'RENAME':
            self.name = text.name[8:]
            return context.window_manager.invoke_props_dialog(self, width=320)
        if self.action == 'DELETE':
            return context.window_manager.invoke_confirm(self, event, title='Move conversation to Trash?',
                    message='The scene is kept. You can restore this conversation.', confirm_text='Move to Trash')
        return self.execute(context)

    def draw(self, context):
        self.layout.prop(self, 'name')

    def execute(self, context):
        module = ui()
        text = bpy.data.texts.get(self.conversation)
        if text is None:
            return {'CANCELLED'}
        if module.BUSY and text == module.active_text() and self.action == 'DELETE':
            self.report({'INFO'}, 'Finish or stop the active request before removing its conversation.')
            return {'CANCELLED'}
        previous = text.name
        if self.action == 'RENAME':
            text.name = '.fabric:' + (self.name.strip() or 'Untitled scene')
        elif self.action == 'MOVE':
            text['fabric_project'] = self.project
        elif self.action == 'DELETE':
            if text == module.active_text():
                module.persist()
                others = [t for t in bpy.data.texts if t.name.startswith('.fabric:') and t != text]
                if others:
                    bpy.ops.fabric.conversation_open(conversation=others[0].name)
                else:
                    module.new_conversation()
            text.name = '.fabric-trash:' + text.name[8:]
        elif self.action == 'RESTORE':
            text.name = '.fabric:' + text.name[len('.fabric-trash:'):]
        for scene in bpy.data.scenes:
            if scene.get('fabric_chat') == previous:
                scene['fabric_chat'] = text.name
        try:
            value = json.loads(text.as_string())
            value.update(title=text.name[8:] if text.name.startswith('.fabric:') else text.name[len('.fabric-trash:'):],
                         project=text.get('fabric_project', ''), archived=text.name.startswith('.fabric-trash:'))
            text.clear()
            text.write(json.dumps(value, ensure_ascii=False))
            path = module.STORE / (text['fabric_id'] + '.json')
            path.write_text(json.dumps(value, ensure_ascii=False))
            path.chmod(0o600)
        except (ValueError, KeyError):
            pass
        module.redraw()
        return {'FINISHED'}


class FABRIC_MT_conversation_actions(Menu):
    bl_label = 'Conversation'

    def draw(self, context):
        text = getattr(context, 'fabric_conversation', None)
        if text is None:
            return
        layout = self.layout
        actions = [('RENAME', 'Rename', 'GREASEPENCIL')]
        if text.get('fabric_project'):
            actions.append(('MOVE', 'Move to Conversations', 'COMMUNITY'))
        for action, label, icon in actions:
            op = layout.operator('fabric.conversation_manage', text=label, icon=icon)
            op.action, op.conversation, op.project = action, text.name, ''
        for project in projects():
            op = layout.operator('fabric.conversation_manage', text=project['name'], icon='FILE_FOLDER')
            op.action, op.conversation, op.project = 'MOVE', text.name, project['id']
        layout.separator()
        op = layout.operator('fabric.conversation_manage', text='Move to Trash', icon='TRASH')
        op.action, op.conversation = 'DELETE', text.name
        layout.menu('FABRIC_MT_conversation_trash', text='Recently deleted', icon='TRASH')


class FABRIC_MT_conversation_trash(Menu):
    bl_label = 'Trash'

    def draw(self, context):
        texts = [t for t in bpy.data.texts if t.name.startswith('.fabric-trash:')]
        if not texts:
            self.layout.label(text='Trash is empty')
        for text in texts:
            op = self.layout.operator('fabric.conversation_manage', text=text.name[len('.fabric-trash:'):])
            op.action, op.conversation = 'RESTORE', text.name


class FABRIC_MT_project_actions(Menu):
    bl_label = 'Project'

    def draw(self, context):
        project = getattr(context, 'fabric_project_id', '')
        for action, label in [('RENAME', 'Rename'), ('DELETE', 'Remove project')]:
            op = self.layout.operator('fabric.project', text=label)
            op.action, op.project = action, project


class FABRIC_OT_simple_preferences(Operator):
    bl_idname = 'fabric.simple_preferences'
    bl_label = 'Config'
    bl_description = 'Open Fabric and Blender settings'

    def execute(self, context):
        context.preferences.active_section = 'SYSTEM'
        bpy.ops.screen.userpref_show('INVOKE_DEFAULT')
        return {'FINISHED'}


def original_icon(name, selected=False):
    key = 'original-' + name + ('-dark' if ui().settings().dark else '-light') + ('-selected' if selected else '')
    return ui().PREVIEWS[key].icon_id if key in ui().PREVIEWS else 0


class FABRIC_OT_simple_palette(Operator):
    bl_idname = 'fabric.simple_palette'
    bl_label = 'Paper palette'
    def execute(self, context):
        # Original Fabric appearance remains shared by both workspaces.
        bpy.ops.wm.call_menu(name='FABRIC_MT_simple_palette')
        return {'FINISHED'}


class FABRIC_MT_simple_palette(Menu):
    bl_label = 'Paper palette'
    def draw(self, context):
        for name in ('Paper', 'Sky', 'Lemon', 'Mint', 'Rose', 'Stone'):
            self.layout.operator('fabric.simple_paper', text=name).paper = name


class FABRIC_OT_simple_paper(Operator):
    bl_idname = 'fabric.simple_paper'
    bl_label = 'Change paper palette'
    paper: StringProperty(default='Paper')
    def execute(self, context):
        ui().settings().paper_palette = self.paper
        ui().apply_theme(ui().settings().dark)
        ui().save_preferences()
        return {'FINISHED'}


class FABRIC_PT_simple_navigation(Panel):
    bl_space_type = 'FABRIC'
    bl_region_type = 'NAVIGATION_BAR'
    bl_label = 'Fabric navigation'
    bl_options = {'HIDE_HEADER'}
    def draw(self, context):
        col = self.layout.column(align=False)
        col.emboss = 'NONE'
        col.scale_y = 2
        col.separator(factor=.2)
        col.operator('fabric.simple_conversations', text='', icon_value=original_icon('conversations', True), depress=True)
        col.operator('fabric.mention', text='', icon_value=original_icon('agents'))
        if ui().settings().dev_mode:
            col.popover(panel='FABRIC_PT_diagnostics', text='', icon_value=original_icon('diagnostics'))
        col.operator('fabric.simple_preferences', text='', icon_value=original_icon('config'))


class FABRIC_OT_simple_conversations(Operator):
    bl_idname = 'fabric.simple_conversations'
    bl_label = 'Conversations'

    def execute(self, context):
        return {'FINISHED'}


class FABRIC_PT_simple_conversations(Panel):
    bl_space_type = 'FABRIC'
    bl_region_type = 'WINDOW'
    bl_label = 'Conversations'
    bl_options = {'HIDE_HEADER'}

    @classmethod
    def poll(cls, context):
        return context.space_data.role == 'CONVERSATIONS'

    def draw(self, context):
        module, cfg = ui(), ui().settings()
        col = self.layout.column(align=False)
        col.use_property_split = False
        col.use_property_decorate = False
        col.separator(factor=.6)
        row = col.row()
        row.scale_y = 1.25
        row.operator('fabric.conversation_new', text='New conversation')
        col.separator(factor=.7)
        col.prop(cfg, 'conversation_search', text='', placeholder='Search conversations')
        col.separator(factor=.7)
        query = cfg.conversation_search.strip().casefold()
        texts = [t for t in bpy.data.texts if t.name.startswith('.fabric:') and conversation_matches(t, query)]
        row = col.row(align=True)
        row.label(text='PROJECTS')
        row.alignment = 'EXPAND'
        row.operator('fabric.project', text='', icon='ADD', emboss=False).action = 'NEW'
        grouped = set()
        for project in projects():
            children = [t for t in texts if t.get('fabric_project') == project['id']]
            if query and not children:
                continue
            row = col.row(align=True)
            row.context_string_set('fabric_project_id', project['id'])
            op = row.operator('fabric.project', text=project['name'], emboss=False,
                              icon='TRIA_DOWN' if project.get('expanded', True) or query else 'TRIA_RIGHT')
            op.action, op.project = 'TOGGLE', project['id']
            row.emboss = 'NONE'
            row.menu('FABRIC_MT_project_actions', text='', icon='THREE_DOTS')
            if project.get('expanded', True) or query:
                split = col.split(factor=.06)
                split.column().label(text='')
                conversation_rows(split.column(align=True), children, context)
            grouped.update(t.name for t in children)
        col.separator(factor=.7)
        row = col.row(align=True)
        row.label(text='CONVERSATIONS')
        row.operator('fabric.conversation_new', text='', icon='ADD', emboss=False)
        conversation_rows(col.column(align=True), [t for t in texts if t.name not in grouped], context)
        if not texts and query:
            col.label(text='No matching conversations')
        # Recovery stays in the conversation menu rather than adding a sidebar row.


class FABRIC_PT_simple_usage(Panel):
    bl_space_type = 'FABRIC'
    bl_region_type = 'FOOTER'
    bl_label = 'Usage'
    bl_options = {'HIDE_HEADER'}

    def draw(self, context):
        col = self.layout.column(align=True)
        col.label(text='Usage')
        col.scale_y = .8
        col.label(text=ui().settings().usage_summary or 'No usage reported')
        col.label(text='Spend unavailable')


def center_area(context):
    areas = [a for a in context.window.screen.areas if a.type == 'VIEW_3D' or
             (a.type == 'FABRIC' and a.spaces.active.role == 'STORYBOARD')]
    return max(areas, key=lambda a: a.width*a.height, default=None)


def center_space(context):
    area = center_area(context)
    if area:
        return next((space for space in area.spaces if space.type == 'VIEW_3D'), None)


class FABRIC_OT_simple_viewer(Operator):
    bl_idname = 'fabric.simple_viewer'
    bl_label = 'Switch Fabric viewer'
    view: EnumProperty(items=[('SCENE', '3D Editor', ''), ('STORYBOARD', 'Storyboard', ''),
                              ('ANIMATION', 'Animation', '')])

    def execute(self, context):
        area = center_area(context)
        if not area:
            return {'CANCELLED'}
        cfg = ui().settings()
        if self.view == 'STORYBOARD':
            area.type = 'FABRIC'
            area.spaces.active.role = 'STORYBOARD'
            area.spaces.active.show_region_header = True
        else:
            area.type = 'VIEW_3D'
            space = area.spaces.active
            space.show_region_header = True
            space.show_region_toolbar = False
            space.show_region_tool_header = False
            space.show_region_ui = False
            space.show_region_channels = self.view == 'ANIMATION'
            space.show_gizmo = True
            space.overlay.show_floor = False
            space.overlay.show_axis_x = False
            space.overlay.show_axis_y = False
            space.overlay.show_extras = False
            space.overlay.show_text = False
        cfg.simple_viewer = self.view
        ui().save_preferences()
        ui().redraw()
        return {'FINISHED'}


class FABRIC_OT_simple_display(Operator):
    bl_idname = 'fabric.simple_display'
    bl_label = 'Viewport display'
    display: EnumProperty(items=[('MATERIAL', 'Shaded', ''), ('WIREFRAME', 'Mesh', ''),
                                 ('SKELETON', 'Skeleton', '')])

    def execute(self, context):
        space = center_space(context)
        if not space:
            return {'CANCELLED'}
        if self.display == 'SKELETON':
            space.shading.type = 'MATERIAL'
            space.overlay.show_bones = True
            for obj in context.scene.objects:
                if obj.type == 'ARMATURE':
                    obj.show_in_front = True
        else:
            space.shading.type = self.display
        ui().redraw()
        return {'FINISHED'}


class FABRIC_MT_simple_display(Menu):
    bl_label = 'Display mode'

    def draw(self, context):
        for value, label in [('MATERIAL', 'Shaded'), ('WIREFRAME', 'Mesh'), ('SKELETON', 'Skeleton')]:
            self.layout.operator('fabric.simple_display', text=label).display = value


class FABRIC_OT_simple_shading(Operator):
    bl_idname = 'fabric.simple_shading'
    bl_label = 'Shading'
    shading: StringProperty(default='STUDIO')
    def execute(self, context):
        space = center_space(context)
        if not space: return {'CANCELLED'}
        cfg = ui().settings()
        cfg.simple_shading = self.shading
        space.shading.type = 'RENDERED' if self.shading == 'CYCLES' else 'SOLID'
        if self.shading == 'CYCLES':
            context.scene.render.engine = 'CYCLES'
        else:
            space.shading.light = 'FLAT' if self.shading == 'TOON' else 'STUDIO'
            space.shading.show_cavity = self.shading == 'TOON'
        ui().redraw()
        return {'FINISHED'}


class FABRIC_MT_simple_shading(Menu):
    bl_label = 'Lighting'
    def draw(self, context):
        for value,label in [('STUDIO','Studio'),('TOON','Toon'),('CYCLES','Cycles (live)')]:
            self.layout.operator('fabric.simple_shading', text=label).shading = value


class FABRIC_OT_simple_render(Operator):
    bl_idname = 'fabric.simple_render'
    bl_label = 'Render viewport'
    def execute(self, context):
        area = center_area(context)
        if not area or area.type != 'VIEW_3D': return {'CANCELLED'}
        region = next(r for r in area.regions if r.type == 'WINDOW')
        with context.temp_override(area=area, region=region):
            bpy.ops.render.opengl('INVOKE_DEFAULT', view_context=True)
        return {'FINISHED'}


class FABRIC_PT_simple_scene_header(Panel):
    bl_space_type = 'FABRIC'
    bl_region_type = 'WINDOW'
    bl_label = 'Scene'
    bl_options = {'HIDE_HEADER'}
    @classmethod
    def poll(cls, context):
        return context.space_data.role == 'SCENE_HEADER'
    def draw(self, context):
        row = self.layout.row(align=False)
        text = ui().active_text()
        row.label(text=text.name.removeprefix('.fabric:') if text else 'Untitled scene')
        row.separator_spacer()
        row.menu('TOPBAR_MT_file_import', text='Import…')
        export = row.row()
        export.enabled = any(o.type == 'MESH' for o in context.scene.objects)
        export.menu('TOPBAR_MT_file_export', text='Export…')


def draw_view_header(layout, context):
    cfg = ui().settings()
    row = layout.row(align=False)
    row.emboss = 'NONE'
    row.scale_y = 1.15
    for value,label in [('STORYBOARD','Storyboard'),('SCENE','3D Editor'),('ANIMATION','Animation')]:
        row.operator('fabric.simple_viewer', text=label, depress=cfg.simple_viewer == value, emboss=cfg.simple_viewer == value).view = value
    row.separator_spacer()
    if cfg.simple_viewer == 'STORYBOARD':
        row.operator('fabric.board_import', text='Add references…', icon='ADD')
    else:
        row.operator('ed.undo', text='', icon='LOOP_BACK')
        row.operator('ed.redo', text='', icon='LOOP_FORWARDS')
        row.separator(factor=.5)
        row.operator('view3d.select_box', text='', icon='SELECT_SET')
        space = center_space(context)
        row.menu('FABRIC_MT_simple_display', text='Mesh' if space and space.shading.type == 'WIREFRAME' else 'Shaded')
    row = layout.row(align=False)
    row.scale_y = 1.1
    row.separator_spacer()
    if cfg.simple_viewer != 'STORYBOARD':
        row.menu('FABRIC_MT_simple_shading', text={'STUDIO':'Studio','TOON':'Toon','CYCLES':'Cycles (live)'}.get(cfg.simple_shading,'Studio'))
        row.label(text='', icon='LIGHT_SUN')
        slider = row.row()
        slider.ui_units_x = 4
        slider.prop(cfg, 'simple_intensity', text='', slider=True)
        row.label(text=f'{cfg.simple_intensity}%')
        row.prop(cfg, 'simple_textures', text='Textures', toggle=True)
        row.operator('fabric.simple_render', text='Render', icon='RENDER_STILL')


class FABRIC_HT_simple_storyboard(Header):
    bl_space_type = 'FABRIC'
    bl_region_type = 'HEADER'

    @classmethod
    def poll(cls, context):
        return context.space_data.role == 'STORYBOARD'

    def draw(self, context):
        draw_view_header(self.layout, context)


class FABRIC_HT_simple_animation(Header):
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'CHANNELS'

    @classmethod
    def poll(cls, context):
        return ui().simple_view() and ui().settings().simple_viewer == 'ANIMATION'

    def draw(self, context):
        row = self.layout.row(align=True)
        row.operator('screen.animation_play', text='', icon='PAUSE' if context.screen.is_animation_playing else 'PLAY')
        obj = context.object
        if obj and obj.animation_data:
            row.template_ID(obj.animation_data, 'action', new='action.new')
        else:
            row.label(text='Animation')
        row.prop(context.scene, 'frame_current', text='Frame')
        row.separator_spacer()
        row.prop(context.scene, 'frame_start', text='Start')
        row.prop(context.scene, 'frame_end', text='End')
        row.menu('TOPBAR_MT_render', text='Render', icon='RENDER_ANIMATION')


class FABRIC_OT_board_import(Operator):
    bl_idname = 'fabric.board_import'
    bl_label = 'Add reference image'
    filepath: StringProperty(subtype='FILE_PATH')
    filter_glob: StringProperty(default='*.png;*.jpg;*.jpeg;*.webp', options={'HIDDEN'})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {'RUNNING_MODAL'}

    def execute(self, context):
        module = ui()
        path = Path(self.filepath)
        if path.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp'} or not path.is_file() or path.stat().st_size > 50_000_000:
            self.report({'ERROR'}, 'Choose an image under 50 MB.')
            return {'CANCELLED'}
        key = uuid.uuid4().hex
        destination = module.STORE / 'references' / (key + path.suffix.lower())
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(path, destination)
            preview = module.PREVIEWS.load(key, str(destination), 'IMAGE')
            if not preview.image_size[0]:
                raise ValueError('The image could not be decoded.')
        except (OSError, RuntimeError, ValueError) as exc:
            destination.unlink(missing_ok=True)
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        module.IMAGES.append({'key': key, 'path': str(destination), 'name': path.stem,
                              'icon': preview.icon_id, 'message_ids': [], 'board_only': True, 'notes': ''})
        module.persist()
        module.redraw()
        return {'FINISHED'}


class FABRIC_OT_board_use(Operator):
    bl_idname = 'fabric.board_use'
    bl_label = 'Use in chat'
    key: StringProperty()

    def execute(self, context):
        module = ui()
        image = next((image for image in module.IMAGES if image['key'] == self.key), None)
        if not image:
            return {'CANCELLED'}
        path = Path(image['path'])
        module.ATTACHMENTS.append({'name': path.name, 'data': base64.b64encode(path.read_bytes()).decode()})
        if image.get('notes'):
            module.settings().prompt = (module.settings().prompt + '\n' + image['notes']).strip()
        module.redraw()
        return {'FINISHED'}


class FABRIC_OT_board_edit(Operator):
    bl_idname = 'fabric.board_edit'
    bl_label = 'Reference notes'
    key: StringProperty()
    name: StringProperty(name='Title')
    notes: StringProperty(name='Notes', maxlen=4000)

    def invoke(self, context, event):
        image = next((image for image in ui().IMAGES if image['key'] == self.key), None)
        if not image:
            return {'CANCELLED'}
        self.name, self.notes = image['name'], image.get('notes', '')
        return context.window_manager.invoke_props_dialog(self, width=400)

    def draw(self, context):
        self.layout.prop(self, 'name')
        self.layout.textbox(self, 'notes', initial_visible_lines=4)

    def execute(self, context):
        image = next((image for image in ui().IMAGES if image['key'] == self.key), None)
        if image:
            image.update(name=self.name.strip() or image['name'], notes=self.notes)
            ui().persist()
            ui().redraw()
        return {'FINISHED'}


class FABRIC_PT_simple_storyboard(Panel):
    bl_space_type = 'FABRIC'
    bl_region_type = 'WINDOW'
    bl_label = 'Storyboard'
    bl_options = {'HIDE_HEADER'}

    @classmethod
    def poll(cls, context):
        return context.space_data.role == 'STORYBOARD'

    def draw(self, context):
        module = ui()
        col = self.layout.column()
        if not module.IMAGES:
            col.separator(factor=2)
            col.label(text='Drop an image here or ask an agent for a concept sketch.')
            col.operator('fabric.board_import', text='Add references…', icon='IMAGE_DATA')
            return
        grid = col.grid_flow(columns=max(1, int(context.region.width / (360 * context.preferences.system.ui_scale))),
                             even_columns=True, even_rows=False, align=False)
        width = min(330, context.region.width / context.preferences.system.ui_scale - 40)
        for image in module.IMAGES:
            card = grid.column(align=False)
            card.template_icon(icon_value=image['icon'], scale=max(4, width/20))
            row = card.row(align=True)
            row.label(text=image['name'])
            row.operator('fabric.reference_open', text='', icon='FULLSCREEN_ENTER', emboss=False).filepath = image['path']
            if image.get('notes'):
                module.wrap(card, image['notes'], width*context.preferences.system.ui_scale)
            row = card.row(align=True)
            row.operator('fabric.board_use', text='Use in chat').key = image['key']
            row.operator('fabric.board_edit', text='Notes', icon='GREASEPENCIL').key = image['key']
            card.separator(factor=1)


SIMPLE_CLASSES = (FABRIC_OT_simple_palette, FABRIC_MT_simple_palette, FABRIC_OT_simple_paper,
                  FABRIC_PT_simple_scene_header, FABRIC_OT_simple_shading, FABRIC_MT_simple_shading,
                  FABRIC_OT_simple_render, FABRIC_OT_project, FABRIC_OT_conversation_manage, FABRIC_MT_conversation_actions,
                  FABRIC_MT_conversation_trash, FABRIC_MT_project_actions, FABRIC_OT_simple_preferences,
                  FABRIC_OT_simple_conversations, FABRIC_PT_simple_navigation, FABRIC_PT_simple_conversations,
                  FABRIC_PT_simple_usage, FABRIC_OT_simple_viewer, FABRIC_OT_simple_display,
                  FABRIC_MT_simple_display, FABRIC_HT_simple_storyboard, FABRIC_HT_simple_animation,
                  FABRIC_OT_board_import, FABRIC_OT_board_use, FABRIC_OT_board_edit, FABRIC_PT_simple_storyboard)
