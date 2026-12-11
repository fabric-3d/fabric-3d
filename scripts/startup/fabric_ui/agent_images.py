# SPDX-License-Identifier: GPL-2.0-or-later
"""Small inspection images for agents; original assets never change."""
import base64
import hashlib
from pathlib import Path
import os
import struct
import tempfile
import threading

MAX_EDGE = 1024
MAX_BYTES = 180_000
TURN_BYTES = 4 * 1024 * 1024
_ENCODE_LOCK = threading.Lock()


def preview(raw, folder):
    from .image_sources import image_mime
    mime = image_mime(raw)
    folder = Path(folder);folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    digest = hashlib.sha256(raw).hexdigest()
    # Small PNG fixtures and icons need no codec import or recompression.
    if mime == 'image/png' and len(raw) <= MAX_BYTES and len(raw) >= 24:
        w, h = struct.unpack('>II', raw[16:24])
        if 0 < w <= MAX_EDGE and 0 < h <= MAX_EDGE:return raw, mime
    target = folder / ('preview-v1-' + digest + '.jpg')
    with _ENCODE_LOCK:
        if target.is_file() and target.stat().st_size <= MAX_BYTES:
            data = target.read_bytes()
            if image_mime(data) == 'image/jpeg':return data, 'image/jpeg'
        # OpenImageIO ships with Blender's Python on supported platforms. It
        # works on this worker thread, without bpy or the GUI/main-thread queue.
        import OpenImageIO as oiio
        with tempfile.TemporaryDirectory(prefix='encode-', dir=folder) as temp:
            source = Path(temp) / ('source' + {'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp'}[mime])
            source.write_bytes(raw)
            image = oiio.ImageBuf(str(source));spec = image.spec()
            if spec.width <= 0 or spec.height <= 0 or spec.width * spec.height > 32_000_000:
                raise ValueError('Image dimensions exceed the agent inspection limit. The original is still available for upload.')
            for edge in [MAX_EDGE, 768, 512, 384]:
                scale = min(1, edge / max(spec.width, spec.height))
                width, height = max(1, round(spec.width * scale)), max(1, round(spec.height * scale))
                small = oiio.ImageBufAlgo.resize(image, roi=oiio.ROI(0,width,0,height,0,1,0,spec.nchannels), nthreads=2)
                if spec.alpha_channel >= 0:
                    background = oiio.ImageBufAlgo.fill((0.9,0.9,0.9,1.0), roi=small.roi, nthreads=2)
                    small = oiio.ImageBufAlgo.over(small, background, nthreads=2)
                channels = (0,1,2) if spec.nchannels >= 3 else (0,0,0)
                small = oiio.ImageBufAlgo.channels(small, channels, nthreads=2)
                small.specmod().attribute('CompressionQuality', 75)
                output = Path(temp) / 'preview.jpg'
                if not small.write(str(output), oiio.UINT8):raise ValueError('Could not encode the agent inspection preview.')
                if output.stat().st_size <= MAX_BYTES:
                    os.chmod(output, 0o600);os.replace(output, target)
                    return target.read_bytes(), 'image/jpeg'
    raise ValueError('Could not fit image into the agent inspection budget. The original is preserved.')


class AgentImages:
    def __init__(self, folder):
        self.folder = folder
        self.seen = set()
        self.bytes = 0
        self.lock = threading.Lock()

    def content(self, raw, name='Image'):
        digest = hashlib.sha256(raw).hexdigest()
        with self.lock:
            if digest in self.seen:return [{'type':'text','text':name + ': already inspected in this request; the original is preserved.'}]
            data, mime = preview(raw, self.folder)
            encoded = base64.b64encode(data).decode()
            if self.bytes + len(encoded) > TURN_BYTES:
                return [{'type':'text','text':name + ': image inspection budget reached. Original preserved; inspect fewer images in a follow-up request.'}]
            self.seen.add(digest);self.bytes += len(encoded)
            return [{'type':'image','mimeType':mime,'data':encoded}]
