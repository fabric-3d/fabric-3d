"""Offline test with installed Codex pointed only at a loopback Responses fixture."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

pkg = types.ModuleType('fabric_ui')
pkg.__path__ = [str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')]
sys.modules['fabric_ui'] = pkg
from fabric_ui import local_agents, codex_session, cloud_sessions, cloud_connection


class Responses(BaseHTTPRequestHandler):
    def log_message(self, *_):pass
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        self.server.requests.append(raw)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def emit(kind, **args):
            data = json.dumps({'type':kind, **args})
            self.wfile.write(f'event: {kind}\ndata: {data}\n\n'.encode())
            self.wfile.flush()

        n = len(self.server.requests)
        response = {'id':'resp_'+str(n), 'output':[]}
        emit('response.created', response=dict(response, status='in_progress'))
        time.sleep(.35)
        if self.server.need_tool and not any(i.get('type')=='tool_search_output' for i in json.loads(raw)['input']):
            item=dict(type='tool_search_call',id='ts_'+str(n),call_id='ts_'+str(n),status='completed',execution='client',arguments={'query':'get_scene_info'})
        elif self.server.need_tool:
            self.server.need_tool = False
            item = dict(type='function_call', id='fc_'+str(n), name='get_scene_info', namespace='mcp__fabric',
                        arguments='{}', call_id='call_'+str(n), status='completed')
        else:
            item = dict(type='message', id='msg_'+str(n), status='completed', role='assistant',
                        phase='final_answer', content=[dict(type='output_text', text='Fixture done', annotations=[])])
        index = 0
        if item['type']=='function_call':
            public = dict(type='message', id='progress_'+str(n), role='assistant', phase='commentary')
            part = dict(type='output_text', text='', annotations=[])
            emit('response.output_item.added', output_index=0, item=dict(public,status='in_progress',content=[]))
            emit('response.content_part.added', output_index=0, item_id=public['id'], content_index=0, part=part)
            part['text'] = 'Checking scene geometry'
            emit('response.output_text.delta', output_index=0, item_id=public['id'], content_index=0, delta=part['text'])
            emit('response.output_item.done', output_index=0, item=dict(public,status='completed',content=[part]))
            index = 1
        emit('response.output_item.added', output_index=index, item=dict(item, status='in_progress'))
        emit('response.output_item.done', output_index=index, item=item)
        emit('response.completed', response=dict(response,status='completed'))


@unittest.skipUnless(os.name=='posix' and os.environ.get('FABRIC_TEST_LOCAL_CODEX')=='1' and shutil.which('codex'),
                     'opt in with FABRIC_TEST_LOCAL_CODEX=1 and an installed CLI')
class SharedAgent(unittest.TestCase):
    def test_two_turns_and_followup(self):
        executable = shutil.which('codex')
        self.addCleanup(codex_session.shutdown)
        with tempfile.TemporaryDirectory() as folder, ThreadingHTTPServer(('127.0.0.1',0),Responses) as srv:
            root = Path(folder)
            srv.requests = []
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            self.addCleanup(srv.shutdown)
            (root/'config.toml').write_text('model_provider = "fixture"\n[model_providers.fixture]\nname = "Fixture"\n'
                + f'base_url = "http://127.0.0.1:{srv.server_port}/v1"\nwire_api = "responses"\n')
            env = {'HOME':folder, 'CODEX_HOME':folder, 'PATH':os.environ['PATH'], 'TMPDIR':folder}
            with patch.dict(os.environ, env, clear=True), patch.object(cloud_connection,'find_cli',return_value=executable):
                jobs = []
                events = []
                def run(scene, steer=False):
                    srv.need_tool=True
                    job=local_agents.LocalJob(dict(agentBackend='codex', sceneId=scene, jobId=str(len(jobs)),
                        agent='all', prompt='Test the local tools', codexModel='gpt-5.4', turnTimeS=15), None, root)
                    jobs.append(job)
                    calls=[]
                    job.call=lambda name,args: calls.append(name) or {'result':'Fixture scene '+job.id}
                    result={}
                    def worker():
                        try:result['value']=job.run()
                        except Exception as error:result['error']=error
                    thread=threading.Thread(target=worker, daemon=True)
                    with patch.object(cloud_sessions,'emit',side_effect=lambda _,event:events.append(event)):
                        thread.start()
                        until=time.monotonic()+21
                        pending=steer
                        while thread.is_alive() and time.monotonic()<until:
                            cloud_sessions.pump()
                            if pending and job.live_turn:
                                pending=False
                                self.assertEqual(job.followup('Make a second change'),'accepted')
                            time.sleep(.01)
                        if thread.is_alive():
                            job.message({'type':'stop'})
                            thread.join(3)
                    if 'error' in result:raise result['error']
                    self.assertFalse(pending)
                    self.assertEqual(result['value']['summary'],'Fixture done')
                    self.assertEqual(calls,['get_scene_info'])
                    server=codex_session._idle
                    self.assertFalse(server.bridge.exists())
                    return job.session, server.process.pid
                # A slow first launch of the packaged interpreter must not let
                # Codex begin with an empty tool catalog.
                from shlex import quote
                proxy=root/'cold-start'
                proxy.write_text('#!/bin/sh\nsleep 2\nexec ' + quote(local_agents.python_executable()) + ' "$@"\n')
                proxy.chmod(0o700)
                with patch.object(local_agents, 'python_executable', return_value=str(proxy)):
                    first=run('one',True)
                self.assertTrue(any(b'Make a second change' in req for req in srv.requests))
                second=run('one')
                self.assertEqual(first,second)
                other=run('two')
                self.assertNotEqual(first[0],other[0])
                self.assertNotEqual(first[1],other[1])
                self.assertTrue(any(e.get('live') for e in events))
                self.assertTrue(any(e.get('partial') for e in events))
                self.assertTrue(any(e.get('message')=='Checking scene geometry' for e in events))
                self.assertTrue(any(e.get('message')=='Thinking' for e in events))
                self.assertTrue(any(e.get('message')=='Using get scene info' for e in events))
                resumed=run('one')
                self.assertEqual(first[0],resumed[0])
                self.assertNotEqual(first[1],resumed[1])
                codex_session.shutdown()


if __name__=='__main__':unittest.main()
