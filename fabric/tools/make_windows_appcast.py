#!/usr/bin/env python3
"""Sign a Windows installer and appcast with the existing Fabric3D Keychain key."""
import argparse
import base64
from datetime import datetime, timezone
from email.utils import format_datetime
import hashlib
import json
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET

SPARKLE='http://www.andymatuschak.org/xml-namespaces/sparkle'
BASE_URL='https://cloud.fabric3d.ai/updates/windows/x64/'
PUBLIC_KEY='OcUfE8Vmvny2HVuDSUP7EmNKjM0gDFRKy8nHhhiw/0s='
ET.register_namespace('sparkle',SPARKLE)

def feed(build,artifact,size,signature,previous=None):
    if not re.fullmatch(r'[1-9][0-9]{0,19}',str(build)):raise ValueError('Use an increasing numeric build.')
    if Path(artifact).name!=artifact or not re.fullmatch(r'Fabric3D-[1-9][0-9]*-Windows-x64-Setup\.exe',artifact):raise ValueError('Use an immutable Windows release installer filename.')
    if len(base64.b64decode(signature,validate=True))!=64 or size<=0:raise ValueError('Invalid installer signature or size.')
    if previous is not None:
        for old in previous.findall('.//{'+SPARKLE+'}version'):
            if not (old.text or '').isdigit() or int(old.text)>=int(build):raise ValueError('Build must increase beyond every previous release.')
    rss=ET.Element('rss',{'version':'2.0'});channel=ET.SubElement(rss,'channel')
    ET.SubElement(channel,'title').text='Fabric3D for Windows x64'
    ET.SubElement(channel,'link').text='https://fabric3d.ai'
    item=ET.SubElement(channel,'item')
    ET.SubElement(item,'title').text='Fabric3D 5.4.0 Preview 3'
    ET.SubElement(item,'{'+SPARKLE+'}version').text=str(build)
    ET.SubElement(item,'{'+SPARKLE+'}shortVersionString').text='5.4.0 Preview 3'
    ET.SubElement(item,'{'+SPARKLE+'}minimumSystemVersion').text='10.0'
    ET.SubElement(item,'pubDate').text=format_datetime(datetime.now(timezone.utc),usegmt=True)
    ET.SubElement(item,'description').text='Lazy scene-backed conversations, downloadable examples in the tree, and input requests inside chat.'
    ET.SubElement(item,'enclosure',{'url':BASE_URL+artifact,'length':str(size),'type':'application/octet-stream','{'+SPARKLE+'}os':'windows-x64','{'+SPARKLE+'}edSignature':signature,'{'+SPARKLE+'}version':str(build),'{'+SPARKLE+'}shortVersionString':'5.4.0 Preview 3'})
    if previous is not None:
        for old in previous.findall('./channel/item'):channel.append(old)
    ET.indent(rss)
    return ET.tostring(rss,encoding='utf-8',xml_declaration=True)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--artifact',type=Path,required=True)
    parser.add_argument('--build',required=True)
    parser.add_argument('--sdk',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--previous-feed',type=Path)
    args=parser.parse_args()
    account='com.fabric3d.fabric3d'
    public=subprocess.check_output([str(args.sdk/'bin/generate_keys'),'--account',account,'-p'],text=True).strip()
    if public!=PUBLIC_KEY:raise ValueError('Keychain public key does not match the Windows application.')
    signer=[str(args.sdk/'bin/sign_update'),'--account',account]
    previous=None
    if args.previous_feed:
        subprocess.run(signer+['--verify',str(args.previous_feed)],check=True)
        previous=ET.parse(args.previous_feed).getroot()
    signature=subprocess.check_output(signer+['-p',str(args.artifact)],text=True).strip()
    document=feed(args.build,args.artifact.name,args.artifact.stat().st_size,signature,previous)
    args.output.write_bytes(document)
    subprocess.run(signer+[str(args.output)],check=True)
    subprocess.run(signer+['--verify',str(args.output)],check=True)
    subprocess.run(signer+['--verify',str(args.artifact),signature],check=True)
    manifest={'build':args.build,'artifact':args.artifact.name,'bytes':args.artifact.stat().st_size,'sha256':hashlib.sha256(args.artifact.read_bytes()).hexdigest(),'ed_signature':signature,'feed_sha256':hashlib.sha256(args.output.read_bytes()).hexdigest(),'base_url':BASE_URL,'public_key':PUBLIC_KEY}
    (args.output.parent/'update-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print('Verified signed Windows installer and appcast. Nothing published.')

if __name__=='__main__':main()
