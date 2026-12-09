"""Release metadata must fail closed before a feed can be signed or published."""
import base64
import importlib.util
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

spec=importlib.util.spec_from_file_location('make_appcast',Path(__file__).parents[1]/'tools/make_appcast.py')
appcast=importlib.util.module_from_spec(spec);spec.loader.exec_module(appcast)

class AppcastTests(unittest.TestCase):
    def setUp(self):
        self.info={'CFBundleIdentifier':appcast.BUNDLE,'CFBundleVersion':'2026120901',
            'CFBundleShortVersionString':'5.4.0','LSMinimumSystemVersion':'13.0'}
        self.signature=base64.b64encode(bytes(64)).decode()
    def make(self, **kwargs):
        return appcast.feed(self.info,kwargs.pop('name','Fabric3D-2026120901.dmg'),10,self.signature,
            kwargs.pop('url','https://cloud.fabric3d.ai/updates/macos/arm64'),**kwargs)
    def test_update_targets_numeric_build_and_supported_platform(self):
        root=ET.fromstring(self.make(notes='Gemini & automatic updates'))
        item=root.find('channel/item');ns='{'+appcast.SPARKLE+'}'
        self.assertEqual(item.find(ns+'version').text,'2026120901')
        self.assertEqual(item.find(ns+'minimumSystemVersion').text,'13.0.0')
        self.assertEqual(item.find(ns+'hardwareRequirements').text,'arm64')
        self.assertEqual(item.find('enclosure').get(ns+'edSignature'),self.signature)
        self.assertEqual(item.find('description').text,'Gemini & automatic updates')
    def test_no_http_credentials_or_query_tokens(self):
        for url in ['http://example.com','https://user:secret@example.com','https://example.com?token=secret','https://example.com#fragment']:
            with self.subTest(url=url),self.assertRaises(ValueError):self.make(url=url)
    def test_no_artifact_paths_or_non_disk_images(self):
        for name in ['../outside.dmg','/outside.dmg','Fabric3D.zip','']:
            with self.subTest(name=name),self.assertRaises(ValueError):self.make(name=name)
    def test_replayed_or_older_builds_are_refused(self):
        old=ET.fromstring(self.make())
        with self.assertRaises(ValueError):self.make(previous=old)
        self.info['CFBundleVersion']='2026120801'
        with self.assertRaises(ValueError):self.make(previous=old)
        self.info['CFBundleVersion']='2026120902'
        self.assertEqual(len(ET.fromstring(self.make(previous=old)).findall('channel/item')),2)
    def test_invalid_identity_build_and_signature_are_refused(self):
        self.info['CFBundleIdentifier']='other.app'
        with self.assertRaises(ValueError):self.make()
        self.info['CFBundleIdentifier']=appcast.BUNDLE
        for value in ['0','001','5.4.0','revision']:
            self.info['CFBundleVersion']=value
            with self.assertRaises(ValueError):self.make()
        self.info['CFBundleVersion']='2026120901';self.signature=base64.b64encode(bytes(32)).decode()
        with self.assertRaises(ValueError):self.make()

if __name__=='__main__':unittest.main()
