"""Ultra-light "open a WindLite tab" path.

Imported by app.py *before* aiohttp, asyncio, etc. so that clicking the
shortcut while the server is already running costs only interpreter start-up
(~100-250 ms) instead of the full ~1.5 s import of the aiohttp stack.

Only stdlib modules with cheap imports are used here (socket / os /
subprocess / json), and the /api/ping probe is a raw socket request so
urllib (and its ssl/http chain) never gets imported.
"""
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

STATE_FILE = Path.home() / ".windterm-lite" / "runtime.json"
# keep in sync with app.DEFAULT_PORT: the fallback probe below is what makes
# --quit work when runtime.json was removed (crash, cleanup, smoke test, ...)
DEFAULT_PORT = 11833


def ping(port, timeout=1.2):
    """True when a WindLite server answers /api/ping on 127.0.0.1:port."""
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout) as s:
            s.settimeout(timeout)
            s.sendall(b"GET /api/ping HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
            data = s.recv(4096)
        return b"windlite" in data
    except (OSError, ValueError):
        return False


def running_port():
    """Port of a live instance, or 0."""
    try:
        port = int(json.loads(STATE_FILE.read_text(encoding="utf-8")).get("port", 0))
    except Exception:  # noqa: BLE001
        port = 0
    if port and ping(port):
        return port
    # state file missing / stale (the instance may still be up): the server
    # prefers DEFAULT_PORT, so probe it before giving up
    return DEFAULT_PORT if ping(DEFAULT_PORT, 0.4) else 0


def find_edge():
    for cand in (
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ):
        if Path(cand).exists():
            return cand
    return None


def open_url(url, app_window=False):
    """Open `url` in a browser tab, or in an Edge app window."""
    if os.environ.get("WLITE_NO_WINDOW"):
        print("no-window mode:", url)
        return
    if app_window:
        edge = find_edge()
        if edge:
            subprocess.Popen([
                edge, "--app=%s" % url, "--window-size=1400,900",
                "--user-data-dir=%s" % (Path.home() / ".windterm-lite" / "edge-profile"),
            ])
            return
    # os.startfile hands the URL to the default browser via the shell:
    # much cheaper than importing webbrowser (shutil/subprocess chain).
    try:
        os.startfile(url)  # noqa: S606  (Windows-only project)
    except AttributeError:  # non-Windows fallback
        import webbrowser
        webbrowser.open(url)


def try_handoff(argv, resident=False):
    """If an instance is alive: open the UI and return True (caller exits).

    In resident mode (logon autostart) nothing is opened unless --open is
    passed, so booting the machine does not pop a browser window.
    """
    port = running_port()
    if not port:
        return False
    url = "http://127.0.0.1:%d" % port
    print("WindLite already running at %s" % url)
    if not resident or "--open" in argv:
        open_url(url, app_window="--app" in argv)
    return True


def quit_running(timeout=3.0):
    """Ask a live instance to shut down (used by uninstall / upgrade)."""
    port = running_port()
    if not port:
        return False
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout) as s:
            s.settimeout(timeout)
            s.sendall(b"POST /api/quit HTTP/1.0\r\nHost: 127.0.0.1\r\n"
                      b"Content-Length: 0\r\n\r\n")
            s.recv(256)
    except OSError:
        pass
    for _ in range(int(timeout * 20)):
        if not ping(port, 0.2):
            return True
        time.sleep(0.05)
    return False
