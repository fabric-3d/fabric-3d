# SPDX-License-Identifier: GPL-2.0-or-later
"""Stdio MCP server for local agents; runs with Fabric3D's bundled Python."""
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def main():
    def request(method, params):
        # Each turn owns a fresh loopback endpoint and credential. A reused
        # Codex MCP child has no active binding between turns.
        config = json.loads(Path(sys.argv[1]).read_text())
        address = urlsplit(config['url'])
        if address.scheme != 'http' or address.hostname != '127.0.0.1':
            raise ValueError('The Fabric native tool bridge must use loopback.')
        raw = json.dumps({'method': method, 'params': params}).encode()
        req = Request(config['url'], data=raw, headers={'Authorization': 'Bearer ' + config['token'], 'Content-Type': 'application/json'})
        # Never send the bridge credential through a system HTTP proxy.
        from urllib.request import build_opener, ProxyHandler, HTTPRedirectHandler
        class NoRedirect(HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):return None
        with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=1800) as response:
            value = json.load(response)
        if 'error' in value:raise ValueError(value['error'])
        return value['result']
    for line in sys.stdin:
        message = {}
        try:
            message = json.loads(line)
            if 'id' not in message:continue
            method = message.get('method')
            if method == 'initialize':
                value = {'protocolVersion': message.get('params', {}).get('protocolVersion', '2024-11-05'),
                         'capabilities': {'tools': {}}, 'serverInfo': {'name': 'fabric', 'version': '1.0'}}
            elif method == 'ping':value = {}
            elif method in {'resources/list', 'resources/templates/list', 'prompts/list'}:
                value = {'resourceTemplates' if method == 'resources/templates/list' else method.split('/')[0]: []}
            else:value = request(method, message.get('params') or {})
            reply = {'jsonrpc': '2.0', 'id': message['id'], 'result': value}
        except Exception as error:
            reply = {'jsonrpc': '2.0', 'id': message.get('id') if isinstance(message, dict) else None,
                     'error': {'code': -32603, 'message': str(error)}}
        print(json.dumps(reply), flush=True)


if __name__ == '__main__':main()
