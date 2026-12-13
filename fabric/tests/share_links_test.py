"""Publishing transport uses selected files and real HTTP without provider calls."""
from io import BytesIO
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch
import zipfile

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
links=importlib.import_module('fabric_ui.share_links');sessions=importlib.import_module('fabric_ui.cloud_sessions')


class Sharing(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name);self.uploads=[];self.requests=[];self.enabled=True
        owner=self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def reply(self,value,status=200):
                raw=json.dumps(value).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
            def do_GET(self):
                if self.path=='/v1/shares/config':return self.reply({'enabled':owner.enabled,'public_url':'https://published.example'})
                self.reply({'reachable':True})
            def do_POST(self):
                raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
                if self.path.startswith('/v1/artifacts?'):
                    owner.uploads.append(raw);return self.reply({'id':'artifact-one'},201)
                body=json.loads(raw);owner.requests.append(body)
                self.reply({'id':'a'*32,'url':'https://published.example/s/'+'a'*32+'/','kind':body['kind'],'title':body['title']},201)
            def do_DELETE(self):owner.requests.append(self.path);self.reply({'revoked':True})
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.addCleanup(self.server.server_close);self.addCleanup(self.server.shutdown)
        self.client=sessions.Client(('http://127.0.0.1:'+str(self.server.server_address[1]),'fixture-token'))
        self.job=types.SimpleNamespace(folder=self.root,id='job-one',args={'prompt':'Give me a shareable link to this game'},client=self.client,call=lambda *args:{'answer':'Cancel'})

    def page(self):
        path=self.root/'game';path.mkdir();(path/'index.html').write_text('<script src="app.js"></script>');(path/'app.js').write_text('console.log("game")');(path/'session-secret.json').write_text('PRIVATE')
        return path/'index.html'

    def test_publish_includes_only_selected_page_assets_and_returns_a_verified_public_link(self):
        path=self.page();result=links.publish(self.job,{'path':str(path),'files':['app.js']})
        self.assertTrue(result['reachable']);self.assertTrue(result['url'].startswith('https://'))
        with zipfile.ZipFile(BytesIO(self.uploads[0])) as archive:self.assertEqual(set(archive.namelist()),{'index.html','app.js'})
        links.publish(self.job,{'path':str(path),'files':['app.js']})
        self.assertEqual(self.requests[0]['request_id'],self.requests[1]['request_id'])
        os.utime(path,(1800000000,1800000000))
        links.publish(self.job,{'path':str(path),'files':['app.js']})
        self.assertEqual(self.requests[0]['request_id'],self.requests[2]['request_id'],'touching a file must not republish identical output')

    def test_public_api_and_host_mentions_do_not_authorize_publication(self):
        path=self.page()
        for prompt in ['Use a public API to build the game','Connect to the host server','Explain how sharing works']:
            self.job.args['prompt']=prompt
            with self.assertRaisesRegex(ValueError,'not approved'):links.publish(self.job,{'path':str(path)})
        self.assertEqual(self.uploads,[])

    def test_negative_publication_instruction_cannot_be_bypassed_by_a_link_request(self):
        path=self.page();self.job.call=lambda *args:{'answer':'Create public link'}
        for prompt in ["Don't make this public; explain a shareable link",'Never publish this game; show sharing options','Do not share this game']:
            self.job.args['prompt']=prompt
            with self.assertRaisesRegex(ValueError,'not authorize'):links.publish(self.job,{'path':str(path)})
        self.assertEqual(self.uploads,[])

    def test_no_explicit_sharing_request_requires_an_actual_user_answer(self):
        path=self.page();self.job.args['prompt']='Make a game'
        with self.assertRaisesRegex(ValueError,'not approved'):links.publish(self.job,{'path':str(path)})
        self.assertEqual(self.uploads,[])
        self.job.call=lambda *args:{'answer':'Create public link'}
        self.assertTrue(links.publish(self.job,{'path':str(path)})['reachable'])

    def test_negative_instruction_and_private_or_foreign_paths_never_upload(self):
        path=self.page();self.job.args['prompt']='Do not publish this game'
        with self.assertRaises(ValueError):links.publish(self.job,{'path':str(path)})
        self.job.args['prompt']='Share this game'
        for args in [{'path':str(path),'files':['session-secret.json']},{'path':str(path),'files':['../file.js']},{'path':str(path),'files':['/etc/passwd']}]:
            with self.assertRaises(ValueError):links.publish(self.job,args)
        with tempfile.TemporaryDirectory() as other:
            external=Path(other)/'file.html';external.write_text('private')
            with self.assertRaises(ValueError):links.publish(self.job,{'path':str(external)})
        self.assertEqual(self.uploads,[])

    def test_revocation_uses_the_authenticated_owner_api_and_rejects_foreign_links(self):
        self.job.args['prompt']='Revoke this share link'
        self.assertTrue(links.revoke(self.job,{'url':'https://published.example/s/'+'a'*32+'/'})['revoked'])
        with self.assertRaises(ValueError):links.revoke(self.job,{'url':'https://attacker.example/s/'+'a'*32+'/'})
        self.assertEqual(len(self.requests),1)

    def test_disabled_server_does_not_upload_files_or_claim_a_link(self):
        path=self.page();self.enabled=False
        with self.assertRaisesRegex(RuntimeError,'not configured'):links.publish(self.job,{'path':str(path)})
        self.assertEqual(self.uploads,[])


if __name__=='__main__':unittest.main()
