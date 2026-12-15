"""Browser PKCE and email/recovery forms use loopback state and native tokens."""
import importlib
import io
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock,patch
from urllib.error import HTTPError
from urllib.parse import urlencode,urlsplit,parse_qs
from urllib.request import Request,urlopen

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
browser=importlib.import_module('fabric_ui.account_browser')


class AccountBrowser(unittest.TestCase):
    def setUp(self):
        self.session=Mock();self.flow=browser.Flow(self.session,{'url':'https://identity.example.test','publishable_key':'public-fixture','email_verification_url':'https://cloud.fabric3d.ai/auth/confirm'},'email')
    def tearDown(self):self.flow.server.shutdown();self.flow.server.server_close()
    def test_discovered_identity_origin_is_used_for_every_auth_request(self):
        flow=browser.Flow(self.session,{'url':'https://auth.fabric3d.ai','publishable_key':'public-fixture'},'google',embedded=True)
        requests=[]
        def identity_response(request,timeout=20):
            requests.append(request)
            body={} if '/recover?' in request.full_url else {'access_token':'identity-fixture'}
            return io.BytesIO(__import__('json').dumps(body).encode())
        flow.network.open=identity_response
        try:
            with patch.object(browser.webbrowser,'open') as opened:flow.open()
            self.assertEqual(urlsplit(opened.call_args.args[0]).netloc,'auth.fabric3d.ai')
            flow.submit_email('signin','member@example.test','fixture-password')
            flow.submit_email('recover','member@example.test')
            with urlopen(flow.callback+'?code=recovery-fixture') as response:response.read()
            self.assertEqual(flow.status,'reset_required')
            flow.submit_email('reset',password='new-fixture-password')
            self.assertEqual(flow.status,'complete')
            self.assertEqual([urlsplit(r.full_url).path for r in requests],
                ['/auth/v1/token','/auth/v1/recover','/auth/v1/token','/auth/v1/user'])
            self.assertTrue(all(urlsplit(r.full_url).netloc=='auth.fabric3d.ai' for r in requests))
        finally:flow.server.shutdown();flow.server.server_close()

    def test_google_uses_pkce_and_does_not_expose_backend_credentials(self):
        self.flow.mode='google'
        with patch.object(browser.webbrowser,'open') as open_browser:self.flow.open()
        url=open_browser.call_args.args[0];query=parse_qs(urlsplit(url).query)
        self.assertEqual(query['code_challenge_method'],['s256']);self.assertEqual(query['redirect_to'],[self.flow.callback])
        self.assertNotIn(self.flow.verifier,url)
        self.assertNotIn('access_token',url);self.assertNotIn('refresh_token',url)

    def test_owned_gateway_uses_pkce_without_sending_fabric_credentials(self):
        self.flow.mode='google';self.flow.gateway='https://auth.fabric.ai'
        with patch.object(self.flow,'gateway_request',return_value={'url':'https://auth.fabric.ai/signin/'+'x'*43}) as request,patch.object(browser.webbrowser,'open') as opened:
            self.flow.open()
        self.assertEqual(request.call_args.args,('/v1/desktop/start',{'redirect_uri':self.flow.callback,'code_challenge':self.flow.challenge}))
        self.assertNotIn(self.flow.verifier,str(request.call_args))
        self.assertEqual(opened.call_args.args[0],'https://auth.fabric.ai/signin/'+'x'*43)
        with patch.object(self.flow,'gateway_request',return_value={'access_token':'identity-secret'}) as request,patch.object(self.flow,'identity_request') as identity:
            with urlopen(self.flow.callback+'?code='+'z'*43) as response:page=response.read().decode()
        identity.assert_not_called();self.session.link.assert_called_once_with('identity-secret')
        self.assertEqual(request.call_args.args,('/v1/desktop/redeem',{'code':'z'*43,'code_verifier':self.flow.verifier}))
        self.assertNotIn('identity-secret',page)
        with patch.object(self.flow,'gateway_request') as request:
            with self.assertRaises(HTTPError):urlopen(self.flow.callback+'?code='+'z'*43)
            request.assert_not_called()

    def test_gateway_rejects_redirected_browser_urls(self):
        self.flow.mode='google';self.flow.gateway='https://auth.fabric.ai'
        for url in ['https://attacker.invalid/signin/'+'x'*43,'https://user@auth.fabric.ai/signin/'+'x'*43,'https://auth.fabric.ai/signin/'+'x'*43+'?leak=1']:
            with patch.object(self.flow,'gateway_request',return_value={'url':url}),patch.object(browser.webbrowser,'open') as opened:
                with self.assertRaises(ValueError):self.flow.open()
                opened.assert_not_called()
    def test_callback_exchanges_code_and_links_guest_only_in_native_code(self):
        with patch.object(self.flow,'identity_request',return_value={'access_token':'identity-secret'}) as identity:
            with urlopen(self.flow.callback+'?code=fixture-code') as response:text=response.read().decode()
        self.assertNotIn('identity-secret',text);self.session.link.assert_called_once_with('identity-secret')
        self.assertEqual(identity.call_args.args[1]['code_verifier'],self.flow.verifier)
        self.assertIsNone(self.flow.identity);self.assertEqual(self.flow.status,'complete')
        with self.assertRaises(HTTPError):urlopen(self.flow.origin+'/wrong/callback?code=bad')
    def test_email_forms_reject_cross_origin_and_recovery_is_explicit(self):
        url=self.flow.origin+'/'+self.flow.id+'/submit'
        body=urlencode({'csrf':self.flow.id,'action':'recover','email':'member@example.test'}).encode()
        with self.assertRaises(HTTPError):urlopen(Request(url,data=body,headers={'Origin':'https://other.example'}))
        with patch.object(self.flow,'identity_request',return_value={}) as identity:
            with urlopen(Request(url,data=body,headers={'Origin':self.flow.origin})) as response:text=response.read().decode()
        self.assertIn('Check your email',text);self.assertEqual(self.flow.mode,'recovery')
        self.assertIn('/recover?',identity.call_args.args[0]);self.assertEqual(identity.call_args.args[1]['code_challenge'],self.flow.challenge)
        self.session.link.assert_not_called()

    def test_native_email_password_signin_never_opens_browser_or_returns_credentials(self):
        self.flow.embedded=True
        with patch.object(self.flow,'identity_request',return_value={'access_token':'identity-secret'}) as identity,patch.object(browser.webbrowser,'open') as opened:
            result=self.flow.submit_email('signin','member@example.test','private-password')
        opened.assert_not_called();self.session.link.assert_called_once_with('identity-secret')
        self.assertEqual(identity.call_args.args,('/token?grant_type=password',{'email':'member@example.test','password':'private-password'}))
        self.assertEqual(result,{'state':'complete'});self.assertIsNone(self.flow.identity)
        self.assertNotIn('private-password',str(vars(self.flow)))

    def test_native_signup_waits_for_email_verification_before_linking(self):
        self.flow.embedded=True
        with patch.object(self.flow,'identity_request',return_value={}) as identity:
            result=self.flow.submit_email('signup','member@example.test','private-password')
        self.assertEqual(result,{'state':'verification_required'});self.session.link.assert_not_called()
        self.assertEqual(parse_qs(urlsplit(identity.call_args.args[0]).query)['redirect_to'],['https://cloud.fabric3d.ai/auth/confirm'])
        self.assertEqual(identity.call_args.args[1],{'email':'member@example.test','password':'private-password'})
        # The original callback can disappear before verification. A fresh native
        # sign-in still links the original guest; the browser never does so.
        self.flow.server.shutdown();self.flow.server.server_close()
        with patch.object(self.flow,'identity_request',return_value={'access_token':'verified-identity'}):
            self.flow.submit_email('signin','member@example.test','private-password')
        self.assertEqual(self.flow.status,'complete');self.session.link.assert_called_once_with('verified-identity')
        self.assertIsNone(self.flow.identity)

    def test_signup_never_falls_back_to_loopback_when_server_is_not_ready(self):
        self.flow.email_verification_url=''
        with patch.object(self.flow,'identity_request') as identity:
            with self.assertRaisesRegex(ValueError,'email verification update'):
                self.flow.submit_email('signup','member@example.test','private-password')
            identity.assert_not_called()

    def test_signup_browser_form_uses_same_hosted_verification(self):
        body=urlencode({'csrf':self.flow.id,'action':'signup','email':'member@example.test','password':'private-password'}).encode()
        with patch.object(self.flow,'identity_request',return_value={}) as identity:
            with urlopen(Request(self.flow.origin+'/'+self.flow.id+'/submit',data=body,headers={'Origin':self.flow.origin})) as response:page=response.read().decode()
        self.assertNotIn('Keep Fabric3D open',page)
        self.assertEqual(parse_qs(urlsplit(identity.call_args.args[0]).query)['redirect_to'],[self.flow.email_verification_url])
        self.assertNotIn('code_challenge',identity.call_args.args[1])

    def test_rejects_unsafe_hosted_verification_urls(self):
        for url in ['http://localhost:3000','https://user@cloud.fabric3d.ai/auth/confirm','https://cloud.fabric3d.ai/auth/confirm?token=bad']:
            with self.assertRaises(ValueError):
                browser.Flow(self.session,{'url':'https://identity.example.test','publishable_key':'fixture','email_verification_url':url},'email')

    def test_native_recovery_returns_password_change_to_the_account_page(self):
        self.flow.embedded=True
        with patch.object(self.flow,'identity_request',return_value={}):
            self.assertEqual(self.flow.submit_email('recover','member@example.test'),{'state':'recovery_sent'})
        with patch.object(self.flow,'identity_request',return_value={'access_token':'recovery-identity'}):
            with urlopen(self.flow.callback+'?code=fixture-code') as response:page=response.read().decode()
        self.assertEqual(self.flow.status,'reset_required');self.assertIn('Settings → Account',page)
        self.assertNotIn('<form',page);self.session.link.assert_not_called()
        with self.assertRaises(ValueError):self.flow.submit_email('reset',password='short')
        self.assertEqual(self.flow.status,'reset_required')
        with patch.object(self.flow,'identity_request',return_value={}) as identity:
            self.flow.submit_email('reset',password='new-private-password')
        self.assertEqual(identity.call_args.args,('/user',{'password':'new-private-password'}))
        self.assertEqual(identity.call_args.kwargs,{'method':'PUT','token':'recovery-identity'})
        self.session.link.assert_called_once_with('recovery-identity');self.assertIsNone(self.flow.identity)

    def test_native_validation_and_failed_password_do_not_link_or_retain_the_password(self):
        with patch.object(self.flow,'identity_request') as identity:
            for action,email,password in [('signup','member@example.test','short'),('signin','bad address','private-password'),('reset','','new-private-password')]:
                with self.assertRaises(ValueError):self.flow.submit_email(action,email,password)
            identity.assert_not_called()
        with patch.object(self.flow,'identity_request',side_effect=ValueError('Invalid email or password.')):
            with self.assertRaisesRegex(ValueError,'Invalid email'):self.flow.submit_email('signin','member@example.test','private-password')
        self.session.link.assert_not_called();self.assertNotIn('private-password',str(vars(self.flow)))


if __name__=='__main__':unittest.main()
