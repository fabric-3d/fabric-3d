#!/usr/bin/env python3
"""Reject bundled native code that exceeds a release's macOS/CPU requirements."""
import argparse
import json
from pathlib import Path
import plistlib
import struct

ARCHITECTURES = {0x0100000c: 'arm64', 0x01000007: 'x86_64'}


def version(value):
    return tuple((list(map(int, str(value).split('.'))) + [0, 0])[:3])


def slices(stream, offset=0):
    stream.seek(offset)
    magic = stream.read(4)
    if magic in (b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca', b'\xca\xfe\xba\xbf', b'\xbf\xba\xfe\xca'):
        endian = '>' if magic in (b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf') else '<'
        wide = magic in (b'\xca\xfe\xba\xbf', b'\xbf\xba\xfe\xca')
        count, = struct.unpack(endian + 'I', stream.read(4))
        if count > 32:
            raise ValueError('Invalid universal binary')
        entries = stream.read(count * (32 if wide else 20))
        result = []
        for index in range(count):
            start = index * (32 if wide else 20)
            child, = struct.unpack_from(endian + ('Q' if wide else 'I'), entries, start + 8)
            result.extend(slices(stream, child))
        return result
    if magic not in (b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xce'):
        return []
    endian = '<' if magic in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe') else '>'
    header = stream.read(28 if magic in (b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf') else 24)
    cpu, _, _, count = struct.unpack_from(endian + '4I', header)
    minimum = None
    for _ in range(count):
        command, size = struct.unpack(endian + 'II', stream.read(8))
        if size < 8 or size > 16 * 1024 * 1024:
            raise ValueError('Invalid Mach-O load command')
        data = stream.read(size - 8)
        if command == 0x32:
            platform, packed = struct.unpack_from(endian + 'II', data)
            if platform == 1:
                minimum = packed
        elif command == 0x24:
            minimum, = struct.unpack_from(endian + 'I', data)
    return [{'architecture': ARCHITECTURES.get(cpu, hex(cpu)), 'minimum_macos':
             None if minimum is None else [minimum >> 16, (minimum >> 8) & 255, minimum & 255]}]


def audit(app, minimum, architectures=('arm64',)):
    app = Path(app)
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    errors = []
    if version(info['LSMinimumSystemVersion']) > version(minimum):
        errors.append('Info.plist requires macOS ' + info['LSMinimumSystemVersion'])
    binaries = {}
    for path in (app / 'Contents').rglob('*'):
        if path.is_symlink() or not path.is_file():
            continue
        with path.open('rb') as stream:
            entries = slices(stream)
        if not entries:
            continue
        name = str(path.relative_to(app))
        binaries[name] = entries
        for architecture in architectures:
            matching = [entry for entry in entries if entry['architecture'] == architecture]
            if not matching:
                errors.append(name + ': missing ' + architecture)
            for entry in matching:
                if entry['minimum_macos'] is None or tuple(entry['minimum_macos']) > version(minimum):
                    errors.append(name + ': ' + architecture + ' requires macOS ' + str(entry['minimum_macos']))
    if not binaries:
        errors.append('No native binaries found')
    return {'declared_minimum_macos': minimum, 'required_architectures': list(architectures),
            'native_binaries': binaries, 'errors': errors, 'passed': not errors}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--minimum-macos', required=True)
    parser.add_argument('--architectures', default='arm64')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    result = audit(args.app, args.minimum_macos, args.architectures.split(','))
    if args.output:
        args.output.write_text(json.dumps(result, indent=2) + '\n')
    print('PASS' if result['passed'] else 'FAIL', len(result['native_binaries']), 'native binaries checked')
    for error in result['errors']:
        print(error)
    raise SystemExit(0 if result['passed'] else 1)
