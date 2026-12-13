# SPDX-License-Identifier: GPL-2.0-or-later
"""Public sharing transport. Hosting, storage and link access stay on Cloud."""
import hashlib
import json
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
import zipfile

WEB={'.html','.htm','.css','.js','.mjs','.json','.wasm','.png','.jpg','.jpeg','.gif','.webp','.avif','.svg','.ico',
    '.glb','.gltf','.bin','.obj','.mtl','.mp3','.ogg','.wav','.mp4','.webm','.woff','.woff2','.ttf','.otf','.txt'}
FILES=WEB|{'.blend','.fbx','.stl','.ply','.usd','.usdz','.pdf','.zip'}
PRIVATE=re.compile(r'^(?:AGENTS\.|bridge[-.]|mcp[-.]|session[-.]|gemini[-.]|credentials?[-.]|secrets?[-.]|(?:access|refresh)[_-]token)',re.I)


def selected(folder,value,relative_to=None,web=False):
    if not isinstance(value,str) or not value or len(value)>4096:raise ValueError('Choose an output file.')
    raw=Path(value)
    path=(relative_to/raw if relative_to else raw if raw.is_absolute() else folder/raw)
    if path.is_symlink():raise ValueError('Publish the original output file, not a symlink.')
    path=path.resolve();root=folder.resolve()
    if not path.is_relative_to(root) or not path.is_file():raise ValueError('Only output files from this conversation can be shared.')
    parts=path.relative_to(root).parts
    if any(part.startswith('.') or PRIVATE.match(part) or re.search(r'[\\:\x00-\x1f\x7f?#%]',part) for part in parts):
        raise ValueError('Private files and runtime configuration cannot be shared.')
    if path.suffix.lower() not in (WEB if web else FILES):raise ValueError('Choose a supported page, image, document or model output.')
    return path


def authorize(job,revoke=False):
    prompt=str(job.args.get('prompt',''))
    action=r'(?:share|publish|deploy|host|make\s+(?:\w+\s+){0,2}public)' if not revoke else r'(?:revoke|unpublish|remove|delete|disable)'
    if re.search(r"(?:do not|don't|never)\s+(?:\w+\s+){0,2}"+action,prompt,re.I):raise ValueError('The user did not authorize this publishing action.')
    explicit=re.search(r'\b(?:share|publish|deploy)\b|\b(?:shareable|sharable|public)\s+link\b|\bmake\s+(?:\w+\s+){0,2}public\b|\bhost\s+(?:this|the|my|it)\b|link.{0,35}(?:send|friend|anyone)',prompt,re.I) if not revoke else re.search(r'\b(?:revoke|unpublish|remove|delete|disable)\b.*\b(?:link|share|publish)',prompt,re.I)
    if explicit:return
    choice='Revoke link' if revoke else 'Create public link'
    answer=job.call('request_user',{'question':'Revoke this public link?' if revoke else 'Create a public link? Anyone with it can view or download the selected files.','options':[choice,'Cancel']})
    if str(answer.get('answer','')).strip().lower() not in {choice.lower(),'yes','approve'}:raise ValueError('Publishing was not approved.')


def config(client):
    value=client.request('/v1/shares/config')
    if not value.get('enabled'):raise RuntimeError('Public sharing is not configured on this Cloud server yet.')
    origin=str(value.get('public_url','')).rstrip('/');parsed=urlsplit(origin)
    if parsed.scheme not in {'https','http'} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in {'','/'}:
        raise ValueError('Cloud returned an invalid publishing host.')
    if parsed.scheme!='https' and parsed.hostname not in {'localhost','127.0.0.1','::1'}:
        raise ValueError('Cloud publishing requires HTTPS.')
    return origin


def publish(job,args):
    if set(args)-{'path','files','title'}:raise ValueError('Unsupported sharing arguments.')
    authorize(job);origin=config(job.client)
    path=selected(job.folder,args.get('path'));page=path.suffix.lower() in {'.html','.htm'}
    dependencies=args.get('files',[])
    if not isinstance(dependencies,list) or len(dependencies)>4095 or (dependencies and not page):raise ValueError('Page assets must be a list of selected relative files.')
    title=args.get('title') or path.stem
    if not isinstance(title,str) or not 1<=len(title)<=200:raise ValueError('Use a title of 1–200 characters.')
    digest=hashlib.sha256();digest.update(title.encode());digest.update(str(path).encode())
    if page:
        entries={path.name:path}
        for name in dependencies:
            if not isinstance(name,str) or Path(name).is_absolute() or any(part in {'','..','.'} for part in name.replace('\\','/').split('/')):raise ValueError('Page assets must use relative output paths.')
            file=selected(job.folder,name,relative_to=path.parent,web=True)
            if not file.is_relative_to(path.parent):raise ValueError('Page assets must belong to the page directory.')
            entries[file.relative_to(path.parent).as_posix()]=file
        with tempfile.TemporaryDirectory(prefix='fabric-share-') as temporary:
            bundle=Path(temporary)/'page.zip'
            with zipfile.ZipFile(bundle,'w',compression=zipfile.ZIP_DEFLATED) as archive:
                for name,file in sorted(entries.items()):
                    archive.write(file,name)
                    digest.update(name.encode());digest.update(b'\0')
                    with file.open('rb') as stream:digest.update(hashlib.file_digest(stream,'sha256').digest())
            artifact=job.client.upload_file('page.zip',bundle,'application/zip')
    else:
        with path.open('rb') as stream:digest.update(hashlib.file_digest(stream,'sha256').digest())
        artifact=job.client.upload_file(path.name,path)
    key=hashlib.sha256((str(job.id)+':'+digest.hexdigest()).encode()).hexdigest()
    result=job.client.request('/v1/shares',{'artifact':artifact['id'],'kind':'page' if page else 'file','entry':path.name,'title':title,'request_id':key})
    expected=origin+'/s/'+str(result.get('id',''))+'/'
    if not re.fullmatch(r'[A-Za-z0-9_-]{32}',str(result.get('id',''))) or result.get('url')!=expected:raise RuntimeError('Cloud did not return a valid public share link.')
    check=job.client.request('/v1/shares/'+result['id']+'/inspect')
    return {**result,'reachable':check.get('reachable') is True,
        'message':'Public link ready.' if check.get('reachable') is True else 'The output was saved, but its public link is not reachable yet. Do not claim it is ready.'}


def revoke(job,args):
    if set(args)!={'url'}:raise ValueError('Choose the public link to revoke.')
    authorize(job,True);origin=config(job.client);url=args['url']
    if not isinstance(url,str) or not url.startswith(origin+'/s/'):raise ValueError('Choose a link from this Cloud publishing host.')
    token=url[len(origin+'/s/'):].rstrip('/')
    if not re.fullmatch(r'[A-Za-z0-9_-]{32}',token):raise ValueError('Choose the main share link, without a file path.')
    return job.client.request('/v1/shares/'+token,method='DELETE')
