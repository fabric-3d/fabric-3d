# SPDX-License-Identifier: GPL-2.0-or-later
"""User-initiated setup checks; discovery is read-only, generation is explicit."""
import base64
import copy
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import threading
import time
from urllib.parse import urlsplit
from . import account_services,cloud_connection,cloud_sessions,local_profiles

VERSION=5
# Use the public capability for both schema discovery and job submission.
IMAGE_TOOL='image.generate'
IMAGE_TIMEOUT=180
KEYS=('account','cloud_connection','agent_connection','text','cloud_call','image')
MANAGERS={}
LOCK=threading.Lock()


def clean_checks():return {key:{'state':'pending','message':''} for key in KEYS}


def model_allowance_exhausted(me):
    """Skip a paid diagnostic only when server balances clearly show none available.

    This is presentation, not enforcement: actual operations remain server-gated.
    Older Cloud sessions can omit the typed 402 from a model failure.
    """
    usage=me.get('usage',{}) if isinstance(me,dict) else {}
    if not isinstance(usage,dict):return False
    included=usage.get('included_hours');credits=usage.get('purchased_credits')
    weekly=usage.get('free_weekly_hours_remaining')
    def valid(value):return isinstance(value,(int,float)) and not isinstance(value,bool) and value>=0
    if not valid(included) or not valid(credits) or weekly is not None and not valid(weekly):return False
    return credits==0 and (min(included,weekly) if weekly is not None else included)==0


def approve_image_request(phase,submitted,route,method,payload):
    if method!='POST':return False
    if (phase!='image' or submitted or route!='/v1/jobs' or not isinstance(payload,dict)
        or payload.get('tool')!=IMAGE_TOOL or set(payload)!={'tool','arguments'}
        or not isinstance(payload.get('arguments'),dict)):
        raise ValueError('Setup permits one request to '+IMAGE_TOOL+'. Generation is never retried automatically.')
    return True


def ready(checks,key=None):
    # Local execution does not require Cloud orchestration or model allowance.
    # Still require a verified account, local connection and real text response.
    local=bool(key and key!='fabric_cloud')
    required={'account','agent_connection','text'} if local else set(KEYS)-{'image'}
    for name in KEYS:
        check=checks.get(name,{})
        allowed={'passed'}
        if name not in required:
            if name=='image':allowed.add('skipped')
            if local or check.get('status')==402:allowed.add('warning')
        if check.get('state') not in allowed:return False
    return True


class CheckClient:
    """Diagnostic requests must not inherit the normal 30-minute tool wait."""
    def __init__(self,client,deadline):self.client=client;self.deadline=deadline
    def __getattr__(self,name):return getattr(self.client,name)
    def timeout(self,value):
        remaining=self.deadline-time.monotonic()
        if remaining<=0:raise TimeoutError('Setup check time limit reached.')
        # Desktop event polling may hold the response for 25 seconds. Keep
        # network margin while the independent diagnostic deadline bounds work.
        return min(value,28,remaining)
    def open(self,route,data=None,method=None,headers=None,timeout=28):
        return self.client.open(route,data,method,headers,self.timeout(timeout))
    def request(self,route,body=None,timeout=28,method=None):
        return self.client.request(route,body,self.timeout(timeout),method)


class Manager:
    def __init__(self,root):
        self.root=Path(root);self.lock=threading.RLock();self.cancelled=threading.Event();self.job=None
        self.value={'checks':clean_checks(),'choices':[],'busy':False,'complete':False,'selected':None,'error':None}
        self.owner=None;self.auth=None;self.client=None;self.choices={}
        self.skip_image=threading.Event()

    def snapshot(self):
        with self.lock:return copy.deepcopy(self.value)

    def update(self,**values):
        with self.lock:self.value.update(values)

    def check(self,name,state,message='',**details):
        with self.lock:self.value['checks'][name]={'state':state,'message':message,**details,**({'started_at':time.time()} if state=='running' else {})}

    def identity(self,me,url):return hashlib.sha256((url+'\0'+str(me['id'])).encode()).hexdigest()

    def profile(self,key):
        if key=='fabric_cloud':return None
        if key.startswith('profile:'):return local_profiles.get(self.root,key.split(':',1)[1])
        name='agy' if key=='antigravity' else key
        if key not in {'codex','claude','gemini','antigravity'}:raise ValueError('Choose an available agent.')
        path=cloud_connection.find_cli(name)
        if not path:raise ValueError('This agent is no longer installed. Connect it again.')
        return local_profiles.normalize({'name':'Antigravity' if key=='antigravity' else key.title(),
            'protocol':key,'executable':path,'args':[],'model':''})

    def signature(self,key):
        profile=self.profile(key)
        if profile:
            profile={k:v for k,v in profile.items() if k!='id' or key.startswith('profile:')}
        return hashlib.sha256(json.dumps({'version':VERSION,'owner':self.owner,'key':key,'profile':profile},sort_keys=True).encode()).hexdigest()

    def local_choices(self):
        choices=[]
        for key,name in [('codex','Codex'),('claude','Claude Code'),('gemini','Gemini')]:
            if cloud_connection.find_cli(key):choices.append({'key':key,'name':name,'choice':{'backend':key}})
        profiles=local_profiles.listing(self.root)
        for profile in profiles:
            if profile['enabled'] and profile['available']:choices.append({'key':'profile:'+profile['id'],'name':profile['name'],
                'choice':{'backend':'custom_local','provider':profile['id'],'model':profile['model'] or None}})
        if cloud_connection.find_cli('agy') and not any(p['protocol']=='antigravity' and p['enabled'] and p['available'] for p in profiles):
            choices.append({'key':'antigravity','name':'Antigravity','choice':{'backend':'custom_local'}})
        return choices

    def discover(self):
        if self.snapshot()['busy']:return self.snapshot()
        self.auth=account_services.session()
        try:
            self.check('account','running')
            me=self.auth.me()
            if me.get('guest') is not False:raise ValueError('Sign in with Google before choosing an agent.')
            owner=self.identity(me,self.auth.url)
            if owner!=self.owner:self.value.update(checks=clean_checks(),complete=False,selected=None,error=None)
            self.owner=owner;self.update(account_id=me['id'])
            self.check('account','passed','Guest' if me.get('guest') else 'Signed in')
            # Freeze credentials for this setup attempt. A later sign-out/account
            # change cannot redirect its active requests into another identity.
            self.client=cloud_sessions.Client((self.auth.url,self.auth.token()));self.client.auth=self.auth
            choices=self.local_choices();self.agent=None
            self.choices={c['key']:c for c in choices};self.update(choices=choices)
            self.check('cloud_connection','running')
            health=self.client.request('/ready');bootstrap=self.client.request('/v1/ui/bootstrap')
            protocol=self.client.request('/v1/desktop/protocol')
            from .desktop_contract import VERSION as desktop_version,COMMANDS
            if protocol.get('version')!=desktop_version or protocol.get('python_execution') is not False or not set(COMMANDS)<=set(protocol.get('commands',{})):
                raise ValueError('Cloud desktop protocol is incompatible. Update Fabric3D and the server together.')
            connected=health.get('ready',health.get('ok')) is True
            available=connected and bool(bootstrap.get('endpoints',{}).get('http_sessions')) and bootstrap.get('execution',{}).get('agent_runs_available',True) is True
            connection={'state':'connected' if connected else 'unavailable','reachable':True,'authenticated':True,'agents':available,
                'label':'Cloud connected' if available else 'Cloud connected · agents unavailable','url':self.auth.url}
            self.update(connection=connection);cloud_connection.publish(connection,self.auth.url)
            if not connected:raise ValueError('Fabric Cloud is not ready. Retry the connection check.')
            self.check('cloud_connection','passed','Connected')
            registry=self.client.request('/v1/desktop/agents')
            enabled=[a for a in registry.get('agents',[]) if a.get('enabled') and not a.get('hidden')]
            coordinator=next((a['id'] for a in enabled if a.get('coordinator')),enabled[0]['id'] if enabled else None)
            self.agent=coordinator
            if available and coordinator:choices.insert(0,{'key':'fabric_cloud','name':'Fabric Cloud','choice':{'backend':'fabric_cloud'}})
            self.choices={c['key']:c for c in choices};self.update(choices=choices,error=None)
        except Exception as error:
            name='account' if self.value['checks']['account']['state']!='passed' else 'cloud_connection'
            self.check(name,'failed',str(error),status=getattr(error,'status',None));self.update(error=str(error),complete=False)
        self.restore_saved()
        return self.snapshot()

    def restore_saved(self):
        if self.snapshot()['checks']['account']['state']!='passed':return
        path=self.root/'setup-checks.json'
        try:
            if not path.is_file() or path.stat().st_size>=32000:return
            saved=json.loads(path.read_text());key=saved.get('selected')
            if key not in self.choices or not saved.get('complete') or saved.get('signature')!=self.signature(key):return
            checks=copy.deepcopy(saved['checks']);connection=self.snapshot()['checks']['cloud_connection']
            if connection['state']!='passed':
                if key=='fabric_cloud':return
                checks['cloud_connection']={**connection,'state':'warning'}
            if ready(checks,key):self.update(selected=key,checks=checks,complete=True,error=None,checked_at=saved.get('checked_at'))
        except (OSError,ValueError,KeyError,TypeError):return

    def cancel(self):
        self.cancelled.set()
        with self.lock:job=self.job
        if job:
            job.stopped.set()
            try:job.message({'type':'stop'})
            except Exception:pass
        return self.snapshot()

    def skip(self):
        with self.lock:
            if not ready({**self.value['checks'],'image':{'state':'skipped'}},self.value['selected']):
                raise ValueError('Complete the connection and text checks first.')
            if self.value['checks']['image']['state']=='passed':return self.snapshot()
            self.skip_image.set();job=self.job
            self.check('image','skipped','Not verified. You can test image generation later.')
            self.update(error=None)
            if not self.value['busy']:self.save_complete()
        if job:self.stop_job(job)
        return self.snapshot()

    @staticmethod
    def stop_job(job):
        job.stopped.set()
        def stop():
            try:job.message({'type':'stop'})
            except Exception:pass
        threading.Thread(target=stop,daemon=True,name='FabricSetupStop').start()

    def save_complete(self):
        self.still_owned()
        state=self.snapshot()
        if not ready(state['checks'],state['selected']):raise ValueError('Complete the required setup checks first.')
        self.update(complete=True,checked_at=time.time())
        saved={k:self.snapshot()[k] for k in ['checks','selected','complete','checked_at']}
        saved['signature']=self.signature(saved['selected'])
        from .ui_commands import atomic_write
        atomic_write(self.root/'setup-checks.json',json.dumps(saved).encode())

    def still_owned(self):
        if self.cancelled.is_set():raise RuntimeError('Setup checks stopped.')
        me=self.auth.me()
        if me.get('guest') is not False:raise RuntimeError('Sign in with Google to complete setup.')
        if self.identity(me,self.auth.url)!=self.owner or cloud_connection.connection()[0]!=self.auth.url:
            raise RuntimeError('The account or server changed. Run setup again.')
        return me

    def probe(self,key,phase,nonce,folder):
        self.still_owned()
        manager=self
        from .local_agents import LocalJob
        base=cloud_sessions.Job if key=='fabric_cloud' else LocalJob
        class Probe(base):
            diagnostic=True
            cloud_called=False
            submitted_image=False
            tool_error=None
            def execute_native(self,*args,**kwargs):return {'error':'Setup checks do not access or modify the user scene.'}
            def finish(self,result=None,stopped=False):return {**(result or {}),'stopped':stopped}
            def question(self,value):raise RuntimeError('The agent requested input during setup. Check its sign-in or permissions and retry explicitly.')
            def call(self,name,args):
                if self.stopped.is_set():raise RuntimeError('Setup checks stopped.')
                if name=='fabric_cloud_request':
                    route=args.get('route','');method=args.get('method','GET')
                    try:
                        if not route:raise ValueError('fabric_cloud_request requires route and payload; path and body are not supported.')
                        with manager.lock:
                            if approve_image_request(phase,self.submitted_image,route,method,args.get('payload')):self.submitted_image=True
                        result=super().call(name,args)
                    except Exception as error:self.tool_error=error;raise
                    if method=='GET' and route=='/v1/tools' and result:self.cloud_called=True
                    return result
                if name in {'get_user_notes','show_image'}:return super().call(name,args)
                raise ValueError('This tool is not part of setup. Use Fabric Cloud tools without editing the scene.')
        prefix='This is a user-requested Fabric3D setup check in an isolated session. Never edit a scene, inspect unrelated files, render, or create a mesh. '
        if phase=='text':
            prompt=prefix+'Reply with exactly '+nonce+'. Do not call tools or generate images in this text check.'
        elif phase=='cloud':
            prompt=prefix+'Call fabric_cloud_request with GET /v1/tools exactly once. Do not create a session or generate anything. Then reply with exactly '+nonce+'.'
        else:
            schema=self.client.request('/v1/tools/'+IMAGE_TOOL)
            if schema.get('name')!=IMAGE_TOOL:raise ValueError('The cloud image tool is unavailable.')
            request={'tool':IMAGE_TOOL,'arguments':{'prompt':'A single blue circle on a white background','size':'512x512'}}
            if key=='fabric_cloud':
                instruction='Invoke '+IMAGE_TOOL+' exactly once with '+json.dumps(request['arguments'])+' and return its actual PNG artifact in your result.'
            else:
                call={'method':'POST','route':'/v1/jobs','payload':request}
                instruction='Call the fabric_cloud_request MCP tool exactly once with these exact tool arguments: '+json.dumps(call)+'. The MCP tool fields are method, route and payload; never use path or body. Poll using fabric_cloud_request with method GET and route /v1/jobs/<returned-id> until status is succeeded, then call it with method GET and route /v1/jobs/<returned-id>/result. The bridge retains the returned image artifact automatically.'
            prompt=prefix+'This is a connectivity diagnostic, not an artwork task. The image tool schema is already supplied below; do not search for tools, skills, files or documentation. '+instruction+' Never retry generation. Do not edit the scene. End your reply with '+nonce+'.\nTool schema: '+json.dumps({'name':schema['name'],'input_schema':schema['input_schema']})
        timeout=IMAGE_TIMEOUT if phase=='image' else 90
        choice=self.choices[key]['choice'];args={'jobId':'setup-'+secrets.token_hex(12),'sceneId':self.run_id,'prompt':prompt,
            'agent':self.agent or 'all','agentBackend':choice['backend'],'localAgent':choice.get('provider'),
            'localModel':choice.get('model'),'harness':'solo','turnTimeS':timeout,
            'conversationEffort':'low','stepTimeS':90,'referenceApproval':'never'}
        if key=='fabric_cloud':job=Probe(args,None)
        else:job=Probe(args,None,folder,profile_root=self.root)
        job.client=CheckClient(self.client,time.monotonic()+timeout);job.images.client=job.client
        with self.lock:self.job=job
        if self.cancelled.is_set() or (phase=='image' and self.skip_image.is_set()):job.stopped.set()
        expired=threading.Event()
        def expire():expired.set();self.stop_job(job)
        watchdog=threading.Timer(timeout,expire);watchdog.daemon=True;watchdog.start()
        try:
            try:result=job.run()
            except Exception:
                # MCP errors may be followed by a CLI failure. Retain the
                # server's typed response rather than disguising a 402 as a
                # disconnected local agent or an invalid image.
                if job.tool_error:raise job.tool_error
                raise
        finally:watchdog.cancel()
        if expired.is_set():raise TimeoutError('The image service did not finish within three minutes. Its submitted request may still complete; generation was not retried automatically.' if phase=='image' else 'The text check timed out. Check the agent sign-in and try again explicitly.')
        if result.get('stopped') or self.cancelled.is_set():raise RuntimeError('Setup checks stopped.')
        if result.get('task_status')=='awaiting_budget':
            from .cloud_auth import CloudError
            raise CloudError(402,'payment_required',result.get('summary') or 'Cloud usage exhausted.')
        if phase=='text' and nonce not in str(result.get('summary','')):raise ValueError('The agent did not return the requested text response.')
        if phase=='cloud' and not job.cloud_called:
            if job.tool_error:raise job.tool_error
            raise ValueError('The agent did not successfully call Fabric Cloud. Check its MCP tools and permissions.')
        if phase=='image':
            from .image_sources import image_mime
            if job.tool_error:raise job.tool_error
            generated=[item for item in job.images.items.values() if item.get('role')!='attached']
            if not generated:
                raise ValueError('The agent returned no image bytes. An image URL or text claim does not pass this check.')
            for item in generated:
                if image_mime(base64.b64decode(item['base64'],validate=True))!=item['mime']:raise ValueError('The test image is invalid.')
        return {'cloud_called':key=='fabric_cloud' or job.cloud_called}

    def run(self,key,allow_generation=False):
        with self.lock:
            if self.value['busy']:raise ValueError('Setup checks are already running.')
            if allow_generation is not True:raise ValueError('Run checks explicitly to create one test image and use allowance.')
            if key not in self.choices:raise ValueError('Choose an available agent first.')
            if cloud_sessions.JOBS:raise ValueError('Finish or stop the current agent request before running setup checks.')
            self.value.update(busy=True,complete=False,selected=key,error=None)
        self.cancelled.clear();self.skip_image.clear();self.run_id='setup-'+secrets.token_hex(16)
        folder=self.root/'setup-runs'/self.run_id
        try:
            self.still_owned();self.check('agent_connection','running')
            cloud_available=True
            if key!='fabric_cloud':
                profile=self.profile(key);local_profiles.probe(profile)
                if key=='antigravity':
                    saved=local_profiles.save(self.root,profile)
                    previous=self.choices.pop(key);key='profile:'+saved['id']
                    self.choices[key]={**previous,'key':key,'choice':{'backend':'custom_local','provider':saved['id'],'model':saved['model'] or None}}
                    self.update(choices=list(self.choices.values()),selected=key)
            elif not self.snapshot().get('connection',{}).get('agents'):raise ValueError('Cloud agents are unavailable on this server.')
            self.check('agent_connection','passed','Connected')
            for name in ['text','cloud_call','image']:self.check(name,'pending')
            self.check('text','running')
            self.probe(key,'text',secrets.token_hex(12),folder)
            self.check('text','passed','Response verified')
            if key!='fabric_cloud':
                if self.snapshot()['checks']['cloud_connection']['state']!='passed':
                    previous=self.snapshot()['checks']['cloud_connection']
                    self.check('cloud_connection','warning',previous['message'] or 'Cloud connection not verified. Local execution is available.',status=previous.get('status'))
                self.check('cloud_call','running')
                try:self.probe(key,'cloud',secrets.token_hex(12),folder)
                except Exception as error:
                    if self.cancelled.is_set():raise
                    self.check('cloud_call','warning',str(error),status=getattr(error,'status',None))
                    self.check('image','warning','Not tested because Cloud access was not verified. Local execution is available.')
                    cloud_available=False
            if cloud_available:
                self.check('cloud_call','passed','Authenticated cloud access verified')
                me=self.still_owned()
                if model_allowance_exhausted(me):
                    self.check('image','warning','Image generation was not tested because model allowance is exhausted. Cloud orchestration and local tools remain available.',status=402)
                else:
                    self.check('image','running')
                    try:self.probe(key,'image',secrets.token_hex(12),folder)
                    except Exception as error:
                        if self.cancelled.is_set() or self.skip_image.is_set():raise
                        from .cloud_auth import CloudError
                        if key=='fabric_cloud' and not (isinstance(error,CloudError) and error.status==402):raise
                        self.check('image','warning',str(error),status=getattr(error,'status',None))
                    else:self.check('image','passed','Generated image bytes verified')
            self.save_complete()
        except Exception as error:
            if self.skip_image.is_set() and not self.cancelled.is_set():
                self.check('image','skipped','Not verified. You can test image generation later.');self.save_complete()
            else:
                with self.lock:
                    pending=next((name for name in ['agent_connection','text','cloud_call','image'] if self.value['checks'][name]['state']=='running'),'agent_connection')
                self.check(pending,'failed',str(error));self.update(error=str(error),complete=False)
        finally:
            with self.lock:self.job=None
            self.update(busy=False);shutil.rmtree(folder,ignore_errors=True)
        return self.snapshot()

    def finish(self):
        self.still_owned();state=self.snapshot();key=state['selected']
        if not state['complete'] or not ready(state['checks'],key):raise ValueError('Complete the required setup checks first.')
        return self.choices[key]['choice']


def manager(root):
    with LOCK:return MANAGERS.setdefault(str(root),Manager(root))


def handle(request):
    command=request['command']
    if command not in {'setup_discover','setup_status','setup_run_checks','setup_cancel','setup_skip_image','setup_finish'}:return False
    from . import wk_bridge
    service=manager(wk_bridge.ui().STORE);args=request.get('args') or {}
    def work():
        try:
            if command=='setup_discover':value=service.discover()
            elif command=='setup_status':value=service.snapshot()
            elif command=='setup_cancel':value=service.cancel()
            elif command=='setup_skip_image':value=service.skip()
            elif command=='setup_finish':value=service.finish()
            else:value=service.run(args.get('key'),args.get('allowGeneration'))
            cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],value))
        except Exception as error:
            message=str(error);cloud_sessions.on_main(lambda:wk_bridge.deliver(request['id'],error=message))
    threading.Thread(target=work,daemon=True,name='FabricSetup').start()
    return True


def shutdown():
    for value in list(MANAGERS.values()):value.cancel()
