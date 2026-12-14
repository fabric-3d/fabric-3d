# SPDX-License-Identifier: GPL-2.0-or-later
"""System-browser account flows. PKCE callbacks and passwords stay native."""
import base64
import hashlib
import html
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import re
import secrets
import threading
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs,urlencode,urlsplit
from urllib.request import Request
import webbrowser
from .cloud_auth import CloudError,opener

FLOWS={};LOCK=threading.Lock()


class Flow:
    def __init__(self,session,config,mode,embedded=False):
        self.session=session;self.mode=mode;self.id=secrets.token_urlsafe(32)
        self.embedded=embedded
        self.verifier=secrets.token_urlsafe(64)
        self.challenge=base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).decode().rstrip('=')
        self.url=str(config.get('url','')).rstrip('/')
        parsed=urlsplit(self.url)
        if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError('Account sign-in is not configured on this server.')
        if not self.url.endswith('/auth/v1'):self.url+='/auth/v1'
        self.key=config.get('publishable_key')
        if not isinstance(self.key,str) or not self.key:raise ValueError('Account sign-in is not configured on this server.')
        self.email_verification_url=str(config.get('email_verification_url') or '')
        if self.email_verification_url:
            verification=urlsplit(self.email_verification_url)
            if verification.scheme!='https' or not verification.hostname or any((verification.username,verification.password,verification.query,verification.fragment)):
                raise ValueError('Email verification is not configured correctly on this server.')
        self.gateway=str(config.get('google_gateway_url') or '').rstrip('/')
        if self.gateway:
            gateway=urlsplit(self.gateway)
            if gateway.scheme!='https' or not gateway.hostname or gateway.username or gateway.password or gateway.query or gateway.fragment or gateway.path:
                raise ValueError('The Google sign-in service is not configured correctly.')
        self.callback_lock=threading.Lock();self.callback_received=False
        self.status='waiting';self.error=None;self.identity=None;self.created=time.monotonic()
        self.network=opener()
        owner=self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def page(self,body,status=200):
                data=owner.page(body).encode()
                self.send_response(status);self.send_header('Content-Type','text/html; charset=utf-8')
                self.send_header('Content-Length',str(len(data)));self.send_header('Cache-Control','no-store')
                self.send_header('Referrer-Policy','no-referrer')
                self.send_header('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
                self.end_headers();self.wfile.write(data)
            def valid(self):
                return self.headers.get('Host')==urlsplit(owner.origin).netloc and urlsplit(self.path).path.startswith('/'+owner.id+'/')
            def do_GET(self):
                if not self.valid():return self.page('This sign-in link is invalid.',404)
                path=urlsplit(self.path).path
                if path==owner.callback_path:
                    query=parse_qs(urlsplit(self.path).query)
                    try:
                        if query.get('error'):raise ValueError('Sign-in was cancelled or the verification link expired.')
                        code=query.get('code',[''])[0]
                        if not 1<=len(code)<=4096:raise ValueError('The account callback did not contain an authorization code.')
                        if owner.mode=='google' and owner.gateway:
                            with owner.callback_lock:
                                if owner.callback_received:return self.page('This sign-in callback has already been used.',409)
                                owner.callback_received=True
                            value=owner.gateway_request('/v1/desktop/redeem',{'code':code,'code_verifier':owner.verifier})
                        else:value=owner.identity_request('/token?grant_type=pkce',{'auth_code':code,'code_verifier':owner.verifier})
                        owner.identity=value['access_token']
                        if owner.mode=='recovery':
                            if owner.embedded:
                                owner.status='reset_required';owner.error=None;owner.redraw()
                                return self.page('Return to Settings → Account in Fabric3D to set your new password.')
                            return self.page(owner.reset_form())
                        owner.finish();return self.page('You are signed in. Return to Fabric3D; your scene and conversation are still open.')
                    except Exception as error:
                        owner.error=str(error);owner.status='error'
                        return self.page(html.escape(str(error)),400)
                return self.page(owner.form())
            def do_POST(self):
                if not self.valid() or self.headers.get('Origin')!=owner.origin:return self.page('Invalid sign-in form.',403)
                try:
                    size=int(self.headers.get('Content-Length','0'))
                    if not 0<size<=16384:raise ValueError('Invalid sign-in form.')
                    data=parse_qs(self.rfile.read(size).decode())
                    if data.get('csrf',[''])[0]!=owner.id:raise ValueError('Invalid sign-in form.')
                    action=data.get('action',['signin'])[0];email=data.get('email',[''])[0];password=data.get('password',[''])[0]
                    if action=='reset':
                        if not owner.identity:raise ValueError('Open a current password recovery link first.')
                        if len(password)<8:raise ValueError('Use at least eight characters for the new password.')
                        owner.identity_request('/user',{'password':password},method='PUT',token=owner.identity)
                        owner.finish();return self.page('Password updated. Return to Fabric3D.')
                    if not 3<=len(email)<=320:raise ValueError('Enter an email address.')
                    if action in {'signup','recover'}:
                        payload,redirect=owner.email_payload(action,email,password)
                        owner.mode='recovery' if action=='recover' else 'email'
                        value=owner.identity_request(('/recover' if action=='recover' else '/signup')+'?'+urlencode({'redirect_to':redirect}),payload)
                        if value.get('access_token'):
                            owner.identity=value['access_token'];owner.finish();return self.page('Signed in. Return to Fabric3D.')
                        message=('Check your email to verify your account. Then return to Fabric3D and sign in.' if action=='signup' else 'Check your email for the recovery link. Keep Fabric3D open.')
                        return self.page(message+owner.form())
                    if action!='signin':raise ValueError('Unknown account action.')
                    value=owner.identity_request('/token?grant_type=password',{'email':email,'password':password})
                    owner.identity=value['access_token'];owner.finish()
                    self.page('Signed in. Return to Fabric3D; your scene and conversation are still open.')
                except Exception as error:
                    owner.error=str(error);owner.status='error';self.page(html.escape(str(error))+owner.form(),400)
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler);self.server.daemon_threads=True
        self.origin='http://127.0.0.1:'+str(self.server.server_port)
        self.callback_path='/'+self.id+'/callback';self.callback=self.origin+self.callback_path
        threading.Thread(target=self.server.serve_forever,daemon=True,name='FabricAccountCallback').start()
        def expire():
            threading.Event().wait(600);self.server.shutdown();self.server.server_close()
            with LOCK:FLOWS.pop(self.id,None)
        threading.Thread(target=expire,daemon=True,name='FabricAccountExpiry').start()

    def identity_request(self,route,body,method=None,token=None):
        request=Request(self.url+route,data=json.dumps(body).encode(),method=method,
                        headers={'apikey':self.key,'Content-Type':'application/json',**({'Authorization':'Bearer '+token} if token else {})})
        try:
            with self.network.open(request,timeout=20) as response:return json.load(response)
        except HTTPError as error:
            try:
                value=json.loads(error.read(32000));message=str(value.get('msg') or value.get('message') or value.get('error_description') or 'Account sign-in failed.')[:500]
            except (ValueError,AttributeError):message='Account sign-in failed. Check the email verification and try again.'
            raise ValueError(message) from None

    def gateway_request(self,route,body):
        request=Request(self.gateway+route,data=json.dumps(body).encode(),headers={'Content-Type':'application/json','Accept':'application/json'})
        try:
            with self.network.open(request,timeout=20) as response:
                value=json.loads(response.read(32000))
                if not isinstance(value,dict):raise ValueError('Invalid sign-in service response.')
                return value
        except HTTPError:
            # Do not expose request bodies or identity provider tokens in UI errors.
            raise ValueError('Google sign-in could not be completed. Start sign-in again in Fabric3D.') from None

    def email_payload(self,action,email,password=''):
        if action=='signup':
            if not self.email_verification_url:
                raise ValueError('This server needs the email verification update before creating accounts. You can still sign in.')
            # Verification must survive application exit. No desktop PKCE secret
            # is needed: the hosted page verifies email, and native sign-in then
            # links the existing guest account without losing its scene/history.
            return {'email':email,'password':password},self.email_verification_url
        return {'email':email,'code_challenge':self.challenge,'code_challenge_method':'s256'},self.callback

    def submit_email(self,action,email='',password=''):
        """Native Account form; neither credentials nor tokens enter the renderer."""
        if action not in {'signin','signup','recover','reset'}:raise ValueError('Unknown account action.')
        if not isinstance(email,str) or not isinstance(password,str) or len(password)>1024:raise ValueError('Invalid sign-in form.')
        self.error=None
        try:
            if action=='reset':
                if self.mode!='recovery' or self.status!='reset_required' or not self.identity:
                    raise ValueError('Open a current password recovery link first.')
                if len(password)<8:raise ValueError('Use at least eight characters for the new password.')
                self.identity_request('/user',{'password':password},method='PUT',token=self.identity)
                self.finish();return {'state':'complete'}
            email=email.strip()
            if not 3<=len(email)<=320 or '@' not in email or any(c.isspace() for c in email):raise ValueError('Enter an email address.')
            if action in {'signin','signup'} and not password:raise ValueError('Enter your password.')
            if action=='signup' and len(password)<8:raise ValueError('Use at least eight characters for the password.')
            self.mode='recovery' if action=='recover' else 'email'
            if action=='signin':
                value=self.identity_request('/token?grant_type=password',{'email':email,'password':password})
            else:
                payload,redirect=self.email_payload(action,email,password)
                value=self.identity_request(('/recover' if action=='recover' else '/signup')+'?'+urlencode({'redirect_to':redirect}),payload)
            if value.get('access_token'):
                self.identity=value['access_token'];self.finish()
            else:self.status='recovery_sent' if action=='recover' else 'verification_required'
            return {'state':self.status}
        except Exception as error:
            # Keep an authenticated recovery session usable after validation or
            # password-policy errors, and a verified identity after link conflicts.
            if self.status!='reset_required':self.status='error'
            self.error=str(error);raise
        finally:self.redraw()

    def redraw(self):
        from . import cloud_connection
        if isinstance(getattr(self.session,'url',None),str) and self.session.url==cloud_connection.connection()[0]:
            from .account_services import status
            status(recheck=True)

    def finish(self):
        if not self.identity:raise ValueError('Complete account verification first.')
        self.session.link(self.identity)
        self.identity=None;self.status='complete';self.error=None
        self.redraw()

    def page(self,body):
        return '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Fabric3D account</title><style>body{font:16px/1.5 system-ui;background:#f0efe9;color:#242629;max-width:440px;margin:8vh auto;padding:24px}h1{font-size:26px}form{display:grid;gap:12px;margin-top:24px}input,button{font:inherit;padding:12px;border:1px solid #aaa;background:#fff;color:#222}button{cursor:pointer}small{color:#555}</style><h1>Fabric3D</h1>'+body+'</html>'

    def form(self):
        return '<form method="post" action="/'+self.id+'/submit"><input type="hidden" name="csrf" value="'+self.id+'"><label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" autocomplete="current-password"></label><button name="action" value="signin">Sign in</button><button name="action" value="signup">Create account</button><button name="action" value="recover">Send password recovery email</button><small>Verify your email before signing in. Your scene and conversation stay open in Fabric3D.</small></form>'

    def reset_form(self):
        return '<form method="post" action="/'+self.id+'/submit"><input type="hidden" name="csrf" value="'+self.id+'"><input name="password" type="password" minlength="8" autocomplete="new-password" placeholder="New password" required><button name="action" value="reset">Update password</button></form>'

    def open(self):
        url=self.origin+'/'+self.id+'/signin'
        if self.mode=='google':
            if self.gateway:
                value=self.gateway_request('/v1/desktop/start',{'redirect_uri':self.callback,'code_challenge':self.challenge})
                url=value.get('url','');parsed=urlsplit(url)
                if parsed.scheme!='https' or parsed.netloc!=urlsplit(self.gateway).netloc or not re.fullmatch(r'/signin/[A-Za-z0-9_-]{43}',parsed.path) or parsed.query or parsed.fragment or parsed.username or parsed.password:
                    raise ValueError('The sign-in service returned an invalid browser link.')
            else:url=self.url+'/authorize?'+urlencode({'provider':'google','redirect_to':self.callback,'code_challenge':self.challenge,'code_challenge_method':'s256'})
        webbrowser.open(url)


def begin(session,config,mode):
    if mode not in {'google','email'}:raise ValueError('Choose Google or email sign-in.')
    flow=Flow(session,config,mode)
    with LOCK:FLOWS[flow.id]=flow
    flow.open()
    return {'opened':True,'flow':flow.id}


def email(session,config,args):
    with LOCK:
        values=[flow for flow in FLOWS.values() if flow.session is session and flow.embedded and flow.status!='complete']
        flow=max(values,key=lambda value:value.created) if values else None
        if not flow:
            if args.get('action')=='reset':raise ValueError('Open a current password recovery link first.')
            flow=Flow(session,config,'email',embedded=True);FLOWS[flow.id]=flow
    return flow.submit_email(args.get('action'),args.get('email',''),args.get('password',''))


def status(session):
    with LOCK:
        values=[flow for flow in FLOWS.values() if flow.session is session]
        flow=max(values,key=lambda value:value.created) if values else None
        return {'state':flow.status,'error':flow.error,'retry':bool(flow.identity and flow.status=='error')} if flow else None


def retry(session):
    with LOCK:
        values=[flow for flow in FLOWS.values() if flow.session is session and flow.identity]
        flow=max(values,key=lambda value:value.created) if values else None
    if not flow:raise ValueError('Start sign-in again.')
    flow.finish();return {'linked':True}
