# SPDX-License-Identifier: GPL-2.0-or-later
"""Bound agent replay without editing the user's chat, runtime log or scene."""
import json
import re

HISTORY_LIMIT = 8 * 1024 * 1024
CHUNK = 64 * 1024
_CACHE = {}


def history_size(identity):
    from .image_sources import codex_home
    if not isinstance(identity, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', identity):
        raise ValueError('Invalid runtime session identity.')
    root = (codex_home() / 'sessions').resolve()
    paths = list(root.glob('*/*/*/*-' + identity + '.jsonl'))
    if not paths:return None
    path = paths[0]
    if path.is_symlink() or not path.resolve().is_relative_to(root):raise ValueError('Invalid runtime history path.')
    stat = path.stat();signature = (str(path), stat.st_size, stat.st_mtime_ns)
    if signature in _CACHE:return _CACHE[signature]
    total = 0
    # Image/tool records can themselves be tens of MB. Count their bytes in
    # chunks; never deserialize image data or hold an entire line in memory.
    with path.open('rb') as stream:
        while True:
            head = stream.readline(CHUNK)
            if not head:break
            # Newer CLI logs insert an ordinal between timestamp and type.
            # Look only at root metadata, never a nested tool/image type.
            match = re.search(rb'"type"\s*:\s*"([^"]+)"', head.partition(b'"payload"')[0])
            kind = match.group(1) if match else None
            size = len(head)
            while not head.endswith(b'\n'):
                head = stream.readline(CHUNK)
                if not head:break
                size += len(head)
            if kind == b'compacted':total = size
            elif kind == b'response_item':total += size
    _CACHE.clear();_CACHE[signature] = total
    return total


def request_context(args, recovered=False):
    """Recent text and a small reference catalog; image bytes stay in tools."""
    conversation = args.get('conversation') or []
    recent = []
    for turn in conversation[-12:]:
        if isinstance(turn, (list, tuple)) and len(turn) >= 2:
            recent.append([str(turn[0])[:80], str(turn[1])[:1600]])
    context = {key: args.get(key) for key in ['selection', 'renderView', 'referenceApproved', 'referenceDeclined']}
    context['conversation'] = recent
    for turn in reversed(conversation):
        if (isinstance(turn, (list, tuple)) and len(turn) >= 2 and turn[0] != 'You'
                and not str(turn[1]).startswith(('This didn\'t finish:', 'Reconnecting...', 'Error:'))):
            context['earlier_reply'] = str(turn[1])[:2400]
            break
    if len(conversation) > 12:
        first = conversation[0]
        if isinstance(first, (list, tuple)) and len(first) >= 2:context['initial_request'] = str(first[1])[:1600]
        context['earlier_history'] = 'Earlier messages remain saved in Fabric. Recent messages are included here.'
    context['available_images'] = [
        {key: str(item[key])[:240] for key in ['id', 'name'] if item.get(key)}
        for item in (args.get('imageLibrary') or [])[:80]
    ]
    if recovered:
        context['session_recovery'] = ('The prior agent runtime history was too large to replay. Its original log and the Fabric chat are preserved. '
            'Inspect the live scene and saved files before acting. Continue only the current user request; do not repeat completed generation or edits. '
            'Use view_attachment or inspect_image for individual references as needed.')
    return json.dumps(context, ensure_ascii=False)
