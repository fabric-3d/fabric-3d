"""Bounded runtime history replay and recovery context; no agent/model calls."""
import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import tracemalloc
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui']=pkg
context=importlib.import_module('fabric_ui.local_context')


class LocalContext(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.env=patch.dict(os.environ,{'CODEX_HOME':str(self.root)});self.env.start()
        self.path=self.root/'sessions/2026/12/09/rollout-test-scene-session.jsonl'
        self.path.parent.mkdir(parents=True)
    def tearDown(self):self.env.stop();self.temp.cleanup()
    def test_large_image_line_is_counted_without_allocating_the_line(self):
        importlib.import_module('fabric_ui.image_sources')
        with self.path.open('wb') as stream:
            stream.write(b'{"timestamp":"2026-12-09","ordinal":17,"type":"response_item","payload":"')
            for _ in range(180):stream.write(b'x'*65536)
            stream.write(b'"}\n')
        tracemalloc.start()
        try:
            size=context.history_size('scene-session');_,peak=tracemalloc.get_traced_memory()
        finally:tracemalloc.stop()
        self.assertGreater(size,context.HISTORY_LIMIT)
        self.assertLess(peak,1024*1024)
    def test_latest_compaction_resets_archived_history_and_cache_tracks_append(self):
        old={'timestamp':'2026-12-09','type':'response_item','payload':'x'*100000}
        compact={'timestamp':'2026-12-09','ordinal':18,'type':'compacted','payload':{'replacement_history':[]}}
        self.path.write_text(json.dumps(old)+'\n'+json.dumps(compact)+'\n')
        size=context.history_size('scene-session');self.assertLess(size,1000)
        with self.path.open('a') as stream:stream.write(json.dumps(old)+'\n')
        self.assertGreater(context.history_size('scene-session'),size+100000)
    def test_unknown_session_and_path_escape(self):
        self.assertIsNone(context.history_size('absent'))
        with self.assertRaises(ValueError):context.history_size('../../other-chat')
    def test_context_keeps_initial_intent_last_reply_and_recent_steering_without_image_bytes(self):
        turns=[['You','Build the apartment'],['Fabric','Prepared reference views.']]
        turns += [['You','Continue'],['Fabric',"This didn't finish: disconnected"]]*20
        turns += [['You','Preserve the kitchen wall']]
        source={'conversation':turns,'imageLibrary':[{'id':'img1','name':'kitchen.png','data':'secret-original-bytes'}]}
        saved=json.dumps(source)
        result=json.loads(context.request_context(source,True))
        self.assertEqual(result['initial_request'],'Build the apartment')
        self.assertEqual(result['earlier_reply'],'Prepared reference views.')
        self.assertEqual(result['conversation'][-1][1],'Preserve the kitchen wall')
        self.assertEqual(result['available_images'],[{'id':'img1','name':'kitchen.png'}])
        self.assertNotIn('secret-original-bytes',json.dumps(result))
        self.assertEqual(json.dumps(source),saved)


if __name__=='__main__':unittest.main()
