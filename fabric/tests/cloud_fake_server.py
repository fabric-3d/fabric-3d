"""Local protocol fixture. No model, cloud or paid provider is contacted."""
import base64
import json
import threading
import time
import struct
import copy
import zlib
from urllib.parse import urlsplit, parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = 'fixture-access-token'

def fixture_glb(name='Cloud Fixture Cube', translation=(3,1,-2)):
    binary=struct.pack('<9f',0,0,0,1,0,0,0,1,0)
    document={'asset':{'version':'2.0'},'scene':0,'scenes':[{'nodes':[0]}],
              'nodes':[{'mesh':0,'name':name,'translation':list(translation)}],
              'meshes':[{'name':'Cloud Fixture Mesh','primitives':[{'attributes':{'POSITION':0}}]}],
              'buffers':[{'byteLength':len(binary)}],'bufferViews':[{'buffer':0,'byteLength':len(binary),'target':34962}],
              'accessors':[{'bufferView':0,'componentType':5126,'count':3,'type':'VEC3','min':[0,0,0],'max':[1,1,0]}]}
    raw=json.dumps(document).encode();raw+=b' '*(-len(raw)%4)
    payload=struct.pack('<II',len(raw),0x4e4f534a)+raw+struct.pack('<II',len(binary),0x004e4942)+binary
    return b'glTF'+struct.pack('<II',2,12+len(payload))+payload

def png_chunk(kind, data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
def fixture_png(a=(220,70,60),b=(60,150,220)):
    return b'\x89PNG\r\n\x1a\n'+png_chunk(b'IHDR',struct.pack('>2I5B',64,64,8,2,0,0,0))+png_chunk(b'IDAT',zlib.compress(b''.join(b'\0'+b''.join(bytes(a if (x//8+y//8)%2 else b) for x in range(64)) for y in range(64))))+png_chunk(b'IEND',b'')
IMAGE = fixture_png()


class FakeCloud:
    def __init__(self, token=TOKEN):
        self.token = token
        self.sessions = {}
        self.requests = []
        self.uploads = []
        self.deny = False
        self.deny_agents = False
        self.session_status = None
        self.model_status = None
        self.missing = False
        self.redirect = False
        self.drop_poll = False
        self.auto_complete = False
        self.task_protocol=False
        self.create_keys={};self.cancelled_keys=set();self.lose_create_reply=False;self.drop_polls=0
        self.cube_name = 'Cloud Fixture Cube'
        self.cube_translation = (3,1,-2)
        owner = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):pass
            def respond(self, value, status=200):
                data = json.dumps(value).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            def allowed(self):
                owner.requests.append((self.command, self.path, self.headers.get('Authorization')))
                if owner.deny or owner.deny_agents and self.path in {'/v1/desktop/agents','/v1/ui/bootstrap'} or self.headers.get('Authorization') != 'Bearer ' + owner.token:
                    self.respond({'error': 'denied'}, 403);return False
                if owner.missing:self.respond({}, 404);return False
                if owner.redirect:
                    self.send_response(302);self.send_header('Location', owner.url + '/leaked');self.end_headers();return False
                return True
            def do_GET(self):
                if not self.allowed():return
                if self.path == '/v1/desktop/protocol':
                    return self.respond({'version':1,'python_execution':False,**({'task_protocol':1} if owner.task_protocol else {}),'commands':dict.fromkeys(['mesh_cleanup','get_scene_info','get_object_info','blender_ui_info','blender_operator_info','blender_operator','blender_ui','capture_viewport','import_asset','export_asset'],{})})
                if self.path=='/v1/me':return self.respond({'id':'fixture-owner','guest':True})
                if self.path.startswith('/v1/sessions/') and '/events?' not in self.path:
                    identity=self.path.split('/')[3]
                    if identity not in owner.sessions:return self.respond({},404)
                    job=owner.sessions[identity]
                    state='cancelled' if any(item.get('type')=='stop' for item in job['messages']) else 'complete' if job['done'] else 'working'
                    return self.respond({'id':identity,'task':{'version':1,'state':state,'label':state,'can_resume':False},'status':'cancelled' if state=='cancelled' else 'succeeded' if job['done'] else 'running','summary':'Created the native test cube.','artifacts':[]})
                if self.path == '/v1/jobs/image-fixture/result':return self.respond({'data': {}, 'artifacts': [{'role':'reference_image','artifact':{'id':'image-fixture','name':'Fixture reference.png','media_type':'image/png','size':len(IMAGE)}}]})
                if self.path == '/v1/artifacts/image-fixture/content':
                    self.send_response(200);self.send_header('Content-Type','image/png');self.send_header('Content-Length',str(len(IMAGE)));self.end_headers();self.wfile.write(IMAGE);return
                if self.path == '/ready':return self.respond({'ready': True})
                if self.path == '/v1/tools':return self.respond({'tools':[{'name':'image.generate'}]})
                if self.path == '/v1/tools/image.generate':return self.respond({'name':'image.generate','input_schema':{'type':'object','properties':{'prompt':{'type':'string'}}}})
                if self.path == '/v1/ui/bootstrap':return self.respond({'endpoints': {'http_sessions': '/v1/sessions'}})
                if self.path == '/v1/desktop/agents':
                    return self.respond({'agents': [{'id': 'all', 'name': 'Fabric', 'role': 'coordinator', 'coordinator': True,
                                                     'enabled': True, 'hidden': False, 'builtin': True,
                                                     'instructions': 'Must stay on the server', 'skills': ['private']} ]})
                if '/events?' in self.path:
                    if owner.drop_poll or owner.drop_polls:
                        owner.drop_poll = False
                        owner.drop_polls=max(0,owner.drop_polls-1)
                        self.connection.shutdown(2);self.connection.close();return
                    identity = self.path.split('/')[3]
                    if identity not in owner.sessions:return self.respond({}, 404)
                    job = owner.sessions[identity]
                    after = int(self.path.split('after=')[1])
                    done = job['done']
                    snapshot = tuple(job['events'])
                    acknowledged = snapshot[-1]['sequence'] if snapshot else 0
                    events = [e for e in snapshot if e['sequence'] > after]
                    # Deliberate replay of the last event tests the client cursor.
                    if after:events.insert(0, snapshot[after - 1])
                    if len(events) <= 1:time.sleep(.025)
                    return self.respond({'events': events, 'after': acknowledged, 'done': done})
                self.respond({}, 404)
            def do_POST(self):
                if not self.allowed():return
                raw = self.rfile.read(int(self.headers['Content-Length']))
                if urlsplit(self.path).path == '/v1/artifacts':
                    name = parse_qs(urlsplit(self.path).query).get('name', [''])[0]
                    if not name:return self.respond({'detail':[{'loc':['query','name'],'msg':'Field required','type':'missing'}]},422)
                    owner.uploads.append({'name':name,'data':raw,'mime':self.headers.get('Content-Type')})
                    return self.respond({'id':'uploaded-image','name':name,'media_type':self.headers.get('Content-Type')},201)
                body = json.loads(raw)
                if self.path=='/v1/jobs':
                    if owner.model_status:return self.respond({'error':{'code':'payment_required','message':'Model usage exhausted.'}},owner.model_status)
                    return self.respond({'id':'image-fixture','status':'succeeded'},201)
                if self.path=='/v1/sessions/cancel-creation':
                    owner.cancelled_keys.add(body['request_id'])
                    identity=owner.create_keys.get(body['request_id'])
                    if identity:
                        job=owner.sessions[identity];job['messages'].append({'type':'stop'});job['done']=True
                    return self.respond({'accepted':True},202)
                if self.path == '/v1/sessions':
                    if owner.session_status:return self.respond({'error':{'code':'payment_required','message':'Cloud orchestration unavailable.'}},owner.session_status)
                    key=self.headers.get('Idempotency-Key')
                    if key in owner.cancelled_keys:return self.respond({'error':{'message':'Cancelled'}},410)
                    if key and key in owner.create_keys:return self.respond({'id':owner.create_keys[key],'task_protocol':1},201)
                    local_edit = body.get('prompt') == 'Create a cube named Local Fixture Cube at (4,3,2).'
                    name = 'Local Fixture Cube' if local_edit else owner.cube_name
                    # glTF Y-up → Blender Z-up: this imports at native (4,3,2).
                    translation = (4,2,-3) if local_edit else owner.cube_translation
                    identity = 'fixture-' + str(len(owner.sessions) + 1)
                    owner.sessions[identity] = {'hello': body, 'messages': [], 'done': False, 'auto_complete': owner.auto_complete or local_edit, 'events': [
                        {'sequence': 1, 'event': {'type': 'started', 'agent': 'all'}},
                        {'sequence': 2, 'event': {'type': 'progress', 'agent': 'all', 'message': 'Creating test cube'}},
                        {'sequence': 3, 'event': {'desktop_protocol':1,'type': 'execute', 'id': 'native-1', 'tool': 'import_asset',
                                                'arguments': {'format':'glb','name':name,'base64':base64.b64encode(fixture_glb(name,translation)).decode()}}}]}
                    if key:owner.create_keys[key]=identity
                    if owner.lose_create_reply:
                        owner.lose_create_reply=False;self.connection.shutdown(2);self.connection.close();return
                    return self.respond({'id': identity, 'transport': 'http-poll-v1', 'after': 0}, 201)
                if self.path.endswith('/messages'):
                    identity = self.path.split('/')[3]
                    job = owner.sessions[identity]
                    job['messages'].append(body)
                    def event(value):job['events'].append({'sequence': len(job['events']) + 1, 'event': value})
                    if body['type'] == 'tool_result':
                        if 'error' in body['result']:
                            event({'type': 'error', 'message': body['result']['error']});job['done'] = True
                        else:
                            event({'type': 'message', 'agent': 'all', 'message': 'I updated the open Blender scene.'})
                            if job['auto_complete']:
                                event({'type': 'completed', 'agent': 'all', 'summary': 'Created the native test cube.'});job['done'] = True
                            else:event({'desktop_protocol':1,'type': 'question', 'id': 'question-1', 'agent': 'all', 'question': 'Keep this native cube?', 'options': ['Keep cube', 'Stop']})
                    elif body['type'] == 'answer':
                        event({'type': 'completed', 'agent': 'all', 'summary': 'Created the native test cube.'});job['done'] = True
                    elif body['type'] == 'note':
                        event({'type': 'notes_taken', 'ids': [body['id']]})
                    elif body['type'] == 'stop':
                        event({'type': 'stopped'});job['done'] = True
                    return self.respond({'accepted': True}, 202)
                self.respond({}, 404)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.url = 'http://127.0.0.1:' + str(self.server.server_address[1])
        # Explicit fixture-only dependency injection. Tests never create real
        # OS credential entries, including when the native telemetry wakes up.
        try:
            import fabric_ui.cloud_auth as auth
            import fabric_ui.cloud_connection as connection
            class MemoryStore:
                def __init__(self):self.value={};self.lock=threading.RLock()
                def locked(self):return self.lock
                def read(self):return copy.deepcopy(self.value)
                def write(self,value):self.value=copy.deepcopy(value)
            auth._SESSIONS[self.url]=auth.Session(self.url,MemoryStore())
            connection.configure(self.url,token)
        except ImportError:pass
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
    def close(self):self.server.shutdown();self.server.server_close()
