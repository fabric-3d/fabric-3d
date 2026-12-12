#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Publish verified examples; optional one-time Apache setup uses a graceful reload."""
import argparse
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

MARKER='    # Fabric3D signed example catalog\n'
END_MARKER='    # End Fabric3D signed example catalog\n'


def atomic(path,raw,mode=0o444):
    fd,name=tempfile.mkstemp(prefix='.publish-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as stream:stream.write(raw);stream.flush();os.fsync(stream.fileno())
        os.chmod(name,mode);os.replace(name,path)
    finally:Path(name).unlink(missing_ok=True)


def digest(path):
    with path.open('rb') as stream:return stream_digest(stream)


def stream_digest(stream):
    result=hashlib.sha256()
    for block in iter(lambda:stream.read(1024*1024),b''):result.update(block)
    return result.hexdigest()


def apache_config(text,directory):
    directory=Path(directory)
    if not directory.is_absolute() or not re.fullmatch(r'/[A-Za-z0-9_./-]+',str(directory)):
        raise ValueError('Use a plain absolute public directory.')
    blocks=list(re.finditer(r'<VirtualHost\b[^>]*>.*?</VirtualHost>',text,re.S))
    matching=[b for b in blocks if re.search(r'^\s*ServerName\s+cloud\.fabric3d\.ai\s*$',b[0],re.M)]
    if len(matching)!=1:raise ValueError('Expected one cloud.fabric3d.ai virtual host.')
    block=matching[0];body=block[0]
    body=re.sub(re.escape(MARKER)+r'.*?'+re.escape(END_MARKER),'',body,flags=re.S)
    route=(MARKER+'    ProxyPass "/examples/v1/" "!"\n'
        f'    Alias "/examples/v1/" "{directory}/"\n'
        f'    <Directory "{directory}">\n'
        '        Options -Indexes -FollowSymLinks\n        AllowOverride None\n        Require all granted\n'
        '        <LimitExcept GET HEAD>\n            Require all denied\n        </LimitExcept>\n'
        '        AddType application/json .json\n        AddType application/zip .zip\n'
        '        <Files "catalog.json">\n            Header set Cache-Control "public, max-age=60, must-revalidate"\n        </Files>\n'
        '        <FilesMatch "\\.zip$">\n            Header set Cache-Control "public, max-age=31536000, immutable"\n        </FilesMatch>\n'
        '        Header set X-Content-Type-Options "nosniff"\n    </Directory>\n'+END_MARKER)
    line=re.search(r'^[ \t]*ProxyPass\s+"/"\s+',body,re.M)
    if line is None:raise ValueError('Cloud reverse-proxy route not found.')
    body=body[:line.start()]+route+body[line.start():]
    return text[:block.start()]+body+text[block.end():]


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--catalog',type=Path,required=True)
    parser.add_argument('--verifier',type=Path,required=True)
    parser.add_argument('--source',type=Path,action='append',required=True)
    parser.add_argument('--destination',type=Path,default=Path('/srv/fabric3d-examples/v1'))
    parser.add_argument('--configure-apache',type=Path)
    parser.add_argument('--owner')
    parser.add_argument('--check-only',action='store_true')
    args=parser.parse_args(argv)
    spec=importlib.util.spec_from_file_location('catalog_verifier',args.verifier)
    verifier=importlib.util.module_from_spec(spec);spec.loader.exec_module(verifier)
    raw=args.catalog.read_bytes();value=verifier.decode(raw)
    current=args.destination/'catalog.json'
    if current.is_file():
        previous=verifier.read_cached(current)
        if value['revision']<previous['revision'] or (value['revision']==previous['revision'] and value!=previous):
            raise ValueError('Refusing catalog rollback or a changed revision.')
    files={}
    # Keep historical, previously public packages for older installed GUIs.
    for root in [args.destination,*args.source]:
        if not root.is_dir():continue
        for path in root.glob('*.zip'):
            match=re.fullmatch(r'[a-z0-9-]+-([0-9a-f]{16})\.zip',path.name)
            if match and not path.is_symlink() and digest(path).startswith(match[1]):files[path.name]=path
    for item in value['examples']:
        name=item['url'].rsplit('/',1)[1];path=files.get(name)
        if not path or path.stat().st_size!=item['bytes'] or digest(path)!=item['sha256']:
            raise ValueError('Missing or invalid example bundle: '+name)
        with zipfile.ZipFile(path) as archive:
            entries=archive.infolist()
            if len(entries)!=len(item['files']) or {e.filename for e in entries}!=set(item['files']):
                raise ValueError('Example archive file list mismatch: '+name)
            for entry in entries:
                record=item['files'][entry.filename]
                with archive.open(entry) as stream:sha=stream_digest(stream)
                if entry.file_size!=record['bytes'] or sha!=record['sha256']:
                    raise ValueError('Example archive checksum mismatch: '+entry.filename)
    if args.check_only:
        print(f'Catalog revision {value["revision"]} and all {len(value["examples"])} bundles verified. Nothing published.')
        return
    if args.configure_apache and os.geteuid()!=0:raise PermissionError('One-time Apache setup requires root.')
    original=args.configure_apache.read_text() if args.configure_apache else None
    updated=apache_config(original,args.destination) if original is not None else None
    args.destination.mkdir(parents=True,exist_ok=True,mode=0o755)
    for name,source in files.items():
        target=args.destination/name
        if target.exists():
            if target.is_symlink() or digest(target)!=digest(source):raise ValueError('Refusing to replace immutable bundle: '+name)
            continue
        fd,temporary=tempfile.mkstemp(prefix='.bundle-',dir=args.destination);os.close(fd)
        try:shutil.copyfile(source,temporary);os.chmod(temporary,0o444);os.replace(temporary,target)
        finally:Path(temporary).unlink(missing_ok=True)
    atomic(current,raw)
    if args.owner:
        import pwd
        owner=pwd.getpwnam(args.owner)
        for path in [args.destination.parent,args.destination,*args.destination.iterdir()]:os.chown(path,owner.pw_uid,owner.pw_gid)
    if updated is not None and updated!=original:
        backup=args.catalog.parent/'apache-before-examples.conf'
        if not backup.exists():atomic(backup,original.encode(),0o600)
        atomic(args.configure_apache,updated.encode(),0o644)
        try:
            subprocess.run(['/usr/sbin/apache2ctl','-t'],check=True)
            subprocess.run(['/usr/sbin/apache2ctl','graceful'],check=True)
        except Exception:
            atomic(args.configure_apache,original.encode(),0o644)
            raise
    print(f'Published signed catalog revision {value["revision"]}; historical downloads retained.')


if __name__=='__main__':main()
