"""Portable Windows/macOS recovery adapter tests with actual HTTP and SQLite."""
import importlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch
from concurrent.futures import Future

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
sessions=importlib.import_module('fabric_ui.cloud_sessions')
cloud=importlib.import_module('fabric_ui.cloud_connection')
journals=importlib.import_module('fabric_ui.cloud_task_journal')
transport=importlib.import_module('fabric_ui.cloud_task_transport')
from cloud_fake_server import FakeCloud,TOKEN


class Adapter(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        self.server=FakeCloud();self.server.task_protocol=True;self.server.auto_complete=True;self.addCleanup(self.server.close)
        cloud.configure(self.server.url,TOKEN);self.addCleanup(cloud.configure)
        self.calls=[];self.events=[]
        native=types.ModuleType('fabric_ui.native_tools');native.execute_cloud=lambda *args:None
        self.native_patch=patch.dict(sys.modules,{'fabric_ui.native_tools':native,'fabric_ui.asset_capabilities':types.SimpleNamespace(glb_extensions=lambda:[])})
        self.native_patch.start();self.addCleanup(self.native_patch.stop)
        def immediate(callback,ready=None):
            result=Future()
            try:result.set_result(callback())
            except Exception as error:result.set_exception(error)
            return result
        self.enterContext(patch.object(sessions,'on_main',immediate))
        self.enterContext(patch.object(sessions,'emit',side_effect=lambda channel,event:self.events.append(event)))

    def job(self,resume=False):
        job=sessions.Job({'jobId':'ui-request','sceneId':'scene-one','prompt':'Make a cube','agent':'all','resumeCloudTask':resume})
        job.task_root=self.root
        job.finish=lambda result=None,stopped=False:{**(result or {}),'stopped':stopped}
        def execute(*args):self.calls.append(args[0]);return {'result':{'revision':'fixture-revision'}}
        job.execute_native=execute
        return job

    def journal(self,owner='fixture-owner'):return journals.Journal(self.root,self.server.url,owner)

    def test_new_task_negotiates_cloud_orchestration_and_receipts_each_edit(self):
        result=self.job().run()
        self.assertEqual(result['task_status'],'complete');self.assertEqual(self.calls,['import_asset'])
        record=self.journal().current('scene-one');self.assertEqual(record['state'],'complete')
        self.assertEqual(next(iter(self.server.sessions.values()))['hello']['client_capabilities']['task_protocol'],1)
        self.assertNotIn(TOKEN,(self.root/'cloud-tasks/transport.sqlite3').read_bytes().decode(errors='ignore'))

    def test_creation_response_loss_resolves_same_idempotent_task_on_resume(self):
        self.server.lose_create_reply=True
        first=self.job().run();self.assertEqual(first['task_status'],'interrupted')
        self.assertIsNone(self.journal().current('scene-one')['id'])
        second=self.job(resume=True).run()
        self.assertEqual(second['task_status'],'complete');self.assertEqual(len(self.server.sessions),1)
        self.assertEqual(self.calls,['import_asset'])

    def test_receipt_replay_after_reconnect_does_not_execute_again(self):
        first=self.job().run();journal=self.journal();journal.claim('scene-one');journal.save('scene-one',cursor=0,state='interrupted');journal.release('scene-one')
        second=self.job(resume=True).run();self.assertEqual(second['task_status'],'complete')
        self.assertEqual(self.calls,['import_asset']);self.assertEqual(first['task_id'],second['task_id'])

    def test_ambiguous_native_intent_returns_an_error_instead_of_repeating(self):
        journal=self.journal();journal.prepare('scene-one',{'prompt':'Make a cube'});journal.claim('scene-one')
        self.assertIsNone(journal.receipt('task','operation','digest'))
        result=journal.receipt('task','operation','digest')
        self.assertEqual(result['error']['code'],'ambiguous_native_operation')
        with self.assertRaises(RuntimeError):journal.receipt('task','operation','different')

    def test_receipts_and_recovery_are_scoped_to_server_account_and_scene(self):
        journal=self.journal();journal.prepare('scene-one',{'prompt':'Make a cube'})
        self.assertIsNone(self.journal('other-account').current('scene-one'));self.assertIsNone(journal.current('scene-two'))
        other=journals.Journal(self.root,'https://different.example','fixture-owner');self.assertIsNone(other.current('scene-one'))
        journal.claim('scene-one')
        with self.assertRaises(RuntimeError):self.journal().claim('scene-one')
        journal.release('scene-one');self.journal().claim('scene-one')

    def test_stop_is_persisted_before_network_delivery_and_blocks_recreation(self):
        self.server.lose_create_reply=True;self.job().run()
        record=self.journal().current('scene-one');self.server.deny=True
        result=transport.dispatch('cloud_task_stop',{'sceneId':'scene-one'},self.root)
        self.assertEqual(result['state'],'stop_pending');self.assertTrue(self.journal().current('scene-one')['stop_pending'])
        self.server.deny=False
        result=transport.dispatch('cloud_task_stop',{'sceneId':'scene-one'},self.root)
        self.assertEqual(result['state'],'cancelled');self.assertIn(record['create_key'],self.server.cancelled_keys)
        self.assertEqual(len(self.server.sessions),1)

    def test_completed_result_is_recoverable_until_history_acknowledges_it(self):
        result=self.job().run();pending=transport.dispatch('cloud_task_pending',{'sceneId':'scene-one'},self.root)
        self.assertTrue(pending['auto_attach'])
        transport.dispatch('cloud_task_ack',{'sceneId':'scene-one','id':result['task_id']},self.root)
        self.assertIsNone(transport.dispatch('cloud_task_pending',{'sceneId':'scene-one'},self.root))

    def test_stop_pending_does_not_reattach_or_resume(self):
        self.job().run();journal=self.journal();journal.signal_stop('scene-one')
        pending=transport.dispatch('cloud_task_pending',{'sceneId':'scene-one'},self.root)
        self.assertEqual(pending['state'],'stop_pending');self.assertFalse(pending['auto_attach']);self.assertFalse(pending['can_resume'])

    def test_transient_poll_disconnects_keep_same_task_and_do_not_cancel(self):
        self.server.drop_polls=3;job=self.job()
        with patch.object(job.stopped,'wait',return_value=False):result=job.run()
        self.assertEqual(result['task_status'],'complete');self.assertEqual(len(self.server.sessions),1)
        self.assertFalse(any(message['type']=='stop' for run in self.server.sessions.values() for message in run['messages']))

    def test_dead_process_lease_can_be_recovered_without_waiting(self):
        journal=self.journal();journal.prepare('scene-one',{'prompt':'Make a cube'});journal.claim('scene-one')
        with patch.object(journals,'process_alive',return_value=False):self.journal().claim('scene-one')
        with self.assertRaises(RuntimeError):journal.save('scene-one',cursor=1)

    def test_recovery_retains_the_scene_revision_that_cloud_actually_observed(self):
        first=self.job();first.run()
        second=self.job(resume=True);second.cloud_revision='manual-edit-after-disconnect'
        second.prepare_cloud_task([])
        try:self.assertEqual(second.cloud_revision,'fixture-revision')
        finally:second.task_journal.release('scene-one')

    def test_large_receipts_spill_to_files_and_acknowledgement_removes_them(self):
        journal=self.journal();journal.prepare('scene-one',{'prompt':'Make a cube'});journal.claim('scene-one')
        journal.receipt('task','export','digest');body={'result':{'bytes':'x'*2_000_000}}
        journal.finish_receipt('task','export',body)
        self.assertEqual(journal.receipt('task','export','digest'),body)
        self.assertLess(journal.path.stat().st_size,100_000)
        journal.discard_receipt_bodies('task');self.assertEqual(list(journal.root.glob('*.json')),[])


if __name__=='__main__':unittest.main()
