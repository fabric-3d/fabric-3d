"""Disk-backed model transfer and retryable streaming uploads."""
import base64,importlib,json,sys,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch
pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
files=importlib.import_module('fabric_ui.local_files')

class Uploads(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def command(self,verb,**args):return files.command(self.root,'local_attachment_'+verb,{'sceneId':'chat-one',**args})
    def test_large_scene_uses_a_durable_handle_without_a_fixed_size_cap(self):
        size=50_000_001;entry=self.command('begin',name='large.glb',size=size)
        directory=files.folder(self.root,'chat-one',entry['local_file'])
        with (directory/'upload.part').open('r+b') as stream:stream.truncate(size)
        ready=self.command('finish',local_file=entry['local_file'])
        saved=files.resolve(self.root,'chat-one',ready)
        self.assertEqual(saved.stat().st_size,size)
        self.assertLess(len(json.dumps(ready)),500)
        self.assertNotIn('data',ready)
        with self.assertRaises(FileNotFoundError):files.resolve(self.root,'another-chat',ready)
    def test_ordered_chunks_incomplete_upload_and_path_escape(self):
        item=self.command('begin',name='mesh.obj',size=6);handle=item['local_file']
        with self.assertRaises(ValueError):self.command('finish',local_file=handle)
        data=base64.b64encode(b'abc').decode()
        self.assertEqual(self.command('append',local_file=handle,offset=0,data=data),{'offset':3})
        with self.assertRaises(ValueError):self.command('append',local_file=handle,offset=0,data=data)
        self.command('append',local_file=handle,offset=3,data=data)
        ready=self.command('finish',local_file=handle)
        self.assertEqual(files.resolve(self.root,'chat-one',ready).read_bytes(),b'abcabc')
        with self.assertRaises(ValueError):self.command('begin',name='../escape.glb',size=1)
        with self.assertRaises(ValueError):self.command('begin',name='metadata.json',size=1)
    def test_file_upload_restarts_iterator_after_auth_retry_without_materializing_file(self):
        from fabric_ui.cloud_sessions import Client
        source=self.root/'large.glb'
        with source.open('wb') as stream:stream.truncate(50_000_001)
        measured=[]
        def opened(route,data,method,headers,timeout):
            self.assertEqual(headers['Content-Length'],'50000001')
            for _ in range(2):
                sizes=[len(chunk) for chunk in data]
                measured.append(sum(sizes));self.assertLessEqual(max(sizes),1024*1024)
            import io
            return io.BytesIO(b'{"id":"retained-artifact"}')
        client=Client(('https://example.invalid','test-token'))
        with patch.object(client,'open',side_effect=opened):
            self.assertEqual(client.upload_file('large.glb',source)['id'],'retained-artifact')
        self.assertEqual(measured,[50_000_001,50_000_001])

if __name__=='__main__':unittest.main()
