# SPDX-License-Identifier: GPL-2.0-or-later
"""Probe the installed importer on the native main thread before opting in."""
from functools import cache
import struct
from types import SimpleNamespace

@cache
def glb_extensions():
    try:
        from io_scene_gltf2.io.imp.gltf2_io_binary_meshopt import MeshoptDecoder
        probes = (
            ('ATTRIBUTES', 12, 'a00000013c000000ffff013c0000007e7d0000010c000000ff010c0000007e000000000000000000000000000000000000000000000000000000000000000000000000', struct.pack('<9f', 0,0,0,1,0,0,0,1,0)),
            ('TRIANGLES', 2, 'e1f0007687566778a9866589689801690000', struct.pack('<3H', 0,1,2)),
        )
        for mode, stride, encoded, expected in probes:
            raw = bytes.fromhex(encoded)
            view = SimpleNamespace(extensions={'EXT_meshopt_compression': {'buffer':0,'byteLength':len(raw),'byteStride':stride,'count':3,'mode':mode}})
            gltf = SimpleNamespace(data=SimpleNamespace(buffer_views=[view]), buffers={0:raw})
            if bytes(MeshoptDecoder.get_buffer_view(gltf, 0)) != expected:return ()
    except Exception:
        return ()
    return ('EXT_meshopt_compression',)
