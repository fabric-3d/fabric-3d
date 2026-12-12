"""Signed catalog refresh, offline recovery, rollback and consent version pinning."""
import base64
import copy
import importlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'scripts/startup/fabric_ui'
spec=importlib.util.spec_from_file_location('example_catalog_tested',SOURCE/'example_catalog.py')
catalog=importlib.util.module_from_spec(spec);spec.loader.exec_module(catalog)
FIXTURE=json.loads((Path(__file__).parent/'fixtures/example-catalog.json').read_text())
ENVELOPES=[catalog.canonical(value) for value in FIXTURE['envelopes']]


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp=self.enterContext(tempfile.TemporaryDirectory())
        self.root=Path(self.temp)
        self.enterContext(patch.object(catalog,'PUBLIC_MODULUS',int(FIXTURE['public_modulus'],16)))
        self.bundled=self.root/'bundled.json'
        value=catalog.decode(ENVELOPES[0]);value.pop('revision')
        self.bundled.write_bytes(catalog.canonical(value))
        self.now=100

    def client(self,download):
        value=catalog.Catalog(self.root/'cache',self.bundled,download=download,clock=lambda:self.now)
        self.addCleanup(value.shutdown)
        return value

    def test_independent_openssl_signature_and_pinned_key(self):
        self.assertEqual(catalog.decode(ENVELOPES[0])['revision'],1)
        with patch.object(catalog,'PUBLIC_MODULUS',catalog.PUBLIC_MODULUS^2):
            with self.assertRaisesRegex(ValueError,'signature'):catalog.decode(ENVELOPES[0])

    def test_tampered_payload_signature_and_noncanonical_rsa_rejected(self):
        for field in ['payload','signature']:
            value=json.loads(ENVELOPES[0]);raw=bytearray(base64.b64decode(value[field]));raw[-1]^=1
            value[field]=base64.b64encode(raw).decode()
            with self.subTest(field=field),self.assertRaises(ValueError):catalog.decode(catalog.canonical(value))
        payload=base64.b64decode(json.loads(ENVELOPES[0])['payload'])
        for signature in [b'',b'0'*383,catalog.PUBLIC_MODULUS.to_bytes(384,'big')]:
            with self.assertRaises(ValueError):catalog.verify_signature(payload,signature)

    def test_untrusted_urls_paths_sizes_and_schema_rejected(self):
        original=catalog.decode(ENVELOPES[0])
        bad=[('url','https://cloud.fabric3d.ai.evil.test/examples/v1/a.zip'),
             ('url','http://cloud.fabric3d.ai/examples/v1/a.zip'),
             ('file','../home.blend'),('file','blobs/home.blend'),
             ('bytes',True),('unpacked_bytes',999),('sha256','bad'),('key','../home')]
        for field,value in bad:
            data=copy.deepcopy(original);data['examples'][0][field]=value
            with self.subTest(field=field,value=value),self.assertRaises((ValueError,TypeError)):
                catalog.validate(data,remote=True)
        for data in [dict(original,version=True),dict(original,revision=0),
                     dict(original,unknown=True),dict(original,examples=original['examples']*2)]:
            with self.assertRaises(ValueError):catalog.validate(data,remote=True)
        data=copy.deepcopy(original);data['examples'][0]['files']['../escape']={'bytes':1,'sha256':'a'*64}
        with self.assertRaises(ValueError):catalog.validate(data,remote=True)

    def test_catalog_init_uses_bundled_without_any_network_call(self):
        called=[];client=self.client(lambda:called.append(True))
        self.assertEqual(client.current()['revision'],0)
        self.assertFalse(called)

    def test_refresh_is_nonblocking_and_coalesces_requests(self):
        started=threading.Event();release=threading.Event();calls=[]
        def download():
            calls.append(True);started.set();release.wait(2);return ENVELOPES[1]
        client=self.client(download)
        self.addCleanup(release.set)
        future=client.refresh();self.assertTrue(started.wait(1))
        self.assertIs(client.refresh(),future)
        self.assertEqual(client.current()['revision'],0)
        release.set();self.assertTrue(future.result(timeout=3))
        self.assertEqual(client.current()['revision'],2)
        self.assertEqual(len(calls),1)
        self.assertIsNone(client.refresh())

    def test_verified_cache_survives_offline_restart_and_corruption(self):
        client=self.client(lambda:ENVELOPES[1]);self.assertTrue(client.refresh().result(3))
        def offline():raise OSError('offline')
        restarted=self.client(offline)
        self.assertEqual(restarted.current()['revision'],2)
        self.assertFalse(restarted.refresh().result(3))
        self.assertEqual(restarted.current()['revision'],2)
        self.assertEqual(restarted.path.read_bytes(),ENVELOPES[1])
        restarted.path.write_text('not signed')
        self.assertEqual(self.client(offline).current()['revision'],0)

    def test_bad_response_does_not_replace_good_cache(self):
        client=self.client(lambda:ENVELOPES[1]);client.refresh().result(3)
        self.now+=catalog.REFRESH_SECONDS+1
        client.download=lambda:b'{"version":1,"examples":[]}'
        self.assertFalse(client.refresh().result(3))
        self.assertEqual(client.current()['revision'],2)
        self.assertEqual(client.path.read_bytes(),ENVELOPES[1])

    def test_rollback_and_same_revision_content_changes_are_rejected(self):
        client=self.client(lambda:ENVELOPES[1]);client.refresh().result(3)
        for raw in [ENVELOPES[0],ENVELOPES[2]]:
            self.now+=catalog.REFRESH_SECONDS+1;client.download=lambda:raw
            self.assertFalse(client.refresh().result(3))
            self.assertEqual(client.path.read_bytes(),ENVELOPES[1])

    def test_other_app_instance_cannot_overwrite_newer_cached_revision(self):
        stale=self.client(lambda:ENVELOPES[0])
        newer=self.client(lambda:ENVELOPES[1]);newer.refresh().result(3)
        self.assertFalse(stale.refresh().result(3))
        self.assertEqual(stale.current()['revision'],2)
        self.assertEqual(stale.path.read_bytes(),ENVELOPES[1])

    def test_fetch_is_bounded_public_https_and_rejects_redirects(self):
        class Response:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self,maximum):return b'x'*maximum
        calls=[]
        def open_request(request,timeout):
            calls.append((request,timeout));return Response()
        with patch.object(catalog,'build_opener',return_value=types.SimpleNamespace(open=open_request)):
            with self.assertRaisesRegex(ValueError,'too large'):catalog.fetch()
        request,timeout=calls[0]
        self.assertEqual(request.full_url,catalog.URL)
        self.assertIsNone(request.get_header('Authorization'))
        self.assertEqual(timeout,2)
        self.assertIsNone(catalog._NoRedirect().redirect_request(None,None,None,None,None,None))

    def test_shutdown_keeps_a_pending_refresh_from_changing_the_catalog(self):
        started=threading.Event();release=threading.Event()
        def download():started.set();release.wait(2);return ENVELOPES[1]
        client=self.client(download);future=client.refresh();self.assertTrue(started.wait(1))
        client.shutdown();release.set();self.assertFalse(future.result(3))
        self.assertEqual(client.current()['revision'],0)


class ApprovalPinTests(unittest.TestCase):
    def test_download_uses_the_version_shown_before_a_catalog_refresh(self):
        name='fabric_examples_pin_test'
        package=types.ModuleType(name);package.__path__=[str(SOURCE)]
        timers=types.SimpleNamespace(register=lambda *args,**kwargs:None)
        bpy=types.SimpleNamespace(app=types.SimpleNamespace(timers=timers))
        bridges={name+'.wk_bridge':types.SimpleNamespace(deliver=lambda *args,**kwargs:None),
                 name+'.cloud_sessions':types.SimpleNamespace(emit=lambda *args:None),
                 name+'.account_services':types.SimpleNamespace(event=lambda *args:None)}
        with patch.dict(sys.modules,{name:package,'bpy':bpy,**bridges}):
            examples=importlib.import_module(name+'.examples')
        old=catalog.validate(json.loads(base64.b64decode(FIXTURE['envelopes'][0]['payload'])))['examples'][0]
        new={**old,'sha256':'b'*64,'bytes':200}
        calls=[]
        examples.cache=lambda:Path('/unused')
        examples.catalog=lambda:[old]
        listed=examples.listing()[0]
        examples.catalog=lambda:[new]
        examples.EXECUTOR=types.SimpleNamespace(submit=lambda *args:calls.append(args) or object())
        with patch.dict(sys.modules,{name:package,**bridges}):
            self.assertTrue(examples.handle({'id':'test','command':'examples_load',
                'args':{'key':'home','sha256':listed['sha256'],'sceneId':'my-scene'}}))
        self.assertIs(calls[0][2],old)
        self.assertEqual(calls[0][2]['bytes'],100)


class PublicationTests(unittest.TestCase):
    def test_apache_setup_changes_only_cloud_example_routes_and_is_idempotent(self):
        spec=importlib.util.spec_from_file_location('example_publish_test',ROOT/'fabric/tools/publish_example_catalog.py')
        publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)
        other='<VirtualHost *:443>\n    ServerName fabric3d.ai\n    DocumentRoot /var/www/site\n</VirtualHost>\n'
        cloud='<VirtualHost *:443>\n    ServerName cloud.fabric3d.ai\n    ProxyPass "/" "http://127.0.0.1:18765/"\n</VirtualHost>\n'
        original=other+cloud
        updated=publisher.apache_config(original,Path('/srv/fabric3d-examples/v1'))
        self.assertTrue(updated.startswith(other))
        self.assertIn('ProxyPass "/examples/v1/" "!"',updated)
        self.assertIn('<LimitExcept GET HEAD>',updated)
        self.assertEqual(updated.count(publisher.MARKER),1)
        self.assertEqual(publisher.apache_config(updated,Path('/srv/fabric3d-examples/v1')),updated)
        self.assertIn('ProxyPass "/" "http://127.0.0.1:18765/"',updated)
        with self.assertRaises(ValueError):publisher.apache_config(other,Path('/srv/fabric3d-examples/v1'))


if __name__=='__main__':unittest.main()
