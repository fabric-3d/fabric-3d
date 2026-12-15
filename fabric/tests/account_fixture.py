"""Local account/entitlement contract fixture; never calls providers or Stripe."""
import copy
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
import threading
import uuid


class MemoryStore:
    def __init__(self):self.value={};self.lock=threading.RLock()
    def locked(self):return self.lock
    def read(self):return copy.deepcopy(self.value)
    def write(self,value):self.value=copy.deepcopy(value)


class Accounts:
    def __init__(self):
        self.devices={};self.access=None;self.refresh=None;self.rotations=0;self.enrollments=0
        self.guest=True;self.training=False;self.exhausted=False;self.revoked=False
        self.checkout=[];self.analytics=[];self.messages=[];self.deletions=0;self.exchanges=[]
        self.session_requests=0
        self.reject_config=False;self.reject_catalog=False
        self.store=MemoryStore();owner=self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def reply(self,value,status=200):
                raw=json.dumps(value).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
            def body(self):return json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or b'{}')
            def error(self,status,code,message):return self.reply({'error':{'code':code,'message':message,'details':[]}},status)
            def allowed(self):
                if not owner.access or owner.revoked or self.headers.get('Authorization')!='Bearer '+owner.access:
                    self.error(401,'unauthorized','Sign in again.');return False
                return True
            def tokens(self):
                owner.access='access-'+str(uuid.uuid4());owner.refresh='refresh-'+str(uuid.uuid4());owner.revoked=False
                return {'access_token':owner.access,'refresh_token':owner.refresh,'expires_in':3600,'token_type':'Bearer'}
            def do_GET(self):
                if self.path=='/v1/auth/config' and owner.reject_config:return self.error(401,'unauthorized','Invalid or missing API token.')
                if self.path=='/v1/billing/plans' and owner.reject_catalog:return self.error(401,'unauthorized','Invalid or missing API token.')
                if self.path=='/v1/auth/config':return self.reply({'guest_enabled':True,'url':'https://identity.example.test','publishable_key':'fixture-public-key','email_verification_url':'https://cloud.fabric3d.ai/auth/confirm','account_signin_available':True,'training':{'version':'notice-v1','default_enabled':False,'notice':'Optional training. No images or meshes. You can withdraw permission and delete stored data.'}})
                if self.path=='/v1/billing/plans':return self.reply({'unit':'cost-weighted Fabric hour','free_weekly_hours':5,'purchased_credits_carry_over':True,
                    'plans':[{'id':name,'monthly_usd':cost,'included_hours':hours,'available':True} for name,cost,hours in [('free',0,20),('starter',50,100),('pro',100,220),('studio',200,480)]],
                    'topups':[{'id':name,'usd':cost,'credits':credits,'available':True} for name,cost,credits in [('small',25,50),('medium',50,120),('large',100,250)]]})
                if not self.allowed():return
                if self.path=='/ready':return self.reply({'ready':True})
                if self.path=='/v1/ui/bootstrap':return self.reply({'endpoints':{'http_sessions':'/v1/sessions'}})
                if self.path=='/v1/desktop/agents':return self.reply({'agents':[{'id':'all','name':'Fabric','coordinator':True,'enabled':True}]})
                if self.path=='/v1/desktop/protocol':return self.reply({'version':1,'python_execution':False,'commands':dict.fromkeys(['get_scene_info','get_object_info','blender_ui_info','blender_operator_info','blender_operator','blender_ui','capture_viewport','import_asset','export_asset'],{})})
                if self.path=='/v1/me':return self.reply({'id':'fixture-owner','guest':owner.guest,'email':None if owner.guest else 'member@example.test',
                    'usage':{'plan':'free','included_hours':0 if owner.exhausted else 17,'purchased_credits':0,'reserved_hours':1,'cycle':'2026-12','included_expires_at':None,'free_weekly_hours_remaining':0 if owner.exhausted else 2,'weighted':True},
                    'privacy':{'training_enabled':owner.training,'consent_version':'notice-v1' if owner.training else None,'current_consent_version':'notice-v1'}})
                if self.path=='/v1/me/export':return self.reply({'history':[],'metrics':{'foreground_ms':0}})
                self.error(404,'not_found','Not found.')
            def do_POST(self):
                value=self.body()
                if self.path=='/v1/auth/guest':
                    identity=value.get('device_id');secret=value.get('device_secret')
                    if not isinstance(secret,str) or len(secret)<43:return self.error(422,'invalid','Invalid device secret.')
                    if identity in owner.devices and owner.devices[identity]!=secret:return self.error(403,'invalid','Device credential rejected.')
                    if not owner.guest:return self.error(403,'signin_required','Sign in to continue this installation.')
                    owner.devices[identity]=secret;owner.enrollments+=1;return self.reply(self.tokens())
                if self.path=='/v1/auth/refresh':
                    if owner.revoked or value.get('refresh_token')!=owner.refresh:
                        owner.revoked=True;return self.error(401,'refresh_replay','Refresh credential replayed.')
                    owner.rotations+=1;return self.reply(self.tokens())
                if self.path=='/v1/auth/exchange':
                    owner.exchanges.append(value);owner.guest=False;return self.reply(self.tokens())
                if not self.allowed():return
                if self.path=='/v1/auth/link':owner.exchanges.append(value);owner.guest=False;return self.reply(self.tokens())
                if self.path=='/v1/auth/logout':owner.revoked=True;return self.reply({'signed_out':True})
                if self.path=='/v1/billing/checkout':
                    if value.get('purpose') not in {'personal','business'}:return self.error(422,'invalid','Purchase purpose is required.')
                    owner.checkout.append(value);return self.reply({'url':'https://checkout.stripe.com/c/pay/fixture'})
                if self.path=='/v1/billing/portal':return self.reply({'url':'https://billing.stripe.com/p/session/fixture'})
                if self.path=='/v1/analytics/events':owner.analytics.extend(value['events']);return self.reply({'accepted':len(value['events'])})
                if self.path=='/v1/analytics/conversations':
                    if not owner.training:return self.error(403,'consent_required','Training permission required.')
                    owner.messages.append(value);return self.reply({'accepted':True})
                if self.path=='/v1/sessions':owner.session_requests+=1;return self.error(402,'payment_required','Your Fabric hours are exhausted.')
                self.error(404,'not_found','Not found.')
            def do_PUT(self):
                value=self.body()
                if not self.allowed():return
                if self.path=='/v1/me/consent':owner.training=value['enabled'];return self.reply({'training_enabled':owner.training,'version':'notice-v1'})
                self.error(404,'not_found','Not found.')
            def do_DELETE(self):
                if not self.allowed():return
                if self.path=='/v1/me/data':owner.deletions+=1;owner.training=False;return self.reply({'deleted':True,'billing_records_retained':True})
                self.error(404,'not_found','Not found.')
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler);self.server.daemon_threads=True
        self.url='http://127.0.0.1:'+str(self.server.server_port)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
    def close(self):self.server.shutdown();self.server.server_close()
