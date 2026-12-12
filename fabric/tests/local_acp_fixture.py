#!/usr/bin/python3
"""ACP process fixture with real stdio MCP tools; never uses a model account."""
import json,os,subprocess,sys,time
from pathlib import Path
session='fixture-thread';child=None;serial=0

def send(value):print(json.dumps({'jsonrpc':'2.0',**value}),flush=True)
def respond(identity,result):send({'id':identity,'result':result})
def notify(text):send({'method':'session/update','params':{'sessionId':session,'update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':text}}}})
def rpc(method,params=None):
    global serial
    serial+=1;child.stdin.write(json.dumps({'jsonrpc':'2.0','id':serial,'method':method,'params':params or {}})+'\n');child.stdin.flush()
    value=json.loads(child.stdout.readline());assert not value.get('error'),value
    return value['result']

for line in sys.stdin:
    request=json.loads(line);method=request.get('method');identity=request.get('id');params=request.get('params') or {}
    if os.environ.get('FABRIC_FIXTURE_ARGS'):
        with Path(os.environ['FABRIC_FIXTURE_ARGS']).open('a') as out:out.write(json.dumps({'args':sys.argv[1:],'request':request})+'\n')
    if method=='initialize':
        respond(identity,{'protocolVersion':9 if os.environ.get('FABRIC_ACP_BAD_VERSION') else 1,'agentCapabilities':{'loadSession':True,'promptCapabilities':{'image':True}},'authMethods':[]})
    elif method in {'session/new','session/load'}:
        assert Path(params['cwd']).resolve()==Path.cwd().resolve()
        servers=params['mcpServers'];assert len(servers)==1 and servers[0]['name']=='fabric'
        config=servers[0]
        assert '-I' in config['args'] and '-u' in config['args']
        child=subprocess.Popen([config['command'],*config['args']],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        rpc('initialize',{'protocolVersion':'2024-11-05'})
        advertised = {t['name'] for t in rpc('tools/list')['tools']}
        assert {'get_scene_info','fabric_cloud_edit'} <= advertised
        assert {'execute_blender_code','blender_operator','blender_ui'} <= advertised
        if method=='session/load':
            assert params['sessionId']==session;notify('REPLAYED HISTORY MUST NOT APPEAR')
        respond(identity,{'sessionId':session,'configOptions':[{'id':'model','category':'model','type':'select','options':[{'value':'fixture-model','name':'Fixture'}],'currentValue':'fixture-model'}]})
    elif method=='session/set_config_option':respond(identity,{'configOptions':[]})
    elif method=='session/prompt':
        assert params['sessionId']==session
        if os.environ.get('FABRIC_ATTACHMENT_FIXTURE'):
            assert any(p['type']=='image' and p['mimeType']=='image/png' for p in params['prompt'])
            picture=rpc('tools/call',{'name':'view_attachment','arguments':{'name':'reference.png'}})
            assert picture['content'][0]['type']=='image'
        info=rpc('tools/call',{'name':'get_scene_info'});assert not info.get('isError'),info
        notify('Connected to the actual Fabric native tool bridge.')
        edited = rpc('tools/call', {'name': 'execute_blender_code', 'arguments': {'code': "bpy.ops.mesh.primitive_cube_add(location=(4,3,2))\nbpy.context.object.name='Local Fixture Cube'\nprint('local edit')", 'mode': 'edit'}})
        assert not edited.get('isError'),edited
        answer=rpc('tools/call',{'name':'request_user','arguments':{'question':'Keep this local-agent cube?','options':['Keep cube','Stop']}})
        assert not answer.get('isError'),answer
        rpc('tools/call',{'name':'get_user_notes'})
        if os.environ.get('FABRIC_ACP_NO_COMPLETION'):break
        if os.environ.get('FABRIC_ACP_FAILURE'):respond(identity,{'stopReason':'max_turn_requests'});continue
        send({'method':'session/update','params':{'sessionId':session,'update':{'sessionUpdate':'tool_call','toolCallId':'fixture','title':'Scene edited'}}})
        notify('Local CLI completed its native scene request.')
        respond(identity,{'stopReason':'end_turn'})
    elif method=='session/cancel':break
    else:send({'id':identity,'error':{'code':-32601,'message':'Unknown fixture method'}})
if child:
    child.stdin.close();child.wait(timeout=3)
