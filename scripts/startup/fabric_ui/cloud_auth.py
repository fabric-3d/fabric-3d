# SPDX-License-Identifier: GPL-2.0-or-later
"""Individual guest/account credentials and coordinated single-use rotation.

Public reference: server docs/accounts.md. No provider/admin key is bundled.
All network and credential-store access belongs on background threads.
"""
import json
import math
from pathlib import Path
import secrets
import ssl
import threading
import time
import uuid
from urllib.error import HTTPError
from urllib.request import Request,HTTPRedirectHandler,HTTPSHandler,build_opener
from .credential_store import Store
from .cloud_origin import normalize_url


class CloudError(RuntimeError):
    def __init__(self,status,code,message,details=None):
        super().__init__(message)
        self.status=status;self.code=code;self.details=details or []

    def public(self):return {'status':self.status,'code':self.code,'message':str(self),'details':self.details}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


def opener():
    cafile='/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
    return build_opener(NoRedirect(),HTTPSHandler(context=ssl.create_default_context(cafile=cafile)))


def response_error(error):
    defaults={401:'Sign in again to connect Fabric Cloud.',403:'This account is not authorized for that action.',
              402:'Your available Fabric hours and credits are exhausted.',404:'This cloud API is not available on the server.',
              409:'This action conflicts with the current server state. Refresh and try again.',
              426:'Update Fabric3D to use the supported cloud protocol.',429:'The cloud request limit was reached. Try again later.'}
    message=defaults.get(error.code,'Cloud returned HTTP '+str(error.code)+'.');code='http_'+str(error.code);details=[]
    try:
        value=json.loads(error.read(64_000));value=value.get('error',{})
        if isinstance(value,dict):
            message=str(value.get('message') or message)[:1000];code=str(value.get('code') or code)[:100]
            for item in value.get('details',[])[:12]:
                if isinstance(item,dict):details.append({key:item[key] for key in ('location','code','message') if key in item})
    except (ValueError,TypeError,AttributeError,OSError):pass
    return CloudError(error.code,code,message,details)


class Session:
    def __init__(self,url,store=None,network=None):
        self.url=normalize_url(url);self.store=store or Store(self.url);self.network=network or opener()

    def public_request(self,route,body=None,method=None,token=None,timeout=15):
        request=Request(self.url+route,data=json.dumps(body).encode() if body is not None else None,method=method,
                        headers={'Accept':'application/json','Content-Type':'application/json','User-Agent':'Fabric3D/1',
                                 **({'Authorization':'Bearer '+token} if token else {})})
        try:
            with self.network.open(request,timeout=timeout) as response:
                value=json.load(response)
                if not isinstance(value,dict):raise ValueError('Invalid cloud response.')
                return value
        except HTTPError as error:raise response_error(error) from None

    def _save_tokens(self,record,value):
        access=value.get('access_token');refresh=value.get('refresh_token');expires=value.get('expires_in')
        if not isinstance(access,str) or not access or any(c in access for c in '\r\n') or not isinstance(refresh,str) or len(refresh)<32 or type(expires) not in {int,float} or not math.isfinite(expires) or expires<=0:
            raise CloudError(502,'invalid_credentials','Cloud returned invalid account credentials.')
        record.update(access_token=access,refresh_token=refresh,expires_at=time.time()+expires,refresh_pending=False,auth_required=False)
        self.store.write(record)
        return access

    def token(self,rejected=None):
        with self.store.locked():
            record=self.store.read()
            if record.get('auth_required'):raise CloudError(401,'signin_required','Sign in again to connect Fabric Cloud. Your scene and conversations are kept.')
            current=record.get('access_token')
            if current and not record.get('refresh_pending') and (current!=rejected if rejected else record.get('expires_at',0)>time.time()+45):return current
            if record.get('refresh_token') and not record.get('refresh_pending'):
                # Persist uncertainty BEFORE the one-use request. Another process
                # must never replay the refresh after a crash or ambiguous timeout.
                record['refresh_pending']=True;self.store.write(record)
                try:
                    value=self.public_request('/v1/auth/refresh',{'refresh_token':record['refresh_token']})
                    return self._save_tokens(record,value)
                except Exception:
                    if not record.get('guest',True):
                        record['auth_required']=True;self.store.write(record)
                        raise CloudError(401,'signin_required','The account session could not be safely refreshed. Sign in again; your work is kept.') from None
                    raise
            if record.get('refresh_pending') and not record.get('guest',True):
                record['auth_required']=True;self.store.write(record)
                raise CloudError(401,'signin_required','Sign in again to resume the account session.')
            if not record.get('device_id'):
                record.update(device_id=str(uuid.uuid4()),device_secret=secrets.token_urlsafe(32),guest=True,welcomed=False)
                self.store.write(record)
            try:value=self.public_request('/v1/auth/guest',{'device_id':record['device_id'],'device_secret':record['device_secret']})
            except CloudError as error:
                if error.status in {403,409} and 'sign in' in str(error).lower():
                    record['auth_required']=True;self.store.write(record)
                raise
            return self._save_tokens(record,value)

    def open(self,route,data=None,method=None,headers=None,timeout=28):
        if (not route.startswith('/v1/') and route!='/ready') or route.startswith('//'):raise ValueError('Invalid cloud API route.')
        token=self.token()
        def request(token):
            return Request(self.url+route,data=data,method=method,headers={**(headers or {}),'Authorization':'Bearer '+token,'User-Agent':'Fabric3D/1'})
        try:return self.network.open(request(token),timeout=timeout)
        except HTTPError as error:
            if error.code!=401:raise
            error.close()
            # Authentication rejection precedes execution. Only this status may
            # retry the original request after coordinated credential rotation.
            token=self.token(rejected=token)
            return self.network.open(request(token),timeout=timeout)

    def request(self,route,body=None,method=None,timeout=28):
        try:
            with self.open(route,json.dumps(body).encode() if body is not None else None,method,
                           {'Accept':'application/json','Content-Type':'application/json'},timeout) as response:
                value=json.load(response)
                if not isinstance(value,dict):raise ValueError('Invalid cloud response.')
                return value
        except HTTPError as error:raise response_error(error) from None

    def link(self,identity_token):
        # Keep the original device/usage identity. Never enroll a fresh guest
        # when linking fails or an existing account has active guest runs.
        try:token=self.token()
        except CloudError as error:
            if error.status!=401:raise
            token=None
        with self.store.locked():
            record=self.store.read()
            route='/v1/auth/link' if record.get('guest',True) and token else '/v1/auth/exchange'
            value=self.public_request(route,{'identity_token':identity_token},token=token if route.endswith('/link') else None)
            record.update(guest=False,welcomed=True)
            record.pop('task_owner_id',None)
            self._save_tokens(record,value)
        return self.me()

    def me(self):
        value=self.request('/v1/me')
        self.remember_task_owner(value.get('id'))
        with self.store.locked():
            record=self.store.read();guest=bool(value.get('guest',True))
            if record.get('guest')!=guest:record['guest']=guest;self.store.write(record)
        return value

    def remember_task_owner(self,owner):
        if not isinstance(owner,str) or not owner:raise ValueError('Cloud did not identify the authenticated account.')
        with self.store.locked():
            record=self.store.read()
            if record.get('task_owner_id')!=owner:
                record['task_owner_id']=owner;self.store.write(record)

    def cached_task_owner(self):
        # This account binding is kept with OS credentials, never in UI state.
        with self.store.locked():
            record=self.store.read()
            return None if record.get('auth_required') else record.get('task_owner_id')

    def welcomed(self):
        with self.store.locked():
            record=self.store.read();record['welcomed']=True;self.store.write(record)

    def logout(self):
        token=self.token()
        with self.store.locked():
            record=self.store.read()
            self.public_request('/v1/auth/logout',{},token=token)
            for key in ('access_token','refresh_token','expires_at'):record.pop(key,None)
            record.pop('task_owner_id',None)
            record.update(auth_required=True,refresh_pending=False);self.store.write(record)


_SESSIONS={};_LOCK=threading.Lock()


def session(url):
    url=normalize_url(url)
    with _LOCK:
        if url not in _SESSIONS:_SESSIONS[url]=Session(url)
        return _SESSIONS[url]
