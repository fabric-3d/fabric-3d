# SPDX-License-Identifier: GPL-2.0-or-later
"""ACP v1 client for Antigravity and user-registered ACP executables."""
import base64
import json
import mimetypes
import queue
import re
import subprocess
import threading
import time

from .local_runtime import FORCE_STOP, launch_agent


class Stopped(Exception):pass


class Client:
    def __init__(self,job,command,env):
        self.job=job;self.serial=0;self.live=False;self.turn_pending=False
        self.queue=queue.Queue(maxsize=16);self.stderr=[];self.readers=[]
        self.process=job.process=launch_agent(command,cwd=job.folder,env=env,stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        def output():
            try:
                while True:
                    line=self.process.stdout.readline(4_000_001)
                    if not line:break
                    if len(line)>4_000_000:self.queue.put(ValueError('ACP message exceeds 4 MB.'));break
                    try:value=json.loads(line)
                    except ValueError:continue
                    self.queue.put(value)
            finally:self.queue.put(None)
        def errors():
            for line in iter(lambda:self.process.stderr.readline(8192),''):
                self.stderr.append(line)
                if len(self.stderr)>40:del self.stderr[:20]
        for fn in (output,errors):
            reader=threading.Thread(target=fn,daemon=True);reader.start();self.readers.append(reader)

    def send(self,value):
        self.process.stdin.write(json.dumps({'jsonrpc':'2.0',**value})+'\n');self.process.stdin.flush()

    def emit(self,value):
        from . import cloud_sessions
        cloud_sessions.emit(self.job.channel,{'agent':self.job.args.get('agent'),**value})

    def update(self,params):
        if not self.live or params.get('sessionId')!=self.job.session:return
        update=params.get('update') or {};kind=update.get('sessionUpdate')
        if kind=='agent_message_chunk':
            content=update.get('content') or {}
            if content.get('type')=='text':
                if self.turn_pending:self.job.summary='';self.job.stream_turn+=1;self.turn_pending=False
                self.job.stream(self.job.summary+content.get('text',''))
        elif kind in {'tool_call','tool_call_update'}:
            if self.job.summary:self.turn_pending=True
            self.emit({'kind':'activity','message':str(update.get('title') or 'Working on scene')[:300]})

    def permission(self,params):
        if not self.live or params.get('sessionId')!=self.job.session:return {'outcome':{'outcome':'cancelled'}}
        choices=[]
        for kind in ['allow_once','reject_once']:
            option=next((o for o in params.get('options',[]) if isinstance(o,dict) and o.get('kind')==kind and isinstance(o.get('optionId'),str)),None)
            if option:choices.append(option)
        if not choices:return {'outcome':{'outcome':'cancelled'}}
        # Keep persistent permission changes out of this per-request connection.
        labels=['Allow once' if o['kind']=='allow_once' else 'Reject' for o in choices]
        call=params.get('toolCall') or {}
        details=json.dumps(call.get('rawInput') or call.get('locations') or {},ensure_ascii=False)
        if len(details)>16000:return {'outcome':{'outcome':'cancelled'}}
        result=self.job.call('request_user',{'question':'Antigravity permission: '+str(call.get('title') or call.get('kind') or 'Run tool')+'\n'+details,'options':labels})
        answer=(result or {}).get('answer');selected=next((o for o,label in zip(choices,labels) if answer==label),None)
        return {'outcome':{'outcome':'selected','optionId':selected['optionId']}} if selected else {'outcome':{'outcome':'cancelled'}}

    def request(self,method,params,timeout=60):
        self.serial+=1;identity='fabric-'+str(self.serial)
        self.send({'id':identity,'method':method,'params':params});start=time.monotonic()
        while True:
            if self.job.stopped.is_set():
                if self.job.session:
                    try:self.send({'method':'session/cancel','params':{'sessionId':self.job.session}})
                    except (OSError,ValueError):pass
                raise Stopped()
            limit=self.job.args.get('turnTimeS') if method=='session/prompt' else timeout
            if limit and time.monotonic()-start>limit:raise RuntimeError('Local agent timed out. Native changes are kept.')
            try:value=self.queue.get(timeout=.1)
            except queue.Empty:continue
            if value is None:
                if self.job.stopped.is_set():raise Stopped()
                raise RuntimeError('Antigravity disconnected. '+''.join(self.stderr)[-1800:])
            if isinstance(value,Exception):raise value
            if not isinstance(value,dict):raise ValueError('Invalid ACP response.')
            if value.get('id')==identity and 'method' not in value:
                if value.get('error'):raise RuntimeError('Antigravity: '+str(value['error'].get('message','Request failed.')))
                result=value.get('result')
                if not isinstance(result,dict):raise ValueError('Invalid ACP result.')
                return result
            if 'method' in value and 'id' in value:
                if value['method']=='session/request_permission':
                    result=self.permission(value.get('params') or {});self.send({'id':value['id'],'result':result})
                else:self.send({'id':value['id'],'error':{'code':-32601,'message':'Fabric does not provide this client operation.'}})
            elif value.get('method')=='session/update':self.update(value.get('params') or {})

    def close(self):
        from .local_agents import signal_process
        signal_process(self.process)
        try:self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:signal_process(self.process,FORCE_STOP);self.process.wait(timeout=2)
        # Release a producer if an agent flooded notifications during cancellation.
        while True:
            try:self.queue.get_nowait()
            except queue.Empty:break
        for reader in self.readers:reader.join(timeout=.5)


def run(job,mcp_config,prompt,images,env,resume):
    command=[job.executable,*job.profile['args']]
    if job.backend=='antigravity':command+=['acp']
    client=Client(job,command,env)
    try:
        initialized=client.request('initialize',{'protocolVersion':1,'clientCapabilities':{},
            'clientInfo':{'name':'fabric3d','title':'Fabric3D','version':'1.0'}})
        if initialized.get('protocolVersion')!=1:raise RuntimeError('Unsupported ACP version. Fabric3D requires ACP v1.')
        caps=initialized.get('agentCapabilities') or {}
        server=json.loads(mcp_config.read_text())['mcpServers']['fabric']
        params={'cwd':str(job.folder),'mcpServers':[{'name':'fabric',**server,'env':[]}]}
        if resume:
            if not caps.get('loadSession'):raise RuntimeError('This agent cannot resume this chat. Start a new conversation.')
            job.session=resume
            session=client.request('session/load',{**params,'sessionId':resume})
        else:
            session=client.request('session/new',params)
            job.session=session.get('sessionId')
        if not isinstance(job.session,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',job.session):raise ValueError('Invalid ACP session ID.')
        if job.model:
            model_option=next((o for o in session.get('configOptions',[]) if o.get('category')=='model'),None)
            if not model_option:raise RuntimeError('This agent does not support selecting a model through ACP. Use its default model.')
            client.request('session/set_config_option',{'sessionId':job.session,'configId':model_option['id'],'value':job.model})
        blocks=[{'type':'text','text':prompt}]
        if (caps.get('promptCapabilities') or {}).get('image'):
            blocks.extend({'type':'image','mimeType':mimetypes.guess_type(str(path))[0],
                'data':base64.b64encode(path.read_bytes()).decode()} for path in images)
        # Agents without image prompt support can still use view_attachment via MCP.
        client.live=True
        client.emit({'kind':'stage','canSteer':True,'message':'Connected to local '+job.display_name})
        client.emit({'kind':'turn-start','turn':job.stream_turn})
        result=client.request('session/prompt',{'sessionId':job.session,'prompt':blocks},timeout=None)
        reason=result.get('stopReason')
        if reason=='cancelled':return {'stopped':True}
        if reason!='end_turn':raise RuntimeError('Antigravity did not complete the request: '+str(reason))
        if not job.summary:raise RuntimeError('Antigravity completed without a reply. Check its sign-in and tool access.')
        return {'summary':job.summary}
    except Stopped:return {'stopped':True}
    except Exception:
        if job.stopped.is_set():return {'stopped':True}
        raise
    finally:client.close()
