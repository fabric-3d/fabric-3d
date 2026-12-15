#!/usr/bin/env python3
"""Prepare an unsigned Microsoft Store MSIX; never submit or publish it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]
STORE = ROOT / 'release/windows/store'
F = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10'
U = 'http://schemas.microsoft.com/appx/manifest/uap/windows10'
R = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities'
for prefix, namespace in [('', F), ('uap', U), ('rescap', R)]:
    ET.register_namespace(prefix, namespace)


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def checked_version(value):
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+\.0', value):
        raise ValueError('Use a four-part Store version ending in .0.')
    parts = [int(part) for part in value.split('.')]
    if not 1 <= parts[0] <= 65535 or any(part > 65535 for part in parts):
        raise ValueError('Store version components must fit unsigned 16-bit integers.')
    return '.'.join(map(str, parts))


def download(url, sha256, destination):
    if not url.startswith('https://') or not re.fullmatch('[0-9a-f]{64}', sha256):
        raise ValueError('Inputs need HTTPS and a pinned SHA256.')
    if not destination.exists():
        pending = destination.with_suffix(destination.suffix + '.download')
        with urllib.request.urlopen(url, timeout=120) as response, pending.open('wb') as output:
            shutil.copyfileobj(response, output)
        if digest(pending) != sha256:
            pending.unlink()
            raise ValueError('Downloaded input checksum mismatch: ' + destination.name)
        pending.rename(destination)
    if digest(destination) != sha256:
        raise ValueError('Cached input checksum mismatch: ' + destination.name)
    return destination


def manifest(product, version):
    package = ET.Element('{' + F + '}Package', IgnorableNamespaces='uap rescap')
    def node(parent, name, text=None, **attributes):
        result = ET.SubElement(parent, '{' + F + '}' + name, attributes)
        result.text = text
        return result
    node(package, 'Identity', Name=product['name'], Publisher=product['publisher'],
         Version=checked_version(version), ProcessorArchitecture='x64')
    properties = node(package, 'Properties')
    for name, text in [('DisplayName', 'Fabric3D'), ('PublisherDisplayName', product['publisher_display_name']),
                       ('Description', 'Create, edit and animate 3D scenes with Fabric3D.'), ('Logo', 'Assets\\StoreLogo.png')]:
        node(properties, name, text)
    node(node(package, 'Resources'), 'Resource', Language='en-us')
    node(node(package, 'Dependencies'), 'TargetDeviceFamily', Name='Windows.Desktop',
         MinVersion='10.0.19041.0', MaxVersionTested='10.0.26100.0')
    application = node(node(package, 'Applications'), 'Application', Id='Fabric3D',
                       Executable='Fabric3DStore.exe', EntryPoint='Windows.FullTrustApplication')
    ET.SubElement(application, '{' + U + '}VisualElements', DisplayName='Fabric3D',
                  Description='Create, edit and animate 3D scenes with Fabric3D.', BackgroundColor='transparent',
                  Square150x150Logo='Assets\\Square150x150Logo.png', Square44x44Logo='Assets\\Square44x44Logo.png')
    ET.SubElement(node(package, 'Capabilities'), '{' + R + '}Capability', Name='runFullTrust')
    ET.indent(package)
    return ET.tostring(package, encoding='utf-8', xml_declaration=True)


def store_updater(app):
    module = app / '5.4/scripts/startup/fabric_ui/windows_updater.py'
    if not module.is_file():
        raise ValueError('The expected Fabric Windows startup module is missing.')
    shutil.copyfile(STORE / 'windows_updater.py', module)
    for name in ['WinSparkle.dll', 'fabric-updater.json']:
        (app / name).unlink(missing_ok=True)


def store_runtime(base_package, destination, product):
    if digest(base_package) != product['base_package']['sha256']:
        raise ValueError('Store base package differs from the verified release.')
    from windows_signing import safe_extract
    with zipfile.ZipFile(base_package) as archive:
        identity = ET.fromstring(archive.read('AppxManifest.xml')).find('{' + F + '}Identity')
        expected = {'Name': product['name'], 'Publisher': product['publisher'],
                    'Version': product['base_package']['version'], 'ProcessorArchitecture': 'x64'}
        if identity is None or any(identity.get(name) != value for name, value in expected.items()):
            raise ValueError('Store base identity differs from the reviewed product.')
        with archive.open('App/blender.exe') as engine:
            if hashlib.file_digest(engine, 'sha256').hexdigest() != product['engine_sha256']:
                raise ValueError('Store base native engine checksum mismatch.')
        safe_extract(archive, destination)
    return destination / 'App'

def package(work, output, version, compiler, makeappx, base_package):
    if sys.platform != 'win32':
        raise ValueError('Build the Store package on Windows with the Windows SDK.')
    product = json.loads((STORE / 'product.json').read_text())
    version = checked_version(version)
    if tuple(map(int, version.split('.'))) <= tuple(map(int, product['base_package']['version'].split('.'))):
        raise ValueError('The Store version must increase beyond the base package.')
    work.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    artifact = output / f'Fabric3D-{version}-Windows-x64.msix'
    if artifact.exists():
        raise FileExistsError('Refusing to overwrite a prepared Store package.')
    runtime = download(product['webview2_url'], product['webview2_sha256'], work / 'webview2.cab')
    logo = download(product['logo_url'], product['logo_sha256'], work / 'logo.png')
    from windows_signing import apply_resources
    expanded = work / 'webview'
    staging = work / 'package'
    expanded.mkdir(exist_ok=False)
    staging.mkdir(exist_ok=False)
    app = staging / 'App'
    previous = work / 'previous-package'
    shutil.move(store_runtime(base_package, previous, product), app)
    shutil.rmtree(previous)
    source = work / 'windows-source'
    ignore = shutil.ignore_patterns('__pycache__', '*.pyc', 'node_modules')
    for relative in ['scripts/startup/fabric_ui', 'fabric/ui']:
        shutil.copytree(ROOT / relative, source / relative, ignore=ignore)
    apply_resources(source, ROOT / 'fabric/platform/windows/resources.json', ROOT / 'fabric/platform/windows/resources.patch')
    for relative, target in [('scripts/startup/fabric_ui', app / '5.4/scripts/startup/fabric_ui'),
                             ('fabric/ui', app / 'fabric-simple-ui')]:
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(source / relative, target, ignore=ignore)
        for path in target.rglob('*'):
            if path.is_file() and path.read_bytes()[:80].startswith(b'version https://git-lfs.github.com/'):
                raise ValueError('Unhydrated release asset: ' + str(path))
    shutil.copyfile(ROOT / 'scripts/startup/bl_ui/space_topbar.py', app / '5.4/scripts/startup/bl_ui/space_topbar.py')
    licenses = app / 'license/fabric-licenses'
    licenses.mkdir(parents=True, exist_ok=True)
    shutil.copytree(ROOT / 'fabric/licenses', licenses, dirs_exist_ok=True)
    shutil.copyfile(ROOT / 'fabric/PRIVACY.md', licenses / 'Fabric3D-Privacy.md')
    shutil.copyfile(STORE / 'PRIVACY.md', licenses / 'Windows-Store-Privacy.md')
    store_updater(app)
    # run adapter, browser and setup tests with the installed interpreter.
    fixture = app / '5.4/fabric/tests'
    if fixture.exists():
        raise ValueError('Unexpected preexisting packaged test directory.')
    shutil.copytree(ROOT / 'fabric/tests', fixture, ignore=ignore)
    try:
        for test in ['share_links_test.py', 'cloud_task_adapter_test.py', 'agent_browser_test.py', 'setup_checks_test.py']:
            subprocess.run([str(app / '5.4/python/bin/python.exe'), str(fixture / test)], check=True,
                           env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
    finally:
        shutil.rmtree(fixture)
    for cache in list((app / '5.4/scripts/startup/fabric_ui').rglob('__pycache__')):
        shutil.rmtree(cache)
    subprocess.run(['expand.exe', str(runtime), '-F:*', str(expanded)], check=True)
    browsers = list(expanded.rglob('msedgewebview2.exe'))
    if len(browsers) != 1:
        raise ValueError('Expected one complete fixed WebView2 runtime.')
    shutil.copytree(browsers[0].parent, staging / 'WebView2')
    from PIL import Image
    assets = staging / 'Assets'
    assets.mkdir()
    with Image.open(logo) as image:
        for name, size in [('StoreLogo', 50), ('Square44x44Logo', 44), ('Square150x150Logo', 150)]:
            image.convert('RGBA').resize((size, size), Image.Resampling.LANCZOS).save(assets / (name + '.png'))
    (staging / 'AppxManifest.xml').write_bytes(manifest(product, version))
    subprocess.run([str(compiler), '/nologo', '/std:c++17', '/O2', '/MT', '/EHsc',
                    str(STORE / 'launcher.cc'), '/Fe:' + str(staging / 'Fabric3DStore.exe'),
                    '/Fo:' + str(work / 'launcher.obj'), '/link', '/SUBSYSTEM:WINDOWS',
                    'Shell32.lib', 'Ole32.lib', 'User32.lib', 'Uuid.lib'], check=True)
    smoke = work / 'store-smoke.py'
    marker = work / 'store-smoke.json'
    smoke.write_text('import bpy, json, os\nfrom pathlib import Path\nimport fabric_ui.windows_updater as updater\n'
                     'assert bpy.app.version[:2] == (5, 4)\n'
                     'assert updater.STORE_URI.endswith("9PFPPW3P2K20")\n'
                     'assert not hasattr(updater, "LIBRARY")\n'
                     'assert Path(os.environ["WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"], "msedgewebview2.exe").is_file()\n'
                     f'Path({str(marker)!r}).write_text(json.dumps({{"passed": True}}))\n', encoding='utf-8')
    subprocess.run([str(staging / 'Fabric3DStore.exe'), '--background', '--factory-startup',
                    '--python-exit-code', '1', '--python', str(smoke)], check=True, timeout=120)
    if not marker.is_file() or json.loads(marker.read_text()) != {'passed': True}:
        raise RuntimeError('Store launcher smoke test did not complete.')
    subprocess.run([str(makeappx), 'pack', '/d', str(staging), '/p', str(artifact), '/o'], check=True)
    with zipfile.ZipFile(artifact) as archive:
        if archive.read('AppxManifest.xml') != (staging / 'AppxManifest.xml').read_bytes():
            raise ValueError('Packed manifest mismatch.')
        if archive.read('App/5.4/scripts/startup/fabric_ui/windows_updater.py') != (STORE / 'windows_updater.py').read_bytes():
            raise ValueError('Packed Store update handler mismatch.')
        assert 'App/WinSparkle.dll' not in archive.namelist()
        assert 'App/fabric-updater.json' not in archive.namelist()
        assert 'WebView2/msedgewebview2.exe' in archive.namelist()
        resource_files = 0
        for folder in [app / '5.4/scripts/startup/fabric_ui', app / 'fabric-simple-ui']:
            for path in folder.rglob('*'):
                if path.is_file():
                    if archive.read(path.relative_to(staging).as_posix()) != path.read_bytes():
                        raise ValueError('Packed resource differs from the current source: ' + str(path))
                    resource_files += 1
    record = {'version': version, 'store_id': product['store_id'], 'identity': product['name'],
              'publisher': product['publisher'], 'artifact': artifact.name, 'sha256': digest(artifact),
              'bytes': artifact.stat().st_size, 'application_revision': product['application_revision'], 'build': product['release_build'],
              'native_run_id': product['native_run_id'], 'native_archive_sha256': product['native_archive_sha256'],
              'base_package_run_id': product['base_package']['run_id'], 'base_package_sha256': product['base_package']['sha256'],
              'webview2_sha256': product['webview2_sha256'], 'updates': 'Microsoft Store',
              'launcher_smoke': 'passed', 'sdk_package_validation': 'passed', 'resource_files_verified': resource_files,
              'store_signed': False, 'submitted': False, 'published': False}
    (output / 'store-release-manifest.json').write_text(json.dumps(record, indent=2) + '\n')
    print(json.dumps(record, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['work', 'output', 'compiler', 'makeappx', 'base-package']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--version', required=True)
    args = parser.parse_args()
    package(args.work.resolve(), args.output.resolve(), args.version, args.compiler, args.makeappx, args.base_package.resolve())
