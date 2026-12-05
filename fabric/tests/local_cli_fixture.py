#!/usr/bin/python3
"""An executable Codex/Claude protocol fixture that actually calls the MCP child."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

args = sys.argv[1:]
if args[:1] == ['app-server']:
    for line in sys.stdin:
        request = json.loads(line)
        if 'id' not in request:continue
        result = {'userAgent': 'fixture'} if request['method'] == 'initialize' else {'data': [{'model': 'fixture-default', 'isDefault': True}]}
        print(json.dumps({'id': request['id'], 'result': result}), flush=True)
    raise SystemExit(0)
claude = '--mcp-config' in args
if claude:
    config = json.loads(Path(args[args.index('--mcp-config') + 1]).read_text())['mcpServers']['fabric']
    command = [config['command'], *config['args']]
else:
    overrides = dict(args[i+1].split('=', 1) for i, value in enumerate(args[:-1]) if value == '-c')
    command = [json.loads(overrides['mcp_servers.fabric.command']), *json.loads(overrides['mcp_servers.fabric.args'])]
prompt = sys.stdin.read()
if os.environ.get('FABRIC_FIXTURE_ARGS'):
    with Path(os.environ['FABRIC_FIXTURE_ARGS']).open('a') as stream:stream.write(json.dumps({'args': args, 'prompt': prompt})+'\n')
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
    if claude:emit({'type': 'assistant', 'session_id': 'fixture-thread', 'message': {'content': [{'type': 'text', 'text': value}]}})
    else:emit({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': value}})
emit({'type': 'system', 'session_id': 'fixture-thread'} if claude else {'type': 'thread.started', 'thread_id': 'fixture-thread'})
rpc('initialize', {'protocolVersion': '2024-11-05'})
assert 'get_scene_info' in [t['name'] for t in rpc('tools/list')['tools']]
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
if claude:emit({'type': 'result', 'session_id': 'fixture-thread', 'result': 'Local CLI completed its native scene request.', 'usage': {'input_tokens': 10, 'output_tokens': 5}})
else:emit({'type': 'turn.completed', 'usage': {'input_tokens': 10, 'output_tokens': 5}})
process.stdin.close();process.wait(timeout=3)
