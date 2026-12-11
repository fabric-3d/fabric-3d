"""Real runtime files, session-scoped recovery and validated/cached web images."""
import base64
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch
from cloud_fake_server import IMAGE

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
sources=importlib.import_module('fabric_ui.image_sources')
Images=importlib.import_module('fabric_ui.image_artifacts').Images

class Response(io.BytesIO):
    def __init__(self,data=IMAGE,status=200,headers=None):
        super().__init__(data);self.status=status;self.headers=headers or {'Content-Type':'image/png'}
    def getheader(self,key):return self.headers.get(key)

class ImageSources(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.env=patch.dict(os.environ,{'CODEX_HOME':str(self.root/'codex')});self.env.start()
    def tearDown(self):self.env.stop();self.temp.cleanup()
    def open(self,*args,**kwargs):return types.SimpleNamespace(close=lambda:None),Response(*args,**kwargs)
    def test_codex_builtin_file_becomes_an_image_event_once_and_is_session_scoped(self):
        events=[];images=Images(None,events.append);runtime=sources.RuntimeImages(images)
        folder=sources.session_folder('actual-thread');folder.mkdir(parents=True)
        path=folder/'exec-generated.png';path.write_bytes(IMAGE[:-4])
        runtime.collect('actual-thread',force=True);self.assertEqual(events,[])
        path.write_bytes(IMAGE)
        runtime.collect('actual-thread',force=True);runtime.collect('actual-thread',force=True)
        self.assertEqual(len(events),1);self.assertEqual(base64.b64decode(events[0]['image']['base64']),IMAGE)
        other=sources.session_folder('unrelated-thread');other.mkdir();(other/'private.png').write_bytes(IMAGE)
        with self.assertRaises(ValueError):sources.read_runtime_file(other/'private.png',[folder])
        (folder/'escape.png').symlink_to(other/'private.png')
        with self.assertRaises(ValueError):sources.read_runtime_file(folder/'escape.png',[folder])
    def test_recovery_matches_saved_conversation_session_and_keeps_original_file(self):
        folder=sources.session_folder('old-thread');folder.mkdir(parents=True)
        (folder/'000-incomplete.png').write_bytes(IMAGE[:-4])
        original=folder/'generated.png';original.write_bytes(IMAGE)
        identity=hashlib.sha256(b'chat-one').hexdigest()
        config=self.root/'local-agents'/identity/'codex';config.mkdir(parents=True)
        (config/'session-model.json').write_text(json.dumps({'id':'old-thread'}))
        recovered=sources.recover_runtime_images(self.root,'chat-one')
        self.assertEqual(len(recovered['images']),1)
        self.assertEqual(base64.b64decode(recovered['images'][0]['base64']),IMAGE)
        self.assertTrue(original.is_file());self.assertEqual(sources.recover_runtime_images(self.root,'chat-two')['images'],[])
    def test_inline_runtime_image_events_share_the_same_deduplication(self):
        events=[];runtime=sources.RuntimeImages(Images(None,events.append))
        event={'type':'image_generation_call','result':base64.b64encode(IMAGE).decode()}
        runtime.item(event,'one');runtime.item(event,'one');self.assertEqual(len(events),1)
    def test_recovered_session_retains_access_to_previous_runtime_images(self):
        folder=sources.session_folder('previous-thread');folder.mkdir(parents=True)
        original=folder/'generated.png';original.write_bytes(IMAGE)
        identity=hashlib.sha256(b'chat-one').hexdigest()
        config=self.root/'local-agents'/identity/'codex';config.mkdir(parents=True)
        (config/'session-model.json').write_text(json.dumps({'id':'new-thread','previous_sessions':['previous-thread']}))
        result=sources.recover_runtime_images(self.root,'chat-one')
        self.assertEqual(len(result['images']),1)
        self.assertEqual(base64.b64decode(result['images'][0]['base64']),IMAGE)
        self.assertEqual(original.read_bytes(),IMAGE)
    def test_public_image_download_redirect_cache_and_http_error(self):
        opened=[]
        def open_image(url):
            opened.append(url)
            return self.open(status=302,headers={'Location':'https://images.example/photo.png'}) if url.endswith('/redirect') else self.open()
        with patch.object(sources,'_open_public',side_effect=open_image):
            first=sources.resolve_remote(self.root,'https://images.example/redirect')
            second=sources.resolve_remote(self.root,'https://images.example/redirect')
        self.assertEqual(len(opened),2);self.assertEqual(first['id'],second['id']);self.assertTrue(first['reference'])
        with patch.object(sources,'_open_public',return_value=self.open(b'<html>denied</html>',403,{'Content-Type':'text/html'})) as opening:
            for _ in range(2):
                with self.assertRaisesRegex(ValueError,'HTTP 403'):sources.resolve_remote(self.root,'https://images.example/blocked.jpg')
            self.assertEqual(opening.call_count,1)
        with patch.object(sources,'_open_public',return_value=self.open()):
            self.assertEqual(sources.resolve_remote(self.root,'https://images.example/blocked.jpg',retry=True)['mime'],'image/png')
    def test_html_truncated_images_private_hosts_and_credentials_are_rejected(self):
        for raw in [b'<html>not an image</html>',IMAGE[:-4]]:
            with patch.object(sources,'_open_public',return_value=self.open(raw)):
                with self.assertRaises(ValueError):sources.fetch_remote('https://images.example/fake.png')
        for url in ['file:///etc/passwd','https://user:password@images.example/a.png','https://images.example:22/a.png']:
            with self.assertRaises(ValueError):sources.public_url(url)
        with patch.object(socket,'getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('127.0.0.1',443))]),patch.object(socket,'create_connection') as connect:
            with self.assertRaisesRegex(ValueError,'public internet'):sources.fetch_remote('https://images.example/private.png')
            connect.assert_not_called()

if __name__=='__main__':unittest.main()
