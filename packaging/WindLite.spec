# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for WindLite (onedir build -> Inno Setup installer).

Build:  python -m PyInstaller --noconfirm --clean packaging/WindLite.spec
"""
from pathlib import Path

ROOT = Path(SPECPATH).resolve().parent
VERSION = "1.0.1"

datas = [
    (str(ROOT / "web"), "web"),
    (str(ROOT / "assets"), "assets"),
]

a = Analysis(
    [str(ROOT / "app.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=[
        "aiohttp.web",
        "backend.macros",
        "pystray._win32",
        "serial.tools.list_ports",
        "PIL.Image",
        "PIL.ImageDraw",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter", "unittest", "pydoc", "pydoc_data", "doctest", "test",
        "distutils", "setuptools", "pip", "lib2to3", "idlelib",
        "sqlite3", "numpy", "pandas",
    ],
    noarchive=False,
    optimize=1,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="WindLite",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,              # windowed: no console window
    disable_windowed_traceback=False,
    icon=str(ROOT / "assets" / "icon.ico"),
    version=str(ROOT / "packaging" / "version_info.txt"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="WindLite",
)
