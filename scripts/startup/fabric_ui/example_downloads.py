# SPDX-License-Identifier: GPL-2.0-or-later
"""Verified, cancellable example downloads. No Blender or account credentials."""
import hashlib,json,os,shutil,ssl,stat,tempfile,urllib.request,zipfile
from pathlib import Path,PurePosixPath


def file_hash(path):
    value=hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(1024*1024),b''):value.update(block)
    return value.hexdigest()


def cached(root,item):
    folder=Path(root)/item['key']/item['sha256']
    try:return json.loads((folder/'ready.json').read_text())['sha256']==item['sha256']
    except (OSError,ValueError,KeyError):return False


def prepare(root,item,progress=lambda *_:None,cancel=None,on_download=None):
    root=Path(root);folder=root/item['key']/item['sha256'];root.mkdir(parents=True,exist_ok=True)
    def stopped():
        if cancel and cancel.is_set():raise RuntimeError('Example download cancelled.')
    def validate(directory):
        for name,record in item['files'].items():
            stopped();path=directory/name
            if not path.is_file() or path.stat().st_size!=record['bytes'] or file_hash(path)!=record['sha256']:return False
        return True
    if cached(root,item) and validate(folder):return folder
    if shutil.disk_usage(root).free<item['bytes']+item['unpacked_bytes']+32*1024*1024:raise OSError('Not enough free disk space for this example.')
    with tempfile.TemporaryDirectory(prefix='.download-',dir=root) as temporary:
        temporary=Path(temporary);archive=temporary/'example.zip';received=0;digest=hashlib.sha256()
        stopped()
        request=urllib.request.Request(item['url'],headers={'User-Agent':'Fabric3D Examples','Accept-Encoding':'identity'})
        cafile='/etc/ssl/cert.pem' if Path('/etc/ssl/cert.pem').is_file() else None
        context=ssl.create_default_context(cafile=cafile)
        with urllib.request.urlopen(request,timeout=30,context=context) as response,archive.open('wb') as output:
            while True:
                stopped();block=response.read(256*1024)
                if not block:break
                received+=len(block)
                if received>item['bytes']:raise ValueError('Example download exceeds its expected size.')
                output.write(block);digest.update(block);progress(received,item['bytes'])
        if received!=item['bytes'] or digest.hexdigest()!=item['sha256']:raise ValueError('Example download checksum mismatch. Please retry.')
        destination=temporary/'unpacked';destination.mkdir();seen=set()
        with zipfile.ZipFile(archive) as package:
            for entry in package.infolist():
                stopped();name=entry.filename;path=PurePosixPath(name)
                if name not in item['files'] or name in seen or path.is_absolute() or '..' in path.parts or '\\' in name or stat.S_ISLNK(entry.external_attr>>16):raise ValueError('Invalid example archive entry.')
                record=item['files'][name]
                if entry.file_size!=record['bytes']:raise ValueError('Invalid example file size.')
                seen.add(name);target=destination/name;target.parent.mkdir(parents=True,exist_ok=True)
                with package.open(entry) as source,target.open('wb') as output:shutil.copyfileobj(source,output,1024*1024)
        if seen!=set(item['files']) or not validate(destination):raise ValueError('Example files could not be verified.')
        (destination/'ready.json').write_text(json.dumps({'sha256':item['sha256']}))
        folder.parent.mkdir(parents=True,exist_ok=True)
        if folder.exists():
            if cached(root,item) and validate(folder):return folder
            shutil.rmtree(folder)
        try:os.replace(destination,folder)
        except OSError:
            if not cached(root,item) or not validate(folder):raise
    if on_download:
        try:on_download()
        except Exception:pass  # Analytics must not fail a verified download.
    return folder
