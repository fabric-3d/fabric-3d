"""Real authenticated artifact downloads become deduplicated image UI events."""
import importlib
import json
from pathlib import Path
import sys
import types
import unittest
from cloud_fake_server import FakeCloud, TOKEN, IMAGE

pkg = types.ModuleType('fabric_ui');pkg.__path__ = [str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui'] = pkg
cloud = importlib.import_module('fabric_ui.cloud_connection')
sessions = importlib.import_module('fabric_ui.cloud_sessions')
Images = importlib.import_module('fabric_ui.image_artifacts').Images


class ImageArtifacts(unittest.TestCase):
    def setUp(self):
        self.server = FakeCloud();cloud.configure(self.server.url, TOKEN)
        self.events = [];self.images = Images(sessions.Client(), self.events.append)
    def tearDown(self):self.server.close();cloud.configure()
    def test_public_result_downloads_image_and_preserves_reference_role(self):
        result = sessions.Client().request('/v1/jobs/image-fixture/result')
        self.images.consume(result);self.images.consume(result)
        self.assertEqual(len(self.events), 1)
        item = self.events[0]['image']
        self.assertTrue(item['reference'])
        self.assertEqual(item['mime'], 'image/png')
        import base64
        self.assertEqual(base64.b64decode(item['base64']), IMAGE)
        self.assertEqual(self.images.resolve(['image-fixture'])[0]['id'], item['id'])
        self.assertEqual(sum(path.endswith('/content') for _,path,_ in self.server.requests), 1)
    def test_other_artifacts_are_ignored_and_invalid_ids_cannot_fetch_arbitrary_paths(self):
        self.images.consume({'artifacts': [{'role': 'mesh', 'artifact': {'id': 'mesh', 'media_type': 'model/gltf-binary'}}]})
        self.assertEqual(self.events, [])
        with self.assertRaises(ValueError):self.images.download({'id': '../secret', 'media_type': 'image/png'})
        with self.assertRaises(ValueError):self.images.resolve(['unknown'])
    def test_attached_image_stays_silent_until_proposed_for_review(self):
        import base64
        inline = {'id':'img1','name':'attached.png','mime':'image/png','base64':base64.b64encode(IMAGE).decode()}
        self.images.inline(inline, 'attached');self.assertEqual(self.events, [])
        self.images.inline(inline, 'reference');self.assertEqual(len(self.events), 1)
        self.assertTrue(self.images.resolve(['img1'])[0]['reference'])


if __name__ == '__main__':unittest.main()
