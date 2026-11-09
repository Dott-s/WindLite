"""System tray icon (Windows) — indicates the server is running.

Uses pystray + Pillow; degrades to a no-op when unavailable so the
server keeps working on any platform.
"""
import os

_tray = None


def _make_image():
    from PIL import Image, ImageDraw
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2, 2, 62, 62], radius=13, fill=(61, 139, 253, 255))
    # terminal prompt "> _"
    d.line([(15, 19), (30, 32), (15, 45)], fill=(255, 255, 255, 255),
           width=6, joint="curve")
    d.line([(35, 45), (50, 45)], fill=(255, 255, 255, 255), width=6)
    return img


def make_icon_file(path):
    """Write a multi-size .ico for the desktop shortcut."""
    img = _make_image().resize((256, 256))
    img.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48),
                          (64, 64), (128, 128), (256, 256)])


def start(url, on_quit=None):
    """Show the tray icon; returns the icon object or None."""
    global _tray
    if _tray is not None:
        return _tray
    try:
        import pystray
    except ImportError:
        return None

    def _open(icon, item):
        import webbrowser
        webbrowser.open(url)

    def _quit(icon, item):
        stop()
        if on_quit:
            on_quit()
        else:
            os._exit(0)

    menu = pystray.Menu(
        pystray.MenuItem("打开 WindLite", _open, default=True),
        pystray.MenuItem("退出", _quit),
    )
    _tray = pystray.Icon("WindLite", _make_image(), "WindLite 运行中", menu)
    try:
        _tray.run_detached()
    except Exception:  # noqa: BLE001
        _tray = None
    return _tray


def stop():
    global _tray
    if _tray is not None:
        try:
            _tray.stop()
        except Exception:  # noqa: BLE001
            pass
        _tray = None
