#!/usr/bin/env python3
"""Package current GUI resources over a verified Windows runtime, without publishing."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SDK_VERSION = '0.9.4'
SDK_SHA256 = '6037df37fc263bd1650a1c4949681a9d40ffe991d01f35892a406cb5d103c976'
PUBLIC_KEY = 'OcUfE8Vmvny2HVuDSUP7EmNKjM0gDFRKy8nHhhiw/0s='

def digest(path):
    result=hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1024*1024),b''):result.update(block)
    return result.hexdigest()

def package(runtime, sdk, output, build, makensis, bootstrapper, export_uninstaller=None, signed_uninstaller=None):
    if not re.fullmatch(r'[1-9][0-9]{0,19}',build):raise ValueError('Use a positive numeric build version.')
    runtime=runtime.resolve(strict=True);sdk=sdk.resolve(strict=True);output=output.resolve()
    for filename in ['blender.exe','blender-launcher.exe','5.4/python/bin/python.exe']:
        if not (runtime/filename).is_file():raise ValueError('Missing Windows runtime: '+filename)
    if digest(sdk)!=SDK_SHA256:raise ValueError('WinSparkle SDK differs from the reviewed archive.')
    # Resource checksums alone allowed macOS-only bridges into a Windows release.
    subprocess.run([sys.executable, str(ROOT/'fabric/tests/windows_renderer_test.py')], check=True)
    subprocess.run(['node', '--test', str(ROOT/'fabric/tests/embedded_renderer.test.js')], check=True)
    output.mkdir(parents=True,exist_ok=True)
    artifact=output/f'Fabric3D-{build}-Windows-x64-Setup.exe'
    if artifact.exists():raise FileExistsError('Refusing to replace an existing release artifact.')
    engine_digest=digest(runtime/'blender.exe')
    ignore=shutil.ignore_patterns('__pycache__','*.pyc')
    for source,target in [(ROOT/'scripts/startup/fabric_ui',runtime/'5.4/scripts/startup/fabric_ui'),(ROOT/'fabric/ui',runtime/'fabric-simple-ui')]:
        if target.exists():shutil.rmtree(target)
        shutil.copytree(source,target,ignore=ignore)
    assert not (runtime/'fabric-simple-ui/storyboard.js').exists()
    shutil.copy2(ROOT/'scripts/startup/bl_ui/space_topbar.py',runtime/'5.4/scripts/startup/bl_ui/space_topbar.py')
    legacy=runtime/'5.4/fabric/examples'
    if legacy.exists():shutil.rmtree(legacy)
    for folder in [runtime/'5.4/scripts/startup/fabric_ui',runtime/'fabric-simple-ui']:
        for path in folder.rglob('*'):
            if path.is_file():
                with path.open('rb') as stream:
                    if stream.read(80).startswith(b'version https://git-lfs.github.com/'):
                        raise ValueError('An artwork file is an unhydrated LFS pointer: '+str(path))
    with zipfile.ZipFile(sdk) as archive:
        prefix='WinSparkle-'+SDK_VERSION+'/'
        (runtime/'WinSparkle.dll').write_bytes(archive.read(prefix+'x64/Release/WinSparkle.dll'))
        licenses=runtime/'license/fabric-licenses';licenses.mkdir(parents=True,exist_ok=True)
        for name in archive.namelist():
            if name.startswith(prefix+'COPYING') and '/' not in name[len(prefix):]:
                (licenses/('winsparkle-'+Path(name).name+'.txt')).write_bytes(archive.read(name))
    config={'build':build,'version':'5.4.0 Preview 3','feed':'https://cloud.fabric3d.ai/updates/windows/x64/appcast.xml','public_key':PUBLIC_KEY}
    (runtime/'fabric-updater.json').write_text(json.dumps(config,indent=2)+'\n')
    prefix='/' if os.name=='nt' else '-'
    version='.'.join(str(int(part)) for part in (build[:4],build[4:6],build[6:8],build[8:])) if len(build)==10 else '5.4.0.3'
    defines={'FABRIC_BUILD':build,'FABRIC_VERSION':'5.4.0 Preview 3','FABRIC_FILE_VERSION':version,
             'OUTPUT_FILE':str(artifact),'APP_DIR':str(runtime),'WEBVIEW_BOOTSTRAPPER':str(bootstrapper.resolve(strict=True))}
    if export_uninstaller:
        export_uninstaller=Path(export_uninstaller).resolve();export_uninstaller.parent.mkdir(parents=True,exist_ok=True)
        defines['FABRIC_EXPORT_UNINSTALLER']=str(export_uninstaller)
    if signed_uninstaller:defines['FABRIC_SIGNED_UNINSTALLER']=str(Path(signed_uninstaller).resolve(strict=True))
    subprocess.run([str(makensis),prefix+'V2',*[prefix+'D'+key+'='+value for key,value in defines.items()],str(ROOT/'release/windows/installer_nsis/Fabric3D.nsi')],check=True)
    sha=digest(artifact)
    (output/(artifact.name+'.sha256')).write_text(sha+'  '+artifact.name+'\n')
    manifest={'build':build,'platform':'windows-x64','artifact':artifact.name,'sha256':sha,'bytes':artifact.stat().st_size,'native_runtime_sha256':engine_digest,'winsparkle_version':SDK_VERSION,'winsparkle_sdk_sha256':SDK_SHA256,'updater':config,'published':False,'authenticode_signed':False,'verification':{'portable_tests':'see release verification logs','interactive_windows_upgrade':'not performed'}}
    (output/'release-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print(json.dumps(manifest,indent=2),flush=True)
    return artifact

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['runtime','sdk','output','makensis','bootstrapper']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--build',required=True)
    parser.add_argument('--export-uninstaller',type=Path)
    parser.add_argument('--signed-uninstaller',type=Path)
    args=parser.parse_args()
    package(args.runtime,args.sdk,args.output,args.build,args.makensis,args.bootstrapper,args.export_uninstaller,args.signed_uninstaller)
