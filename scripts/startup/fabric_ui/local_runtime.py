# SPDX-License-Identifier: GPL-2.0-or-later
"""Locate Fabric's shipped Python, independent of shell PATH or system Python."""
from pathlib import Path
import os
import sys


def python_executable(resource_root=None):
    root=Path(resource_root) if resource_root is not None else Path(__file__).resolve().parents[3]
    names=['python.exe',f'python{sys.version_info.major}.{sys.version_info.minor}','python3']
    for name in names:
        path=root/'python/bin'/name
        if path.is_file() and os.access(path,os.X_OK):return str(path)
    # Portable source tests and development tools run under their own interpreter.
    # An installed release never substitutes a system Python for missing resources.
    if resource_root is None and (root/'source/blender').is_dir() and (root/'CMakeLists.txt').is_file():return sys.executable
    raise RuntimeError('Fabric3D’s bundled Python is missing. Reinstall Fabric3D to restore local agent tools.')


def mcp_command(config):
    return {'command':python_executable(),'args':['-I','-u',str(Path(__file__).with_name('local_mcp.py')),str(config)]}
