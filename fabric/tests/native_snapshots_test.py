"""Stream legacy snapshots without loading native scene blobs in the renderer."""
import base64,hashlib,importlib,json
from pathlib import Path
import sys,tempfile,types,unittest

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
snapshots=importlib.import_module('fabric_ui.native_snapshots')

class Snapshots(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
  self.raw=b'BLENDER'+bytes(range(256))*25000
 def tearDown(self):self.temp.cleanup()
 def stored(self,raw,codec='String',step=700001):
  folder=self.root/'ui-workspace/blobs';folder.mkdir(parents=True,exist_ok=True);hashes=[]
  for offset in range(0,len(raw),step):
   chunk=raw[offset:offset+step];identity=hashlib.sha256(chunk).hexdigest();(folder/identity).write_bytes(chunk);hashes.append(identity)
  return {'$f':'Stored','c':codec,'n':len(raw),'h':hashes}
 def test_file_reference_round_trip_deduplicates_and_is_small(self):
  source=self.root/'source.blend';source.write_bytes(self.raw)
  reference=snapshots.put_file(source,self.root)
  self.assertLess(len(json.dumps(reference)),150)
  self.assertEqual(snapshots.put_file(source,self.root),reference)
  target=self.root/'restored.blend';snapshots.copy_to(reference,target,self.root)
  self.assertEqual(target.read_bytes(),self.raw)
  self.assertEqual(len(list((self.root/'native-snapshots').glob('*.blend'))),1)
 def test_legacy_stored_string_streams_across_unaligned_chunk_boundaries(self):
  tag=self.stored(base64.b64encode(self.raw));reference=snapshots.from_legacy(tag,self.root)
  self.assertEqual(snapshots.path_of(reference,self.root).read_bytes(),self.raw)
  # A cached conversion no longer needs the old base64 pieces.
  for path in (self.root/'ui-workspace/blobs').iterdir():path.unlink()
  self.assertEqual(snapshots.from_legacy(tag,self.root),reference)
 def test_history_parts_migrate_while_geometry_stays_external(self):
  native=self.stored(base64.b64encode(self.raw));vertices=self.stored(b'[[1,2,3]]','Json')
  entry={'asset':{'native':native,'meshes':[{'vertices':vertices}]}}
  part=self.stored(json.dumps([entry]).encode(),'Json')
  history={'undo':{'$f':'Parts','v':[part]},'redo':[]}
  migrated=snapshots.migrate_tree(history,self.root)
  asset=migrated['undo'][0]['asset'];self.assertIn(snapshots.KEY,asset['native'])
  self.assertEqual(asset['meshes'][0]['vertices'],vertices)
  self.assertNotIn(native['h'][0],json.dumps(migrated))
 def test_invalid_references_and_incomplete_legacy_data_fail(self):
  for reference in [{snapshots.KEY:'../source'}, {snapshots.KEY:'a'*64}]:
   with self.assertRaises((ValueError,FileNotFoundError)):snapshots.path_of(reference,self.root)
  tag=self.stored(base64.b64encode(self.raw));tag['n']+=1
  with self.assertRaisesRegex(ValueError,'incomplete'):snapshots.from_legacy(tag,self.root)
  source=self.root/'source.blend';source.write_bytes(self.raw);reference=snapshots.put_file(source,self.root)
  with self.assertRaisesRegex(ValueError,'incomplete'):snapshots.path_of({**reference,'bytes':1},self.root)
  path=snapshots.path_of(reference,self.root);path.unlink();path.symlink_to(source)
  with self.assertRaises(FileNotFoundError):snapshots.path_of(reference,self.root)

if __name__=='__main__':unittest.main()
