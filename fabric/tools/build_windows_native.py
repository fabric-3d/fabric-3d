#!/usr/bin/env python3
"""Build a pinned Windows host plus the reviewed main-branch status implementation.

Produces an unsigned, private-to-the-release-process CI runtime, never a public
installer or feed. The release packager supplies current platform GUI resources.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile

WINDOWS_BASE = 'fa564327a06614273409ae71540e04d64d5555f0'
WINDOWS_LIBRARIES = '877c39f494ea17402a1d9ce8cc078bddb754cc74'
OUTLINER = Path('source/blender/editors/space_outliner/outliner_draw.cc')
BASE_OUTLINER_SHA256 = 'd7109cde667ab5a74097ffe07415cfe33006c395eb1a6dba221abf0ba7aa88b3'
SDK_VERSION = '1.0.4370.26'
SDK_SHA256 = '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'
SDK_URL = f'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{SDK_VERSION}/microsoft.web.webview2.{SDK_VERSION}.nupkg'


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def checked_overlay(source, overlay):
    """Refuse an unreviewed base instead of overwriting arbitrary native edits."""
    target = source / OUTLINER
    if hashlib.sha256(target.read_bytes().replace(b'\r\n', b'\n')).hexdigest() != BASE_OUTLINER_SHA256:
        raise ValueError('Windows outliner differs from the reviewed base; review the merge first.')
    replacement = overlay / OUTLINER
    if not replacement.is_file():
        raise ValueError('The reviewed main-branch outliner is missing.')
    text = replacement.read_text(encoding='utf-8')
    if 'fabric_thread_status_color' not in text or 'Needs input' not in text:
        raise ValueError('The native status-color implementation is missing.')
    # Windows checkout may use CRLF; pin reviewed text and compile canonical LF bytes.
    target.write_bytes(replacement.read_bytes().replace(b'\r\n', b'\n'))
    return digest(target)


def run(*args, cwd=None, env=None):
    print('+', subprocess.list2cmdline([str(arg) for arg in args]), flush=True)
    subprocess.run([str(arg) for arg in args], cwd=cwd, env=env, check=True)


def git_revision(source):
    return subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()


def install_sdk(work):
    archive = work / 'webview2.nupkg'
    urllib.request.urlretrieve(SDK_URL, archive)
    if digest(archive) != SDK_SHA256:
        raise ValueError('WebView2 SDK checksum does not match the reviewed archive.')
    sdk = work / 'webview2-sdk'
    with zipfile.ZipFile(archive) as package:
        # These exact SDK trees suffice; reject traversal even in a signed-off download.
        for entry in package.infolist():
            name = entry.filename
            if not name.startswith(('build/native/include/', 'build/native/x64/')):
                continue
            target = (sdk / name).resolve()
            if not target.is_relative_to(sdk.resolve()):
                raise ValueError('Unsafe WebView2 archive member.')
            package.extract(entry, sdk)
    for relative in ['build/native/include/WebView2.h', 'build/native/x64/WebView2LoaderStatic.lib']:
        if not (sdk / relative).is_file():
            raise ValueError('Incomplete WebView2 SDK.')
    return sdk


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['source', 'overlay', 'build-dir', 'output-dir']:
        parser.add_argument('--' + name, required=True, type=Path)
    parser.add_argument('--build-version', required=True)
    parser.add_argument('--jobs', type=int, default=3)
    args = parser.parse_args()
    if sys.platform != 'win32' or platform.machine().lower() not in {'amd64', 'x86_64'}:
        parser.error('Run this builder on Windows x64.')
    if not re.fullmatch(r'[1-9][0-9]{0,19}', args.build_version) or args.jobs < 1:
        parser.error('Use a positive numeric build version and job count.')
    source = args.source.resolve(strict=True)
    overlay = args.overlay.resolve(strict=True)
    build = args.build_dir.resolve()
    output = args.output_dir.resolve()
    if build == source or build.is_relative_to(source) or source.is_relative_to(build):
        parser.error('Use a separate build directory outside the native source checkout.')
    if git_revision(source) != WINDOWS_BASE:
        raise ValueError('The native Windows checkout is not the reviewed base revision.')
    # Pin both parent and library revisions, never follow their moving branches.
    library_entry = subprocess.check_output(
        ['git', '-C', str(source), 'ls-tree', 'HEAD', 'lib/windows_x64'], text=True)
    if WINDOWS_LIBRARIES not in library_entry:
        raise ValueError('Unexpected Windows dependency revision.')
    build.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(build).free / 1024**3
    print(f'Free build disk before dependencies: {free:.1f} GiB', flush=True)
    if free < 40:
        raise ValueError('At least 40 GiB free is required; use a larger Windows runner.')
    outliner_hash = checked_overlay(source, overlay)
    run('git', 'lfs', 'install', '--local', cwd=source)
    run('git', 'lfs', 'pull', '--include=release/**,scripts/**,fabric/ui/**',
        '--exclude=tests/**,fabric/examples/**', cwd=source)
    env = {**os.environ, 'GIT_LFS_SKIP_SMUDGE': '1'}
    run('git', 'submodule', 'update', '--init', '--checkout', '--depth', '1',
        '--', 'lib/windows_x64', cwd=source, env=env)
    libraries = source / 'lib/windows_x64'
    if git_revision(libraries) != WINDOWS_LIBRARIES:
        raise ValueError('Windows libraries do not match the reviewed revision.')
    run('git', 'lfs', 'install', '--local', cwd=libraries)
    run('git', 'lfs', 'pull', cwd=libraries)
    sdk = install_sdk(build)
    runtime = build / 'runtime'
    run('cmake', '-S', source, '-B', build, '-G', 'Visual Studio 17 2022', '-A', 'x64',
        '-DCMAKE_INSTALL_PREFIX=' + str(runtime), '-DWITH_INSTALL_PORTABLE=ON',
        '-DFABRIC_WEBVIEW2_SDK=' + str(sdk), '-DFABRIC_BUILD_VERSION=' + args.build_version,
        '-DWITH_GTESTS=OFF', '-DWITH_WINDOWS_RELEASE_PDB=OFF',
        '-DWITH_WINDOWS_RELEASE_STRIPPED_PDB=OFF', '-DWITH_BLENDER_THUMBNAILER=OFF',
        '-DWITH_CYCLES_CUDA_BINARIES=OFF', '-DWITH_CYCLES_HIP_BINARIES=OFF',
        '-DWITH_CYCLES_ONEAPI_BINARIES=OFF')
    # Build the complete runtime: the install target also needs launchers, shared
    # libraries, shaders and geometry codec bridges, not only blender.exe.
    run('cmake', '--build', build, '--config', 'Release', '--parallel', args.jobs)
    run('cmake', '--install', build, '--config', 'Release', '--prefix', runtime)
    executable = runtime / 'blender.exe'
    for name in ['blender.exe', 'blender-launcher.exe', '5.4/python/bin/python.exe']:
        if not (runtime / name).is_file():
            raise ValueError('Incomplete native runtime: ' + name)
    smoke = build / 'verify_native.py'
    smoke.write_text('''import bpy, ctypes\nget_module = ctypes.windll.kernel32.GetModuleHandleW\nget_module.argtypes = [ctypes.c_wchar_p]\nget_module.restype = ctypes.c_void_p\nengine = ctypes.CDLL(None, handle=get_module(None))\nfor name in ['GHOST_FabricEmbeddedView', 'GHOST_FabricWebRegions', 'ED_fabric_thread_status_set', 'ED_fabric_thread_status_redraw']:\n    assert getattr(engine, name), name\nassert bpy.app.version[:2] == (5, 4), bpy.app.version\nmesh = bpy.data.meshes.new('CI native mesh')\nmesh.from_pydata([(0,0,0),(1,0,0),(0,1,0)], [], [(0,1,2)])\nassert len(mesh.polygons) == 1\nprint('FABRIC_WINDOWS_NATIVE_SMOKE_PASSED', flush=True)\n''', encoding='utf-8')
    profile = build / 'isolated-profile'
    profile.mkdir(exist_ok=True)
    env = {**os.environ, 'BLENDER_USER_CONFIG': str(profile), 'FABRIC_UI_NATIVE_ONLY': '1'}
    run(executable, '--background', '--factory-startup', '--python-exit-code', '1', '--python', smoke, env=env)
    # Package only the installed tree, never the checkout, libraries or build cache.
    archive_base = output / f'Fabric3D-{args.build_version}-Windows-x64-native-runtime'
    archive = Path(shutil.make_archive(str(archive_base), 'zip', root_dir=runtime))
    manifest = {
        'build': args.build_version, 'platform': 'windows-x64',
        'native_base_revision': WINDOWS_BASE, 'libraries_revision': WINDOWS_LIBRARIES,
        'status_source_revision': git_revision(overlay), 'outliner_sha256': outliner_hash,
        'webview2_sdk_version': SDK_VERSION, 'webview2_sdk_sha256': SDK_SHA256,
        'artifact': archive.name, 'sha256': digest(archive), 'bytes': archive.stat().st_size,
        'native_runtime_sha256': digest(executable), 'smoke_test': 'passed',
        'published': False, 'authenticode_signed': False,
        'purpose': 'Native release input; current GUI resources and signed updater feed are applied separately.',
    }
    (output / 'native-build-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(manifest, indent=2), flush=True)


if __name__ == '__main__':
    main()
