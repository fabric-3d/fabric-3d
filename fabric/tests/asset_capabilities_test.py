"""Advertise compression only after the installed importer decodes probe data."""
import importlib.util
from pathlib import Path
import struct
import sys
import types
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('asset_capabilities', Path(__file__).parents[2]/'scripts/startup/fabric_ui/asset_capabilities.py')
capabilities = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capabilities)

class AssetCapabilitiesTests(unittest.TestCase):
    def setUp(self):
        capabilities.glb_extensions.cache_clear()
        self.addCleanup(capabilities.glb_extensions.cache_clear)

    def decoder(self, method):
        module = types.ModuleType('io_scene_gltf2.io.imp.gltf2_io_binary_meshopt')
        module.MeshoptDecoder = types.SimpleNamespace(get_buffer_view=method)
        return patch.dict(sys.modules, {module.__name__: module})

    def test_missing_importer_or_library_does_not_advertise_support(self):
        with patch.dict(sys.modules, {'io_scene_gltf2.io.imp.gltf2_io_binary_meshopt': None}):
            self.assertEqual(capabilities.glb_extensions(), ())
        capabilities.glb_extensions.cache_clear()
        with self.decoder(lambda *args: (_ for _ in ()).throw(OSError('missing decoder'))):
            self.assertEqual(capabilities.glb_extensions(), ())

    def test_incorrect_decoder_output_does_not_advertise_support(self):
        with self.decoder(lambda *args: b'wrong'):
            self.assertEqual(capabilities.glb_extensions(), ())

    def test_vertex_and_triangle_decoding_are_checked_then_cached(self):
        calls = []
        def decode(gltf, index):
            mode = gltf.data.buffer_views[index].extensions['EXT_meshopt_compression']['mode']
            calls.append(mode)
            return struct.pack('<9f', 0,0,0,1,0,0,0,1,0) if mode == 'ATTRIBUTES' else struct.pack('<3H', 0,1,2)
        with self.decoder(decode):
            self.assertEqual(capabilities.glb_extensions(), ('EXT_meshopt_compression',))
            self.assertEqual(capabilities.glb_extensions(), ('EXT_meshopt_compression',))
        self.assertEqual(calls, ['ATTRIBUTES', 'TRIANGLES'])

if __name__ == '__main__':unittest.main()
