"""Download integrity, cache reuse, cancellation, and safe extraction."""
import hashlib,importlib,io,json,sys,tempfile,threading,types,unittest,zipfile
from pathlib import Path
from unittest.mock import patch
pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
module=importlib.import_module('fabric_ui.example_downloads')
class Examples(unittest.TestCase):
 def setUp(self):self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
 def tearDown(self):self.temp.cleanup()
 def bundle(self,files=None):
  files=files or {'scene.blend':b'blend scene','chat.json':b'{"messages":[]}'}
  stream=io.BytesIO()
  with zipfile.ZipFile(stream,'w') as archive:
   for name,raw in files.items():archive.writestr(name,raw)
  data=stream.getvalue();item={'key':'example','sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data),'unpacked_bytes':sum(map(len,files.values())),'url':'https://example.invalid/example.zip','files':{n:{'bytes':len(v),'sha256':hashlib.sha256(v).hexdigest()} for n,v in files.items()}}
  return data,item
 def test_verified_download_is_cached_and_reused_offline(self):
  data,item=self.bundle();progress=[];downloaded=[]
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data)):
   folder=module.prepare(self.root,item,lambda a,b:progress.append((a,b)),on_download=lambda:downloaded.append(True))
  self.assertEqual((folder/'scene.blend').read_bytes(),b'blend scene');self.assertTrue(module.cached(self.root,item));self.assertEqual(progress[-1],(len(data),len(data)))
  with patch.object(module.urllib.request,'urlopen',side_effect=AssertionError('Unexpected network request')):self.assertEqual(module.prepare(self.root,item,on_download=lambda:downloaded.append(True)),folder)
  self.assertEqual(downloaded,[True])
 def test_mismatched_download_and_cancel_preserve_current_files(self):
  data,item=self.bundle();original=self.root/'work.blend';original.write_bytes(b'untouched')
  downloaded=[]
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data[:-1]+b'!')):
   with self.assertRaisesRegex(ValueError,'checksum'):module.prepare(self.root,item,on_download=lambda:downloaded.append(True))
  self.assertEqual(downloaded,[])
  self.assertFalse(module.cached(self.root,item));self.assertEqual(original.read_bytes(),b'untouched')
  cancel=threading.Event();cancel.set()
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data)):
   with self.assertRaisesRegex(RuntimeError,'cancelled'):module.prepare(self.root,item,cancel=cancel)
  self.assertFalse(module.cached(self.root,item));self.assertFalse(list(self.root.glob('.download-*')))
 def test_archive_cannot_escape_cache_directory(self):
  data,item=self.bundle({'../escape.blend':b'bad'})
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data)):
   with self.assertRaisesRegex(ValueError,'Invalid example archive'):module.prepare(self.root,item)
  self.assertFalse((self.root.parent/'escape.blend').exists());self.assertFalse(module.cached(self.root,item))
 def test_corrupt_cached_data_is_verified_before_reuse(self):
  data,item=self.bundle()
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data)):folder=module.prepare(self.root,item)
  (folder/'scene.blend').write_bytes(b'corrupt')
  with patch.object(module.urllib.request,'urlopen',return_value=io.BytesIO(data)) as request:
   self.assertEqual(module.prepare(self.root,item),folder);self.assertTrue(request.called)
  self.assertEqual((folder/'scene.blend').read_bytes(),b'blend scene')
if __name__=='__main__':unittest.main()
