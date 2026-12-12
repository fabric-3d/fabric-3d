#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Sign public example metadata offline. Never uploads files or private keys."""
import argparse
import base64
import importlib.util
import json
from pathlib import Path
import subprocess


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--catalog',type=Path,required=True)
    parser.add_argument('--revision',type=int,required=True)
    parser.add_argument('--key',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--openssl',default='openssl')
    args=parser.parse_args(argv)
    source=Path(__file__).parents[2]/'scripts/startup/fabric_ui/example_catalog.py'
    spec=importlib.util.spec_from_file_location('example_catalog',source)
    catalog=importlib.util.module_from_spec(spec);spec.loader.exec_module(catalog)
    if args.previous and args.revision<=catalog.decode(args.previous.read_bytes())['revision']:
        raise ValueError('Catalog revision must increase.')
    value=catalog.validate({**json.loads(args.catalog.read_bytes()),'revision':args.revision},remote=True)
    payload=catalog.canonical(value)
    signature=subprocess.check_output([args.openssl,'dgst','-sha256','-sign',str(args.key)],
                                      input=catalog.DOMAIN+payload)
    catalog.verify_signature(payload,signature)
    envelope={'version':1,'payload':base64.b64encode(payload).decode('ascii'),
              'signature':base64.b64encode(signature).decode('ascii')}
    raw=catalog.canonical(envelope)+b'\n'
    catalog.decode(raw)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_bytes(raw)
    print(f'Signed catalog revision {args.revision}: {len(value["examples"])} examples. Nothing published.')


if __name__=='__main__':main()
