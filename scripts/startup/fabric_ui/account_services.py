# SPDX-License-Identifier: GPL-2.0-or-later
"""Account, entitlement and privacy presentation; balances are server-owned."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
import json
import re
import threading
import time
import uuid
from urllib.parse import urlsplit
import webbrowser
from . import cloud_auth,cloud_connection

EXECUTOR=ThreadPoolExecutor(max_workers=2,thread_name_prefix='FabricAccount')
KINDS={'foreground','native_action','editor_action','example_downloaded','guest_chosen','accepted','regenerated','undo','deleted','exported','positive_feedback','negative_feedback','upgrade_viewed'}
LAST_EDITOR_OPERATOR=None
PRIVACY={};LOCK=threading.Lock();LAST_FOREGROUND=0;FOREGROUND_ID=None
PRESENTATION={'loading':True};CHECKED=0;FETCHING=False
REFRESH_AGAIN=False
IDENTITIES={}
RETRY_AVAILABLE=False
COMMANDS={'account_snapshot','account_usage','account_guest','account_browser','account_email','account_retry_link','account_logout','account_checkout',
          'account_portal','account_consent','account_export','account_delete_data','account_events','account_share_message','account_retry_state'}


def session():return cloud_auth.session(cloud_connection.connection()[0])


def privacy_state(auth,me,config):
    privacy=me.get('privacy',{});training=config.get('training',{})
    version=training.get('version');enabled=privacy.get('training_enabled') is True and privacy.get('current_consent_version')==version
    with LOCK:
        previous=PRIVACY.get(auth.url,{})
        since=previous.get('since',time.time()) if previous.get('enabled') and previous.get('version')==version else time.time()
        PRIVACY[auth.url]={'enabled':enabled,'version':version,'since':since}


def snapshot():
    auth=session();config={};plans={};errors={};me=None;record={}
    # These public endpoints are independent. A failed sign-in configuration
    # must not erase a working catalog or an existing authenticated identity.
    for key,route in [('config','/v1/auth/config'),('catalog','/v1/billing/plans')]:
        try:
            value=auth.public_request(route)
            if key=='config':config=value
            else:plans=value
        except (cloud_auth.CloudError,OSError,ValueError) as error:
            errors[key]=error.public() if isinstance(error,cloud_auth.CloudError) else {'message':str(error)}
    try:
        with auth.store.locked():record=auth.store.read()
        if config or record.get('access_token') or record.get('refresh_token'):me=auth.me()
    except (RuntimeError,OSError,ValueError) as error:
        errors['auth']=error.public() if isinstance(error,cloud_auth.CloudError) else {'message':str(error)}
    if me and config:privacy_state(auth,me,config)
    identity=(me or {}).get('id')
    with LOCK:
        changed=IDENTITIES.get(auth.url)!=identity
        IDENTITIES[auth.url]=identity
    if changed:cloud_connection.invalidate()
    from . import account_browser
    return {'me':me,'catalog':plans,'training':config.get('training',{}),
            'signin_available':config.get('account_signin_available') is True,
            'welcomed':record.get('welcomed',False) if me else True,'signin':account_browser.status(auth),
            'errors':errors,'auth_error':errors.get('auth'),
            'catalog_error':('Plans could not be loaded. Refresh to retry.' if 'catalog' in errors else None),
            'signin_error':('Sign-in is unavailable on this server.' if 'config' in errors else None)}


def status(recheck=False):
    """Cached native Settings presentation. Drawing never waits on the cloud."""
    global FETCHING,REFRESH_AGAIN
    with LOCK:
        if FETCHING and recheck:REFRESH_AGAIN=True
        if not FETCHING and (recheck or time.monotonic()-CHECKED>30):
            FETCHING=True
            def refresh():
                global PRESENTATION,CHECKED,FETCHING,REFRESH_AGAIN
                try:value=snapshot()
                except Exception as error:value={**PRESENTATION,'loading':False,'error':str(error)}
                with LOCK:
                    PRESENTATION={**value,'loading':False};CHECKED=time.monotonic();FETCHING=False
                    again=REFRESH_AGAIN;REFRESH_AGAIN=False
                from .cloud_sessions import on_main
                def redraw():
                    import bpy
                    for window in bpy.context.window_manager.windows:
                        for area in window.screen.areas:
                            if area.type=='PREFERENCES':area.tag_redraw()
                on_main(redraw)
                if again:status(recheck=True)
            EXECUTOR.submit(refresh)
        return dict(PRESENTATION)


def billing_url(value):
    url=value.get('url');parsed=urlsplit(url) if isinstance(url,str) else None
    if not parsed or parsed.scheme!='https' or parsed.hostname not in {'checkout.stripe.com','billing.stripe.com'} or parsed.username or parsed.password:
        raise ValueError('Cloud returned an invalid billing URL.')
    return url


def open_billing(value,display='browser'):
    url=billing_url(value)
    if display=='qr':return {'opened':False,'url':url,'display':'qr'}
    if display!='browser':raise ValueError('Choose browser checkout or Scan to pay.')
    webbrowser.open(url);return {'opened':True}


def checkout(args):
    auth=session();me=auth.me()
    if me.get('guest',True):raise cloud_auth.CloudError(403,'signin_required','Sign in before purchasing a plan or credits.')
    kind=args.get('kind');product=args.get('product');purpose=args.get('purpose');identity=str(uuid.UUID(str(args.get('request_id'))))
    if kind not in {'subscription','topup'}:raise ValueError('Choose a plan or credit pack.')
    if kind=='subscription' and product==me.get('usage',{}).get('plan'):
        raise ValueError('This is already your current plan.')
    if purpose not in {'personal','business'}:raise ValueError('Choose personal or business use.')
    catalog=auth.public_request('/v1/billing/plans')
    allowed=[item for item in catalog.get('plans' if kind=='subscription' else 'topups',[]) if item.get('id')==product and item.get('available') is True]
    if not allowed or (kind=='subscription' and product=='free'):raise ValueError('This purchase is not available on the server.')
    display=args.get('display','browser')
    if display not in {'browser','qr'}:raise ValueError('Choose browser checkout or Scan to pay.')
    return open_billing(auth.request('/v1/billing/checkout',{'kind':kind,'product':product,'purpose':purpose,'request_id':identity}),display)


def valid_conversation(value):
    return isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value) is not None


def events(values):
    if not isinstance(values,list) or len(values)>100:raise ValueError('Invalid activity batch.')
    clean=[]
    for value in values:
        if not isinstance(value,dict) or set(value)-{'id','conversation_id','kind','duration_ms'}:raise ValueError('Invalid activity event.')
        if not valid_conversation(value.get('conversation_id')) or value.get('kind') not in KINDS:raise ValueError('Invalid activity event.')
        identity=str(uuid.UUID(str(value.get('id'))));duration=value.get('duration_ms',0)
        if type(duration) is not int or not 0<=duration<=60000:raise ValueError('Invalid activity duration.')
        clean.append({'id':identity,'conversation_id':value['conversation_id'],'kind':value['kind'],'duration_ms':duration})
    return session().request('/v1/analytics/events',{'events':clean}) if clean else {}


def event(conversation,kind,duration=0):
    if not valid_conversation(conversation) or kind not in KINDS:return
    value={'id':str(uuid.uuid4()),'conversation_id':conversation,'kind':kind,'duration_ms':max(0,min(60000,int(duration)))}
    def send():
        try:events([value])
        except Exception:pass  # Metrics do not block native tools or authorize spending.
    EXECUTOR.submit(send)


def share_message(args):
    auth=session()
    with LOCK:privacy=dict(PRIVACY.get(auth.url,{}))
    if not privacy.get('enabled'):return {'shared':False}
    stamp=args.get('sent_at');conversation=args.get('conversation_id');role=args.get('role');content=args.get('content')
    if type(stamp) not in {int,float} or stamp<privacy['since'] or stamp>time.time()+60:return {'shared':False}
    if not valid_conversation(conversation) or role not in {'user','assistant'} or not isinstance(content,str):raise ValueError('Invalid training message.')
    # Additional client minimization. The server applies its own sanitization.
    content=re.sub(r'(?i)data:[^\s)]+|\b[A-Za-z0-9+/=]{100,}\b','[encoded data removed]',content)
    content=re.sub(r'(?i)\b(?:sk-|fpk_|fak_|frk_)[A-Za-z0-9_-]+|Bearer\s+\S+','[credential removed]',content)
    content=re.sub(r'(?:/Users/|/home/|[A-Za-z]:\\)[^\s]+','[local path removed]',content)[:16000].strip()
    if not content:return {'shared':False}
    identity=str(uuid.uuid5(uuid.NAMESPACE_URL,f'fabric:{conversation}:{stamp}:{role}:{args.get("id","")}'))
    return auth.request('/v1/analytics/conversations',{'conversation_id':conversation,'messages':[{
        'id':identity,'role':role,'content':content,'sent_at':datetime.fromtimestamp(stamp,timezone.utc).isoformat()}]})


def dispatch(command,args):
    global RETRY_AVAILABLE
    if command=='account_retry_state':RETRY_AVAILABLE=args.get('available') is True;return {}
    auth=session()
    if command=='account_snapshot':return snapshot()
    if command=='account_usage':return {'me':auth.me()}
    if command=='account_guest':
        auth.token();auth.welcomed();event('account','guest_chosen');return snapshot()
    if command=='account_browser':
        from .account_browser import begin
        config=auth.public_request('/v1/auth/config')
        if not config.get('account_signin_available'):raise ValueError('Account sign-in is not configured on this server yet.')
        return begin(auth,config,args.get('mode'))
    if command=='account_email':
        from .account_browser import email
        config=auth.public_request('/v1/auth/config')
        if not config.get('account_signin_available'):raise ValueError('Account sign-in is not configured on this server yet.')
        return email(auth,config,args)
    if command=='account_retry_link':
        from .account_browser import retry
        return retry(auth)
    if command=='account_logout':auth.logout();return {'signed_out':True}
    if command=='account_checkout':return checkout(args)
    if command=='account_portal':return open_billing(auth.request('/v1/billing/portal',{}))
    if command=='account_consent':
        if type(args.get('enabled')) is not bool:raise ValueError('Invalid training choice.')
        config=auth.public_request('/v1/auth/config');version=config.get('training',{}).get('version')
        if not isinstance(version,str) or args.get('version')!=version:raise ValueError('The privacy notice changed. Refresh and review it before choosing.')
        result=auth.request('/v1/me/consent',{'enabled':args['enabled'],'version':version},method='PUT')
        privacy_state(auth,auth.me(),config);return result
    if command=='account_delete_data':
        if args.get('confirmation')!='delete-stored-cloud-data':raise ValueError('Confirm stored cloud-data deletion first.')
        result=auth.request('/v1/me/data',method='DELETE')
        with LOCK:PRIVACY.pop(auth.url,None)
        return result
    if command=='account_export':return auth.request('/v1/me/export')
    if command=='account_events':return events(args.get('events'))
    if command=='account_share_message':return share_message(args)
    raise ValueError('Unknown account command.')


def handle(request):
    if request['command'] not in COMMANDS:return False
    from . import cloud_sessions,wk_bridge
    command=request['command'];args=request.get('args') or {}
    def work():
        try:
            result=dispatch(command,args)
            if command=='account_export':
                from .file_export import begin_data_export
                encoded=json.dumps(result,ensure_ascii=False,indent=2).encode()
                cloud_sessions.on_main(lambda:begin_data_export(request['id'],encoded));return
            cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],result))
        except Exception as failure:
            error=failure.public() if isinstance(failure,cloud_auth.CloudError) else str(failure)
            cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],error=error))
    EXECUTOR.submit(work);return True


def editor_operator(conversation,identity,agent_active=False):
    """One event per completed operator-history entry, excluding agent edits."""
    global LAST_EDITOR_OPERATOR
    previous=LAST_EDITOR_OPERATOR;LAST_EDITOR_OPERATOR=identity
    if previous is not None and identity is not None and identity!=previous and not agent_active:
        event(conversation,'editor_action')


def foreground(scene):
    """Called by the native main-thread pump in both views, at bounded cadence."""
    global LAST_FOREGROUND,FOREGROUND_ID
    try:
        import bpy
        from . import cloud_sessions
        operators=bpy.context.window_manager.operators
        operator=operators[-1] if operators else None
        editor_operator(scene.get('fabric_simple_id'),operator.as_pointer() if operator else None,bool(cloud_sessions.JOBS))
    except (AttributeError,IndexError,ReferenceError,RuntimeError):pass
    now=time.monotonic()
    if now-LAST_FOREGROUND<30:return
    try:
        import ctypes,sys
        if sys.platform!='darwin':return
        lib=ctypes.CDLL('/usr/lib/libobjc.A.dylib')
        lib.objc_getClass.argtypes=[ctypes.c_char_p];lib.objc_getClass.restype=ctypes.c_void_p
        lib.sel_registerName.argtypes=[ctypes.c_char_p];lib.sel_registerName.restype=ctypes.c_void_p
        send=ctypes.CFUNCTYPE(ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p)(('objc_msgSend',lib))
        app=send(lib.objc_getClass(b'NSApplication'),lib.sel_registerName(b'sharedApplication'))
        active=ctypes.CFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)(('objc_msgSend',lib))(app,lib.sel_registerName(b'isActive'))
        identity=scene.get('fabric_simple_id')
        duration=(now-LAST_FOREGROUND)*1000 if FOREGROUND_ID==identity and active else 0
        FOREGROUND_ID=identity if active else None;LAST_FOREGROUND=now
        if active:event(identity,'foreground',duration)
    except Exception:LAST_FOREGROUND=now
