"""Guest identity, rotation, account conversion, balances and privacy contracts."""
from concurrent.futures import ThreadPoolExecutor
import importlib
from pathlib import Path
import sys
import time
import types
import unittest
from unittest.mock import patch
from urllib.error import URLError
import uuid
from account_fixture import Accounts

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
auth=importlib.import_module('fabric_ui.cloud_auth');services=importlib.import_module('fabric_ui.account_services')


class CloudAccounts(unittest.TestCase):
    def setUp(self):
        self.server=Accounts();self.session=auth.Session(self.server.url,self.server.store)
        self.origin=patch.object(services,'session',return_value=self.session);self.origin.start()
    def tearDown(self):self.origin.stop();self.server.close()

    def test_same_device_is_resumed_and_credential_pairs_are_not_public(self):
        first=self.session.token();device=self.server.store.read()['device_id']
        self.assertEqual(self.server.enrollments,1)
        self.assertEqual(auth.Session(self.server.url,self.server.store).token(),first)
        self.assertEqual(self.server.enrollments,1)
        state=services.snapshot()
        self.assertTrue(state['me']['guest']);self.assertFalse(state['me']['privacy']['training_enabled'])
        self.assertNotIn(first,str(state));self.assertNotIn(self.server.refresh,str(state));self.assertNotIn(device,str(state))

    def test_concurrent_instances_rotate_once_and_reuse_the_atomic_pair(self):
        self.session.token();record=self.server.store.read();old=record['access_token'];record['expires_at']=0;self.server.store.write(record)
        clients=[auth.Session(self.server.url,self.server.store) for _ in range(12)]
        with ThreadPoolExecutor(max_workers=12) as pool:tokens=list(pool.map(lambda client:client.token(),clients))
        self.assertEqual(self.server.rotations,1);self.assertEqual(len(set(tokens)),1);self.assertNotEqual(tokens[0],old)
        self.assertEqual(self.session.token(rejected=old),tokens[0]);self.assertEqual(self.server.rotations,1)

    def test_ambiguous_member_refresh_never_replays_the_one_use_credential(self):
        self.session.token();self.session.link('verified-identity-token-fixture-long-enough')
        record=self.server.store.read();record['expires_at']=0;self.server.store.write(record)
        with patch.object(self.session,'public_request',side_effect=URLError('timeout')) as network:
            for _ in range(2):
                with self.assertRaises(auth.CloudError):self.session.token()
            self.assertEqual(network.call_count,1)
        self.assertTrue(self.server.store.read()['auth_required'])

    def test_guest_ambiguous_refresh_resumes_same_device_without_another_allowance(self):
        self.session.token();record=self.server.store.read();identity=record['device_id'];record['expires_at']=0;self.server.store.write(record)
        with patch.object(self.session,'public_request',side_effect=URLError('timeout')):
            with self.assertRaises(URLError):self.session.token()
        self.session.token()
        self.assertEqual(self.server.store.read()['device_id'],identity);self.assertEqual(len(self.server.devices),1)

    def test_link_keeps_guest_identity_balance_and_signout_requires_signin(self):
        self.session.token();device=self.server.store.read()['device_id']
        me=self.session.link('verified-identity-token-fixture-long-enough')
        self.assertFalse(me['guest']);self.assertEqual(me['usage']['included_hours'],17)
        self.assertEqual(self.server.enrollments,1);self.assertEqual(self.server.store.read()['device_id'],device)
        self.session.logout()
        with self.assertRaises(auth.CloudError):self.session.token()
        # A member can sign back in without resuming/re-enrolling a linked guest.
        self.assertFalse(self.session.link('verified-identity-token-fixture-long-enough')['guest'])

    def test_checkout_requires_account_uses_catalog_and_never_grants_redirect_credits(self):
        args={'kind':'topup','product':'small','purpose':'personal','request_id':str(uuid.uuid4())}
        with self.assertRaises(auth.CloudError):services.checkout(args)
        self.session.link('verified-identity-token-fixture-long-enough')
        with patch.object(services.webbrowser,'open') as browser:
            services.checkout(args);services.checkout(args)
            self.assertEqual(browser.call_count,2)
        self.assertEqual(self.server.checkout[0]['request_id'],self.server.checkout[1]['request_id'])
        self.assertEqual(self.session.me()['usage']['purchased_credits'],0)
        with patch.object(services.webbrowser,'open') as browser:
            result=services.checkout({**args,'display':'qr'})
            browser.assert_not_called();self.assertEqual(result['display'],'qr')
            self.assertEqual(set(self.server.checkout[-1]),{'kind','product','purpose','request_id'})
        with self.assertRaises(ValueError):services.open_billing({'url':'https://attacker.example/checkout'})
        with self.assertRaises(ValueError):services.checkout({**args,'product':'unapproved'})
        with self.assertRaises(ValueError):services.checkout({**args,'purpose':'unknown'})

    def test_public_route_rejections_are_specific_and_do_not_show_empty_checkout(self):
        self.server.reject_config=True;self.server.reject_catalog=True
        value=services.snapshot()
        self.assertIsNone(value['me']);self.assertFalse(value['signin_available'])
        self.assertEqual(value['errors']['config']['status'],401)
        self.assertEqual(value['errors']['catalog']['status'],401)
        self.assertEqual(self.server.enrollments,0)
        self.assertIn('Sign-in is unavailable',value['signin_error'])

    def test_current_plan_cannot_start_another_checkout(self):
        self.session.link('verified-identity-token-fixture-long-enough')
        args={'kind':'subscription','product':'starter','purpose':'personal','request_id':str(uuid.uuid4())}
        me={**self.session.me(),'usage':{'plan':'starter'}}
        with patch.object(self.session,'me',return_value=me),patch.object(services.webbrowser,'open') as browser:
            with self.assertRaisesRegex(ValueError,'already your current plan'):services.checkout(args)
            browser.assert_not_called()
        self.assertEqual(self.server.checkout,[])

    def test_config_failure_keeps_an_existing_member_and_independent_catalog(self):
        self.session.link('verified-identity-token-fixture-long-enough')
        self.server.reject_config=True
        value=services.snapshot()
        self.assertFalse(value['me']['guest']);self.assertTrue(value['catalog']['plans'])
        self.assertNotIn('catalog',value['errors'])

    def test_catalog_failure_keeps_signin_and_does_not_masquerade_as_missing_products(self):
        self.server.reject_catalog=True
        value=services.snapshot()
        self.assertTrue(value['signin_available']);self.assertTrue(value['me']['guest'])
        self.assertIn('Refresh to retry',value['catalog_error'])

    def test_402_is_typed_and_not_retried(self):
        with self.assertRaises(auth.CloudError) as result:self.session.request('/v1/sessions',{'prompt':'preserved'})
        self.assertEqual(result.exception.status,402);self.assertEqual(result.exception.code,'payment_required')

    def test_training_requires_current_consent_only_new_text_and_withdrawal_stops_upload(self):
        services.snapshot();message={'conversation_id':'same-chat','role':'user','content':'hello','sent_at':time.time(),'id':'message-1'}
        self.assertFalse(services.share_message(message)['shared']);self.assertFalse(self.server.messages)
        services.dispatch('account_consent',{'enabled':True,'version':'notice-v1'})
        self.assertFalse(services.share_message(message)['shared'])  # Pre-consent message cannot backfill.
        services.share_message({**message,'sent_at':time.time(),'content':'Bearer private-token /Users/person/private.blend data:image/png;base64,abcdef'})
        uploaded=str(self.server.messages[-1]);self.assertNotIn('private-token',uploaded);self.assertNotIn('/Users/',uploaded);self.assertNotIn('data:image',uploaded)
        services.dispatch('account_consent',{'enabled':False,'version':'notice-v1'})
        self.assertFalse(services.share_message({**message,'sent_at':time.time()})['shared'])
        with self.assertRaises(ValueError):services.dispatch('account_consent',{'enabled':True,'version':'old-notice'})

    def test_telemetry_is_typed_and_rejects_content_credentials_and_images(self):
        value={'id':str(uuid.uuid4()),'conversation_id':'same-chat','kind':'native_action'}
        services.events([value]);self.assertEqual(self.server.analytics[0]['conversation_id'],'same-chat')
        for field in ['content','token','image','mesh']:
            with self.assertRaises(ValueError):services.events([{**value,field:'forbidden'}])
        with self.assertRaises(ValueError):services.events([{**value,'duration_ms':60001}])
        self.assertEqual(services.dispatch('account_export',{})['history'],[])
        with self.assertRaises(ValueError):services.dispatch('account_delete_data',{})
        self.assertTrue(services.dispatch('account_delete_data',{'confirmation':'delete-stored-cloud-data'})['deleted'])
        self.assertEqual(self.server.deletions,1)


if __name__=='__main__':unittest.main()
