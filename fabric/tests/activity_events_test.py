"""Account-linked activity excludes heartbeats, cache reuse, and agent duplicates."""
import importlib
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
account=importlib.import_module('fabric_ui.account_services')


class ActivityEvents(unittest.TestCase):
    def test_guest_choice_is_explicit_and_recorded_after_enrollment(self):
        auth=types.SimpleNamespace(token=lambda:None,welcomed=lambda:None)
        with patch.object(account,'session',return_value=auth),patch.object(account,'snapshot',return_value={}),patch.object(account,'event') as event:
            account.dispatch('account_guest',{})
            event.assert_called_once_with('account','guest_chosen')

    def test_operator_history_counts_new_user_entries_and_excludes_agent_work(self):
        with patch.object(account,'LAST_EDITOR_OPERATOR',None),patch.object(account,'event') as event:
            account.editor_operator('scene',1)
            account.editor_operator('scene',1)
            event.assert_not_called()
            account.editor_operator('scene',2)
            event.assert_called_once_with('scene','editor_action')
            account.editor_operator('scene',3,agent_active=True)
            account.editor_operator('scene',3)
            self.assertEqual(event.call_count,1)

    def test_new_events_use_the_existing_minimized_payload(self):
        from uuid import uuid4
        request=types.SimpleNamespace(request=lambda route,payload:payload)
        with patch.object(account,'session',return_value=request):
            for kind in ('editor_action','example_downloaded','guest_chosen'):
                value=account.events([{'id':str(uuid4()),'conversation_id':'scene','kind':kind}])
                self.assertEqual(set(value['events'][0]),{'id','conversation_id','kind','duration_ms'})

if __name__=='__main__':unittest.main()
