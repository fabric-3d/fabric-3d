# SPDX-License-Identifier: GPL-2.0-or-later
"""Public Cloud task transport journal. Contains no planning or agent policy."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import tempfile
import time


def process_alive(pid):
    if not pid:return True  # Older journals rely on lease expiration.
    if os.name=='nt':
        import ctypes
        from ctypes import wintypes
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];kernel.OpenProcess.restype=wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes=[wintypes.HANDLE]
        handle=kernel.OpenProcess(0x1000,False,pid)
        if not handle:return ctypes.get_last_error()!=87
        try:
            code=wintypes.DWORD()
            return not kernel.GetExitCodeProcess(handle,ctypes.byref(code)) or code.value==259
        finally:kernel.CloseHandle(handle)
    try:os.kill(pid,0);return True
    except ProcessLookupError:return False
    except PermissionError:return True


def lease_active(record):
    return bool(record['lease'] and record['lease_until']>time.time() and process_alive(record.get('lease_pid')))


class Journal:
    def __init__(self,root,url,owner):
        from .cloud_origin import credential_origin
        if not isinstance(owner,str) or not owner:raise ValueError('Cloud task recovery requires an authenticated account.')
        self.root=Path(root)/'cloud-tasks';self.root.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.path=self.root/'transport.sqlite3';self.owner=owner
        self.server=hashlib.sha256(credential_origin(url).encode()).hexdigest();self.lease=secrets.token_hex(24)
        with self.db() as db:
            db.executescript('''
            CREATE TABLE IF NOT EXISTS sessions(server TEXT NOT NULL,owner TEXT NOT NULL,scene TEXT NOT NULL,
                id TEXT,create_key TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,
                stop_pending INTEGER NOT NULL DEFAULT 0,delivered INTEGER NOT NULL DEFAULT 0,lease TEXT,lease_until REAL NOT NULL DEFAULT 0,
                PRIMARY KEY(server,owner,scene));
            CREATE TABLE IF NOT EXISTS receipts(server TEXT NOT NULL,owner TEXT NOT NULL,session TEXT NOT NULL,
                operation TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,file TEXT,
                PRIMARY KEY(server,owner,session,operation));
            ''')
            if 'delivered' not in {row[1] for row in db.execute('PRAGMA table_info(sessions)')}:db.execute('ALTER TABLE sessions ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0')
            if 'lease_pid' not in {row[1] for row in db.execute('PRAGMA table_info(sessions)')}:db.execute('ALTER TABLE sessions ADD COLUMN lease_pid INTEGER')
            if 'revision' not in {row[1] for row in db.execute('PRAGMA table_info(sessions)')}:db.execute('ALTER TABLE sessions ADD COLUMN revision TEXT')
        self.path.chmod(0o600)

    @contextmanager
    def db(self):
        db=sqlite3.connect(self.path,timeout=10);db.row_factory=sqlite3.Row
        try:
            db.execute('PRAGMA journal_mode=WAL');db.execute('BEGIN IMMEDIATE')
            yield db;db.commit()
        except BaseException:db.rollback();raise
        finally:db.close()

    def current(self,scene):
        with self.db() as db:
            row=db.execute('SELECT * FROM sessions WHERE server=? AND owner=? AND scene=?',(self.server,self.owner,scene)).fetchone()
        return dict(row) if row else None

    def prepare(self,scene,body):
        with self.db() as db:
            previous=db.execute('SELECT state FROM sessions WHERE server=? AND owner=? AND scene=?',(self.server,self.owner,scene)).fetchone()
            if previous and previous['state'] not in {'complete','cancelled','failed'}:raise RuntimeError('A saved Cloud task exists. Resume or stop it before starting another request.')
            db.execute('INSERT OR REPLACE INTO sessions(server,owner,scene,id,create_key,body,state) VALUES (?,?,?,?,?,?,?)',
                (self.server,self.owner,scene,None,secrets.token_hex(24),json.dumps(body,allow_nan=False),'creating'))
        return self.current(scene)

    def claim(self,scene):
        with self.db() as db:
            row=db.execute('SELECT lease,lease_until,lease_pid FROM sessions WHERE server=? AND owner=? AND scene=?',(self.server,self.owner,scene)).fetchone()
            if not row:raise RuntimeError('Saved Cloud task not found.')
            if row['lease']!=self.lease and lease_active(dict(row)):raise RuntimeError('This Cloud task is already connected in another Fabric3D instance.')
            db.execute('UPDATE sessions SET lease=?,lease_until=?,lease_pid=? WHERE server=? AND owner=? AND scene=?',
                (self.lease,time.time()+90,os.getpid(),self.server,self.owner,scene))

    def save(self,scene,**fields):
        if not fields or set(fields)-{'id','state','cursor','stop_pending','delivered','revision'}:raise ValueError('Invalid task transport fields.')
        with self.db() as db:
            row=db.execute('SELECT lease,lease_until FROM sessions WHERE server=? AND owner=? AND scene=?',(self.server,self.owner,scene)).fetchone()
            if not row or row['lease']!=self.lease or row['lease_until']<time.time():raise RuntimeError('Cloud task transport lease was lost.')
            db.execute('UPDATE sessions SET '+','.join(name+'=?' for name in fields)+',lease_until=? WHERE server=? AND owner=? AND scene=?',
                (*fields.values(),time.time()+90,self.server,self.owner,scene))

    def release(self,scene):
        with self.db() as db:db.execute('UPDATE sessions SET lease=NULL,lease_until=0 WHERE server=? AND owner=? AND scene=? AND lease=?',(self.server,self.owner,scene,self.lease))

    def acknowledge(self,scene,session):
        with self.db() as db:db.execute("UPDATE sessions SET delivered=1 WHERE server=? AND owner=? AND scene=? AND id=? AND state IN ('complete','cancelled')",(self.server,self.owner,scene,session))

    def signal_stop(self,scene):
        with self.db() as db:db.execute("UPDATE sessions SET stop_pending=1,state='stop_pending' WHERE server=? AND owner=? AND scene=?",(self.server,self.owner,scene))

    def stop_acknowledged(self,scene):
        with self.db() as db:db.execute("UPDATE sessions SET stop_pending=0,state='cancelled',delivered=1 WHERE server=? AND owner=? AND scene=?",(self.server,self.owner,scene))

    def receipt(self,session,operation,digest):
        with self.db() as db:
            row=db.execute('SELECT * FROM receipts WHERE server=? AND owner=? AND session=? AND operation=?',(self.server,self.owner,session,operation)).fetchone()
            if row:
                if row['fingerprint']!=digest:raise RuntimeError('A replayed native request contains different arguments.')
                if row['state']!='succeeded' or not row['file'] or not (self.root/row['file']).is_file():
                    return {'error':{'code':'ambiguous_native_operation','message':'This action was interrupted. Its saved scene must be inspected; it was not repeated.'}}
                with (self.root/row['file']).open() as stream:return json.load(stream)
            db.execute('INSERT INTO receipts(server,owner,session,operation,fingerprint,state) VALUES (?,?,?,?,?,?)',
                (self.server,self.owner,session,operation,digest,'intent'))
        return None

    def finish_receipt(self,session,operation,result):
        identity=hashlib.sha256((self.server+'\0'+self.owner+'\0'+session+'\0'+operation).encode()).hexdigest()+'.json'
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=self.root,prefix='receipt-',delete=False) as stream:
                temporary=Path(stream.name);json.dump(result,stream,allow_nan=False,separators=(',',':'));stream.flush();os.fsync(stream.fileno())
            os.replace(temporary,self.root/identity)
            with self.db() as db:
                db.execute("UPDATE receipts SET state='succeeded',file=? WHERE server=? AND owner=? AND session=? AND operation=?",
                    (identity,self.server,self.owner,session,operation))
                payload=result.get('result');revision=payload.get('revision') if isinstance(payload,dict) else None
                if isinstance(revision,str):db.execute('UPDATE sessions SET revision=? WHERE server=? AND owner=? AND id=?',(revision,self.server,self.owner,session))
        finally:
            if temporary:temporary.unlink(missing_ok=True)

    def discard_receipt_bodies(self,session):
        with self.db() as db:
            rows=db.execute('SELECT file FROM receipts WHERE server=? AND owner=? AND session=?',(self.server,self.owner,session)).fetchall()
        for row in rows:
            if row['file'] and Path(row['file']).name==row['file']:(self.root/row['file']).unlink(missing_ok=True)
