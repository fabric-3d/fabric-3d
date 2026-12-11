"""Real bundled OpenImageIO encoding; source bytes and model uploads stay original."""
import base64
import hashlib
import importlib
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
images=importlib.import_module('fabric_ui.agent_images')
try:
    import OpenImageIO as oiio
    import numpy as np
except ImportError:oiio=None


@unittest.skipUnless(oiio,'Run with Fabric3D bundled Python for the real image codec')
class AgentImages(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        pixels=np.random.default_rng(2).integers(0,256,(1200,1800,4),dtype=np.uint8)
        pixels[:,:,3]=255
        self.path=self.root/'original.png'
        buf=oiio.ImageBuf(oiio.ImageSpec(1800,1200,4,oiio.UINT8));buf.set_pixels(buf.roi,pixels)
        self.assertTrue(buf.write(str(self.path)))
        self.raw=self.path.read_bytes()
    def tearDown(self):self.temp.cleanup()
    def test_preview_is_decodable_bounded_cached_and_keeps_original_pixels_and_bytes(self):
        digest=hashlib.sha256(self.raw).hexdigest()
        data,mime=images.preview(self.raw,self.root/'cache')
        self.assertEqual(mime,'image/jpeg');self.assertLessEqual(len(data),images.MAX_BYTES)
        output=self.root/'inspection.jpg';output.write_bytes(data);small=oiio.ImageBuf(str(output))
        self.assertLessEqual(max(small.spec().width,small.spec().height),images.MAX_EDGE)
        self.assertEqual(small.spec().nchannels,3)
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).hexdigest(),digest)
        self.assertEqual(images.preview(self.raw,self.root/'cache'),(data,mime))
    def test_repeated_tool_inspection_does_not_repeat_image_bytes_and_budget_is_enforced(self):
        batch=images.AgentImages(self.root/'cache')
        first=batch.content(self.raw,'Reference');self.assertEqual(first[0]['type'],'image')
        self.assertLessEqual(len(base64.b64decode(first[0]['data'])),images.MAX_BYTES)
        self.assertEqual(batch.content(self.raw,'Reference')[0]['type'],'text')
        limited=images.AgentImages(self.root/'cache')
        with patch.object(images,'TURN_BYTES',1):
            self.assertEqual(limited.content(self.raw)[0]['type'],'text')
        self.assertEqual(limited.bytes,0)
    def test_native_mcp_uses_preview_but_cloud_upload_sends_unchanged_original(self):
        from fabric_ui import local_agents, cloud_connection, cloud_sessions
        import json
        from urllib.request import Request, urlopen
        with patch.object(cloud_connection,'find_cli',return_value='/bin/true'),patch.object(cloud_sessions,'emit'):
            job=local_agents.LocalJob({'jobId':'preview','sceneId':'one','agentBackend':'codex',
                'attachments':[{'name':'reference.png','data':base64.b64encode(self.raw).decode()}]},None,self.root)
            endpoint=job.broker()
            try:
                request=Request(endpoint,data=json.dumps({'method':'tools/call','params':{
                    'name':'view_attachment','arguments':{'name':'reference.png'}}}).encode(),
                    headers={'Authorization':'Bearer '+job.bridge_token,'Content-Type':'application/json'})
                with urlopen(request,timeout=5) as response:result=json.load(response)['result']
                self.assertFalse(result['isError'])
                content=result['content'][0];self.assertEqual(content['type'],'image')
                preview=base64.b64decode(content['data'])
                self.assertLessEqual(len(preview),images.MAX_BYTES)
                self.assertNotEqual(preview,self.raw)
                with patch.object(job.client,'upload_artifact',return_value={'id':'original-artifact'}) as upload:
                    job.call('upload_artifact',{'name':'reference.png'})
                    self.assertEqual(upload.call_args.args,('reference.png',self.raw,'image/png'))
            finally:job.server.shutdown();job.server.server_close()


if __name__=='__main__':unittest.main()
