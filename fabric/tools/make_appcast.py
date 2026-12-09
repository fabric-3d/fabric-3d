#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Create and sign a public macOS update feed without publishing anything."""
import argparse
import base64
from datetime import datetime, timezone
from email.utils import format_datetime
import hashlib
import json
from pathlib import Path
import plistlib
import re
import subprocess
from urllib.parse import quote, urlsplit
import xml.etree.ElementTree as ET

SPARKLE = 'http://www.andymatuschak.org/xml-namespaces/sparkle'
ET.register_namespace('sparkle', SPARKLE)
BUNDLE = 'com.fabric3d.fabric3d'
ACCOUNT = BUNDLE


def feed(info, artifact_name, length, signature, base_url, notes='', previous=None):
    """Validate release metadata before creating the unsigned XML document."""
    parsed = urlsplit(base_url)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment):
        raise ValueError('Use a public HTTPS base URL without credentials or query parameters.')
    if not artifact_name or Path(artifact_name).name != artifact_name or not artifact_name.endswith('.dmg'):
        raise ValueError('Use a DMG filename without path components.')
    version = str(info.get('CFBundleVersion', ''))
    if not re.fullmatch(r'[1-9][0-9]*', version):
        raise ValueError('Release build number must be a positive integer.')
    if info.get('CFBundleIdentifier') != BUNDLE:
        raise ValueError('Unexpected application identity.')
    if len(base64.b64decode(signature, validate=True)) != 64 or length <= 0:
        raise ValueError('Invalid archive signature or size.')
    if previous is not None:
        versions = previous.findall('.//{' + SPARKLE + '}version')
        if any(not (item.text or '').isdigit() or int(item.text) >= int(version) for item in versions):
            raise ValueError('Build number must increase beyond every previously published build.')
    rss = ET.Element('rss', {'version': '2.0'})
    channel = ET.SubElement(rss, 'channel')
    ET.SubElement(channel, 'title').text = 'Fabric3D for macOS (Apple Silicon)'
    ET.SubElement(channel, 'link').text = 'https://fabric3d.ai'
    ET.SubElement(channel, '{' + SPARKLE + '}bundleIdentifier').text = BUNDLE
    item = ET.SubElement(channel, 'item')
    ET.SubElement(item, 'title').text = 'Fabric3D ' + str(info['CFBundleShortVersionString'])
    ET.SubElement(item, '{' + SPARKLE + '}version').text = version
    ET.SubElement(item, '{' + SPARKLE + '}shortVersionString').text = str(info['CFBundleShortVersionString'])
    minimum = str(info.get('LSMinimumSystemVersion', '13.0')).split('.')
    if not all(part.isdigit() for part in minimum) or len(minimum) > 3:
        raise ValueError('Invalid minimum macOS version.')
    ET.SubElement(item, '{' + SPARKLE + '}minimumSystemVersion').text = '.'.join(minimum + ['0']*(3-len(minimum)))
    ET.SubElement(item, '{' + SPARKLE + '}hardwareRequirements').text = 'arm64'
    ET.SubElement(item, 'pubDate').text = format_datetime(datetime.now(timezone.utc), usegmt=True)
    if notes:ET.SubElement(item, 'description').text = notes
    ET.SubElement(item, 'enclosure', {'url': base_url.rstrip('/') + '/' + quote(artifact_name),
        '{' + SPARKLE + '}edSignature': signature, 'length': str(length), 'type': 'application/octet-stream'})
    # Keep signed historical entries for clients that cannot take the newest build.
    if previous is not None:
        for old in previous.findall('./channel/item'):channel.append(old)
    ET.indent(rss)
    return ET.tostring(rss, encoding='utf-8', xml_declaration=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', required=True, type=Path)
    parser.add_argument('--artifact', required=True, type=Path)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--sdk', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--previous-feed', type=Path)
    parser.add_argument('--notes', default='')
    parser.add_argument('--account', default=ACCOUNT)
    args = parser.parse_args(argv)
    info = plistlib.loads((args.app/'Contents/Info.plist').read_bytes())
    public = subprocess.check_output([str(args.sdk/'bin/generate_keys'), '--account', args.account, '-p'], text=True).strip()
    if public != info.get('SUPublicEDKey'):
        raise ValueError('Keychain update key does not match the public key embedded in the app.')
    signer = [str(args.sdk/'bin/sign_update'), '--account', args.account]
    previous = None
    if args.previous_feed:
        subprocess.run(signer + ['--verify', str(args.previous_feed)], check=True)
        previous = ET.parse(args.previous_feed).getroot()
    signature = subprocess.check_output(signer + ['-p', str(args.artifact)], text=True).strip()
    document = feed(info, args.artifact.name, args.artifact.stat().st_size, signature, args.base_url, args.notes, previous)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(document)
    subprocess.run(signer + [str(args.output)], check=True)
    subprocess.run(signer + ['--verify', str(args.output)], check=True)
    subprocess.run(signer + ['--verify', str(args.artifact), signature], check=True)
    manifest = {'build':info['CFBundleVersion'], 'bundle':BUNDLE, 'artifact':args.artifact.name,
        'sha256':hashlib.sha256(args.artifact.read_bytes()).hexdigest(),
        'bytes':args.artifact.stat().st_size,'ed_signature':signature,'base_url':args.base_url,
        'feed':args.output.name, 'feed_sha256':hashlib.sha256(args.output.read_bytes()).hexdigest()}
    (args.output.parent/'update-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print('Signed feed and archive verified. Nothing published.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
