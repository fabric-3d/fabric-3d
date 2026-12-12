"""Browser isolation, lifecycle, request validation and repeatable runtime setup."""
import importlib
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import Mock,patch
from urllib.error import HTTPError
from urllib.request import urlopen

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
browser=importlib.import_module('fabric_ui.agent_browser')
worker=importlib.import_module('fabric_ui.browser_worker')
links=importlib.import_module('fabric_ui.web_links')


class BrowserTools(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)

    def test_status_and_non_open_requests_never_download_or_launch(self):
        session=browser.BrowserSession(self.root,self.root/'run')
        with patch.object(browser.subprocess,'Popen',side_effect=AssertionError('must not launch')):
            self.assertFalse(session.call('browser_status')['installed'])
            for name in ['browser_inspect','browser_screenshot','browser_keys']:
                with self.assertRaisesRegex(RuntimeError,'browser_open'):session.call(name)
            with self.assertRaisesRegex(ValueError,'Unsupported'):session.call('browser_evaluate',{'script':'anything'})
            for args in [{'url':'https://example.test','script':'bad'},{'url':'javascript:bad'},{'url':'https://example.test','headless':'yes'}]:
                with self.assertRaises(ValueError):session.call('browser_open',args)

    def test_only_browser_commands_are_advertised_and_cloud_cannot_run_them(self):
        def tool(name,description,properties=None,required=None):return {'name':name,'inputSchema':{'properties':properties or {}}}
        tools=browser.definitions(tool)
        self.assertEqual(len(tools),11)
        self.assertTrue(all(t['inputSchema']['additionalProperties'] is False for t in tools))
        contract=importlib.import_module('fabric_ui.desktop_contract')
        self.assertTrue(all(t['name'] not in contract.COMMANDS for t in tools))

    def test_browser_environment_does_not_inherit_provider_or_bridge_credentials(self):
        with patch.dict(os.environ,{'FABRIC_CLOUD_TOKEN':'secret','OPENAI_API_KEY':'secret','ANTHROPIC_API_KEY':'secret','HOME':'/example','DISPLAY':':1'},clear=True):
            self.assertEqual(browser.environment(),{'HOME':'/example','DISPLAY':':1'})

    def test_preview_blocks_traversal_symlinks_and_connection_files(self):
        (self.root/'index.html').write_text('<h1>Preview</h1>');(self.root/'bridge-secret.json').write_text('secret')
        (self.root/'scene.json').write_text('{"objects":[]}');(self.root/'.browser-profile').mkdir();(self.root/'.browser-profile'/'tokens.json').write_text('secret')
        outside=self.root.parent/(self.root.name+'-secret.html');outside.write_text('secret');self.addCleanup(outside.unlink)
        try:(self.root/'escape.html').symlink_to(outside)
        except OSError:pass
        server=worker.PreviewServer(self.root);self.addCleanup(server.close)
        self.assertEqual(urlopen(server.url('index.html'),timeout=2).read(),b'<h1>Preview</h1>')
        prefix=server.origin+'/'+server.token+'/'
        self.assertEqual(urlopen(prefix+'scene.json',timeout=2).read(),b'{"objects":[]}')
        for path in ['bridge-secret.json','.browser-profile/tokens.json','../'+outside.name,'%2e%2e/'+outside.name,'escape.html']:
            with self.subTest(path=path),self.assertRaises(HTTPError):urlopen(prefix+path,timeout=2)
        with self.assertRaises(ValueError):server.url(outside)

    def test_preview_reuses_origin_for_game_saves_and_refuses_busy_port(self):
        (self.root/'index.html').write_text('test')
        first=worker.PreviewServer(self.root);origin=first.origin
        with self.assertRaisesRegex(RuntimeError,'port is in use'):worker.PreviewServer(self.root)
        first.close()
        second=worker.PreviewServer(self.root);self.addCleanup(second.close)
        self.assertEqual(second.origin,origin)

    def test_unknown_fields_and_invalid_input_are_rejected_before_actions(self):
        app=worker.Browser.__new__(worker.Browser)
        app.page=Mock();app.refs={};app.held=set();app.headless=True
        cases=[('browser_evaluate',{}),('browser_open',{'url':'https://example.test','script':'bad'}),
            ('browser_click',{'x':float('nan'),'y':10}),('browser_click',{'selector':'button','x':1,'y':2}),
            ('browser_keys',{'keys':['w'],'duration_ms':999999}),('browser_keys',{'keys':['w'],'action':'press','duration_ms':10}),
            ('browser_wait',{'milliseconds':True}),('browser_type',{'selector':'input','text':False})]
        for name,args in cases:
            with self.subTest(name=name,args=args),self.assertRaises(ValueError):app.command(name,args)
        app.page.mouse.click.assert_not_called();app.page.keyboard.press.assert_not_called();app.page.goto.assert_not_called()

    def test_held_keys_release_even_when_animation_wait_fails(self):
        app=worker.Browser.__new__(worker.Browser);app.page=Mock();app.held=set()
        app.page.wait_for_timeout.side_effect=RuntimeError('page closed')
        with self.assertRaises(RuntimeError):app.command('browser_keys',{'keys':['ArrowRight'],'action':'down','duration_ms':100})
        app.page.keyboard.down.assert_called_once_with('ArrowRight');app.page.keyboard.up.assert_called_once_with('ArrowRight')
        self.assertFalse(app.held)

    def test_page_network_cannot_reach_unselected_local_services(self):
        app=worker.Browser.__new__(worker.Browser);app.allow_local={'http://127.0.0.1:12345'}
        for url,allowed in [('http://127.0.0.1:12345/index.html',True),('http://127.0.0.1:18765/v1/me',False),
                ('http://169.254.169.254/',False),('http://router.local/',False),('file:///etc/passwd',False),('https://example.com/',True)]:
            route=Mock();route.request.url=url
            with patch.object(worker.socket,'getaddrinfo',return_value=[(None,None,None,None,('93.184.216.34',443))]):app.route(route)
            (route.continue_ if allowed else route.abort).assert_called_once()
        worker.DNS.clear()
        with patch.object(worker.socket,'getaddrinfo',return_value=[(None,None,None,None,('127.0.0.1',80))]):
            self.assertFalse(worker.public_host('local-service.example.test'))

    def test_runtime_installer_uses_bundled_python_hashes_and_atomic_completion(self):
        runtime=browser.Runtime(self.root);calls=[]
        def install(args,env,stopped,progress):
            calls.append(args)
            if '--target' in args:
                target=Path(args[args.index('--target')+1]);(target/'playwright').mkdir(parents=True);(target/'playwright/__init__.py').write_text('')
            else:
                executable=Path(args[4])/'browsers/chromium-test/chrome-linux64/chrome'
                executable.parent.mkdir(parents=True);executable.write_text('fixture')
        local=importlib.import_module('fabric_ui.local_runtime')
        with patch.object(runtime,'run_install',side_effect=install),patch.object(local,'python_executable',return_value='/bundled/python'):
            self.assertTrue(runtime.ensure()['installed'])
            self.assertTrue(runtime.ensure()['installed'],'repeated checks do not reinstall')
        self.assertEqual(len(calls),2);self.assertTrue(all(call[0]=='/bundled/python' for call in calls))
        self.assertIn('--require-hashes',calls[0]);self.assertIn('--only-binary=:all:',calls[0])
        self.assertFalse(list(runtime.root.glob('install-*')))
        next(runtime.folder.glob('browsers/chromium-*/chrome-*/chrome')).unlink()
        self.assertFalse(runtime.status()['installed'],'a purged browser binary must not appear installed')

    def test_failed_install_preserves_nonready_state_and_removes_partial_downloads(self):
        runtime=browser.Runtime(self.root)
        with patch.object(runtime,'run_install',side_effect=RuntimeError('download failed')):
            with self.assertRaisesRegex(RuntimeError,'download failed'):runtime.ensure()
        self.assertFalse(runtime.status()['installed']);self.assertFalse(list(runtime.root.glob('install-*')))
        stopped=threading.Event();stopped.set()
        with self.assertRaisesRegex(RuntimeError,'stopped'):runtime.ensure(stopped)

    def test_process_transport_keeps_order_and_stop_closes_child(self):
        fixture=self.root/'worker.py';fixture.write_text('''import sys,json,time
for line in sys.stdin:
 r=json.loads(line)
 if r['command']=='browser_close':break
 if r['command']=='browser_wait':time.sleep(20)
 print(json.dumps({'id':r['id'],'result':{'command':r['command']}}),flush=True)
''')
        session=browser.BrowserSession(self.root,self.root/'run');self.addCleanup(session.close)
        session.runtime.ensure=lambda *a:{'installed':True};session.runtime.command=lambda *a:[sys.executable,'-u',str(fixture)]
        self.assertEqual(session.call('browser_open',{'url':'https://example.test'})['command'],'browser_open')
        self.assertEqual(session.call('browser_inspect')['command'],'browser_inspect')
        process=session.process;errors=[]
        def wait():
            try:session.call('browser_wait',{'milliseconds':5000})
            except RuntimeError as error:errors.append(str(error))
        task=threading.Thread(target=wait);task.start();time.sleep(.05);session.stopped.set();task.join(5)
        self.assertFalse(task.is_alive());self.assertIsNotNone(process.poll());self.assertTrue(errors)
        self.assertNotIn(session,browser.ACTIVE)

    def test_external_link_validation_and_os_browser_failure_are_explicit(self):
        for url in ['javascript:bad','file:///tmp/a','https://u:p@example.com','https://example.com/\nbad','//example.com','https://example.com:bad']:
            with self.subTest(url=url),self.assertRaises(ValueError):links.validate(url)
        with patch.object(links.webbrowser,'open',return_value=True) as opened:
            links.open_url('https://example.com/docs');opened.assert_called_once_with('https://example.com/docs',new=2)
        with patch.object(links.webbrowser,'open',return_value=False),self.assertRaisesRegex(RuntimeError,'could not open'):links.open_url('https://example.com/')

    def test_generated_html_links_are_scoped_to_the_owning_conversation(self):
        self.addCleanup(links.shutdown)
        scene='conversation-a';scope=self.root/'local-agents'/hashlib.sha256(scene.encode()).hexdigest()
        game=scope/'codex/game/dist/Game.html';game.parent.mkdir(parents=True);game.write_text('<h1>Generated game</h1>')
        with patch.object(links.webbrowser,'open',return_value=True) as opened:
            links.open_local_html(str(game),scene,self.root)
            url=opened.call_args.args[0]
            self.assertEqual(urlopen(url,timeout=2).read(),b'<h1>Generated game</h1>')
        with self.assertRaises(ValueError):links.local_html(str(game),'conversation-b',self.root)
        for path in [str(self.root/'outside.html'),'https://example.com/a.html','/etc/passwd']:
            with self.assertRaises(ValueError):links.local_html(path,scene,self.root)
        script=game.with_suffix('.py');script.write_text('print("not executable from chat")')
        with self.assertRaises(ValueError):links.local_html(str(script),scene,self.root)


if __name__=='__main__':unittest.main()
