"""Delete from either view without resurrecting chats or removing scene geometry."""
import json
import bpy
import fabric_ui
from fabric_ui import view_host
from fabric_ui.ui_commands import UIStore

assert bpy.app.background
scene = bpy.context.scene
objects = tuple(scene.objects)
first = fabric_ui.new_conversation(scene)
first_id = first['fabric_id']
second = fabric_ui.new_conversation()
second_id = second['fabric_id']
store = UIStore(fabric_ui.STORE)
store.write_json(store.root / 'index.json', {'projects': [{'sceneId': first_id}, {'sceneId': second_id}], 'selected': 1})
view_host.sync_conversations()
# Simple view deletes a native conversation's metadata through the same command.
view_host.delete_conversations({first_id})
assert first_id not in view_host.conversation_ids()
assert tuple(scene.objects) == objects
assert store.read_json(store.root / 'deleted.json') == [first_id]
assert [item['sceneId'] for item in store.read_json(store.root / 'index.json')['projects']] == [second_id]
# Outliner's Delete removes the Text ID. The next host sync propagates its tombstone.
bpy.data.texts.remove(second)
changes = view_host.sync_conversations()
assert second_id in changes['deleted']
assert second_id not in view_host.conversation_ids()
assert bpy.context.scene.get('fabric_simple_id') not in {first_id, second_id}
assert tuple(scene.objects) == objects
# A delayed save by either view cannot restore either deleted conversation.
store.workspace('workspace_save_index', json.dumps({'projects': [{'sceneId': first_id}, {'sceneId': second_id}]}), {})
assert store.read_json(store.root / 'index.json')['projects'] == []
print('NATIVE_CONVERSATION_DELETE_PASS: both directions, stale saves, native geometry retained')
