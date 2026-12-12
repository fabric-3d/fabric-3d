# SPDX-License-Identifier: GPL-2.0-or-later
"""Delegate a local agent's scene edit to the existing cloud desktop transport."""
import hashlib
import json
import secrets
import threading

from . import cloud_sessions


class Edit(cloud_sessions.Job):
    def __init__(self, owner, prompt, artifacts):
        args = {**owner.args, 'jobId': owner.id + '-cloud-' + secrets.token_hex(8),
                'agentBackend': 'fabric_cloud', 'codexModel': None, 'conversationEffort': None,
                'prompt': prompt}
        original = owner.args.get('prompt', '')
        if original and original != prompt:
            args['conversation'] = [*(args.get('conversation') or []), ['You', original]]
        # Delegation is explicit: never upload the entire attachment/library history.
        attachments = []
        seen = set()
        for handle in artifacts:
            item = owner.attachment(handle)
            if item is None:
                image = owner.images.resolve([handle])[0]
                item = {'name': image['name'], 'id': image['id'], 'data': image['base64']}
            else:
                item = dict(item)
                if item.get('base64') and not item.get('data'):
                    item['data'] = item['base64']
                item.pop('base64', None)
            identity = item.get('id') or item.get('artifact') or item.get('local_file') or item.get('name')
            if identity not in seen:
                seen.add(identity)
                attachments.append(item)
        args['attachments'] = attachments
        args['imageLibrary'] = []
        super().__init__(args, owner.scene)
        self.client = owner.client
        self.images = owner.images
        self.stopped = owner.stopped
        self.visual = owner.visual
        self.question_lock = owner.question_lock
        self.pending_questions = owner.pending_questions
        self.question_images = owner.question_images
        self.waiting = []
        self.waiting_lock = threading.Lock()

    def message(self, value):
        with self.waiting_lock:
            if not self.session:
                self.waiting.append(value)
                return {'accepted': True}
        return super().message(value)

    def event(self, value):
        if self.session:
            with self.waiting_lock:waiting, self.waiting = self.waiting, []
            for message in waiting:super().message(message)
        return super().event(value)

    def finish(self, result=None, stopped=False):
        result = result or {}
        # The parent job saves the scene once. Never send a scene snapshot or
        # model-sized binary payload back into a local agent's context.
        return {'status': 'stopped' if stopped else 'completed', 'stopped': stopped,
                'summary': result.get('summary') or ('Stopped; scene changes kept.' if stopped else 'Cloud edit completed.'),
                'scene_changed': self.changed, 'usage': result.get('usage', {})}


def run(owner, prompt, artifacts=()):
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 12000:
        raise ValueError('Describe the requested edit in 1 to 12000 characters.')
    if artifacts is None:artifacts = []
    if not isinstance(artifacts, (list, tuple)) or not all(isinstance(item, str) for item in artifacts):
        raise ValueError('Artifacts must be a list of image IDs.')
    artifacts = list(artifacts)
    key = hashlib.sha256(json.dumps([prompt, artifacts], sort_keys=True).encode()).hexdigest()
    with owner.cloud_edit_lock:
        previous = owner.cloud_edit_results.get(key)
        if previous:
            if previous.get('error'):
                raise RuntimeError('This cloud edit already failed. Inspect the current scene and report the error before requesting another edit. ' + previous['error'])
            return {**previous, 'replayed': True}
        if owner.cloud_edit_job is not None:
            raise RuntimeError('A Fabric Cloud edit is already running for this request.')
        child = Edit(owner, prompt, artifacts)
        owner.cloud_edit_job = child
        owner.cloud_edit_done.clear()
        with owner.note_lock:
            notes, owner.notes = owner.notes, []
        for note in notes:child.message({'type': 'note', **note})
    cloud_sessions.emit(owner.channel, {'kind': 'activity', 'agent': owner.args.get('agent'), 'message': 'Fabric Cloud is handling the scene edit.'})
    try:
        result = child.run()
        with owner.cloud_edit_lock:owner.cloud_edit_results[key] = result
        return result
    except Exception as error:
        with owner.cloud_edit_lock:owner.cloud_edit_results[key] = {'error': str(error)}
        raise
    finally:
        owner.changed |= child.changed
        with owner.cloud_edit_lock:owner.cloud_edit_job = None
        owner.cloud_edit_done.set()
