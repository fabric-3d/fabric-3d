"""Cloud discovery never starts a paid job and never blocks the UI thread."""
import importlib
import sys
import types
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
cloud=importlib.import_module('fabric_ui.cloud_connection')


class CloudConnectionTests(unittest.TestCase):
    def test_authenticated_readiness_and_unready_are_distinct(self):
        with patch.object(cloud, 'get_json', side_effect=[{'ready': True}, {'endpoints': {'http_sessions': '/v1/sessions'}}]) as request:
            self.assertEqual(cloud.probe()['state'], 'connected')
            self.assertEqual(request.call_count, 2)
        with patch.object(cloud, 'get_json', return_value={'ready': False}):
            self.assertEqual(cloud.probe()['state'], 'unavailable')

    def test_auth_failure_offline_and_invalid_response_never_report_connected(self):
        for error, state in [(HTTPError('https://example.com', 403, 'denied', {}, None), 'authentication_error'),
                             (URLError('offline'), 'offline'), (ValueError('bad JSON'), 'offline')]:
            with self.subTest(state=state), patch.object(cloud, 'get_json', side_effect=error):
                result = cloud.probe()
                self.assertEqual(result['state'], state)
                self.assertFalse(result['authenticated'])
                self.assertNotIn('Bearer ', str(result))

    def test_background_check_returns_immediately_and_is_coalesced(self):
        entered, release = threading.Event(), threading.Event()
        def blocked():
            entered.set()
            release.wait(2)
            return {'state': 'connected', 'authenticated': True}
        with patch.object(cloud, 'probe', side_effect=blocked) as request:
            cloud._CHECKED = 0
            start = time.monotonic()
            cloud.status(recheck=True)
            self.assertLess(time.monotonic() - start, .1)
            self.assertTrue(entered.wait(1))
            cloud.status(recheck=True)
            self.assertEqual(request.call_count, 1)
            release.set()
            for _ in range(100):
                if not cloud._RUNNING:
                    break
                time.sleep(.005)
            self.assertEqual(cloud.status()['state'], 'connected')

    def test_finder_launch_detects_cli_outside_path(self):
        with tempfile.TemporaryDirectory() as directory:
            for backend in ['codex', 'claude', 'gemini']:
                executable = Path(directory) / '.local/bin' / backend
                executable.parent.mkdir(parents=True, exist_ok=True)
                executable.write_text('#!/bin/sh\n')
                executable.chmod(0o755)
                with self.subTest(backend=backend), patch.object(cloud.shutil, 'which', return_value=None), patch.object(cloud.Path, 'home', return_value=Path(directory)):
                    self.assertEqual(cloud.find_cli(backend), str(executable))


if __name__ == '__main__':
    unittest.main()
