#!/usr/bin/env python3
"""Prepare and verify publicly reproducible Windows Authenticode signing inputs."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT=Path(__file__).resolve().parents[2]
COMPONENTS=('blender.exe','blender-launcher.exe','blender_cpu_check.dll','Uninstall.exe')
NATIVE_BASE='fa564327a06614273409ae71540e04d64d5555f0'
SDK_URL='https://github.com/vslavik/winsparkle/releases/download/v0.9.4/WinSparkle-0.9.4.zip'
SDK_SHA256='6037df37fc263bd1650a1c4949681a9d40ffe991d01f35892a406cb5d103c976'


def digest(path):
    with Path(path).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def version(build):
    if not re.fullmatch(r'[0-9]{10}',build):raise ValueError('Use YYYYMMDDNN numeric builds.')
    from datetime import date
    parts=[int(build[:4]),int(build[4:6]),int(build[6:8]),int(build[8:])]
    date(*parts[:3])
    if parts[3]<1:raise ValueError('Build sequence must be positive.')
    return '.'.join(map(str,parts))


def apply_resources(destination, manifest=None, patch=None):
    manifest=manifest or ROOT/'fabric/platform/windows/resources.json'
    patch=patch or ROOT/'fabric/platform/windows/resources.patch'
    records=json.loads(Path(manifest).read_text())['files']
    states=[]
    for name,record in records.items():
        actual=hashlib.sha256((destination/name).read_bytes().replace(b'\r\n',b'\n')).hexdigest()
        if actual==record['base_sha256']:states.append('base')
        elif actual==record['windows_sha256']:states.append('windows')
        else:raise ValueError('Unreviewed Windows resource change: '+name)
    if set(states)=={'windows'}:return
    if set(states)!={'base'}:raise ValueError('Partially applied Windows resource overlay.')
    # Git for Windows may check out patch files with CRLF line endings. Feed
    # canonical patch bytes so blank context lines remain valid unified diffs.
    with tempfile.TemporaryDirectory(prefix='fabric-resource-patch-') as folder:
        canonical=Path(folder)/'resources.patch'
        canonical.write_bytes(Path(patch).read_bytes().replace(b'\r\n',b'\n'))
        subprocess.run(['git','-C',str(destination),'apply','--check','--ignore-space-change',str(canonical)],check=True)
        subprocess.run(['git','-C',str(destination),'apply','--ignore-space-change',str(canonical)],check=True)
    for name,record in records.items():
        assert hashlib.sha256((destination/name).read_bytes().replace(b'\r\n',b'\n')).hexdigest()==record['windows_sha256'],name


def safe_extract(package,destination):
    destination=Path(destination).resolve();destination.mkdir(parents=True,exist_ok=False)
    for entry in package.infolist():
        name=entry.filename
        if not name or name.startswith('/') or '\\' in name or ':' in name or '..' in PurePosixPath(name).parts:
            raise ValueError('Unsafe runtime archive path.')
        if (entry.external_attr>>16)&0o170000==0o120000:raise ValueError('Runtime archive symlink.')
        if not (destination/name).resolve().is_relative_to(destination):raise ValueError('Runtime archive traversal.')
    package.extractall(destination)


def pe_payload(path):
    """Compare exact PE payload bytes while permitting signature/checksum fields.

    Authenticode appends an aligned certificate table and updates these two
    header fields. No executable, resource or overlay data may otherwise change.
    Windows trust validation is performed separately by PowerShell.
    """
    data=bytearray(Path(path).read_bytes())
    if len(data)<256 or data[:2]!=b'MZ':raise ValueError('Invalid PE image.')
    pe=struct.unpack_from('<I',data,0x3c)[0]
    if pe+24+152>len(data) or data[pe:pe+4]!=b'PE\0\0':raise ValueError('Invalid PE header.')
    optional=pe+24;magic=struct.unpack_from('<H',data,optional)[0]
    if magic not in (0x10b,0x20b):raise ValueError('Unsupported PE image.')
    security=optional+(112 if magic==0x20b else 96)+32
    offset,size=struct.unpack_from('<II',data,security)
    if bool(offset)!=bool(size):raise ValueError('Invalid PE certificate table.')
    if offset:
        if offset%8 or offset<security+8 or offset+size!=len(data):raise ValueError('Invalid PE signature bounds.')
        data=data[:offset]
    data[optional+64:optional+68]=b'\0'*4
    data[security:security+8]=b'\0'*8
    data.extend(b'\0'*(-len(data)%8))
    return hashlib.sha256(data).hexdigest()


def check_signed_payload(unsigned,signed):
    if pe_payload(unsigned)!=pe_payload(signed):raise ValueError('Signing changed executable payload: '+Path(signed).name)


def run(*args):
    subprocess.run([str(x) for x in args],check=True)


def verify_trust(paths):
    # Paths travel as JSON on stdin to avoid PowerShell interpolation.
    script='''$ErrorActionPreference='Stop'; $paths=[Console]::In.ReadToEnd() | ConvertFrom-Json; $results=@(); foreach($path in $paths) { $s=Get-AuthenticodeSignature -LiteralPath $path; if($s.Status -ne 'Valid' -or $null -eq $s.SignerCertificate -or $null -eq $s.TimeStamperCertificate -or $s.SignerCertificate.Subject -notmatch 'SignPath Foundation') { throw "Untrusted or untimestamped Windows signature: $path" }; $results+=@{file=[IO.Path]::GetFileName($path);subject=$s.SignerCertificate.Subject;thumbprint=$s.SignerCertificate.Thumbprint;timestamp_subject=$s.TimeStamperCertificate.Subject;status='Valid'} }; ConvertTo-Json -InputObject $results -Depth 4 -Compress'''
    result=subprocess.run(['pwsh','-NoProfile','-NonInteractive','-Command',script],input=json.dumps([str(Path(p).resolve()) for p in paths]),capture_output=True,text=True,check=True)
    return json.loads(result.stdout)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage',choices=['prepare','merge-components','package','verify-installer'])
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--build',required=True)
    parser.add_argument('--native-artifacts',type=Path)
    parser.add_argument('--run-id')
    parser.add_argument('--makensis',type=Path)
    parser.add_argument('--rcedit',type=Path)
    parser.add_argument('--signed',type=Path)
    args=parser.parse_args()
    if os.name!='nt':parser.error('Signing stages run on Windows.')
    build=args.build;file_version=version(build);work=args.work.resolve();work.mkdir(parents=True,exist_ok=True)
    runtime=work/'runtime';unsigned=work/'components';native_record=work/'native-build-manifest.json'
    if args.stage=='prepare':
        if not args.native_artifacts or not args.run_id or not re.fullmatch('[1-9][0-9]*',args.run_id):parser.error('Provide native artifacts and a numeric GitHub run ID.')
        request=urllib.request.Request('https://api.github.com/repos/fabric-3d/fabric-3d/actions/runs/'+args.run_id,headers={'Authorization':'Bearer '+os.environ['GH_TOKEN'],'Accept':'application/vnd.github+json'})
        with urllib.request.urlopen(request,timeout=45) as response:origin=json.load(response)
        manifest=json.loads((args.native_artifacts/'native-build-manifest.json').read_text())
        if origin['conclusion']!='success' or origin['path']!='.github/workflows/fabric-windows-native.yml' or origin['repository']['full_name']!='fabric-3d/fabric-3d':raise ValueError('Unverified native workflow origin.')
        if manifest['status_source_revision']!=origin['head_sha'] or manifest['native_base_revision']!=NATIVE_BASE or manifest['build']!=build or manifest['smoke_test']!='passed':raise ValueError('Native build provenance mismatch.')
        expected=hashlib.sha256((ROOT/'source/blender/editors/space_outliner/outliner_draw.cc').read_bytes().replace(b'\r\n',b'\n')).hexdigest()
        if manifest['outliner_sha256']!=expected:raise ValueError('Native status implementation differs from this release source.')
        archive=args.native_artifacts/manifest['artifact']
        if archive.name!=f'Fabric3D-{build}-Windows-x64-native-runtime.zip' or digest(archive)!=manifest['sha256']:raise ValueError('Native artifact checksum mismatch.')
        with zipfile.ZipFile(archive) as package:safe_extract(package,runtime)
        if digest(runtime/'blender.exe')!=manifest['native_runtime_sha256']:raise ValueError('Native executable checksum mismatch.')
        native_record.write_text(json.dumps({**manifest,'run_id':int(args.run_id)},indent=2)+'\n')
        apply_resources(ROOT)
        sdk=work/'WinSparkle-0.9.4.zip';urllib.request.urlretrieve(SDK_URL,sdk)
        if digest(sdk)!=SDK_SHA256:raise ValueError('WinSparkle SDK checksum mismatch.')
        bootstrapper=work/'MicrosoftEdgeWebview2Setup.exe';urllib.request.urlretrieve('https://go.microsoft.com/fwlink/p/?LinkId=2124703',bootstrapper)
        script="$s=Get-AuthenticodeSignature -LiteralPath $env:FABRIC_BOOTSTRAPPER; if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'Microsoft Corporation'){throw 'Untrusted WebView2 bootstrapper'}"
        env={**os.environ,'FABRIC_BOOTSTRAPPER':str(bootstrapper)}
        subprocess.run(['pwsh','-NoProfile','-Command',script],env=env,check=True)
        if not args.makensis or not args.rcedit:parser.error('Provide NSIS and rcedit paths.')
        run(sys.executable,ROOT/'fabric/tools/package_windows.py','--runtime',runtime,'--sdk',sdk,'--output',work/'export-only','--build',build,'--makensis',args.makensis,'--bootstrapper',bootstrapper,'--export-uninstaller',work/'Uninstall.exe')
        unsigned.mkdir()
        for name in COMPONENTS:
            source=work/name if name=='Uninstall.exe' else runtime/name
            target=unsigned/name;shutil.copy2(source,target)
            run(args.rcedit,target,'--set-file-version',file_version,'--set-product-version',file_version,'--set-version-string','ProductName','Fabric3D','--set-version-string','CompanyName','Fabric Studio LLC','--set-version-string','FileDescription','Fabric3D'+(' Uninstaller' if name=='Uninstall.exe' else ''))
        (work/'component-inputs.json').write_text(json.dumps({name:digest(unsigned/name) for name in COMPONENTS},indent=2)+'\n')
    elif args.stage=='merge-components':
        if not args.signed:parser.error('Provide signed components.')
        actual={p.name for p in args.signed.iterdir() if p.is_file()}
        if actual!=set(COMPONENTS):raise ValueError('Signed component set differs from the reviewed inputs.')
        verification=verify_trust([args.signed/name for name in COMPONENTS])
        for name in COMPONENTS:
            check_signed_payload(unsigned/name,args.signed/name)
            shutil.copy2(args.signed/name,work/name if name=='Uninstall.exe' else runtime/name)
        (work/'component-signatures.json').write_text(json.dumps(verification,indent=2)+'\n')
    elif args.stage=='package':
        if not (work/'component-signatures.json').is_file():raise ValueError('Signed components have not been verified.')
        verify_trust([runtime/name for name in COMPONENTS if name!='Uninstall.exe']+[work/'Uninstall.exe'])
        run(sys.executable,ROOT/'fabric/tools/package_windows.py','--runtime',runtime,'--sdk',work/'WinSparkle-0.9.4.zip','--output',work/'unsigned-installer','--build',build,'--makensis',args.makensis,'--bootstrapper',work/'MicrosoftEdgeWebview2Setup.exe','--signed-uninstaller',work/'Uninstall.exe')
    else:
        filename=f'Fabric3D-{build}-Windows-x64-Setup.exe';original=work/'unsigned-installer'/filename;signed=args.signed/filename
        verification=verify_trust([signed]);check_signed_payload(original,signed)
        install=work/'install-test'
        subprocess.run([str(signed),'/S','/D='+str(install)],check=True,timeout=240)
        installed=[install/'app'/name for name in COMPONENTS if name!='Uninstall.exe']+[install/'Uninstall.exe']
        verify_trust(installed)
        for path in installed:
            expected=work/path.name if path.name=='Uninstall.exe' else runtime/path.name
            if digest(path)!=digest(expected):raise ValueError('Installed signed component differs: '+path.name)
        # Read actual installed resources, not just source inputs.
        count=0
        for source,target in [(ROOT/'scripts/startup/fabric_ui',install/'app/5.4/scripts/startup/fabric_ui'),(ROOT/'fabric/ui',install/'app/fabric-simple-ui')]:
            for path in source.rglob('*'):
                if path.is_file() and '__pycache__' not in path.parts and path.suffix!='.pyc':
                    if digest(path)!=digest(target/path.relative_to(source)):raise ValueError('Installed resource differs: '+str(path.relative_to(ROOT)))
                    count+=1
        subprocess.run([str(install/'Uninstall.exe'),'/S','_?='+str(install)],check=True,timeout=120)
        if (install/'app/blender.exe').exists():raise ValueError('Silent uninstallation failed.')
        public=work/'verified-release';public.mkdir();shutil.copy2(signed,public/filename)
        native=json.loads(native_record.read_text());manifest=json.loads((work/'unsigned-installer/release-manifest.json').read_text())
        manifest.update(artifact=filename,sha256=digest(signed),bytes=signed.stat().st_size,authenticode_signed=True,native_ci_run_id=native['run_id'],native_ci_commit=native['status_source_revision'],signing_provider='SignPath Foundation',source_revision=os.environ['GITHUB_SHA'],verification={**manifest['verification'],'authenticode':'passed','native_ci_build':'passed','installer_extraction':'passed','resource_files_verified':count,'installed_components':'Valid timestamped Authenticode; hashes match signed inputs','silent_install_uninstall':'passed'},authenticode=verification,component_signatures=json.loads((work/'component-signatures.json').read_text()))
        (public/'release-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n');(public/(filename+'.sha256')).write_text(manifest['sha256']+'  '+filename+'\n')
        print('VERIFIED_SIGNED_WINDOWS_RELEASE',filename,flush=True)


if __name__=='__main__':main()
