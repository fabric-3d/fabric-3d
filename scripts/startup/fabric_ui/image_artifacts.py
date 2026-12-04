# SPDX-License-Identifier: GPL-2.0-or-later
"""Adapt public image artifacts to the shared GUI's durable image events."""
import base64
import hashlib
import json
import re
from urllib.request import Request

IMAGE_TYPES = {'image/png', 'image/jpeg', 'image/webp'}
LIMIT = 50_000_000


class Images:
    def __init__(self, client, publish):
        self.client, self.publish = client, publish
        self.items, self.aliases = {}, {}

    def register(self, raw, mime, name='Generated image', role='image', identity=None, **metadata):
        if mime not in IMAGE_TYPES:return None
        if not raw or len(raw) > LIMIT:raise ValueError('Image artifact is empty or exceeds 50 MB.')
        digest = hashlib.sha256(raw).hexdigest()
        if identity:self.aliases[str(identity)] = digest
        reference = any(word in str(role).lower() for word in ('reference', 'concept', 'model_input'))
        item = {'id': digest, 'base64': base64.b64encode(raw).decode(), 'mime': mime,
                'name': str(name), 'role': str(role), 'reference': reference,
                **{key: value for key, value in metadata.items() if key in {'source', 'sourcePage', 'createdAt'}}}
        previous = self.items.get(digest)
        if not previous or reference and not previous.get('reference'):
            self.items[digest] = item
            if role != 'attached':self.publish({'kind': 'image_artifact', 'image': item})
        return self.items[digest]

    def inline(self, item, role='image'):
        if not isinstance(item, dict):return None
        mime = item.get('mime') or item.get('media_type')
        encoded = item.get('base64') or item.get('data')
        if mime not in IMAGE_TYPES or not isinstance(encoded, str):return None
        return self.register(base64.b64decode(encoded, validate=True), mime, item.get('name', 'Image'),
                             role, item.get('id') or item.get('artifact'))

    def download(self, metadata, role='image'):
        if not isinstance(metadata, dict) or metadata.get('media_type') not in IMAGE_TYPES:return None
        identity = metadata.get('id')
        if not isinstance(identity, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', identity):
            raise ValueError('Invalid image artifact identity.')
        known = self.items.get(self.aliases.get(identity))
        if known:
            return self.register(base64.b64decode(known['base64']), known['mime'], known['name'], role, identity)
        request = Request(self.client.url + '/v1/artifacts/' + identity + '/content',
                          headers={'Authorization': 'Bearer ' + self.client.token})
        with self.client.opener.open(request, timeout=30) as response:
            raw = response.read(LIMIT + 1)
            mime = response.headers.get_content_type()
        if mime != metadata['media_type']:raise ValueError('Image artifact MIME type does not match its metadata.')
        return self.register(raw, mime, metadata.get('name', 'Generated image'), role, identity)

    def consume(self, result):
        """Public Result: {data, artifacts:[{role, artifact:{id,media_type,...}}]}."""
        if not isinstance(result, dict):return
        for output in result.get('artifacts') or []:
            if isinstance(output, dict):self.download(output.get('artifact'), output.get('role', 'image'))
        if isinstance(result.get('result'), dict):self.consume(result['result'])

    def resolve(self, handles):
        result = []
        for handle in handles or []:
            item = self.items.get(self.aliases.get(str(handle), str(handle)))
            if not item:raise ValueError('Image is not retained in this request: ' + str(handle))
            result.append(item)
        return result
