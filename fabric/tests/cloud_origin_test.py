"""A hostname change must not create a new installation or split token rotation."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from urllib.request import Request,urlopen
from urllib.parse import urlsplit
from account_fixture import Accounts

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
origin=importlib.import_module('fabric_ui.cloud_origin')
credentials=importlib.import_module('fabric_ui.credential_store')
auth=importlib.import_module('fabric_ui.cloud_auth')


class CloudOrigin(unittest.TestCase):
    def test_only_the_public_default_moves(self):
        for value in [None,origin.LEGACY_URL,origin.LEGACY_URL+'/',origin.DEFAULT_URL,
                      'https://AKATARY.COM:443/fabric3d/']:
            self.assertEqual(origin.normalize_url(value),origin.DEFAULT_URL)
        for value in ['https://custom.example.test/fabric','http://localhost:18765',
                      'https://akatary.com/other','http://akatary.com/fabric3d',
                      'https://akatary.com:8443/fabric3d','https://cloud.fabric3d.ai/custom']:
            self.assertEqual(origin.normalize_url(value),value)

    def test_credentials_and_lock_remain_in_the_existing_namespace(self):
        old=credentials.Store(origin.LEGACY_URL);new=credentials.Store(origin.DEFAULT_URL)
        self.assertEqual(old.key,new.key)
        self.assertEqual(old.key,hashlib.sha256(origin.LEGACY_URL.encode()).hexdigest())
        self.assertNotEqual(new.key,credentials.Store('https://custom.example.test').key)
        with tempfile.TemporaryDirectory() as folder,patch.object(credentials.Path,'home',return_value=Path(folder)):
            with old.locked():pass
            with new.locked():pass
            locks=list(Path(folder).rglob('*.lock'))
            self.assertEqual(len(locks),1)
            self.assertEqual(locks[0].name,old.key+'.lock')

    def test_saved_settings_are_migrated_atomically_without_changing_other_fields(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'preferences.json'
            value={'cloud_url':origin.LEGACY_URL,'paper_palette':'Rose','dark':False,'custom_setting':{'keep':True}}
            path.write_text(json.dumps(value))
            self.assertTrue(origin.migrate_preferences(path))
            value['cloud_url']=origin.DEFAULT_URL
            self.assertEqual(json.loads(path.read_text()),value)
            self.assertFalse(origin.migrate_preferences(path))
            custom=' {"cloud_url":"https://custom.example.test/fabric/","dark":true} '
            path.write_text(custom)
            self.assertFalse(origin.migrate_preferences(path));self.assertEqual(path.read_text(),custom)
            path.write_text('{broken')
            with self.assertRaises(ValueError):origin.migrate_preferences(path)
            self.assertEqual(path.read_text(),'{broken')

    def test_both_hosts_share_a_cached_session(self):
        with patch.object(auth,'_SESSIONS',{}):
            old=auth.session(origin.LEGACY_URL);new=auth.session(origin.DEFAULT_URL)
            self.assertIs(old,new);self.assertEqual(old.url,origin.DEFAULT_URL)
            self.assertIsNot(new,auth.session('https://custom.example.test/fabric'))

    def test_existing_guest_identity_usage_and_single_refresh_survive_the_move(self):
        server=Accounts();records={}
        class FixtureStore(credentials.Store):
            def _access(self,value=None,write=False):
                if write:records[self.key]=value;return
                return records.get(self.key)
        class FixtureNetwork:
            def open(self,request,timeout=28):
                assert request.full_url.startswith(origin.DEFAULT_URL+'/')
                parsed=urlsplit(request.full_url)
                return urlopen(Request(server.url+parsed.path+('?' + parsed.query if parsed.query else ''),
                    data=request.data,headers=dict(request.header_items()),method=request.get_method()),timeout=timeout)
        try:
            with tempfile.TemporaryDirectory() as folder,patch.object(credentials.Path,'home',return_value=Path(folder)):
                old=auth.Session(origin.LEGACY_URL,FixtureStore(origin.LEGACY_URL));old.network=FixtureNetwork()
                new=auth.Session(origin.DEFAULT_URL,FixtureStore(origin.DEFAULT_URL));new.network=FixtureNetwork()
                old.token();before=old.store.read();usage=old.me()['usage']
                before['expires_at']=0
                with old.store.locked():old.store.write(before)
                with ThreadPoolExecutor(max_workers=8) as pool:
                    tokens=list(pool.map(lambda i:(old if i%2 else new).token(),range(8)))
                self.assertEqual(len(set(tokens)),1)
                self.assertEqual(server.enrollments,1);self.assertEqual(server.rotations,1)
                self.assertEqual(before['device_id'],new.store.read()['device_id'])
                self.assertEqual(before['device_secret'],new.store.read()['device_secret'])
                self.assertTrue(new.me()['guest']);self.assertEqual(new.me()['usage'],usage)
        finally:server.close()


if __name__=='__main__':unittest.main()
