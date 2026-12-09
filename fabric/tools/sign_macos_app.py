#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Sign a staged macOS app inside-out, including Sparkle's apps/XPC services."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

MACHO = {b'\xcf\xfa\xed\xfe',b'\xce\xfa\xed\xfe',b'\xfe\xed\xfa\xcf',b'\xfe\xed\xfa\xce',b'\xca\xfe\xba\xbe',b'\xbe\xba\xfe\xca',b'\xca\xfe\xba\xbf',b'\xbf\xba\xfe\xca'}


def sign(app, identity, source):
    if sys.platform != 'darwin':raise RuntimeError('macOS signing requires macOS.')
    app=Path(app).resolve();source=Path(source).resolve()
    if app.suffix!='.app' or not (app/'Contents/MacOS/Fabric3D').is_file():raise ValueError('Choose a staged Fabric3D.app.')
    identities=subprocess.check_output(['security','find-identity','-v','-p','codesigning'],text=True)
    matches=[line for line in identities.splitlines() if identity in line and 'Developer ID Application:' in line and 'CSSMERR' not in line]
    if len(matches)!=1:raise ValueError('Select exactly one valid Developer ID Application identity.')
    base=['codesign','--force','--sign',identity,'--options','runtime','--timestamp']
    entitlements=source/'release/darwin/entitlements.plist'
    thumbnail=source/'release/darwin/thumbnailer_entitlements.plist'
    native=[]
    for path in app.rglob('*'):
        if path.is_symlink() or not path.is_file():continue
        with path.open('rb') as stream:header=stream.read(16)
        if header[:4] not in MACHO:continue
        native.append(path)
    for index,path in enumerate(native,1):
        relative=str(path.relative_to(app))
        if relative=='Contents/MacOS/Fabric3D':continue
        if '/Sparkle.framework/' in relative:
            options=['--preserve-metadata=entitlements']
        elif relative.startswith('Contents/PlugIns/'):
            options=['--entitlements',str(thumbnail)]
        else:
            with path.open('rb') as stream:header=stream.read(16)
            endian='little' if header[:4] in {b'\xcf\xfa\xed\xfe',b'\xce\xfa\xed\xfe'} else 'big'
            executable=int.from_bytes(header[12:16],endian)==2
            options=['--entitlements',str(entitlements)] if executable else []
        subprocess.run(base+options+[str(path)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        if index%25==0:print(f'Signed {index}/{len(native)} native components',flush=True)
    bundles=[p for p in app.rglob('*') if not p.is_symlink() and p.is_dir() and p.suffix in {'.app','.xpc','.framework','.appex'}]
    for bundle in sorted(bundles,key=lambda p:len(p.parts),reverse=True):
        options=['--entitlements',str(thumbnail)] if bundle.suffix=='.appex' else ['--preserve-metadata=entitlements']
        subprocess.run(base+options+[str(bundle)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    subprocess.run(base+['--entitlements',str(entitlements),str(app)],check=True)
    subprocess.run(['codesign','--verify','--deep','--strict','--verbose=2',str(app)],check=True)
    return {'native_components':len(native),'nested_bundles':len(bundles),'identity':identity}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app',type=Path,required=True)
    parser.add_argument('--identity',required=True)
    parser.add_argument('--source',type=Path,default=Path(__file__).parents[2])
    args=parser.parse_args()
    print(json.dumps(sign(args.app,args.identity,args.source),indent=2))
