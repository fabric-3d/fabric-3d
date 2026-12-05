# SPDX-License-Identifier: GPL-2.0-or-later
"""Scan a verified hosted checkout, then pay with the phone's wallet or card."""
import hashlib
from pathlib import Path
import struct,zlib


def png(url):
    from .account_services import billing_url
    from .vendor.qrcodegen import QrCode
    url=billing_url({'url':url})
    if len(url)>4096:raise ValueError('Checkout URL is too long.')
    qr=QrCode.encode_text(url,QrCode.Ecc.MEDIUM)
    border=4;scale=max(4,512//(qr.get_size()+border*2));width=(qr.get_size()+border*2)*scale
    rows=[]
    for y in range(qr.get_size()+border*2):
        row=b''.join(bytes([0 if qr.get_module(x-border,y-border) else 255])*scale for x in range(qr.get_size()+border*2))
        rows.extend([b'\0'+row]*scale)
    def chunk(kind,data):return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',width,width,8,0,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows)))+chunk(b'IEND',b'')


def prepare(url,root):
    from .ui_commands import atomic_write
    folder=Path(root)/'checkout-qr';folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    path=folder/(hashlib.sha256(url.encode()).hexdigest()+'.png')
    atomic_write(path,png(url))
    for old in sorted(folder.glob('*.png'),key=lambda p:p.stat().st_mtime,reverse=True)[4:]:old.unlink(missing_ok=True)
    return path
