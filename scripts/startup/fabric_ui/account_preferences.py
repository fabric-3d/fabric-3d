# SPDX-License-Identifier: GPL-2.0-or-later
"""Account is a native Settings tab, using the existing preferences controls."""
import json,time,uuid
from datetime import datetime,timezone,timedelta
import textwrap
from pathlib import Path
import bpy
from bpy.props import StringProperty
from bpy.types import Operator,Panel
from . import account_services as services

PLAN_ITEMS=[];PACK_ITEMS=[];ITEM_REFERENCES=[];PURCHASE=None;BUSY=False;MESSAGE=''
PREVIEWS=None;QR=None;NEXT_POLL=0;LAST_BALANCE=None
BRAND_PREVIEWS=None
EMAIL_MODE=None
EMAIL_FIELDS={'email':'','password':''}


def email_get(self):return EMAIL_FIELDS['email']
def email_set(self,value):EMAIL_FIELDS['email']=value
def password_get(self):return EMAIL_FIELDS['password']
def password_set(self,value):EMAIL_FIELDS['password']=value


def open_email():
    global EMAIL_MODE,MESSAGE
    EMAIL_MODE='signin';MESSAGE='';EMAIL_FIELDS['password']=''


def initialize_branding():
    """Prepare the padded icon outside panel drawing, which cannot edit IDs."""
    global BRAND_PREVIEWS
    if BRAND_PREVIEWS is None:
        import bpy.utils.previews
        BRAND_PREVIEWS=bpy.utils.previews.new()
        image=bpy.data.images.load(str(Path(__file__).with_name('assets')/'google-g.png'),check_existing=False)
        try:
            image.colorspace_settings.name='Non-Color'
            image.scale(28,28);pixels=list(image.pixels);padded=[0.0]*(32*32*4)
            for y in range(28):padded[((y+2)*32+2)*4:((y+2)*32+30)*4]=pixels[y*28*4:(y+1)*28*4]
            icon=BRAND_PREVIEWS.new('google');icon.icon_size=(32,32);icon.icon_pixels_float=padded
        finally:bpy.data.images.remove(image)


def google_button(layout):
    """Keep the official multicolor G intact in the native sign-in control."""
    icon=BRAND_PREVIEWS['google'].icon_id if BRAND_PREVIEWS and 'google' in BRAND_PREVIEWS else 0
    op=layout.operator('fabric.account_action',text='Sign in with Google',icon_value=icon)
    op.command='google'


def products(kind):
    values=services.status().get('catalog',{}).get(kind,[])
    return [item for item in values if item.get('id')!='free']


def plan_items(self,context):
    global PLAN_ITEMS
    values=[(item['id'],f"${item['monthly_usd']}/month · {item['included_hours']} hours",item['id'].capitalize()) for item in products('plans')]
    if values!=PLAN_ITEMS:ITEM_REFERENCES.append(values);PLAN_ITEMS=values
    return PLAN_ITEMS or [('unavailable','Plans unavailable','Connect to Fabric Cloud')]


def pack_items(self,context):
    global PACK_ITEMS
    values=[(item['id'],f"${item['usd']} · {item['credits']} credits",'Purchased credits carry over') for item in products('topups')]
    if values!=PACK_ITEMS:ITEM_REFERENCES.append(values);PACK_ITEMS=values
    return PACK_ITEMS or [('unavailable','Credits unavailable','Connect to Fabric Cloud')]


def training_get(self):return (services.status().get('me') or {}).get('privacy',{}).get('training_enabled',False)


def training_set(self,value):
    version=services.status().get('training',{}).get('version')
    action('account_consent',{'enabled':bool(value),'version':version})


def action(command,args=None):
    global BUSY,MESSAGE
    if BUSY:return
    BUSY=True;MESSAGE=''
    def work():
        global BUSY,MESSAGE
        try:
            result=services.dispatch(command,args or {})
            if command=='account_checkout' and result.get('display')=='qr':
                import fabric_ui
                from .payment_qr import prepare
                path=prepare(result['url'],fabric_ui.STORE)
                from .cloud_sessions import on_main
                owner=(services.status().get('me') or {}).get('id')
                on_main(lambda:show_checkout_qr(path,result['url'],{**args,'owner':owner}))
            MESSAGE={'account_browser':'Continue in your browser.','account_checkout':'Checkout opened.',
                     'account_portal':'Billing portal opened.','account_consent':'Saved.',
                     'account_delete_data':'Cloud data deleted.','account_logout':'Signed out.'}.get(command,'')
            if command=='account_checkout' and result.get('display')=='qr':MESSAGE=''
            if command=='account_email':
                MESSAGE={'verification_required':'Check your email to verify your account.',
                         'recovery_sent':'Check your email for the password reset link.',
                         'complete':''}.get(result.get('state'),'')
        except Exception as error:MESSAGE=str(error)
        finally:BUSY=False;services.status(recheck=True)
    services.EXECUTOR.submit(work)


class FABRIC_OT_account_action(Operator):
    bl_idname='fabric.account_action'
    bl_label='Fabric account'
    bl_options={'INTERNAL'}
    command:StringProperty(options={'HIDDEN'})

    def execute(self,context):
        global PURCHASE,EMAIL_MODE,MESSAGE
        cfg=context.window_manager.fabric
        if self.command=='setup':
            from . import wk_bridge
            wk_bridge.library().GHOST_FabricWebDeliver(b'{"setupRequested":true}')
            if context.area and context.area.type=='PREFERENCES':bpy.ops.wm.window_close()
        elif self.command=='google':action('account_browser',{'mode':'google'})
        elif self.command=='email':open_email()
        elif self.command in {'email_signin','email_signup','email_recover','email_reset'}:
            operation=self.command.removeprefix('email_')
            payload={'action':operation,'email':EMAIL_FIELDS['email'],'password':EMAIL_FIELDS['password']}
            EMAIL_FIELDS['password']=''
            action('account_email',payload)
        elif self.command in {'email_create','email_forgot','email_back'}:
            EMAIL_MODE={'email_create':'signup','email_forgot':'recover','email_back':'signin'}[self.command]
            EMAIL_FIELDS['password']='';MESSAGE=''
        elif self.command=='refresh':services.status(recheck=True)
        elif self.command in {'upgrade','credits'}:
            kind='subscription' if self.command=='upgrade' else 'topup'
            product=cfg.account_plan if kind=='subscription' else cfg.account_pack
            purpose=cfg.account_purchase_purpose
            if not PURCHASE or (PURCHASE['kind'],PURCHASE['product'],PURCHASE['purpose'])!=(kind,product,purpose):
                PURCHASE={'kind':kind,'product':product,'purpose':purpose,'request_id':str(uuid.uuid4())}
            action('account_checkout',{**PURCHASE,'display':cfg.account_checkout_display})
        elif self.command=='portal':action('account_portal')
        elif self.command=='logout':action('account_logout')
        elif self.command=='link':action('account_retry_link')
        elif self.command=='retry':
            from . import wk_bridge
            wk_bridge.library().GHOST_FabricWebDeliver(b'{"retryAllowance":true}')
        elif self.command=='delete':action('account_delete_data',{'confirmation':'delete-stored-cloud-data'})
        elif self.command=='export':
            from .cloud_sessions import on_main
            def export():
                try:
                    value=services.dispatch('account_export',{})
                    from .file_export import begin_data_export
                    on_main(lambda:begin_data_export(uuid.uuid4().hex,json.dumps(value,ensure_ascii=False,indent=2).encode()))
                except Exception as error:
                    global MESSAGE
                    MESSAGE=str(error)
            services.EXECUTOR.submit(export)
        return {'FINISHED'}

    def invoke(self,context,event):
        if self.command=='delete':
            return context.window_manager.invoke_confirm(self,event,title='Delete stored cloud data?',
                message='Local scenes stay. Financial records remain.',confirm_text='Delete cloud data')
        return self.execute(context)


def button(layout,text,command,icon='NONE',emboss=True):
    op=layout.operator('fabric.account_action',text=text,icon=icon,emboss=emboss);op.command=command


def number(value):return f'{value:,.1f}'.rstrip('0').rstrip('.') if isinstance(value,(int,float)) else '—'


def signed_in(state):return (state.get('me') or {}).get('guest') is False


def current_tier(state):
    identity=(state.get('me') or {}).get('usage',{}).get('plan')
    plan=next((item for item in state.get('catalog',{}).get('plans',[]) if item.get('id')==identity),None)
    if identity=='free':return 'Free'
    if not identity:return 'Unavailable'
    name=identity.replace('_',' ').capitalize()
    return name+' · $'+number(plan['monthly_usd'])+'/month' if plan else name


def can_upgrade(state,identity):
    current=(state.get('me') or {}).get('usage',{}).get('plan')
    return signed_in(state) and bool(current) and identity!=current and identity!='free' and any(
        item.get('id')==identity and item.get('available') is True for item in state.get('catalog',{}).get('plans',[]))


class FABRIC_PT_account(Panel):
    bl_label='Account'
    bl_space_type='PREFERENCES'
    bl_region_type='WINDOW'
    bl_context='account'
    bl_options={'HIDE_HEADER'}

    def draw(self,context):
        state=services.status();me=state.get('me') or {};usage=me.get('usage',{})
        track_balance(me)
        layout=self.layout;cfg=context.window_manager.fabric
        layout.enabled=not BUSY
        layout.use_property_split=signed_in(state)
        col=layout.column();col.scale_y=1.15
        row=col.row()
        if signed_in(state):row.label(text=me.get('email') or 'Signed in',icon='USER')
        refresh=row.row();refresh.alignment='RIGHT'
        button(refresh,'','refresh',icon='FILE_REFRESH',emboss=False)
        flow=state.get('signin') or {}
        if not signed_in(state):
            col.separator(factor=1.5)
            # Reserve the same centered block before and after opening email.
            # Only its height changes as fields or validation messages appear.
            holder=col.grid_flow(row_major=True,columns=3,even_columns=True,align=False)
            holder.column().label(text='')
            body=holder.column()
            holder.column().label(text='')
            row=body.row(align=False);row.alignment='CENTER';row.scale_y=1.2
            button(row,'Log in','email');google_button(row)
            mode='reset' if flow.get('state')=='reset_required' else EMAIL_MODE
            messages=body
            if mode:
                body.separator()
                form=body.column()
                form.use_property_split=False;form.use_property_decorate=False
                messages=form
                if mode!='reset':
                    form.label(text='Email');form.prop(cfg,'account_email',text='')
                if mode!='recover':
                    form.label(text='New password' if mode=='reset' else 'Password')
                    form.prop(cfg,'account_password',text='')
                form.separator()
                button(form,{'signin':'Sign in','signup':'Create account','recover':'Send reset link','reset':'Update password'}[mode],'email_'+mode)
                links=form.row(align=True)
                if mode=='signin':
                    button(links,'Create account','email_create');button(links,'Forgot password?','email_forgot')
                elif mode!='reset':button(links,'Back to sign in','email_back')
            message=state.get('signin_error') or flow.get('error') or (MESSAGE if mode!='reset' else '')
            if message:
                for line in textwrap.wrap(message,width=52 if mode else max(35,int(context.region.width/9))):messages.label(text=line)
            if flow.get('retry'):button(messages,'Finish linking account','link')
            return
        EMAIL_FIELDS['password']=''
        button(col,'Manage billing','portal')
        col.separator()
        col.label(text='Current tier · '+current_tier(state))
        col.label(text=number(usage.get('included_hours'))+' Fabric hours remaining')
        if usage.get('free_weekly_hours_remaining') is not None:
            col.label(text=number(usage['free_weekly_hours_remaining'])+' hours left this week')
        col.label(text=number(usage.get('purchased_credits'))+' purchased credits')
        col.separator()
        col.prop(cfg,'account_checkout_display',text='Checkout',expand=True)
        use=col.row();use.prop(cfg,'account_purchase_purpose',text='Use',expand=True)
        col.separator(factor=1.5)
        if state.get('catalog_error'):
            col.label(text=state['catalog_error']);return
        purchase=col.split(factor=.73,align=True)
        choices=purchase.column(align=True)
        choices.prop(cfg,'account_plan',text='Upgrade to')
        choices.prop(cfg,'account_pack',text='Credits')
        actions=purchase.column(align=True)
        buy=actions.row();buy.enabled=can_upgrade(state,cfg.account_plan)
        button(buy,'Upgrade','upgrade')
        buy=actions.row();buy.enabled=not me.get('guest',True) and any(item.get('available') and item['id']==cfg.account_pack for item in products('topups'))
        button(buy,'Buy credits','credits')
        col.label(text='Apple Pay · Google Pay · Credit card')
        if current_qr(cfg,me):
            box=col.box();box.label(text='Scan to pay')
            picture=box.row();picture.alignment='CENTER'
            picture.template_icon(icon_value=PREVIEWS['checkout'].icon_id,scale=11)
            op=box.operator('wm.url_open',text='Open checkout in browser',icon='URL');op.url=QR['url']
        if services.RETRY_AVAILABLE:button(col,'Retry request','retry',icon='PLAY')
        if flow.get('retry'):button(col,'Finish linking account','link')
        message=MESSAGE or state.get('error') or (state.get('auth_error') or {}).get('message') or flow.get('error')
        if message:
            for line in textwrap.wrap(message,width=max(35,int(context.region.width/9))):col.label(text=line)


class FABRIC_PT_account_privacy(Panel):
    bl_label='Privacy'
    bl_space_type='PREFERENCES'
    bl_region_type='WINDOW'
    bl_context='account'
    bl_options={'DEFAULT_CLOSED'}

    @classmethod
    def poll(cls,context):return signed_in(services.status())

    def draw(self,context):
        state=services.status();col=self.layout.column();me=state.get('me') or {}
        col.enabled=bool(me) and not BUSY
        col.prop(context.window_manager.fabric,'account_training',text='Conversation training')
        for line in textwrap.wrap(state.get('training',{}).get('notice','Off by default.'),width=max(35,int(context.region.width/9))):col.label(text=line)
        row=col.row(align=True);button(row,'Export history…','export');button(row,'Delete cloud data…','delete')
        if not me.get('guest',True):button(col,'Sign out','logout')


class FABRIC_PT_account_usage(Panel):
    bl_label='Usage details'
    bl_space_type='PREFERENCES'
    bl_region_type='WINDOW'
    bl_context='account'
    bl_options={'DEFAULT_CLOSED'}

    @classmethod
    def poll(cls,context):return signed_in(services.status())

    def draw(self,context):
        usage=(services.status().get('me') or {}).get('usage',{})
        col=self.layout.column()
        col.label(text='Fabric hours are cost-weighted usage, not clock time.')
        col.label(text='Free: 20 hours/month, up to 5/week. Credits carry over.')
        expires=usage.get('included_expires_at')
        if expires:col.label(text='Resets: '+datetime.fromtimestamp(expires).astimezone().strftime('%b %d, %Y %H:%M'))
        elif usage.get('plan')=='free':
            now=datetime.now(timezone.utc)
            month=(now.replace(day=28)+timedelta(days=4)).replace(day=1)
            week=now+timedelta(days=7-now.weekday())
            col.label(text='Monthly reset: '+month.strftime('%b %d')+' UTC')
            col.label(text='Weekly reset: '+week.strftime('%b %d')+' UTC')


CLASSES=(FABRIC_OT_account_action,FABRIC_PT_account,FABRIC_PT_account_privacy,FABRIC_PT_account_usage)


def show_checkout_qr(path,url,purchase):
    global PREVIEWS,QR
    import bpy.utils.previews
    if PREVIEWS is not None:bpy.utils.previews.remove(PREVIEWS)
    PREVIEWS=bpy.utils.previews.new();PREVIEWS.load('checkout',str(path),'IMAGE')
    QR={**purchase,'url':url}
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type=='PREFERENCES':area.tag_redraw()


def current_qr(cfg,me):
    if not QR or PREVIEWS is None or cfg.account_checkout_display!='qr' or QR.get('owner')!=me.get('id'):return False
    product=cfg.account_plan if QR['kind']=='subscription' else cfg.account_pack
    return product==QR['product'] and cfg.account_purchase_purpose==QR.get('purpose') and PURCHASE and PURCHASE['request_id']==QR['request_id']


def track_balance(me):
    """End a checkout attempt after verified payment, renewal or account change."""
    global LAST_BALANCE,PURCHASE
    usage=me.get('usage',{})
    current=(services.cloud_connection.connection()[0],me.get('id'),usage.get('plan'),usage.get('cycle'),usage.get('purchased_credits',0))
    if LAST_BALANCE and (current[:4]!=LAST_BALANCE[:4] or current[4]>LAST_BALANCE[4]):
        PURCHASE=None;clear_checkout_qr()
    LAST_BALANCE=current


def poll():
    global NEXT_POLL
    now=time.monotonic()
    if now<NEXT_POLL:return
    NEXT_POLL=now+5
    if bpy.context.preferences.active_section=='ACCOUNT' and any(area.type=='PREFERENCES' for window in bpy.context.window_manager.windows for area in window.screen.areas):services.status(recheck=True)
    else:EMAIL_FIELDS['password']=''


def clear_checkout_qr():
    global PREVIEWS,QR
    if PREVIEWS is not None:
        import bpy.utils.previews
        bpy.utils.previews.remove(PREVIEWS);PREVIEWS=None
    QR=None


def shutdown():
    global BRAND_PREVIEWS
    clear_checkout_qr()
    EMAIL_FIELDS['password']=''
    if BRAND_PREVIEWS is not None:
        import bpy.utils.previews
        bpy.utils.previews.remove(BRAND_PREVIEWS);BRAND_PREVIEWS=None
