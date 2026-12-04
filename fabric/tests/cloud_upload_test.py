"""Real HTTP upload contract: raw bytes, required filename query, useful 422s."""
import base64
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import importlib,json
from pathlib import Path
import sys,tempfile,threading,types,unittest
from unittest.mock import patch
from urllib.parse import parse_qs,urlsplit
from cloud_fake_server import IMAGE

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
cloud=importlib.import_module('fabric_ui.cloud_connection')
sessions=importlib.import_module('fabric_ui.cloud_sessions')
local=importlib.import_module('fabric_ui.local_agents')

class Uploads(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.requests=[];self.redirect=False
  owner=self
  class Handler(BaseHTTPRequestHandler):
   def log_message(self,*args):pass
   def do_POST(self):
    raw=self.rfile.read(int(self.headers.get('Content-Length','0')))
    owner.requests.append({'path':self.path,'raw':raw,'mime':self.headers.get('Content-Type'),'authorization':self.headers.get('Authorization')})
    parsed=urlsplit(self.path);name=parse_qs(parsed.query).get('name',[''])[0]
    if owner.redirect:
     self.send_response(302);self.send_header('Location','/leaked');self.end_headers();return
    if parsed.path=='/v1/jobs/bad':
     status=422;value={'detail':[{'loc':['body','shape','resolution'],'msg':'Field required','type':'missing','input':'DO_NOT_ECHO'}]}
    elif not name:
     status=422;value={'detail':[{'loc':['query','name'],'msg':'Field required','type':'missing','input':None}]}
    else:status=201;value={'id':'uploaded-image','name':name,'media_type':self.headers.get('Content-Type'),'size':len(raw)}
    content=json.dumps(value).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(content)));self.end_headers();self.wfile.write(content)
  self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=self.server.serve_forever,daemon=True).start()
  self.client=sessions.Client(('http://127.0.0.1:'+str(self.server.server_address[1]),'fixture-token'))
 def tearDown(self):self.server.shutdown();self.server.server_close();self.temp.cleanup()
 def job(self):
  with patch.object(cloud,'find_cli',return_value=sys.executable):
   job=local.LocalJob({'jobId':'test','sceneId':'chat','agentBackend':'codex','attachments':[{'name':'my reference.png','data':base64.b64encode(IMAGE).decode()}]},None,self.root)
  job.client=self.client;return job
 def test_raw_binary_upload_includes_encoded_required_name(self):
  value=self.client.upload_artifact('参考 image (1).png',IMAGE,'image/png')
  self.assertEqual(value['name'],'参考 image (1).png')
  request=self.requests[0];self.assertEqual(parse_qs(urlsplit(request['path']).query)['name'],['参考 image (1).png'])
  self.assertEqual(request['raw'],IMAGE);self.assertEqual(request['mime'],'image/png');self.assertEqual(request['authorization'],'Bearer fixture-token')
 def test_attachment_and_library_id_uploads_use_actual_filename(self):
  job=self.job();value=job.call('upload_artifact',{'name':'my reference.png'})
  self.assertEqual(value['name'],'my reference.png');self.assertEqual(self.requests[-1]['raw'],IMAGE)
  job.args['imageLibrary']=[{'id':'img3','name':'library reference.png','data':base64.b64encode(IMAGE).decode()}]
  self.assertEqual(job.call('upload_artifact',{'name':'img3'})['name'],'library reference.png')
 def test_generated_image_handle_and_runtime_path_uploads(self):
  job=self.job();item=job.images.register(IMAGE,'image/png',role='attached')
  value=job.call('upload_artifact',{'name':'reference.png','artifact':item['id']})
  self.assertEqual(value['name'],'reference.png')
  output=job.folder/'generated.png';output.write_bytes(IMAGE)
  self.assertEqual(job.call('upload_artifact',{'name':'renamed.png','path':str(output)})['name'],'renamed.png')
  outside=self.root/'outside.png';outside.write_bytes(IMAGE)
  count=len(self.requests)
  with self.assertRaisesRegex(ValueError,'this runtime session'):job.call('upload_artifact',{'name':'reference.png','path':str(outside)})
  self.assertEqual(count,len(self.requests))
 def test_generic_json_upload_fails_locally_with_correct_tool_hint(self):
  job=self.job()
  for route in ['/v1/artifacts','/v1/artifacts?name=reference.png']:
   with self.assertRaisesRegex(ValueError,'Use upload_artifact'):job.call('fabric_cloud_request',{'route':route,'method':'POST','payload':{}})
  self.assertEqual(self.requests,[])
 def test_missing_query_field_and_nested_body_details_survive(self):
  with self.assertRaisesRegex(RuntimeError,r'HTTP 422.*query.name: Field required'):self.client.request('/v1/artifacts',{})
  with self.assertRaisesRegex(RuntimeError,r'body.shape.resolution: Field required') as error:
   self.job().call('fabric_cloud_request',{'route':'/v1/jobs/bad','method':'POST','payload':{}})
  self.assertNotIn('DO_NOT_ECHO',str(error.exception));self.assertNotIn('fixture-token',str(error.exception))
 def test_invalid_filenames_and_redirects_do_not_send_bad_or_duplicate_uploads(self):
  for name in ['', '../secret.png','folder/image.png','folder\\image.png','x'*201]:
   with self.assertRaises(ValueError):self.client.upload_artifact(name,IMAGE,'image/png')
  self.assertEqual(self.requests,[])
  self.redirect=True
  with self.assertRaisesRegex(RuntimeError,'HTTP 302'):self.client.upload_artifact('reference.png',IMAGE,'image/png')
  self.assertEqual(len(self.requests),1)
  self.assertNotIn('/leaked',[r['path'] for r in self.requests])

if __name__=='__main__':unittest.main()
