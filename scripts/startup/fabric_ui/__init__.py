# SPDX-License-Identifier: GPL-2.0-or-later
"""Native Blender editors and presentation state for both Fabric views."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import queue
import re
import time
import traceback
import uuid

import bpy
from bpy.app.handlers import persistent
from .file_export import FABRIC_OT_export_file
from . import account_preferences
from bpy.props import BoolProperty, EnumProperty, FloatProperty, IntProperty, PointerProperty, StringProperty
from bpy.types import Header, Menu, Operator, Panel, PropertyGroup

ROOT = Path(__file__).parent
STORE = Path(bpy.utils.user_resource('CONFIG')) / 'fabric3d'
EVENTS = queue.Queue()
SESSION = None
PAUSED_CONVERSATIONS = {}
MESSAGES = []
STEPS = []
QUESTION = None
IMAGES = []
ATTACHMENTS = []
REFERENCE_DECISION = {}
REQUEST_CONTEXT = {}
SIDEBAR_SCREEN = None
SIDEBAR_SETTLE = 0
SIDEBAR_CANDIDATE = None
STATUS = 'Ready'
BUSY = False
FOCUS = {'agent': 'Fabric', 'point': None, 'object': None}
PREVIEWS = None
PAPER_COLORS = {
    'Paper': ('f0efe9', '2b2b2b'), 'Sky': ('d9ecff', '24323d'),
    'Lemon': ('fff6cc', '363126'), 'Mint': ('ddf4e5', '25372c'),
    'Rose': ('ffe1dc', '3d2d2b'), 'Stone': ('dedede', '2c2c2c')}
PAPER_ITEMS = [(name, name, 'Use ' + name + ' paper', 'NONE', index)
               for index, name in enumerate(PAPER_COLORS)]
THEME_UPDATING=False


def paper_palette_items(_self, _context):
    return PAPER_ITEMS


def paper_palette_changed(self, context):
    if INITIALIZED and not THEME_UPDATING:
        apply_theme(self.dark)
        save_preferences()


DRAW_HANDLE = None
LAST_TAB = {}
WORKSPACE = None
WORKSPACE_PENDING = None
LAST_THEME = None
INITIALIZED = False
AUTOSAVE_AT = 0
RECOVERY_PENDING = False
RECOVERY_CHECKED = False
GENERATION_PREVIEW = None
GENERATION_JOBS = set()
AGENT_REGISTRY = {'agents': []}
AGENT_ITEMS = []
REGISTRY_LOADING = False
REGISTRY_ERROR = ''
FACE_STATS_CACHE = {}
FACE_STATS_EPOCH = 0
VIEW_SWITCH_PENDING = None
NATIVE_SCOPE_DEPTH = 0
TEMPORARY_EDITORS = []


def settings():
    return bpy.context.window_manager.fabric


def active_text():
    name = bpy.context.scene.get('fabric_chat')
    return bpy.data.texts.get(name) if name else None


def persist():
    global AUTOSAVE_AT
    text = active_text()
    if not text:
        return
    payload = {'version': 1, 'id': text.get('fabric_id'), 'title': text.name[8:],
               'scene': bpy.context.scene.name, 'messages': MESSAGES,
               'references': [{k: image.get(k) for k in ('name', 'path', 'sha256', 'message_ids', 'board_only', 'notes')} for image in IMAGES],
               'coding_agent': settings().coding_agent, 'model': settings().model,
               'project': text.get('fabric_project', ''),
               'activity': {'agent': FOCUS.get('agent', 'Fabric'), 'status': STATUS, 'running': BUSY,
                            'steps': STEPS[-40:]}}
    text.clear()
    text.write(json.dumps(payload, ensure_ascii=False))
    STORE.mkdir(parents=True, exist_ok=True)
    target = STORE / (text['fabric_id'] + '.json')
    pending = target.with_suffix('.partial')
    pending.write_text(json.dumps(payload, ensure_ascii=False))
    os.chmod(pending, 0o600)
    pending.replace(target)
    from . import autosave
    autosave.mark_scene(bpy.context.scene)


def redraw():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type in {'PROPERTIES', 'OUTLINER', 'VIEW_3D', 'TOPBAR', 'FABRIC', 'PREFERENCES'}:
                area.tag_redraw()


def restore_activity(payload):
    global STATUS
    activity = payload.get('activity') or {}
    STEPS[:] = [{**step, 'text': str(step['text']), 'done': bool(step.get('done'))}
                for step in activity.get('steps', [])[-40:]
                if isinstance(step, dict) and step.get('text')]
    FOCUS['agent'] = str(activity.get('agent') or 'Fabric')
    STATUS = 'Stopped' if activity.get('running') else str(activity.get('status') or 'Ready')


def new_conversation(scene=None):
    global MESSAGES, QUESTION, IMAGES, STATUS, GENERATION_PREVIEW
    clear_generation_preview()
    scene = scene or bpy.data.scenes.new('Untitled Scene')
    bpy.context.window.scene = scene
    text = bpy.data.texts.new('.fabric:Untitled scene')
    text.use_fake_user = True
    text['fabric_id'] = uuid.uuid4().hex
    scene['fabric_chat'] = text.name
    # A fresh chat owns a fresh renderer identity, including on a reused scene.
    scene['fabric_simple_id'] = text['fabric_id']
    text['fabric_scene'] = scene
    MESSAGES = []
    QUESTION = None
    IMAGES = []
    STEPS.clear()
    FOCUS['agent'] = 'Fabric'
    STATUS = 'Ready'
    persist()
    redraw()
    return text


def message_id(message):
    if not message.get('id'):
        message['id'] = uuid.uuid4().hex
    return message['id']


def append_message(role, text):
    if text:
        message = {'id': uuid.uuid4().hex, 'role': role, 'text': str(text), 'time': time.time()}
        MESSAGES.append(message)
        if settings().coding_agent in {'codex','claude'} and role in {'You','Fabric','user','assistant'}:
            from . import account_services
            conversation=bpy.context.scene.get('fabric_simple_id')
            args={'conversation_id':conversation,'id':message['id'],'role':'user' if role in {'You','user'} else 'assistant',
                  'content':str(text),'sent_at':message['time']}
            def share():
                try:account_services.share_message(args)
                except Exception:pass
            account_services.EXECUTOR.submit(share)
        persist()
        redraw()
        return message
    return None


def legacy_image_owner(image):
    """Anchor old saved references to their review, retaining every message."""
    if not MESSAGES:
        MESSAGES.append({'id': uuid.uuid4().hex, 'role': 'Fabric', 'text': 'Reference', 'time': time.time()})
    questions = [m for m in MESSAGES if m.get('role') == 'Fabric' and '?' in m.get('text', '')
                 and any(word in m.get('text', '').lower() for word in ('reference', 'image', 'design'))]
    candidates = questions or [m for m in MESSAGES if m.get('role') == 'Fabric'] or MESSAGES
    path = Path(image['path'])
    stamp = path.stat().st_mtime if path.is_file() else time.time()
    return message_id(min(candidates, key=lambda m: abs(float(m.get('time', stamp)) - stamp)))


def images_for_message(message):
    owner = message_id(message)
    return [image for image in IMAGES if owner in image.get('message_ids', [])]


def refresh_agents():
    global REGISTRY_ERROR
    from .ui_commands import UNAVAILABLE
    REGISTRY_ERROR = UNAVAILABLE


def enabled_agents():
    return [a for a in AGENT_REGISTRY['agents'] if a.get('enabled') and not a.get('hidden')]


def mention_items(self, context):
    return AGENT_ITEMS


def focus_prompt_later():
    def focus():
        window = bpy.context.window
        if window:
            area = next((a for a in window.screen.areas if a.type == 'PROPERTIES'
                         and a.spaces.active.context == 'FABRIC'), None)
            if area:
                region = next((r for r in area.regions if r.type == 'FOOTER'), None)
                if region:
                    with bpy.context.temp_override(window=window, area=area, region=region):
                        bpy.ops.buttons.fabric_prompt_focus()
        return None
    bpy.app.timers.register(focus, first_interval=.05)


class FABRIC_OT_mention(Operator):
    bl_idname = 'fabric.mention'
    bl_label = 'Mention an agent'
    bl_description = 'Address an enabled specialist from Fabric Cloud'
    bl_property = 'agent'
    agent: EnumProperty(items=mention_items, name='Agent')

    def invoke(self, context, event):
        if not AGENT_ITEMS:
            refresh_agents()
            self.report({'WARNING'}, REGISTRY_ERROR or 'Loading agents from Fabric Cloud. Try @ again in a moment.')
            focus_prompt_later()
            return {'CANCELLED'}
        context.window_manager.invoke_search_popup(self)
        return {'RUNNING_MODAL'}

    def execute(self, context):
        cfg = settings()
        raw = cfg.prompt.encode('utf-8')
        caret = min(max(0, cfg.prompt_caret), len(raw))
        prefix = raw[:caret].decode('utf-8')
        suffix = raw[caret:].decode('utf-8')
        match = re.search(r'(?<![\w@])@[\w-]*$', prefix)
        if match:
            prefix = prefix[:match.start()]
            suffix = re.sub(r'^[\w-]*', '', suffix)
        cfg.prompt = prefix + '@' + self.agent + ' ' + suffix
        cfg.prompt_caret = len((prefix + '@' + self.agent + ' ').encode('utf-8'))
        redraw()
        focus_prompt_later()
        return {'FINISHED'}

    def cancel(self, context):
        focus_prompt_later()



def view_context(arguments=None):
    args = arguments or {}
    window = bpy.context.window
    if not window:
        return {}
    if args.get('workspace'):
        workspace = bpy.data.workspaces.get(args['workspace'])
        if not workspace:
            raise ValueError('Unknown workspace: ' + args['workspace'])
        window.workspace = workspace
    areas = list(window.screen.areas)
    if args.get('area_id') is not None:
        area = next((a for a in areas if str(a.as_pointer()) == str(args['area_id'])), None)
        if area is None:
            raise ValueError('The requested native editor no longer exists. Inspect blender_ui_info again.')
    elif args.get('area_index') is not None:
        area = areas[int(args['area_index'])]
    else:
        area = next((a for a in areas if a.type == args.get('editor', args.get('area_type', 'VIEW_3D'))), areas[0])
    if (NATIVE_SCOPE_DEPTH and not args.get('area_id') and args.get('area_index') is None
            and args.get('editor', args.get('area_type', 'VIEW_3D')) == 'VIEW_3D'
            and not any(a.type == 'VIEW_3D' for a in areas) and simple_view(window.screen)):
        candidate = next((a for a in areas if a.type == 'FABRIC' and a.spaces.active.role == 'STORYBOARD'), None)
        if candidate:
            TEMPORARY_EDITORS.append((candidate, candidate.spaces.active.role))
            candidate.type = 'VIEW_3D'
            area = candidate
    region = next((r for r in area.regions if r.type == args.get('region', args.get('region_type', 'WINDOW'))), None)
    override = {'window': window, 'screen': window.screen, 'area': area}
    if region:
        override['region'] = region
    return override


def report_focus(name, action, point=None, agent=None, **kwargs):
    FOCUS.update(object=name, point=point, agent=agent or FOCUS['agent'])
    add_step(action)


def report_preview(**kwargs):
    bpy.context.view_layer.update()
    redraw()
    if not bpy.app.background:
        with bpy.context.temp_override(**view_context()):
            bpy.ops.wm.redraw_timer(type='DRAW_WIN_SWAP', iterations=1)


def add_step(text):
    global STATUS
    text = {
        'blender ui info': 'Inspecting the workspace',
        'get scene info': 'Inspecting the scene',
        'blender operator info': 'Checking Blender tools',
        'get python api': 'Checking Blender capabilities',
        'execute blender code': 'Editing the scene',
        'blender operator': 'Updating the scene',
        'blender ui': 'Updating the workspace',
        'capture viewport': 'Reviewing the viewport',
        'fabric cloud request': 'Using Fabric Cloud',
        'read skill': 'Preparing the next step',
        'request user': 'Waiting for your answer',
        'import asset': 'Adding the generated asset',
    }.get(str(text), text)
    STATUS = str(text)[:160]
    agent = FOCUS.get('agent', 'all')
    if not STEPS or (STEPS[-1]['text'], STEPS[-1].get('agent')) != (STATUS, agent):
        if STEPS:
            STEPS[-1]['done'] = True
        STEPS.append({'text': STATUS, 'done': False, 'agent': agent, 'time': time.time()})
        del STEPS[:-40]
    redraw()


def receive_images(images, message=None, reuse_existing=False):
    import bpy.utils.previews
    folder = STORE / 'references'
    folder.mkdir(parents=True, exist_ok=True)
    newest = None
    for item in images:
        if not item.get('mime', '').startswith('image/'):
            continue
        raw = base64.b64decode(item['base64'], validate=True)
        if not 0 < len(raw) <= 50_000_000:
            raise ValueError('Reference is empty or exceeds 50 MB.')
        digest = hashlib.sha256(raw).hexdigest()
        existing = next((image for image in IMAGES if image.get('sha256') == digest), None)
        if existing:
            # Completion repeats the job's references. Keep their original turn.
            if message and not reuse_existing:
                owner = message_id(message)
                if owner not in existing['message_ids']:
                    existing['message_ids'].append(owner)
            continue
        owner = message_id(message) if message else legacy_image_owner({'path': str(folder / digest)})
        key = uuid.uuid4().hex
        extension = {'image/jpeg': '.jpg', 'image/webp': '.webp'}.get(item['mime'], '.png')
        path = folder / (digest + extension)
        path.write_bytes(raw)
        preview = PREVIEWS.load(key, str(path), 'IMAGE')
        newest = {'key': key, 'path': str(path), 'icon': preview.icon_id,
                  'name': item.get('name', 'Generated reference'), 'sha256': digest,
                  'message_ids': [owner]}
        IMAGES.append(newest)
    persist()
    redraw()



def clear_generation_preview():
    global GENERATION_PREVIEW
    preview, GENERATION_PREVIEW = GENERATION_PREVIEW, None
    GENERATION_JOBS.clear()
    image = preview.get('image') if preview else None
    if image is not None:
        try:
            if image.name in bpy.data.images:
                bpy.data.images.remove(image)
        except ReferenceError:
            pass


def generation_preview_event(event):
    """Only a running geometry provider owns the reference silhouette."""
    if event.get('kind') in {'provider_paused', 'provider_resuming'}:
        if GENERATION_PREVIEW:
            GENERATION_PREVIEW['visible'] = bool(GENERATION_JOBS) and event['kind'] == 'provider_resuming'
        return
    if event.get('kind') != 'hosted_job':
        return
    tool = str(event.get('tool', '')).lower()
    if 'trellis' not in tool and tool not in {'model_gen', 'generate_components'}:
        return
    identity = event.get('id')
    if not identity:
        return
    if event.get('state') == 'running':
        GENERATION_JOBS.add(identity)
        if IMAGES and not bpy.app.background and not (GENERATION_PREVIEW and GENERATION_PREVIEW.get('visible')):
            prepare_generation_preview(IMAGES[-1]['path'])
    elif event.get('state') in {'done', 'failed', 'cancelled'}:
        GENERATION_JOBS.discard(identity)
        if not GENERATION_JOBS:
            clear_generation_preview()

def prepare_generation_preview(path):
    """Port Fabric's breathing reference silhouette and contour-following cursor."""
    global GENERATION_PREVIEW
    import numpy as np
    from collections import deque
    if GENERATION_PREVIEW:
        old = GENERATION_PREVIEW.get('image')
        GENERATION_PREVIEW = None
        if old and old.name in bpy.data.images:
            bpy.data.images.remove(old)
    source = bpy.data.images.load(path, check_existing=False)
    w, h = source.size
    factor = min(1, 256 / max(w, h))
    if factor < 1:
        source.scale(max(1, int(w*factor)), max(1, int(h*factor)))
    w, h = source.size
    pixels = np.empty(w*h*4, dtype=np.float32)
    source.pixels.foreach_get(pixels)
    pixels = pixels.reshape(h, w, 4)
    corners = pixels[[0, 0, h-1, h-1], [0, w-1, 0, w-1], :3]
    if np.all(pixels[[0, 0, h-1, h-1], [0, w-1, 0, w-1], 3] > .8) and np.max(np.abs(corners-corners[0])) < .14:
        background = np.max(np.abs(pixels[:, :, :3] - corners.mean(axis=0)), axis=2) < .13
        visited = np.zeros((h, w), dtype=bool)
        pending = deque([(x, 0) for x in range(w)] + [(x, h-1) for x in range(w)] + [(0, y) for y in range(h)] + [(w-1, y) for y in range(h)])
        while pending:
            x, y = pending.popleft()
            if not (0 <= x < w and 0 <= y < h) or visited[y, x] or not background[y, x]:
                continue
            visited[y, x] = True
            pending.extend(((x-1, y), (x+1, y), (x, y-1), (x, y+1)))
        if .1 < float(visited.mean()) < .985:
            pixels[visited, 3] = 0
    mask = pixels[:, :, 3] > .5
    edges = {}
    for y, x in np.argwhere(mask):
        x, y = int(x), int(y)
        for present, a, b in (
            (y > 0 and mask[y-1, x], (x, y), (x+1, y)),
            (x < w-1 and mask[y, x+1], (x+1, y), (x+1, y+1)),
            (y < h-1 and mask[y+1, x], (x+1, y+1), (x, y+1)),
            (x > 0 and mask[y, x-1], (x, y+1), (x, y))):
            if not present:
                edges.setdefault(a, []).append(b)
    contour, largest = [], 0
    while edges:
        start = next(iter(edges))
        vertex, loop = start, []
        while vertex in edges:
            loop.append(vertex)
            targets = edges[vertex]
            following = targets.pop()
            if not targets:
                del edges[vertex]
            vertex = following
            if vertex == start:
                break
        area = abs(sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(loop, loop[1:]+loop[:1])))
        if area > largest:
            largest, contour = area, loop
    preview = bpy.data.images.new('Fabric generation preview', width=w, height=h, alpha=True)
    preview.pixels.foreach_set(pixels.ravel())
    preview.update()
    bpy.data.images.remove(source)
    stride = max(1, len(contour)//384)
    GENERATION_PREVIEW = {'image': preview, 'texture': None, 'visible': True,
                          'contour': [(x/w, y/h) for x, y in contour[::stride]]}


def restore_references(items):
    global IMAGES
    IMAGES = []
    owners = {message_id(message) for message in MESSAGES}
    for image in items:
        path = Path(image.get('path', ''))
        if not path.is_relative_to(STORE) or not path.is_file():
            continue
        key = uuid.uuid4().hex
        preview = PREVIEWS.load(key, str(path), 'IMAGE')
        links = [owner for owner in image.get('message_ids') or [] if owner in owners]
        IMAGES.append({'key': key, 'path': str(path), 'icon': preview.icon_id,
                       'name': image.get('name', 'Reference'),
                       'sha256': image.get('sha256') or hashlib.sha256(path.read_bytes()).hexdigest(),
                       'message_ids': [] if image.get('board_only') else (links or [legacy_image_owner(image)]),
                       'board_only': bool(image.get('board_only')), 'notes': image.get('notes', '')})


def pump():
    global AUTOSAVE_AT
    try:
        from . import wk_bridge
        wk_bridge.pump()
        ensure_chat_workspace()
        sync_sidebar_width()
        from . import autosave
        if AUTOSAVE_AT:
            AUTOSAVE_AT = 0
            autosave.mark_scene(bpy.context.scene)
        if not bpy.app.background and not autosave.close_tick():
            autosave.tick()
            from . import scene_cache
            scene_cache.tick()
    except Exception:
        traceback.print_exc()
    return 0.12


def coding_items(self, context):
    return [('codex', 'Codex', 'Use the installed Codex CLI and its existing sign-in'),
            ('claude', 'Claude Code', 'Use the installed Claude Code CLI and its existing sign-in')]


def activity_text_get(_self):
    return '\n\n'.join(('✓ ' if step.get('done') else '• ') + step['text']
                         for step in reversed(STEPS[-40:])) or STATUS


def activity_text_set(_self, _value):
    pass  # Selection is editable natively; the work log remains owned by cloud events.


class FABRIC_OT_close(Operator):
    bl_idname = 'fabric.close'
    bl_label = 'Close Fabric3D'

    def execute(self, context):
        from . import autosave
        autosave.begin_close()
        return {'FINISHED'}


class FABRIC_OT_copy_activity(Operator):
    bl_idname = 'fabric.copy_activity'
    bl_label = 'Copy work updates'

    def execute(self, context):
        context.window_manager.clipboard = activity_text_get(settings())
        return {'FINISHED'}


def update_simple_lighting(cfg, context):
    from .simple import center_space
    space = center_space(context)
    if space:
        if hasattr(space.shading, 'studiolight_intensity'):
            space.shading.studiolight_intensity = cfg.simple_intensity / 100
        space.shading.color_type = 'MATERIAL' if cfg.simple_textures else 'SINGLE'
    redraw()


class FabricSettings(PropertyGroup):
    account_plan: EnumProperty(name='Plan',items=account_preferences.plan_items,options={'SKIP_SAVE'})
    account_pack: EnumProperty(name='Credits',items=account_preferences.pack_items,options={'SKIP_SAVE'})
    account_purchase_purpose: EnumProperty(name='Use',items=[('personal','Personal','Personal use'),('business','Business','Business use')],default='personal',options={'SKIP_SAVE'})
    account_checkout_display: EnumProperty(name='Checkout',items=[('browser','Browser','Pay in your browser'),('qr','Scan to pay','Pay with Apple Pay, Google Pay or card on your phone')],default='browser',options={'SKIP_SAVE'})
    account_training: BoolProperty(name='Conversation training',get=account_preferences.training_get,set=account_preferences.training_set,options={'SKIP_SAVE'})
    account_email: StringProperty(name='Email',get=account_preferences.email_get,set=account_preferences.email_set,options={'SKIP_SAVE'},maxlen=320)
    account_password: StringProperty(name='Password',subtype='PASSWORD',get=account_preferences.password_get,set=account_preferences.password_set,options={'SKIP_SAVE'},maxlen=1024)
    cloud_url: StringProperty(name='Cloud URL', default='https://akatary.com/fabric3d')
    show_properties_tabs: BoolProperty(name='Show Properties controls', default=False)
    embedded_renderer: BoolProperty(default=False, options={'HIDDEN', 'SKIP_SAVE'})
    right_panel_width: FloatProperty(default=0, min=0, max=2000)
    panel_defaults_version: IntProperty(default=0)
    view_mode: EnumProperty(name='View', items=[('BLENDER', 'Blender', ''), ('SIMPLE', 'Simple', '')], default='BLENDER')
    paper_palette: EnumProperty(name='Paper color', items=paper_palette_items, default=0, update=paper_palette_changed)
    simple_shading: StringProperty(default='STUDIO')
    simple_intensity: IntProperty(default=100, min=0, max=200, update=lambda self,ctx: update_simple_lighting(self,ctx))
    simple_textures: BoolProperty(default=True, update=lambda self,ctx: update_simple_lighting(self,ctx))
    simple_viewer: EnumProperty(name='Viewer', items=[('SCENE', '3D Editor', ''), ('STORYBOARD', 'Storyboard', ''), ('ANIMATION', 'Animation', '')], default='SCENE')
    conversation_search: StringProperty(name='Search conversations', options={'TEXTEDIT_UPDATE', 'SKIP_SAVE'})
    usage_summary: StringProperty(name='Usage', options={'SKIP_SAVE'})
    activity_text: StringProperty(name='Work updates', get=activity_text_get, set=activity_text_set, maxlen=64000, options={'SKIP_SAVE'})
    prompt: StringProperty(name='Message', description='Ask Fabric to create or edit the open scene', maxlen=16000, options={'TEXTEDIT_UPDATE'})
    prompt_caret: IntProperty(default=0, options={'HIDDEN', 'SKIP_SAVE'})
    answer: StringProperty(name='Answer')
    coding_agent: EnumProperty(name='Coding agent', items=coding_items)
    model: StringProperty(name='Model', default='gpt-6-sol')
    effort: EnumProperty(name='Reasoning', items=[(v, n, '') for v, n in [('low', 'Low'), ('medium', 'Medium'), ('high', 'High'), ('xhigh', 'Extra high')]], default='high')
    dark: BoolProperty(name='Dark appearance', default=True,update=paper_palette_changed)
    dev_mode: BoolProperty(name='Developer mode', default=False)
    thoughts_open: BoolProperty(name='Keep activity open', default=False)
    activity_panel_height: IntProperty(default=82, min=70, max=360, options={'HIDDEN', 'SKIP_SAVE'})
    reference_policy: EnumProperty(name='Reference review', items=[('first', 'Review first reference', ''), ('always', 'Always review', ''), ('never', 'Continue automatically', '')], default='first')


class FABRIC_OT_send(Operator):
    bl_idname = 'fabric.send'
    bl_label = 'Send to Fabric'
    bl_description = 'Send your message or answer using the selected coding agent'

    def execute(self, context):
        from .ui_commands import UNAVAILABLE
        self.report({'WARNING'}, UNAVAILABLE)
        return {'CANCELLED'}


class FABRIC_OT_choose_answer(Operator):
    bl_idname = 'fabric.choose_answer'
    bl_label = 'Select answer'
    value: StringProperty()

    def execute(self, context):
        settings().answer = self.value
        redraw()
        return {'FINISHED'}


class FABRIC_OT_reply(Operator):
    bl_idname = 'fabric.reply'
    bl_label = 'Reply to Fabric'
    value: StringProperty()

    def execute(self, context):
        if not QUESTION:
            return {'CANCELLED'}
        settings().answer = self.value
        return bpy.ops.fabric.send()


class FABRIC_OT_coding_agent(Operator):
    bl_idname = 'fabric.coding_agent'
    bl_label = 'Use coding agent'
    value: StringProperty(default='codex')

    def execute(self, context):
        settings().coding_agent = self.value
        persist()
        return {'FINISHED'}


class FABRIC_MT_coding_agent(Menu):
    bl_label = 'Coding agent'

    def draw(self, context):
        self.layout.operator('fabric.coding_agent', text='Codex', icon='CHECKMARK').value = 'codex'
        row = self.layout.row()
        row.enabled = False
        row.label(text='Claude Code · Not connected')
        self.layout.separator()
        self.layout.prop(settings(), 'model')
        self.layout.prop(settings(), 'effort')


class FABRIC_OT_stop(Operator):
    bl_idname = 'fabric.stop'
    bl_label = 'Stop Fabric'

    def execute(self, context):
        global BUSY, QUESTION, STATUS, SESSION
        if SESSION:
            SESSION.stop()
            SESSION = None
        clear_generation_preview()
        BUSY = False
        QUESTION = None
        STATUS = 'Stopped'
        persist()
        redraw()
        return {'FINISHED'}


class FABRIC_OT_copy(Operator):
    bl_idname = 'fabric.copy_message'
    bl_label = 'Copy message'
    index: StringProperty()

    def execute(self, context):
        try:
            text = MESSAGES[int(self.index)]['text']
        except (ValueError, IndexError):
            return {'CANCELLED'}
        context.window_manager.clipboard = text
        self.report({'INFO'}, 'Message copied')
        return {'FINISHED'}


def park_waiting_conversation():
    """A cloud question can wait while another conversation is open."""
    global SESSION, QUESTION, BUSY
    if not BUSY:return
    if not QUESTION:raise RuntimeError('Stop the active request before switching conversations.')
    identity = bpy.context.scene.get('fabric_simple_id')
    if not identity:raise RuntimeError('The active conversation has no scene identity.')
    PAUSED_CONVERSATIONS[identity] = {
        'session': SESSION, 'question': QUESTION, 'messages': list(MESSAGES),
        'images': list(IMAGES), 'steps': [dict(step) for step in STEPS],
        'focus': dict(FOCUS), 'status': STATUS, 'events': []}
    SESSION = None
    QUESTION = None
    BUSY = False


class FABRIC_OT_conversation_new(Operator):
    bl_idname = 'fabric.conversation_new'
    bl_label = 'New conversation'

    def execute(self, context):
        if BUSY and not QUESTION:
            self.report({'INFO'}, 'Stop the active request before starting another conversation.')
            return {'CANCELLED'}
        persist()
        park_waiting_conversation()
        new_conversation()
        settings().prompt = ''
        from . import view_host
        view_host.publish_conversation()
        return {'FINISHED'}


class FABRIC_OT_conversation_open(Operator):
    bl_idname = 'fabric.conversation_open'
    bl_label = 'Open conversation'
    conversation: StringProperty()

    def execute(self, context):
        global MESSAGES, QUESTION, IMAGES, STATUS, SESSION, BUSY
        if BUSY and not QUESTION:
            self.report({'INFO'}, 'Stop the active request before switching conversations.')
            return {'CANCELLED'}
        text = bpy.data.texts.get(self.conversation)
        if not text or not text.name.startswith('.fabric:'):
            return {'CANCELLED'}
        persist()
        park_waiting_conversation()
        value = json.loads(text.as_string())
        scene = text.get('fabric_scene')
        if isinstance(scene, str):
            scene = bpy.data.scenes.get(scene)
        if scene is not None:
            from . import scene_cache
            scene = scene_cache.ensure(scene)
        if scene is None:
            scene = bpy.data.scenes.new(value.get('scene') or 'Scene')
            text['fabric_scene'] = scene
        context.window.scene = scene
        context.window.scene['fabric_chat'] = text.name
        if not scene.get('fabric_simple_id'):scene['fabric_simple_id'] = text.get('fabric_id') or uuid.uuid4().hex
        MESSAGES = value.get('messages', [])
        settings().coding_agent = value.get('coding_agent', 'codex')
        settings().model = value.get('model', 'gpt-6-sol')
        settings().prompt = ''
        QUESTION = None
        restore_references(value.get('references', []))
        restore_activity(value)
        parked = PAUSED_CONVERSATIONS.pop(scene.get('fabric_simple_id'), None)
        SESSION = None
        BUSY = False
        if parked:
            SESSION, QUESTION = parked['session'], parked['question']
            MESSAGES, IMAGES = parked['messages'], parked['images']
            STEPS[:] = parked['steps']
            FOCUS.update(parked['focus'])
            STATUS = parked['status']
            BUSY = True
            for event in parked['events']:EVENTS.put((SESSION.id,event))
        from . import view_host
        view_host.publish_conversation()
        redraw()
        return {'FINISHED'}


class FABRIC_OT_attach(Operator):
    bl_idname = 'fabric.attach'
    bl_label = 'Attach image or 3D reference'
    filepath: StringProperty(subtype='FILE_PATH')
    filter_glob: StringProperty(default='*.png;*.jpg;*.jpeg;*.webp;*.glb;*.gltf;*.blend', options={'HIDDEN'})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {'RUNNING_MODAL'}

    def execute(self, context):
        path = Path(self.filepath)
        if path.stat().st_size > 50_000_000:
            self.report({'ERROR'}, 'Attachments must be under 50 MB.')
            return {'CANCELLED'}
        ATTACHMENTS.append({'name': path.name, 'data': base64.b64encode(path.read_bytes()).decode()})
        redraw()
        return {'FINISHED'}


class FABRIC_OT_reference_open(Operator):
    bl_idname = 'fabric.reference_open'
    bl_label = 'View reference'
    filepath: StringProperty()

    def execute(self, context):
        # Display in a temporary native Image Editor window; do not replace the
        # 3D viewport or its current editor, and do not launch another Blender.
        image = bpy.data.images.load(self.filepath, check_existing=True)
        bpy.ops.wm.window_new()
        window = context.window_manager.windows[-1]
        area = window.screen.areas[0]
        area.type = 'IMAGE_EDITOR'
        area.spaces.active.image = image
        return {'FINISHED'}


def wrap(layout, text, width):
    import textwrap
    # Approximate pixels per glyph at the current UI scale. Preserve paragraphs
    # and newlines; Blender labels handle Unicode without escaping markup.
    columns = max(15, int(width / (6.8 * bpy.context.preferences.system.ui_scale)))
    for paragraph in str(text).splitlines() or ['']:
        for line in textwrap.wrap(paragraph, width=columns, break_long_words=True) or ['']:
            layout.label(text=line)


def draw_chat_header(layout, context):
    row = layout.row(align=True)
    row.label(text=active_text().name[8:] if active_text() else 'Untitled scene')
    row.separator_spacer()
    row.label(text='Working' if BUSY and not QUESTION else STATUS)


class FABRIC_PT_transcript(Panel):
    bl_label = 'Chat'
    bl_space_type = 'PROPERTIES'
    bl_region_type = 'WINDOW'
    bl_context = 'fabric'
    bl_options = {'HIDE_HEADER'}

    @classmethod
    def poll(cls, context):
        return not settings().embedded_renderer

    def draw(self, context):
        col = self.layout.column()
        col.use_property_split = False
        width = context.region.width - 30
        if simple_view():
            col.label(text='CONVERSATION')
            col.separator(type='LINE')
        if not MESSAGES:
            col.separator(factor=.8 if simple_view() else 1.5)
            wrap(col, 'Describe what you want to make, or attach an image or 3D file.', width)
        for index, message in enumerate(MESSAGES):
            row = col.row(align=True)
            row.label(text=message['role'])
            row.separator_spacer()
            copy = row.row(align=True)
            copy.alignment = 'RIGHT'
            copy.ui_units_x = 1.4
            copy.scale_y = 1.2
            copy.operator('fabric.copy_message', text='', icon='COPYDOWN', emboss=False).index = str(index)
            wrap(col, message['text'], width)
            for image in images_for_message(message):
                col.template_icon(icon_value=image['icon'], scale=max(4, width / (20*context.preferences.system.ui_scale)))
                row = col.row()
                row.label(text=image['name'])
                row.operator('fabric.reference_open', text='', icon='FULLSCREEN_ENTER', emboss=False).filepath = image['path']
            col.separator(factor=1.4)


class FABRIC_HT_composer(Header):
    bl_space_type = 'PROPERTIES'
    bl_region_type = 'FOOTER'

    @classmethod
    def poll(cls, context):
        return context.space_data.context == 'FABRIC'

    def draw(self, context):
        col = self.layout.column(align=False)
        cfg = settings()
        if QUESTION:
            row = col.row()
            row.label(text='Reference ready' if IMAGES else 'Your answer is needed', icon='QUESTION')
            options = QUESTION.get('options') or ['Continue', 'Stop']
            row = col.row(align=False)
            for index, option in enumerate(options[:4]):
                if index == 2:
                    row = col.row(align=False)
                row.operator('fabric.reply' if IMAGES else 'fabric.choose_answer', text=option,
                             icon='CHECKMARK' if IMAGES and index == 0 else 'NONE',
                             depress=cfg.answer == option).value = option
        elif ATTACHMENTS:
            col.label(text=', '.join(item['name'] for item in ATTACHMENTS), icon='IMAGE_DATA')
        elif BUSY:
            col.label(text='Add a note while Fabric works')
        row = col.row()
        row.textbox(cfg, 'prompt', initial_visible_lines=3 if simple_view() else 2, placeholder='Or write your own answer…' if QUESTION else ('Describe a scene or paste an image…' if simple_view() else 'Describe a scene, or ask for a change…'))
        row = col.row(align=True)
        row.scale_y = 1.35
        left = row.row(align=True)
        left.alignment = 'LEFT'
        left.ui_units_x = 8 if simple_view() else 5.2
        left.emboss = 'NONE'
        left.operator('fabric.attach', text='Attach' if simple_view() else '', icon='FABRIC_ATTACH', emboss=False)
        left.menu('FABRIC_MT_coding_agent', text='Codex' if cfg.coding_agent == 'codex' else 'Claude Code')
        row.separator_spacer()
        actions = row.row(align=True)
        actions.ui_units_x = 4.5 if QUESTION else (2.7 if BUSY else 1.35)
        if BUSY:
            actions.operator('fabric.stop', text='', icon='FABRIC_STOP', emboss=False)
        send = actions.row(align=True)
        send.enabled = bool(cfg.prompt.strip() or QUESTION)
        send.operator('fabric.send', text='Continue' if QUESTION else '', icon='TRIA_UP')


def simple_view(screen=None):
    screen = screen or bpy.context.screen
    return bool(screen and screen.name.startswith('.Fabric Simple'))


def view_state(screen):
    area = max((a for a in screen.areas if a.type == 'VIEW_3D' or
                (a.type == 'FABRIC' and a.spaces.active.role == 'STORYBOARD')),
               key=lambda a: a.width*a.height, default=None)
    space = next((space for space in area.spaces if space.type == 'VIEW_3D'), None) if area else None
    if space and space.region_3d:
        region = space.region_3d
        return (region.view_location.copy(), region.view_rotation.copy(),
                region.view_distance, region.view_perspective, space.shading.type)


def restore_view_state(screen, state):
    if not state:
        return
    area = max((a for a in screen.areas if a.type == 'VIEW_3D' or
                (a.type == 'FABRIC' and a.spaces.active.role == 'STORYBOARD')),
               key=lambda a: a.width*a.height, default=None)
    space = next((space for space in area.spaces if space.type == 'VIEW_3D'), None) if area else None
    if space and space.region_3d:
        region = space.region_3d
        region.view_location, region.view_rotation = state[:2]
        region.view_distance, region.view_perspective = state[2:4]
        space.shading.type = state[4]


class FABRIC_OT_view_mode(Operator):
    bl_idname = 'fabric.view_mode'
    bl_label = 'Switch Fabric view'
    bl_description = 'Switch views while keeping the open scene and conversation'
    mode: EnumProperty(items=[('SIMPLE', 'Simple', ''), ('BLENDER', 'Blender', '')])

    def execute(self, context):
        global VIEW_SWITCH_PENDING
        if VIEW_SWITCH_PENDING:
            return {'CANCELLED'}
        mode = self.mode
        if mode == 'SIMPLE':
            from . import view_host
            if not view_host.available():
                self.report({'ERROR'}, 'The shared Fabric renderer is required for Simple view.')
                return {'CANCELLED'}
            return {'FINISHED'} if view_host.show_simple() else {'CANCELLED'}
        from . import wk_bridge
        if wk_bridge.STARTED and not simple_view(context.screen):
            settings().view_mode = 'BLENDER'
            save_preferences()
            wk_bridge.show(False)
            return {'FINISHED'}
        window, source = context.window, context.screen
        valid = lambda screen: screen and len(screen.areas) == 4 and any(a.type == 'FABRIC' and a.spaces.active.role == 'SCENE_HEADER' for a in screen.areas)
        if simple_view(source) == (self.mode == 'SIMPLE') and (self.mode == 'BLENDER' or valid(source)):
            return {'FINISHED'}
        state = view_state(source)
        full = bpy.data.screens.get(source.get('fabric_full_screen', '')) if simple_view(source) else source
        if full is None:
            self.report({'ERROR'}, 'The saved Blender layout is unavailable.')
            return {'CANCELLED'}
        if self.mode == 'SIMPLE':
            target = bpy.data.screens.get(full.get('fabric_simple_screen', ''))
            if not valid(target):
                name = '.Fabric Simple-' + uuid.uuid4().hex[:12]
                if 'FINISHED' not in bpy.ops.screen.fabric_simple_layout(name=name):
                    return {'CANCELLED'}
                target = bpy.data.screens[name]
                full['fabric_simple_screen'] = target.name
                target['fabric_full_screen'] = full.name
                for area in target.areas:
                    space = area.spaces.active
                    if area.type == 'VIEW_3D':
                        space.show_region_header = True
                        space.show_region_toolbar = False
                        space.show_region_ui = False
                        space.show_region_tool_header = False
                        space.overlay.show_extras = False
                        space.overlay.show_text = False
                        space.overlay.show_floor = False
                        space.overlay.show_axis_x = False
                        space.overlay.show_axis_y = False
                        space.show_gizmo = True
                    elif area.type == 'PROPERTIES':
                        space.show_properties_fabric = True
                        space.show_region_header = False
                    elif area.type == 'FABRIC':
                        space.show_region_header = False
            target.show_statusbar = False
        else:
            target = full
        restore_view_state(target, state)
        VIEW_SWITCH_PENDING = target.name
        window.screen = target
        deadline = time.monotonic() + 10
        def finish():
            global VIEW_SWITCH_PENDING, WORKSPACE
            if window.screen != target:
                if time.monotonic() < deadline:
                    return .05
                VIEW_SWITCH_PENDING = None
                return None
            WORKSPACE = None
            ensure_chat_workspace(force=True)
            if WORKSPACE_PENDING is not None and time.monotonic() < deadline:
                return .05
            settings().view_mode = mode
            if mode == 'SIMPLE':
                bpy.ops.fabric.simple_viewer(view=settings().simple_viewer)
            VIEW_SWITCH_PENDING = None
            save_preferences()
            redraw()
            return None
        bpy.app.timers.register(finish, first_interval=.05)
        return {'FINISHED'}


class FABRIC_MT_conversations(Menu):
    bl_label = 'Conversations'

    def draw(self, context):
        layout = self.layout
        for text in bpy.data.texts:
            if text.name.startswith('.fabric:'):
                layout.operator('fabric.conversation_open', text=text.name[8:],
                                icon='COMMUNITY').conversation = text.name
        layout.separator()
        layout.operator('fabric.conversation_new', icon='ADD')


class FABRIC_MT_simple_config(Menu):
    bl_label = 'Config'

    def draw(self, context):
        self.layout.operator('screen.userpref_show', text='Settings', icon='PREFERENCES')
        self.layout.menu('TOPBAR_MT_file', text='File')
        self.layout.menu('TOPBAR_MT_render', text='Render')


class FABRIC_HT_titlebar(Header):
    bl_space_type = 'TOPBAR'
    bl_region_type = 'FOOTER'

    @classmethod
    def poll(cls, context):
        from . import wk_bridge
        return not wk_bridge.available()

    def draw(self, context):
        # Header classes have no Python poll hook (unlike Panels). Guard draw
        # itself so the obsolete native titlebar cannot show beneath WebKit.
        from . import wk_bridge
        if wk_bridge.available():
            return
        layout = self.layout
        row = layout.row(align=False)
        row.scale_y = 1.35
        row.emboss = 'NONE'
        document = row.row(align=True)
        document.alignment = 'LEFT'
        document.ui_units_x = 10
        filename = Path(bpy.data.filepath).name if bpy.data.filepath else 'Untitled'
        if len(filename) > 26:
            filename = filename[:23] + '…'
        document.label(text=('• ' if bpy.data.is_dirty else '') + filename, icon_value=logo_icon())
        row.separator(factor=1.5)
        mode = row.row(align=True)
        mode.emboss = 'NONE'
        mode.alignment = 'LEFT'
        mode.operator('fabric.view_mode', text='Simple', depress=simple_view(), emboss=simple_view()).mode = 'SIMPLE'
        mode.operator('fabric.view_mode', text='Blender', depress=not simple_view(), emboss=not simple_view()).mode = 'BLENDER'
        row.separator_spacer()
        if not simple_view():
            scene = row.row(align=True)
            scene.ui_units_x = 10
            scene.emboss = 'NORMAL'
            scene.template_ID(context.window, 'scene', new='scene.new', unlink='scene.delete')
            row.separator(factor=1.5)
            layers = row.row(align=True)
            layers.ui_units_x = 10
            layers.emboss = 'NORMAL'
            layers.template_search(context.window, 'view_layer', context.scene, 'view_layers',
                                   new='scene.view_layer_add', unlink='scene.view_layer_remove')
        row.separator(factor=1.5)
        draw_header_actions(row, context)
        row.separator(factor=1.5)
        # The native titlebar layout reserves AppKit's window buttons outside this row.


def draw_header_actions(layout, context):
    row = layout.row(align=False)
    row.scale_x = 1.3
    row.emboss = 'NONE'
    row.menu('TOPBAR_MT_file_import', text='', icon='IMPORT')
    row.menu('TOPBAR_MT_file_export', text='', icon='EXPORT')
    row.operator('fabric.theme_toggle', text='', icon='LIGHT_SUN')
    if settings().dev_mode:
        row.popover(panel='FABRIC_PT_diagnostics', text='', icon='INFO')


def draw_outliner_actions(self, context):
    pass  # Drawn directly in the native Outliner header.


def set_color(target, name, color):
    if hasattr(target, name):
        try:
            old = getattr(target, name)
            setattr(target, name, tuple(color[:len(old)]))
        except (AttributeError, TypeError, ValueError):
            pass


def apply_theme(dark):
    global LAST_THEME
    if LAST_THEME != dark:
        preset = Path(bpy.utils.system_resource('SCRIPTS')) / 'presets/interface_theme' / ('Blender_Dark.xml' if dark else 'Blender_Light.xml')
        if preset.is_file():
            bpy.ops.script.execute_preset(filepath=str(preset), menu_idname='USERPREF_MT_interface_theme_presets')
    theme = bpy.context.preferences.themes[0]
    rgb = lambda value: tuple(int(value[i:i+2], 16) / 255 for i in (0, 2, 4))
    paper = rgb('2b2b2b' if dark else 'f0efe9')
    ink = rgb('f0f0f0' if dark else '1c1c1e')
    control = tuple(v*.03 + bg*.97 for v,bg in zip(ink,paper))
    palettes = {
        'Sky': ('d9ecff','c7def5','2d5b84','17384f','3c5f79','24323d','31414f','a5cde9','e1edf7','c1d4e2'),
        'Lemon': ('fff6cc','ebe2b6','7d6625','4e4210','786833','363126','464030','dac781','f5edcf','ddd2ac'),
        'Mint': ('ddf4e5','c8e1d1','2f6a4f','1f4c38','44745f','25372c','33483b','9acfb0','e1f1e6','c1d8ca'),
        'Rose': ('ffe1dc','eccbc6','8b4d47','5f3431','8a5854','3d2d2b','503c39','e4b0aa','f7e6e2','e2c8c3'),
        'Stone': ('dedede','c9c9c9','4b4b4b','2f2f2f','555555','2c2c2c','3b3b3b','d0d0d0','f0f0f0','c9c9c9')}
    palette = palettes.get(settings().paper_palette)
    if palette:
        offset = 5 if dark else 0
        paper, ink = rgb(palette[offset]), rgb(palette[offset+3])
        control = tuple(v*.03 + bg*.97 for v,bg in zip(ink,paper))
    line = tuple(v*.12 + bg*.88 for v,bg in zip(ink,paper))
    selected = tuple(v*.14 + bg*.86 for v,bg in zip(rgb('d6d6d2' if dark else '3e3e40'),paper))
    for prop in theme.bl_rna.properties:
        section = getattr(theme, prop.identifier, None)
        if not hasattr(section, 'space'):
            continue
        space = section.space
        for name in ('back', 'header', 'button', 'list'):
            set_color(space, name, (*paper, 1))
        for name in ('title', 'text', 'text_hi', 'header_text', 'header_text_hi', 'button_title', 'button_text', 'button_text_hi', 'list_title', 'list_text', 'list_text_hi'):
            set_color(space, name, (*ink, 1))
        if hasattr(space, 'gradients'):
            space.gradients.background_type = 'SINGLE_COLOR'
            for name in ('high_gradient', 'gradient'):
                set_color(space.gradients, name, (*paper, 1))
        if hasattr(space, 'panelcolors'):
            for name in ('back', 'header', 'sub_back'):
                set_color(space.panelcolors, name, (*paper, 1))
    for name, color in (('panel_header', control), ('panel_back', paper),
                        ('panel_sub_back', control), ('panel_title', ink),
                        ('panel_text', ink), ('panel_outline', line)):
        set_color(theme.user_interface, name, (*color, 1))
    for prop in theme.user_interface.bl_rna.properties:
        widget = getattr(theme.user_interface, prop.identifier, None)
        if hasattr(widget, 'roundness'):
            widget.roundness = 0
            for name, color in [('inner', control), ('inner_sel', selected), ('outline', line), ('outline_sel', line),
                                ('text', ink), ('text_sel', ink), ('item', ink)]:
                set_color(widget, name, (*color, 1))
            if hasattr(widget, 'show_shaded'):
                widget.show_shaded = False
    set_color(theme.user_interface.wcol_menu_back, 'inner', (*paper, 1))
    set_color(theme.user_interface.wcol_menu_back, 'outline', (*line, 1))
    menu_item = theme.user_interface.wcol_menu_item
    set_color(menu_item, 'inner', (*paper, 0))
    set_color(menu_item, 'inner_sel', (*selected, 1))
    set_color(menu_item, 'outline', (*paper, 0))
    set_color(menu_item, 'outline_sel', (*selected, 0))
    # Muted semantic colors from the mockup, with all other Blender categories
    # continuing to use their native theme roles.
    for name, value in (("icon_object", 'c29161' if dark else '935823'),
                        ("icon_modifier", '7a9cce' if dark else '3f66a2'),
                        ("icon_shading", 'c77985' if dark else 'a3505b')):
        set_color(theme.user_interface, name, (*rgb(value), 1))
    for name, value in (("axis_x", 'd86577'), ("axis_y", '95b449'), ("axis_z", '5a99db')):
        set_color(theme.user_interface, name, (*rgb(value), 1))
    toolbar = theme.user_interface.wcol_toolbar_item
    for name in ('inner', 'outline'):
        set_color(toolbar, name, (*paper, 1))
    set_color(toolbar, 'inner_sel', (*control, 1))
    set_color(theme.user_interface, 'editor_border', (*line, 1))
    set_color(theme.user_interface, 'editor_outline', (*line, 1))
    set_color(theme.user_interface, 'editor_outline_active', (*line, 1))
    theme.user_interface.icon_border_intensity = 0
    theme.user_interface.icon_alpha = 1
    theme.user_interface.icon_saturation = 1
    for ui_style in bpy.context.preferences.ui_styles:
        ui_style.widget.points = 11
        ui_style.panel_title.points = 11
        ui_style.tooltip.points = 11
    set_color(theme.user_interface, 'icon_scene', (*ink, 1))
    for name in ('active_object', 'selected_object'):
        set_color(theme.outliner, name, (*rgb('cba16e' if dark else '925219'), 1))
    set_color(theme.view_3d, 'grid', (*rgb('4e4e4e' if dark else 'b5b6b0'), 1))
    set_color(theme.user_interface, 'widget_emboss', (*line, 0))
    theme.user_interface.panel_roundness = 0
    set_color(theme.regions.sidebars, 'back', (*paper, 0))
    set_color(theme.regions.sidebars, 'tab_back', (*paper, 0))
    bpy.context.preferences.system.use_region_overlap = True
    set_color(theme.outliner, 'selected_highlight', (*selected, 1))
    set_color(theme.outliner, 'active', (*selected, 1))
    set_color(theme.topbar.space, 'header', (*paper, 1))
    LAST_THEME = dark
    system_font = Path('/System/Library/Fonts/SFNS.ttf')
    if system_font.exists() and bpy.context.preferences.view.font_path_ui != str(system_font):
        bpy.context.preferences.view.font_path_ui = str(system_font)
    redraw()


def set_appearance(paper,dark):
    """Commit paper and appearance together, then repaint once."""
    global THEME_UPDATING
    THEME_UPDATING=True
    try:
        settings().paper_palette=paper
        settings().dark=bool(dark)
    finally:THEME_UPDATING=False
    apply_theme(settings().dark)
    save_preferences()
    return {'paper':settings().paper_palette,'dark':settings().dark}


class FABRIC_OT_theme_toggle(Operator):
    bl_idname = 'fabric.theme_toggle'
    bl_label = 'Toggle Fabric appearance'

    def execute(self, context):
        set_appearance(settings().paper_palette,not settings().dark)
        return {'FINISHED'}


def save_preferences():
    STORE.mkdir(parents=True, exist_ok=True)
    cfg = settings()
    values = {key: getattr(cfg, key) for key in ('dark', 'dev_mode', 'coding_agent', 'model', 'effort', 'reference_policy', 'thoughts_open', 'view_mode', 'simple_viewer', 'paper_palette', 'right_panel_width', 'panel_defaults_version', 'cloud_url')}
    path = STORE / 'preferences.json'
    path.write_text(json.dumps(values))
    os.chmod(path, 0o600)


class FABRIC_OT_save_preferences(Operator):
    bl_idname = 'fabric.save_preferences'
    bl_label = 'Save Fabric settings'

    def execute(self, context):
        from . import cloud_connection
        try:cloud_connection.configure(settings().cloud_url)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        save_preferences()
        apply_theme(settings().dark)
        return {'FINISHED'}


class FABRIC_OT_cloud_recheck(Operator):
    bl_idname = 'fabric.cloud_recheck'
    bl_label = 'Check cloud connection'

    def execute(self, context):
        from . import cloud_connection
        try:cloud_connection.configure(settings().cloud_url)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        cloud_connection.status(recheck=True)
        return {'FINISHED'}


class FABRIC_OT_account(Operator):
    bl_idname='fabric.account'
    bl_label='Account, usage and privacy'

    def execute(self,context):
        context.preferences.active_section='ACCOUNT'
        if not context.area or context.area.type!='PREFERENCES':bpy.ops.screen.userpref_show('INVOKE_DEFAULT')
        return {'FINISHED'}


class FABRIC_PT_preferences(Panel):
    bl_label = 'Fabric3D'
    bl_space_type = 'PREFERENCES'
    bl_region_type = 'WINDOW'
    bl_context = 'system'

    def draw(self, context):
        col = self.layout.column()
        cfg = settings()
        col.prop(cfg, 'coding_agent')
        col.prop(cfg, 'model')
        col.prop(cfg, 'effort')
        col.prop(cfg, 'reference_policy')
        col.prop(cfg, 'dark')
        col.label(text='Paper color')
        colors = col.grid_flow(columns=3, even_columns=True, align=True)
        for name in PAPER_COLORS:
            colors.prop_enum(cfg, 'paper_palette', name, text=name)
        from . import cloud_connection
        status = cloud_connection.status()
        col.separator()
        col.label(text=status['label'], icon='WORLD')
        col.label(text=status.get('detail', ''))
        for name in ('codex', 'claude'):
            path = cloud_connection.find_cli(name)
            col.label(text=(name.title() + ': ' + (path or 'not installed')))
        col.prop(cfg, 'cloud_url')
        col.label(text='Individual guest/account credentials are kept in the OS credential store.')
        col.operator('fabric.account')
        col.operator('fabric.cloud_recheck')
        col.operator('fabric.save_preferences')


class FABRIC_OT_workspace_open(Operator):
    bl_idname = 'fabric.workspace_open'
    bl_label = 'Open Workspace'
    workspace: StringProperty()
    def execute(self, context):
        workspace = bpy.data.workspaces.get(self.workspace)
        if workspace:
            context.window.workspace = workspace
            ensure_chat_workspace(force=True)
            return {'FINISHED'}
        return {'CANCELLED'}


class FABRIC_MT_workspaces(Menu):
    bl_label = 'All Workspaces'
    def draw(self, context):
        for workspace in bpy.data.workspaces:
            self.layout.operator('fabric.workspace_open', text=workspace.name,
                icon='CHECKMARK' if workspace == context.workspace else 'NONE').workspace = workspace.name
        self.layout.separator()
        self.layout.operator('workspace.add', text='New Workspace…')


class FABRIC_PT_scene_controls(Panel):
    bl_label = 'Scene and View Layer'
    bl_space_type = 'TOPBAR'
    bl_region_type = 'HEADER'
    bl_ui_units_x = 22
    def draw(self, context):
        self.layout.template_ID(context.window, 'scene', new='scene.new', unlink='scene.delete')
        self.layout.template_search(context.window, 'view_layer', context.scene, 'view_layers',
                                    new='scene.view_layer_add', unlink='scene.view_layer_remove')


class FABRIC_PT_view_controls(Panel):
    bl_label = 'Viewport Controls'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'HEADER'
    bl_ui_units_x = 18
    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.use_property_decorate = False
        col = layout.column()
        col.prop(context.scene.transform_orientation_slots[0], 'type', text='Orientation')
        col.prop(context.tool_settings, 'transform_pivot_point', text='Pivot')
        row = col.row(align=True)
        row.prop(context.tool_settings, 'use_snap', text='Snapping')
        row.popover(panel='VIEW3D_PT_snapping', text='', icon='TRIA_DOWN')
        col.prop(context.tool_settings, 'use_proportional_edit_objects', text='Proportional Editing')
        col.separator(factor=.7)
        row = col.row(align=True)
        row.prop(context.space_data.overlay, 'show_overlays', text='Overlays')
        row.popover(panel='VIEW3D_PT_overlay', text='', icon='TRIA_DOWN')
        row = col.row(align=True)
        row.prop(context.space_data, 'show_gizmo', text='Gizmos')
        row.popover(panel='VIEW3D_PT_gizmo_display', text='', icon='TRIA_DOWN')
        col.prop(context.space_data.shading, 'show_xray', text='X-Ray')
        row = col.row(align=True)
        row.prop(context.space_data.shading, 'type', expand=True, icon_only=True)
        row.popover(panel='VIEW3D_PT_shading', text='', icon='TRIA_DOWN')


class FABRIC_PT_layer_search(Panel):
    bl_label = 'Search Layers'
    bl_space_type = 'OUTLINER'
    bl_region_type = 'HEADER'
    bl_ui_units_x = 18
    def draw(self, context):
        self.layout.prop(context.space_data, 'filter_text', text='', icon='VIEWZOOM')
        self.layout.popover(panel='OUTLINER_PT_filter', text='Filters and Visibility')
        self.layout.operator('outliner.collection_new', text='New Collection', icon='OUTLINER_COLLECTION').nested = True


class FABRIC_OT_sculpt(Operator):
    bl_idname = 'fabric.sculpt'
    bl_label = 'Sculpt'
    @classmethod
    def poll(cls, context):
        return context.object is not None and context.object.type == 'MESH'
    def execute(self, context):
        bpy.ops.object.mode_set(mode='SCULPT')
        return {'FINISHED'}


class FABRIC_MT_view_tools(Menu):
    bl_label = 'All Viewport Tools'
    def draw(self, context):
        from bl_ui.space_toolsystem_toolbar import VIEW3D_PT_tools_active
        for group in VIEW3D_PT_tools_active.tools_from_context(context):
            for item in (group if isinstance(group, tuple) else (group,)):
                if item is not None:
                    self.layout.operator('wm.tool_set_by_id', text=item.label).name = item.idname


def draw_object_tools(layout, context):
    layout.ui_units_x = 1.7
    col = layout.column(align=True)
    col.ui_units_x = 1.7
    col.scale_y = 1.7
    active = context.workspace.tools.from_space_view3d_mode('OBJECT', create=False)
    active = active.idname if active else ''
    for name, icon in (('builtin.select_box', 'RESTRICT_SELECT_OFF'), ('builtin.cursor', 'PIVOT_CURSOR'),
                       ('builtin.move', 'FABRIC_MOVE'), ('builtin.rotate', 'FABRIC_ROTATE'),
                       ('builtin.scale', 'FABRIC_SCALE')):
        col.operator('wm.tool_set_by_id', text='', icon=icon, depress=active == name).name = name
    col.operator('fabric.sculpt', text='', icon='BRUSH_DATA')
    row = layout.row()
    row.alignment = 'CENTER'
    row.emboss = 'NONE'
    row.menu('FABRIC_MT_view_tools', text='', icon='TRIA_DOWN')


def sync_sidebar_width():
    """Carry the user's column width between native workspace screens."""
    global SIDEBAR_SCREEN, SIDEBAR_SETTLE, SIDEBAR_CANDIDATE
    if bpy.app.background or not bpy.context.window:
        return
    from . import wk_bridge
    window = bpy.context.window
    if simple_view(window.screen):return
    props = next((area for area in window.screen.areas if area.type == 'PROPERTIES'), None)
    if not props or props.width < 100:return
    state = wk_bridge.window_state()
    if not state:return
    ratio = state['pixel_scale']
    cfg = settings()
    identity = window.screen.as_pointer()
    content = next((region for region in props.regions if region.type == 'WINDOW'), None)
    border = props.width - content.width if content and content.width > 0 else 4 * ratio
    width = props.width / ratio
    if identity != SIDEBAR_SCREEN:
        SIDEBAR_SCREEN = identity
        SIDEBAR_SETTLE = 4
        SIDEBAR_CANDIDATE = None
        if cfg.panel_defaults_version < 2:
            if cfg.right_panel_width <= 0 or abs(cfg.right_panel_width-350)<12:cfg.right_panel_width=440+border/ratio
            cfg.panel_defaults_version=2
            save_preferences()
        if cfg.right_panel_width > 0:
            desired = max(100, round(cfg.right_panel_width * ratio))
            with bpy.context.temp_override(window=window, area=props):
                bpy.ops.buttons.fabric_width(width=desired)
        return
    if SIDEBAR_SETTLE:
        SIDEBAR_SETTLE -= 1
        return
    # Save only after a resize has settled, avoiding writes during every drag event.
    if SIDEBAR_CANDIDATE != width:
        SIDEBAR_CANDIDATE = width
        return
    if abs(cfg.right_panel_width - width) > 1:
        cfg.right_panel_width = width
        save_preferences()


def ensure_chat_workspace(force=False):
    global WORKSPACE, WORKSPACE_PENDING
    if bpy.app.background or not bpy.context.window:
        return
    window = bpy.context.window
    key = window.workspace.as_pointer()
    if key == WORKSPACE and not force and WORKSPACE_PENDING is None:
        return
    screen = window.screen
    if not screen.get('fabric_grid_defaults_v1'):
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.overlay.show_floor=False
                area.spaces.active.overlay.show_ortho_grid=False
        screen['fabric_grid_defaults_v1']=True
    screen.show_statusbar = False
    if window.workspace.name == 'Layout' and not simple_view(screen) and not screen.get('fabric_native_layout_v1'):
        # One clean replacement, not an incremental split/resize repair. The
        # previous screen remains in the workspace, and no scene data changes.
        target = bpy.data.screens.get(window.workspace.get('fabric_native_screen', ''))
        if not target or not target.get('fabric_native_layout_v1'):
            name = '.Fabric Blender-' + uuid.uuid4().hex[:12]
            if 'FINISHED' not in bpy.ops.screen.fabric_blender_layout(name=name):
                raise RuntimeError('Could not create the native Blender layout')
            target = bpy.data.screens[name]
            target['fabric_native_layout_v1'] = True
            window.workspace['fabric_native_screen'] = target.name
        window.screen = target
        WORKSPACE_PENDING = key
        return
    if window.workspace.name in {'Layout', 'Modeling'} and not screen.get('fabric_playback_v2'):
        timeline = next((a for a in screen.areas if a.type == 'DOPESHEET_EDITOR' and a.ui_type == 'TIMELINE'), None)
        if timeline is None:
            views = [a for a in screen.areas if a.type == 'VIEW_3D']
            if views:
                view = max(views, key=lambda a: a.width*a.height)
                before = {a.as_pointer() for a in screen.areas}
                with bpy.context.temp_override(window=window, area=view):
                    bpy.ops.screen.area_split(direction='HORIZONTAL', factor=.12)
                split = next(a for a in screen.areas if a.as_pointer() not in before)
                timeline = min((view, split), key=lambda a: a.y)
                timeline.type = 'DOPESHEET_EDITOR'
                timeline.ui_type = 'TIMELINE'
                WORKSPACE_PENDING = key
                return
        if timeline:
            views = [a for a in screen.areas if a.type == 'VIEW_3D' and abs(a.x - timeline.x) < 4]
            view = max(views, key=lambda a: a.width*a.height, default=None)
            if view and timeline.y > view.y:
                bpy.ops.screen.fabric_playback_bottom()
                WORKSPACE_PENDING = key
                return
        screen['fabric_playback_v2'] = True
    if window.workspace.name in {'Layout', 'Modeling'} and not screen.get('fabric_closed_panels_v1'):
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                area.spaces.active.show_region_ui = False
                if window.workspace.name == 'Modeling':
                    region = next((r for r in area.regions if r.type == 'WINDOW'), None)
                    with bpy.context.temp_override(window=window, area=area, region=region):
                        if bpy.context.object and bpy.context.object.mode != 'OBJECT' and bpy.ops.object.mode_set.poll():
                            bpy.ops.object.mode_set(mode='OBJECT')
                        bpy.ops.wm.tool_set_by_id(name='builtin.select_box', space_type='VIEW_3D')
        screen['fabric_closed_panels_v1'] = True
    if window.workspace.name in {'Layout', 'Modeling'} and not screen.get('fabric_timeline_controls_v1'):
        if screen.get('fabric_timeline_pending'):
            WORKSPACE_PENDING = key
            return
        if native_timeline(window) is None:
            open_timeline(window, collapsed=True)
            WORKSPACE_PENDING = key
            return
        if 'FINISHED' not in bpy.ops.screen.fabric_playback_size(collapsed=True):
            bpy.ops.screen.fabric_playback_bottom()
            # A custom layout need not have a directly adjacent 3D viewport.
            # Try the repaired placement once without trapping the UI pump.
            bpy.ops.screen.fabric_playback_size(collapsed=True)
        screen['fabric_timeline_controls_v1'] = True
    props = next((a for a in screen.areas if a.type == 'PROPERTIES'), None)
    if props is None:
        # Add the same native Outliner/Chat column without changing the workspace's
        # main editor, modes, data, or tools. No external overlay is involved.
        outliner = next((a for a in screen.areas if a.type == 'OUTLINER'), None)
        if outliner:
            with bpy.context.temp_override(window=window, area=outliner):
                bpy.ops.screen.area_split(direction='HORIZONTAL', factor=.72)
            area = min((a for a in screen.areas if a.type == 'OUTLINER'), key=lambda a:a.y)
            area.type = 'PROPERTIES'
        else:
            main = max(screen.areas, key=lambda a:a.width*a.height)
            with bpy.context.temp_override(window=window, area=main):
                bpy.ops.screen.area_split(direction='VERTICAL', factor=.70)
            right = max(screen.areas, key=lambda a:a.x)
            right.type = 'PROPERTIES'
            with bpy.context.temp_override(window=window, area=right):
                bpy.ops.screen.area_split(direction='HORIZONTAL', factor=.72)
            max((a for a in screen.areas if a.type == 'PROPERTIES'), key=lambda a:a.y).type = 'OUTLINER'
        WORKSPACE_PENDING = key
        return
    props.spaces.active.show_properties_fabric = True
    try:
        props.spaces.active.context = 'FABRIC'
    except TypeError:
        WORKSPACE_PENDING = key
        return
    props.spaces.active.show_region_header = not simple_view(screen) and not settings().embedded_renderer
    WORKSPACE = key
    WORKSPACE_PENDING = None
    redraw()


class FABRIC_PT_diagnostics(Panel):
    bl_label = 'Fabric diagnostics'
    bl_space_type = 'TOPBAR'
    bl_region_type = 'HEADER'

    @classmethod
    def poll(cls, context):
        return settings().dev_mode

    def draw(self, context):
        self.layout.label(text='Fabric UI · Native Blender')
        self.layout.label(text='Status: ' + STATUS)
        self.layout.label(text='Native process: ' + str(os.getpid()))
        self.layout.label(text='Pending events: ' + str(EVENTS.qsize()))


class FABRIC_OT_thoughts_toggle(Operator):
    bl_idname = 'fabric.thoughts_toggle'
    bl_label = 'Toggle agent activity'
    bl_description = 'Keep work updates visible until you close the activity panel'

    def execute(self, context):
        settings().thoughts_open = not settings().thoughts_open
        save_preferences()
        redraw()
        return {'FINISHED'}


def activity_label():
    name = str(FOCUS.get('agent') or 'fabric').lower().replace(' ', '_').lstrip('@')
    for agent in AGENT_REGISTRY.get('agents', []):
        if name in {str(agent.get('id', '')).lower(),
                    str(agent.get('name', '')).lower().replace(' ', '_')}:
            name = str(agent.get('id') or name).lstrip('@')
            break
    if STATUS == 'Stopped':
        status = 'Stopped · progress kept'
    elif QUESTION:
        status = 'Waiting for you'
    elif BUSY:
        status = STATUS or 'Working'
    else:
        status = STATUS or 'Ready'
    return '@' + name, status if len(status) <= 46 else status[:43] + '…'


class FABRIC_HT_thoughts(Header):
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'FOOTER'

    def draw(self, context):
        row = self.layout.row(align=True)
        row.emboss = 'NONE'
        agent, status = activity_label()
        row.operator('fabric.thoughts_toggle', text=agent)
        row.operator('fabric.thoughts_toggle', text=status)
        row.operator('fabric.thoughts_toggle', text='⌄' if settings().thoughts_open else '⌃')


class FABRIC_PT_thoughts(Panel):
    bl_label = 'Activity'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'EXECUTE'
    bl_options = {'HIDE_HEADER'}

    def draw(self, context):
        col = self.layout.column()
        row = col.row(align=True)
        row.label(text=activity_label()[0])
        row.separator_spacer()
        row.operator('fabric.copy_activity', text='', icon='COPYDOWN', emboss=False)
        row.operator('fabric.thoughts_toggle', text='', icon='X', emboss=False)
        col.separator(factor=.5)
        lines = sum(max(1, math.ceil(len(step['text']) / 39)) + 1 for step in STEPS[-40:])
        visible = min(14, max(1, lines - 1))
        settings().activity_panel_height = min(360, 51 + visible*18)
        text = col.column()
        text.emboss = 'NONE'
        text.textbox(settings(), 'activity_text', initial_visible_lines=visible)


@persistent
def invalidate_face_stats(_scene, graph):
    global FACE_STATS_EPOCH
    if any(update.is_updated_geometry for update in graph.updates):
        FACE_STATS_EPOCH += 1


@persistent
def autosave_changed(scene,graph):
    from . import autosave
    if any(update.is_updated_geometry or update.is_updated_transform or update.is_updated_shading or
           isinstance(update.id,(bpy.types.Material,bpy.types.Image,bpy.types.NodeTree,bpy.types.Action,bpy.types.Collection,bpy.types.Scene))
           for update in graph.updates):autosave.mark_scene(scene)


def native_mesh_face_counts(mesh):
    import ctypes, sys
    if sys.platform=='darwin':
        from .wk_bridge import library
        counts=(ctypes.c_int64*3)()
        library().ED_fabric_mesh_face_counts(mesh.as_pointer(),counts)
        return tuple(counts)
    import numpy as np
    arities=np.empty(len(mesh.polygons),dtype=np.int32)
    mesh.polygons.foreach_get('loop_total',arities)
    return len(arities),int(np.count_nonzero(arities==3)),int(np.count_nonzero(arities==4))


def viewport_face_count(context):
    """Count native evaluated polygons, including visible mesh instances."""
    visible = {obj.as_pointer() for obj in context.visible_objects}
    selected = {obj.as_pointer() for obj in context.selected_objects
                if obj.as_pointer() in visible and (obj.type == 'MESH' or obj.is_instancer)}
    key = (context.scene.as_pointer(), context.view_layer.as_pointer(),
           tuple(sorted(visible)), tuple(sorted(selected)), context.mode,
           context.scene.frame_current, FACE_STATS_EPOCH)
    if FACE_STATS_CACHE.get('key') == key:
        return FACE_STATS_CACHE['value']
    faces = triangles = quads = 0
    mesh_counts = {}
    for instance in context.evaluated_depsgraph_get().object_instances:
        obj = instance.object
        if obj.type != 'MESH' or not instance.show_self:
            continue
        original = obj.original.as_pointer()
        parent = instance.parent.original.as_pointer() if instance.parent else None
        if instance.is_instance:
            if parent not in visible or (selected and parent not in selected and original not in selected):
                continue
        elif original not in visible or (selected and original not in selected):
            continue
        if obj.original.mode == 'EDIT' and not instance.is_instance:
            import bmesh
            polygons = bmesh.from_edit_mesh(obj.original.data).faces
            faces += len(polygons)
            triangles += sum(len(face.verts) == 3 for face in polygons)
            quads += sum(len(face.verts) == 4 for face in polygons)
        else:
            mesh_key=obj.data.as_pointer()
            if mesh_key not in mesh_counts:mesh_counts[mesh_key]=native_mesh_face_counts(obj.data)
            count,tri,quad=mesh_counts[mesh_key]
            faces+=count;triangles+=tri;quads+=quad
    value = ('Selected' if selected else 'Scene', faces)
    FACE_STATS_CACHE.update(key=key, value=value, topology=(triangles, quads))
    return value


def draw_face_count(context):
    import blf
    scope, count = viewport_face_count(context)
    scale = context.preferences.system.ui_scale
    triangles, quads = FACE_STATS_CACHE.get("topology", (0, 0))
    text = f"{scope} · {triangles:,} triangles · {quads:,} quads"
    blf.size(0, 12.5 * scale)
    color = (.72, .72, .72, 1) if settings().dark else (.30, .30, .30, 1)
    blf.color(0, *color)
    width, _ = blf.dimensions(0, text)
    blf.position(0, 16*scale, 52*scale, 0)
    blf.draw(0, text)


def agent_pointer_vertices(x, y, scale):
    # Original Fabric's 12px, right-facing equilateral triangle. No arrow tail.
    width = 12 * scale
    half_height = width / math.sqrt(3)
    return [(x, y), (x + width, y - half_height), (x, y - 2*half_height)]


def draw_viewport():
    if bpy.context.area.type != 'VIEW_3D':
        return
    from . import wk_bridge
    if settings().embedded_renderer and wk_bridge.READY:return
    if not settings().embedded_renderer:
        draw_face_count(bpy.context)
    import blf
    import gpu
    from gpu_extras.batch import batch_for_shader
    from bpy_extras.view3d_utils import location_3d_to_region_2d
    from mathutils import Vector
    cfg = settings()
    ui_scale = bpy.context.preferences.system.ui_scale
    color = (0.9, 0.9, 0.9, 1) if cfg.dark else (0.16, 0.16, 0.16, 1)
    blf.size(0, 12*ui_scale)
    blf.color(0, *color)
    from . import cloud_sessions
    visual = cloud_sessions.visual_state(bpy.context.scene)
    focus = visual or FOCUS
    if not (visual.get('active') and not visual.get('question') if visual else BUSY and not QUESTION):
        return
    region, rv3d = bpy.context.region, bpy.context.region_data
    silhouette_point = None
    if GENERATION_JOBS and GENERATION_PREVIEW and GENERATION_PREVIEW['visible']:
        preview = GENERATION_PREVIEW
        if preview['texture'] is None:
            preview['texture'] = gpu.texture.from_image(preview['image'])
        iw, ih = preview['image'].size
        ratio = min(region.width*.62/iw, region.height*.76/ih)
        width, height = iw*ratio, ih*ratio
        left, bottom = (region.width-width)/2, (region.height-height)/2
        coords = ((0, 0), (1, 0), (1, 1), (0, 1))
        image_shader = gpu.shader.from_builtin('IMAGE_COLOR')
        image_batch = batch_for_shader(image_shader, 'TRIS', {'pos': coords, 'texCoord': coords}, indices=((0, 1, 2), (2, 3, 0)))
        gpu.state.blend_set('ALPHA')
        with gpu.matrix.push_pop():
            gpu.matrix.translate((left, bottom))
            gpu.matrix.scale((width, height))
            image_shader.bind()
            image_shader.uniform_sampler('image', preview['texture'])
            image_shader.uniform_float('color', (1, 1, 1, .27 + .055*math.sin(time.monotonic()*math.tau/2.8)))
            image_batch.draw(image_shader)
        contour = preview['contour']
        if contour:
            progress = time.monotonic()/12*len(contour)
            index, factor = int(progress)%len(contour), progress%1
            a, b = contour[index], contour[(index+1)%len(contour)]
            silhouette_point = Vector((left+(a[0]+(b[0]-a[0])*factor)*width,
                                       bottom+(a[1]+(b[1]-a[1])*factor)*height))
    obj = bpy.context.scene.objects.get(focus.get('object') or '') or bpy.context.object
    point = focus.get('point')
    position = location_3d_to_region_2d(region, rv3d, Vector(point) if point else obj.matrix_world.translation) if point or obj else None
    if silhouette_point is not None:
        position = silhouette_point
    elif position is None:
        position = Vector((region.width * .5, region.height * .48))
    x = min(region.width - 120, max(60, position.x + 32))
    y = min(region.height - 80, max(70, position.y + 30))
    gpu.state.blend_set('ALPHA')
    shader = gpu.shader.from_builtin('UNIFORM_COLOR')
    vertices = agent_pointer_vertices(x, y, ui_scale)
    batch = batch_for_shader(shader, 'TRIS', {'pos': vertices}, indices=((0, 1, 2),))
    shader.bind()
    shader.uniform_float('color', (*((0.65, .78, .88) if cfg.dark else (.25, .42, .56)), 1))
    batch.draw(shader)
    blf.position(0, x+18*ui_scale, y-17*ui_scale, 0)
    blf.draw(0, '@' + focus['agent'].lower().replace(' ', '_'))
    # A gentle activity ring marks the edit focus without changing materials.
    phase = time.monotonic()
    radius = (23 + math.sin(phase * 2) * 3)*ui_scale
    circle = [(position.x + math.cos(i * math.tau / 48) * radius,
               position.y + math.sin(i * math.tau / 48) * radius) for i in range(49)]
    batch = batch_for_shader(shader, 'LINE_STRIP', {'pos': circle})
    shader.uniform_float('color', (*color[:3], .18 + .08 * math.sin(phase*2)))
    batch.draw(shader)
    gpu.state.blend_set('NONE')


def tool_icon(name):
    names = {'ops.generic.select': 'RESTRICT_SELECT_OFF', 'ops.generic.select_box': 'FABRIC_BOX_SELECT',
             'ops.generic.select_circle': 'MESH_CIRCLE', 'ops.generic.select_lasso': 'MOD_MASK',
             'ops.transform.translate': 'FABRIC_MOVE', 'ops.transform.rotate': 'FABRIC_ROTATE',
             'ops.transform.resize': 'FABRIC_SCALE', 'ops.transform.transform': 'ORIENTATION_GLOBAL',
             'ops.view3d.cursor': 'PIVOT_CURSOR', 'ops.view3d.ruler': 'DRIVER_DISTANCE',
             'ops.mesh.primitive_cube_add': 'MESH_CUBE', 'ops.sculpt.draw': 'BRUSH_DATA'}
    icon = names.get(name)
    if icon:
        return bpy.types.UILayout.bl_rna.functions['prop'].parameters['icon'].enum_items[icon].value
    return None


def logo_icon():
    return PREVIEWS['fabric-logo'].icon_id if PREVIEWS and 'fabric-logo' in PREVIEWS else 0


def publish_loaded_document():
    from . import view_host, wk_bridge
    if wk_bridge.READY and not bpy.app.background:
        view_host.publish_conversation()


@persistent
def load_post(_):
    FACE_STATS_CACHE.clear()
    from . import autosave
    if not autosave.RESTORING:autosave.reset()
    from . import view_host
    view_host.KNOWN_CONVERSATIONS = None
    view_host.MESH_DIGESTS.clear()
    view_host.MESH_EPOCHS.clear()
    view_host.SURFACE_CACHE.clear()
    from . import scene_cache
    scene_cache.reset()
    view_host.BAKE_KEYS.clear()
    from . import material_bake
    material_bake.shutdown()
    global MESSAGES, BUSY, QUESTION, GENERATION_PREVIEW, SESSION
    clear_generation_preview()
    if SESSION and BUSY:
        SESSION.stop()
    SESSION = None
    BUSY = False
    QUESTION = None
    text = active_text()
    if text:
        try:
            saved = json.loads(text.as_string())
            MESSAGES = saved.get('messages', [])
            restore_references(saved.get('references', []))
            restore_activity(saved)
        except ValueError:
            MESSAGES = []
    elif not bpy.app.background:
        new_conversation(bpy.context.scene)
    redraw()
    if INITIALIZED and not bpy.app.background and not bpy.app.timers.is_registered(publish_loaded_document):
        bpy.app.timers.register(publish_loaded_document, first_interval=.2)


def initialize():
    global INITIALIZED,RECOVERY_PENDING,RECOVERY_CHECKED
    if not bpy.context.window:
        return 0.3
    from . import autosave
    if not RECOVERY_CHECKED and not bpy.data.filepath:
        base=autosave.startup_base()
        RECOVERY_PENDING=True
        if base:
            bpy.ops.wm.open_mainfile(filepath=str(base), load_ui=False)
            return .3
    if not RECOVERY_CHECKED:
        if RECOVERY_PENDING:autosave.recover()
        RECOVERY_CHECKED=True
        # Loading replaces the window/context; resume on the next UI tick.
    path = STORE / 'preferences.json'
    if path.exists():
        try:
            for key, value in json.loads(path.read_text()).items():
                if hasattr(settings(), key):
                    setattr(settings(), key, value)
        except (ValueError, TypeError):
            traceback.print_exc()
    bpy.context.preferences.filepaths.use_load_ui = False
    if bpy.context.preferences.edit.undo_memory_limit==0:bpy.context.preferences.edit.undo_memory_limit=512
    apply_theme(settings().dark)
    # Existing files retain their native areas. Only fresh startup layout is
    # adjusted, using the real area edges and standard native resize behavior.
    for area in bpy.context.window.screen.areas:
        if area.type == 'PROPERTIES':
            area.spaces.active.show_properties_fabric = True
            try:
                area.spaces.active.context = 'FABRIC'
            except TypeError:
                return .3
            area.spaces.active.show_region_header = True
    bpy.context.preferences.view.show_splash = False
    load_post(None)
    if not bpy.app.timers.is_registered(pump):
        bpy.app.timers.register(pump, persistent=True)
    ensure_chat_workspace(force=True)
    INITIALIZED = True
    from . import wk_bridge
    if wk_bridge.available() and not bpy.app.background:
        # Start from pump on the following tick, after native file/layout
        # initialization has returned and the active window is stable.
        wk_bridge.NEXT_START = 0
    elif (settings().view_mode == 'SIMPLE' or simple_view()) and not bpy.app.background:
        def restore_simple():
            if not VIEW_SWITCH_PENDING:
                bpy.ops.fabric.view_mode(mode='SIMPLE')
                return None
            return .1
        bpy.app.timers.register(restore_simple, first_interval=.2)
    refresh_agents()
    return None


def draw_simple_view_header(layout, context):
    from .simple import draw_view_header
    draw_view_header(layout, context)


def native_timeline(window):
    return next((a for a in window.screen.areas if a.type == 'DOPESHEET_EDITOR' and a.ui_type == 'TIMELINE'), None)


def close_timeline(window):
    timeline = native_timeline(window)
    if not timeline:return False
    with bpy.context.temp_override(window=window):
        if 'FINISHED' not in bpy.ops.screen.fabric_playback_size(collapsed=True):
            raise ValueError('Could not collapse the timeline frame grid.')
    return True


def open_timeline(window, collapsed=True):
    views = [a for a in window.screen.areas if a.type == 'VIEW_3D']
    view = max(views, key=lambda a:a.width*a.height)
    before = {a.as_pointer() for a in window.screen.areas}
    with bpy.context.temp_override(window=window, area=view):
        bpy.ops.screen.area_split(direction='HORIZONTAL', factor=.12)
    split = next(a for a in window.screen.areas if a.as_pointer() not in before)
    screen = window.screen
    screen['fabric_timeline_pending'] = True
    def finish_split():
        try:
            bottom = min((view, split), key=lambda a:a.y)
            bottom.type = 'DOPESHEET_EDITOR';bottom.ui_type = 'TIMELINE'
            bottom.spaces.active.show_region_header = True
            with bpy.context.temp_override(window=window):
                bpy.ops.screen.fabric_playback_size(collapsed=collapsed)
            screen['fabric_timeline_controls_v1'] = True
            screen['fabric_timeline_pending'] = False
        except ReferenceError:pass
        return None
    bpy.app.timers.register(finish_split, first_interval=.05)


class FABRIC_OT_timeline_toggle(Operator):
    bl_idname = 'fabric.timeline_toggle'
    bl_label = 'Toggle Timeline'
    bl_description = 'Expand or collapse the timeline frame grid, keeping playback controls visible'
    def execute(self, context):
        window = context.window
        if window.screen.get('fabric_timeline_pending'):return {'CANCELLED'}
        try:
            timeline = native_timeline(window)
            if timeline is None:
                open_timeline(window, collapsed=False)
            else:
                header = next((r for r in timeline.regions if r.type == 'HEADER'), None)
                collapsed = bool(header and timeline.height <= header.height * 1.5)
                if 'FINISHED' not in bpy.ops.screen.fabric_playback_size(collapsed=not collapsed):
                    raise ValueError('The timeline must be adjacent to the viewport to resize its frame grid.')
            window.screen['fabric_playback_v2'] = True
            window.screen['fabric_closed_panels_v1'] = True
            window.screen['fabric_timeline_controls_v1'] = True
        except (RuntimeError, ValueError) as error:
            self.report({'ERROR'}, str(error));return {'CANCELLED'}
        return {'FINISHED'}


def draw_window_actions(self, context):
    self.layout.operator('fabric.timeline_toggle', icon='TIME')


from .simple import SIMPLE_CLASSES


CLASSES = (FABRIC_OT_export_file, FABRIC_OT_copy_activity, FABRIC_OT_view_mode, FABRIC_MT_conversations, FABRIC_MT_simple_config, FABRIC_HT_titlebar,
           FABRIC_OT_workspace_open, FABRIC_MT_workspaces, FABRIC_PT_scene_controls,
           FABRIC_PT_view_controls, FABRIC_PT_layer_search, FABRIC_OT_sculpt, FABRIC_MT_view_tools,
           FabricSettings, FABRIC_OT_close, FABRIC_OT_mention, FABRIC_OT_send, FABRIC_OT_choose_answer, FABRIC_OT_reply, FABRIC_OT_stop,
           FABRIC_OT_coding_agent, FABRIC_MT_coding_agent,
           FABRIC_OT_copy, FABRIC_OT_conversation_new, FABRIC_OT_conversation_open,
           FABRIC_OT_attach, FABRIC_OT_reference_open, FABRIC_PT_transcript, FABRIC_HT_composer,
           FABRIC_OT_theme_toggle, FABRIC_OT_save_preferences, FABRIC_OT_cloud_recheck, FABRIC_OT_account, FABRIC_PT_preferences,
           FABRIC_PT_diagnostics, FABRIC_OT_thoughts_toggle, FABRIC_HT_thoughts, FABRIC_PT_thoughts, FABRIC_OT_timeline_toggle) + SIMPLE_CLASSES + account_preferences.CLASSES


def register():
    global PREVIEWS, DRAW_HANDLE
    import bpy.utils.previews
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.WindowManager.fabric = PointerProperty(type=FabricSettings)
    bpy.app.timers.register(account_preferences.initialize_branding,first_interval=0)
    bpy.context.preferences.view.show_splash = False
    PREVIEWS = bpy.utils.previews.new()
    PREVIEWS.load('fabric-logo', str(ROOT / 'assets/fabric-logo.png'), 'IMAGE')
    PAPER_ITEMS.clear()
    for index, (name, shades) in enumerate(PAPER_COLORS.items()):
        icon = PREVIEWS.new('paper-' + name)
        icon.icon_size = (24, 24)
        rgb = [tuple(int(value[i:i+2], 16) / 255 for i in (0, 2, 4)) for value in shades]
        icon.icon_pixels_float = [channel for y in range(24) for x in range(24)
                                  for channel in (*rgb[0 if y >= 12 else 1], 1)]
        PAPER_ITEMS.append((name, name, 'Use ' + name + ' paper', icon.icon_id, index))
    for path in (ROOT / 'assets/original-icons').glob('*.png'):
        PREVIEWS.load('original-' + path.stem, str(path), 'IMAGE')
    bpy.types.OUTLINER_HT_header.append(draw_outliner_actions)
    bpy.types.TOPBAR_MT_window.append(draw_window_actions)
    from . import scene_cache
    bpy.app.handlers.save_pre.append(scene_cache.before_save)
    bpy.app.handlers.depsgraph_update_post.append(scene_cache.reserve_names)
    bpy.app.handlers.load_post.append(load_post)
    bpy.app.handlers.depsgraph_update_post.append(invalidate_face_stats)
    bpy.app.handlers.depsgraph_update_post.append(autosave_changed)
    if not bpy.app.background:
        DRAW_HANDLE = bpy.types.SpaceView3D.draw_handler_add(draw_viewport, (), 'WINDOW', 'POST_PIXEL')
        bpy.app.timers.register(initialize, first_interval=.3, persistent=True)


def unregister():
    account_preferences.shutdown()
    from . import autosave
    autosave.shutdown()
    from . import simple_preview
    simple_preview.stop()
    from . import scene_cache
    if scene_cache.before_save in bpy.app.handlers.save_pre:bpy.app.handlers.save_pre.remove(scene_cache.before_save)
    if scene_cache.reserve_names in bpy.app.handlers.depsgraph_update_post:bpy.app.handlers.depsgraph_update_post.remove(scene_cache.reserve_names)
    bpy.types.TOPBAR_MT_window.remove(draw_window_actions)
    from . import wk_bridge
    wk_bridge.shutdown()
    from . import file_export
    file_export.shutdown()
    from . import material_bake
    material_bake.shutdown()
    global DRAW_HANDLE
    if SESSION:
        SESSION.stop()
    if DRAW_HANDLE:
        bpy.types.SpaceView3D.draw_handler_remove(DRAW_HANDLE, 'WINDOW')
        DRAW_HANDLE = None
    if bpy.app.timers.is_registered(pump):
        bpy.app.timers.unregister(pump)
    if load_post in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(load_post)
    if invalidate_face_stats in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.remove(invalidate_face_stats)
    if autosave_changed in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.remove(autosave_changed)
    bpy.types.OUTLINER_HT_header.remove(draw_outliner_actions)
    if PREVIEWS:
        bpy.utils.previews.remove(PREVIEWS)
    del bpy.types.WindowManager.fabric
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
