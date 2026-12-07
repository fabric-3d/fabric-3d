# SPDX-License-Identifier: GPL-2.0-or-later
"""OS-backed credentials. No plaintext file fallback, shell argv or UI tokens."""
from contextlib import contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading

from .cloud_origin import credential_origin

SERVICE='com.fabric3d.account'
LOCK=threading.RLock()


class CredentialError(RuntimeError):pass


class Store:
    def __init__(self,origin,service=SERVICE):
        self.key=hashlib.sha256(credential_origin(origin).encode()).hexdigest()
        self.service=service

    def _mac(self,value=None,write=False):
        from ctypes import c_void_p,c_uint32,c_char_p,byref
        lib=ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
        core=ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        lib.SecKeychainFindGenericPassword.argtypes=[c_void_p,c_uint32,c_char_p,c_uint32,c_char_p,ctypes.POINTER(c_uint32),ctypes.POINTER(c_void_p),ctypes.POINTER(c_void_p)]
        lib.SecKeychainFindGenericPassword.restype=ctypes.c_int32
        lib.SecKeychainItemFreeContent.argtypes=[c_void_p,c_void_p]
        lib.SecKeychainItemModifyAttributesAndData.argtypes=[c_void_p,c_void_p,c_uint32,c_void_p]
        lib.SecKeychainItemModifyAttributesAndData.restype=ctypes.c_int32
        lib.SecKeychainAddGenericPassword.argtypes=[c_void_p,c_uint32,c_char_p,c_uint32,c_char_p,c_uint32,c_void_p,c_void_p]
        lib.SecKeychainAddGenericPassword.restype=ctypes.c_int32
        lib.SecKeychainItemDelete.argtypes=[c_void_p];lib.SecKeychainItemDelete.restype=ctypes.c_int32
        core.CFRelease.argtypes=[c_void_p]
        service=self.service.encode();key=self.key.encode()
        length=c_uint32();data=c_void_p();item=c_void_p()
        status=lib.SecKeychainFindGenericPassword(None,len(service),service,len(key),key,byref(length),byref(data),byref(item))
        if status not in {0,-25300}:raise CredentialError('Unlock the OS credential store to connect Fabric Cloud.')
        try:
            if not write:return ctypes.string_at(data,length.value).decode() if status==0 else None
            if value is None:
                if status==0:status=lib.SecKeychainItemDelete(item)
                else:status=0
            else:
                encoded=value.encode()
                if status==0:status=lib.SecKeychainItemModifyAttributesAndData(item,None,len(encoded),encoded)
                else:status=lib.SecKeychainAddGenericPassword(None,len(service),service,len(key),key,len(encoded),encoded,None)
            if status!=0:raise CredentialError('Could not save Fabric credentials in the OS credential store.')
        finally:
            if data:lib.SecKeychainItemFreeContent(None,data)
            if item:core.CFRelease(item)

    def _windows(self,value=None,write=False):
        from ctypes import wintypes as w
        class Credential(ctypes.Structure):
            _fields_=[('Flags',w.DWORD),('Type',w.DWORD),('TargetName',w.LPWSTR),('Comment',w.LPWSTR),
                      ('LastWritten',w.FILETIME),('CredentialBlobSize',w.DWORD),('CredentialBlob',ctypes.POINTER(ctypes.c_ubyte)),
                      ('Persist',w.DWORD),('AttributeCount',w.DWORD),('Attributes',ctypes.c_void_p),('TargetAlias',w.LPWSTR),('UserName',w.LPWSTR)]
        lib=ctypes.WinDLL('Advapi32.dll',use_last_error=True)
        lib.CredReadW.argtypes=[w.LPCWSTR,w.DWORD,w.DWORD,ctypes.POINTER(ctypes.POINTER(Credential))];lib.CredReadW.restype=w.BOOL
        lib.CredWriteW.argtypes=[ctypes.POINTER(Credential),w.DWORD];lib.CredWriteW.restype=w.BOOL
        lib.CredDeleteW.argtypes=[w.LPCWSTR,w.DWORD,w.DWORD];lib.CredDeleteW.restype=w.BOOL
        lib.CredFree.argtypes=[ctypes.c_void_p]
        target=self.service+':'+self.key
        if write:
            if value is None:
                if not lib.CredDeleteW(target,1,0) and ctypes.get_last_error()!=1168:raise CredentialError('Could not remove Fabric credentials.')
            else:
                raw=value.encode();blob=(ctypes.c_ubyte*len(raw)).from_buffer_copy(raw)
                record=Credential(Type=1,TargetName=target,CredentialBlobSize=len(raw),CredentialBlob=blob,Persist=2,UserName='Fabric3D')
                if not lib.CredWriteW(ctypes.byref(record),0):raise CredentialError('Could not save Fabric credentials in Windows Credential Manager.')
            return None
        record=ctypes.POINTER(Credential)()
        if not lib.CredReadW(target,1,0,ctypes.byref(record)):
            if ctypes.get_last_error()==1168:return None
            raise CredentialError('Windows Credential Manager is unavailable.')
        try:return ctypes.string_at(record.contents.CredentialBlob,record.contents.CredentialBlobSize).decode()
        finally:lib.CredFree(record)

    def _secret_service(self,value=None,write=False):
        executable=shutil.which('secret-tool')
        if not executable:raise CredentialError('Install a Secret Service credential store and secret-tool to connect Fabric Cloud.')
        args=[executable,'lookup','service',self.service,'account',self.key]
        if write:args=[executable,'clear' if value is None else 'store','--label=Fabric3D account','service',self.service,'account',self.key] if value is not None else [executable,'clear','service',self.service,'account',self.key]
        result=subprocess.run(args,input=value if write and value is not None else None,text=True,capture_output=True,timeout=15)
        if result.returncode:
            if not write and result.returncode==1:return None
            raise CredentialError('The OS Secret Service credential store is unavailable.')
        return result.stdout.rstrip('\n') if not write else None

    def _access(self,*args,**kwargs):
        if sys.platform=='darwin':return self._mac(*args,**kwargs)
        if sys.platform=='win32':return self._windows(*args,**kwargs)
        return self._secret_service(*args,**kwargs)

    def read(self):
        raw=self._access()
        try:
            value=json.loads(raw) if raw else {}
            if not isinstance(value,dict):raise ValueError()
            return value
        except (ValueError,TypeError):raise CredentialError('Fabric credentials are damaged. Sign in again.') from None

    def write(self,value):self._access(json.dumps(value,separators=(',',':')),write=True)
    def delete(self):self._access(None,write=True)

    @contextmanager
    def locked(self):
        """Serialize rotating credentials across threads AND app instances."""
        cache=(Path(os.environ.get('LOCALAPPDATA',str(Path.home()/'AppData/Local'))) if sys.platform=='win32'
               else Path.home()/('Library/Caches' if sys.platform=='darwin' else '.cache'))
        folder=cache/'Fabric3D'/'auth-locks';folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        with LOCK:
            fd=os.open(str(folder/(self.key+'.lock')),os.O_CREAT|os.O_RDWR,0o600)
            try:
                if sys.platform=='win32':
                    import msvcrt
                    if os.fstat(fd).st_size==0:os.write(fd,b'0')
                    os.lseek(fd,0,os.SEEK_SET);msvcrt.locking(fd,msvcrt.LK_LOCK,1)
                else:
                    import fcntl
                    fcntl.flock(fd,fcntl.LOCK_EX)
                try:yield
                finally:
                    if sys.platform=='win32':os.lseek(fd,0,os.SEEK_SET);msvcrt.locking(fd,msvcrt.LK_UNLCK,1)
                    else:fcntl.flock(fd,fcntl.LOCK_UN)
            finally:os.close(fd)
