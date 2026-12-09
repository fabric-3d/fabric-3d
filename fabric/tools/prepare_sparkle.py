#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Download the reviewed macOS updater SDK; never fetch it during CMake builds."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tarfile

VERSION = '2.10.1'
SHA256 = '1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27'
URL = f'https://github.com/sparkle-project/Sparkle/releases/download/{VERSION}/Sparkle-{VERSION}.tar.xz'


def prepare(destination):
    destination = Path(destination).resolve()
    destination.mkdir(parents=True, exist_ok=True)
    archive = destination / f'Sparkle-{VERSION}.tar.xz'
    if not archive.exists():
        temporary = archive.with_suffix('.download')
        try:
            subprocess.run(['/usr/bin/curl', '--fail', '--location', '--proto', '=https',
                            '--tlsv1.2', '--output', str(temporary), URL], check=True)
            temporary.replace(archive)
        finally:
            temporary.unlink(missing_ok=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        raise ValueError('Sparkle SDK checksum mismatch; extraction refused.')
    with tarfile.open(archive) as package:
        package.extractall(destination, filter='data')
    return destination


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    print(prepare(parser.parse_args().destination))
