#!/usr/bin/python3
"""An executable Codex/Claude/Gemini protocol fixture that actually calls the MCP child."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

args = sys.argv[1:]
if '--version' in args:
    print('Fabric fixture 1.0');raise SystemExit(0)
if args[:1] == ['app-server']:
    for line in sys.stdin:
        request = json.loads(line)
        if 'id' not in request:continue
        result = {'userAgent': 'fixture'} if request['method'] == 'initialize' else {'data': [{'model': 'fixture-default', 'isDefault': True}]}
        print(json.dumps({'id': request['id'], 'result': result}), flush=True)
    raise SystemExit(0)
claude = '--mcp-config' in args
gemini = '--allowed-mcp-server-names' in args
settings = None
fabric = not claude and not gemini and '-c' not in args
prompt = sys.stdin.read()
request = json.loads(prompt) if fabric else None
if fabric:
    ready={'type':'ready','protocol':'fabric-local-agent-v1','capabilities':{'images':True,'resume':True}}
    if request['type']=='initialize':
        print(json.dumps(ready),flush=True);raise SystemExit(0)
    assert request['protocol']=='fabric-local-agent-v1'
    config=request['mcp'];command=[config['command'],*config['args']]
elif gemini:
    settings = json.loads((Path.cwd()/'.gemini/settings.json').read_text())
    assert os.environ.get('GEMINI_CLI_TRUST_WORKSPACE') == 'true'
    assert settings['tools']['core'] == []
    assert settings['hooksConfig']['enabled'] is False
    assert settings['mcp']['allowed'] == ['fabric']
    assert list(settings['mcpServers']) == ['fabric']
    config = settings['mcpServers']['fabric']
    assert config['trust'] is True
    assert args[args.index('--allowed-mcp-server-names')+1] == 'fabric'
    assert '--yolo' not in args and '--effort' not in args
    command = [config['command'], *config['args']]
elif claude:
    config = json.loads(Path(args[args.index('--mcp-config') + 1]).read_text())['mcpServers']['fabric']
    command = [config['command'], *config['args']]
else:
    overrides = dict(args[i+1].split('=', 1) for i, value in enumerate(args[:-1]) if value == '-c')
    command = [json.loads(overrides['mcp_servers.fabric.command']), *json.loads(overrides['mcp_servers.fabric.args'])]
if os.environ.get('FABRIC_FIXTURE_ARGS'):
    with Path(os.environ['FABRIC_FIXTURE_ARGS']).open('a') as stream:stream.write(json.dumps({'args': args, 'prompt': prompt, 'settings': settings, 'request': request})+'\n')
process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
identity = 0
def rpc(method, params=None):
    global identity
    identity += 1
    process.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': identity, 'method': method, 'params': params or {}})+'\n');process.stdin.flush()
    result = json.loads(process.stdout.readline())
    if result.get('error'):raise RuntimeError(result['error'])
    return result['result']
def emit(value):print(json.dumps(value), flush=True)
def text(value):
    if fabric:
        emit({'type':'turn'})
        for part in [value[:12],value[12:]]:emit({'type':'text','text':part})
    elif gemini:
        emit({'type': 'tool_use', 'tool_name': 'mcp_fabric_get_scene_info', 'tool_id': 'fixture-tool', 'parameters': {}})
        for part in [value[:12], value[12:]]:emit({'type': 'message', 'role': 'assistant', 'content': part, 'delta': True})
    elif claude:emit({'type': 'assistant', 'session_id': 'fixture-thread', 'message': {'content': [{'type': 'text', 'text': value}]}})
    else:emit({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': value}})
if fabric:
    emit(ready);emit({'type':'session','id':'fixture-thread'})
else:emit({'type': 'init', 'session_id': 'fixture-thread', 'model': 'fixture-gemini'} if gemini else {'type': 'system', 'session_id': 'fixture-thread'} if claude else {'type': 'thread.started', 'thread_id': 'fixture-thread'})
if gemini:emit({'type': 'message', 'role': 'user', 'content': prompt})
if not (fabric or gemini or claude) and os.environ.get('FABRIC_CODEX_RECONNECT'):
    emit({'type':'error','message':'Reconnecting... 2/5 (stream disconnected before completion: websocket closed by server before response.completed)'})
rpc('initialize', {'protocolVersion': '2024-11-05'})
advertised = {t['name'] for t in rpc('tools/list')['tools']}
assert {'get_scene_info','fabric_cloud_edit'} <= advertised
assert {'execute_blender_code','blender_operator','blender_ui'} <= advertised
if os.environ.get('FABRIC_ATTACHMENT_FIXTURE'):
    picture = rpc('tools/call', {'name': 'view_attachment', 'arguments': {'name': 'reference.png'}})
    assert not picture.get('isError'), picture
    assert picture['content'][0]['type'] == 'image'
    assert picture['content'][0]['mimeType'] in {'image/png','image/jpeg','image/webp'}
info = rpc('tools/call', {'name': 'get_scene_info'})
assert not info.get('isError'), info
if os.environ.get('FABRIC_FIXTURE_DELAY'):time.sleep(float(os.environ['FABRIC_FIXTURE_DELAY']))
text('Connected to the actual Fabric native tool bridge.')
if 'READ_ONLY_SMOKE' not in prompt:
    edited = rpc('tools/call', {'name': 'execute_blender_code', 'arguments': {'code': "bpy.ops.mesh.primitive_cube_add(location=(4,3,2))\nbpy.context.object.name='Local Fixture Cube'\nprint('local edit')", 'mode': 'edit'}})
    assert not edited.get('isError'), edited
    if os.environ.get('FABRIC_IMAGE_FIXTURE') == '1':
        generated = rpc('tools/call', {'name':'fabric_cloud_request','arguments':{'route':'/v1/jobs/image-fixture/result','method':'GET'}})
        assert not generated.get('isError'), generated
        time.sleep(4)  # Keep the real native cursor visible for the GUI assertion.
        approved = rpc('tools/call', {'name':'request_user','arguments':{'question':'Use this generated reference?','options':['Use as reference','Build without reference'],'artifacts':['image-fixture']}})
        assert not approved.get('isError'), approved
        text('Reference review received.')
        time.sleep(1)
    if os.environ.get('FABRIC_RUNTIME_IMAGE'):
        import shutil
        generated=Path(os.environ['CODEX_HOME'])/'generated_images'/'fixture-thread'
        generated.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(os.environ['FABRIC_RUNTIME_IMAGE'],generated/'exec-built-in-image.png')
        # This tool output is NOT a Fabric cloud artifact or agent-message image.
        emit({'type':'item.completed','item':{'type':'tool_call','name':'image_generation','status':'completed'}})
    if os.environ.get('FABRIC_UPLOAD_FIXTURE'):
        import shutil
        image=Path.cwd()/'upload-reference.png'
        shutil.copyfile(os.environ['FABRIC_UPLOAD_FIXTURE'],image)
        uploaded=rpc('tools/call',{'name':'upload_artifact','arguments':{'name':'reference.png','path':str(image)}})
        assert not uploaded.get('isError'),uploaded
        assert json.loads(uploaded['content'][0]['text'])['id']=='uploaded-image'
    answer = rpc('tools/call', {'name': 'request_user', 'arguments': {'question': 'Keep this local-agent cube?', 'options': ['Keep cube', 'Stop']}})
    assert not answer.get('isError'), answer
    rpc('tools/call', {'name': 'get_user_notes'})
text('Local CLI completed its native scene request.')
if fabric:emit({'type':'result','status':'success','summary':'Local CLI completed its native scene request.','usage':{'total_tokens':15,'cached_input_tokens':2}})
elif gemini:
    emit({'type': 'result', 'status': 'error', 'error': {'type': 'auth_error', 'message': 'Fixture account rejected'}} if os.environ.get('FABRIC_GEMINI_ERROR') else {'type': 'result', 'status': 'success', 'stats': {'total_tokens': 15, 'input_tokens': 10, 'output_tokens': 5, 'cached': 2}})
elif claude:emit({'type': 'result', 'session_id': 'fixture-thread', 'result': 'Local CLI completed its native scene request.', 'usage': {'input_tokens': 10, 'output_tokens': 5}})
elif os.environ.get('FABRIC_CODEX_FAILED'):
    emit({'type':'turn.failed','error':{'message':'Fixture reconnect attempts exhausted'}})
elif not os.environ.get('FABRIC_CODEX_NO_COMPLETION'):
    emit({'type': 'turn.completed', 'usage': {'input_tokens': 10, 'output_tokens': 5}})
process.stdin.close();process.wait(timeout=3)
if os.environ.get('FABRIC_CODEX_EXIT_ERROR'):raise SystemExit(1)
