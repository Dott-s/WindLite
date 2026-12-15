"""WindLite - a lightweight open-source terminal (WindTerm alternative).

Run:  python app.py          (auto-opens an Edge app window)
      python app.py --browser   (open in default browser instead)
"""
import os
import sys
import time

# startup profiling: set WLITE_PROFILE=<file> to append "ms  event" lines
_PROF_T0 = time.perf_counter()
_PROF_FILE = os.environ.get("WLITE_PROFILE")


def _prof(msg):
    if not _PROF_FILE:
        return
    try:
        with open(_PROF_FILE, "a", encoding="utf-8") as f:
            f.write("%8.1f ms  %s\n" % ((time.perf_counter() - _PROF_T0) * 1000, msg))
    except Exception:  # noqa: BLE001
        pass


_prof("os/sys/time imported")

# Fast path (shortcut double-click while the server is running): open a tab
# and exit before importing asyncio/aiohttp.  Saves ~1.3 s per launch.
if __name__ == "__main__":
    from backend.quickopen import quit_running, try_handoff

    if "--quit" in sys.argv:
        _prof("--quit: asking running instance to exit")
        quit_running()
        raise SystemExit(0)
    # --no-handoff: build/smoke-test launches must not exit just because a
    # live instance answers on the default port
    if "--no-handoff" not in sys.argv and try_handoff(
            sys.argv,
            resident=("--resident" in sys.argv)
            or bool(os.environ.get("WLITE_RESIDENT"))):
        raise SystemExit(0)
    _prof("not running -> starting server")

import asyncio
import json
import socket
import stat
import subprocess
import threading
from pathlib import Path

_prof("stdlib imports done")

import aiohttp
from aiohttp import web

_prof("aiohttp imported")

from backend.macros import MacroStore
from backend.store import SessionStore
from backend.tabs import TabManager
from backend import ai as aimod
from backend import autostart
from backend import tray
from backend import updater
from backend.quickopen import find_edge, open_url

_prof("backend imported")

# pythonw (no-console) has no std streams; guard before anything prints
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")  # noqa: SIM115
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")  # noqa: SIM115

# frozen build: PyInstaller keeps web/ + assets/ in sys._MEIPASS, Nuitka
# standalone puts them next to the exe
if getattr(sys, "frozen", False):
    ROOT = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
elif "__compiled__" in globals():
    ROOT = Path(sys.executable).parent
else:
    ROOT = Path(__file__).parent
WEB = ROOT / "web"
STATE_FILE = Path.home() / ".windterm-lite" / "runtime.json"

# resident mode (tray, started at logon): keep the server alive after the
# window is closed so the next launch only has to open a browser tab.
RESIDENT = ("--resident" in sys.argv) or bool(os.environ.get("WLITE_RESIDENT"))

store = SessionStore()
macro_store = MacroStore()


# --------------------------------------------------------------------------
# helpers

def json_error(msg, status=400):
    return web.json_response({"error": str(msg)}, status=status)


async def body_json(request):
    try:
        return await request.json()
    except Exception as e:  # noqa: BLE001
        raise web.HTTPBadRequest(text="bad json: %s" % e)


def mode_string(mode):
    is_dir = stat.S_ISDIR(mode)
    perms = ""
    for who in ("USR", "GRP", "OTH"):
        for what, ch in (("R", "r"), ("W", "w"), ("X", "x")):
            perms += ch if mode & getattr(stat, "S_I%s%s" % (what, who)) else "-"
    return ("d" if is_dir else "-") + perms


# --------------------------------------------------------------------------
# API: sessions

async def sessions_list(request):
    return web.json_response(store.list())


async def sessions_save(request):
    data = await body_json(request)
    sess = store.save(data)
    return web.json_response(sess)


async def sessions_delete(request):
    store.delete(request.match_info["sid"])
    return web.json_response({"ok": True})


# --------------------------------------------------------------------------
# API: command macros (sidebar 宏命令)

async def macros_list(request):
    return web.json_response(macro_store.list())


async def macros_save(request):
    data = await body_json(request)
    try:
        return web.json_response(macro_store.save(data))
    except ValueError as e:
        return json_error(e)


async def macros_delete(request):
    macro_store.delete(request.match_info["mid"])
    return web.json_response({"ok": True})


# --------------------------------------------------------------------------
# API: connect / tabs

async def connect(request):
    params = await body_json(request)
    kind = params.get("kind", "ssh")
    tm = request.app["tabs"]
    tab = None
    try:
        if kind == "ssh":
            tab = await tm.open_ssh(params)
        elif kind == "local":
            tab = await tm.open_local(params)
        elif kind == "serial":
            tab = await tm.open_serial(params)
        else:
            return json_error("unknown kind: %s" % kind)
    except Exception as e:  # noqa: BLE001
        if tab is not None:
            tab.close()
        return json_error("connect failed: %s" % e, status=502)
    return web.json_response(tab.info())


async def tab_info(request):
    tab = request.app["tabs"].get(int(request.match_info["tid"]))
    if not tab:
        return json_error("no such tab", 404)
    return web.json_response(tab.info())


async def tab_close(request):
    request.app["tabs"].close(int(request.match_info["tid"]))
    if not request.app["tabs"].tabs:
        trim_memory()
    return web.json_response({"ok": True})


async def tab_list(request):
    return web.json_response([t.info() for t in request.app["tabs"].tabs.values()])


async def serial_ports(request):
    from serial.tools import list_ports
    return web.json_response([
        {"port": p.device, "desc": p.description or "", "hwid": p.hwid or ""}
        for p in list_ports.comports()
    ])


def _detect_local_shells():
    shells = [{"id": "powershell", "label": "PowerShell"},
              {"id": "cmd", "label": "CMD"}]
    if any(Path(p).name.lower() == "pwsh.exe" for p in os.environ.get("PATH", "").split(os.pathsep) if p):
        shells.insert(0, {"id": "pwsh", "label": "PowerShell 7"})
    if any(Path(p).name.lower() == "wsl.exe" for p in os.environ.get("PATH", "").split(os.pathsep) if p):
        try:
            r = subprocess.run(["wsl.exe", "-l", "-q"], capture_output=True,
                               timeout=5)
            if r.returncode == 0:
                distros = [d.strip().replace("\x00", "") for d in
                           r.stdout.decode("utf-16-le", "replace").splitlines()
                           if d.strip().replace("\x00", "")]
                if distros:
                    shells.append({"id": "wsl", "label": "WSL: %s" % distros[0]})
        except Exception:  # noqa: BLE001
            pass
    return shells


async def local_shells(request):
    return web.json_response(_detect_local_shells())


# --------------------------------------------------------------------------
# API: terminal websocket

async def tab_ws(request):
    tm = request.app["tabs"]
    tab = tm.get(int(request.match_info["tid"]))
    if not tab:
        raise web.HTTPNotFound(text="no such tab")

    ws = web.WebSocketResponse(autoping=True)
    await ws.prepare(request)
    await tab.attach(ws)
    try:
        if tab.status == "connected":
            await ws.send_json({"type": "ready", "tab": tab.info()})
        elif tab.status == "connecting":
            await ws.send_json({"type": "status", "status": "connecting", "tab": tab.info()})
        elif tab.error:
            # failed before this websocket attached: deliver the reason now
            await ws.send_json({"type": "closed", "error": tab.error, "tab": tab.info()})
    except Exception:  # noqa: BLE001
        tab.websockets.discard(ws)
        return ws

    try:
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                try:
                    ctl = json.loads(msg.data)
                except ValueError:
                    continue
                if ctl.get("type") == "resize":
                    async with tab.write_lock:
                        await asyncio.to_thread(tab.resize, int(ctl["cols"]), int(ctl["rows"]))
            elif msg.type == web.WSMsgType.BINARY:
                async with tab.write_lock:
                    await asyncio.to_thread(tab.write, bytes(msg.data))
            elif msg.type in (web.WSMsgType.CLOSE, web.WSMsgType.CLOSING, web.WSMsgType.ERROR):
                break
    finally:
        tab.websockets.discard(ws)
    return ws


# --------------------------------------------------------------------------
# API: SFTP

def _ssh_tab_or_error(handler):
    async def wrapped(request):
        tm = request.app["tabs"]
        tab = tm.get(int(request.match_info["tid"]))
        if not tab or tab.kind != "ssh":
            return json_error("not an ssh tab", 404)
        if tab.status != "connected":
            # still dialling (or already gone): sftp/monitor have no channel yet
            return json_error("tab is %s" % tab.status, 409)
        return await handler(request, tab)
    return wrapped


def _sftp_list_sync(sftp, path):
    sftp.chdir(path)
    cwd = sftp.normalize(".")
    out = []
    for attr in sftp.listdir_attr(cwd):
        out.append({
            "name": attr.filename,
            "size": attr.st_size,
            "mode": mode_string(attr.st_mode or 0),
            "is_dir": stat.S_ISDIR(attr.st_mode or 0),
            "mtime": int(attr.st_mtime or 0),
        })
    out.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
    return {"cwd": cwd, "entries": out}


@_ssh_tab_or_error
async def sftp_list(request, tab):
    path = request.query.get("path") or "."
    try:
        result = await asyncio.to_thread(tab.sftp_call, _sftp_list_sync, path)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response(result)


@_ssh_tab_or_error
async def sftp_stat(request, tab):
    """Validate/normalize a remote path (used by follow-terminal-directory)."""
    path = request.query.get("path") or "."
    if not path:
        return json_error("empty path")

    def _stat(sftp):
        st = sftp.stat(path)
        return {"path": sftp.normalize(path),
                "is_dir": stat.S_ISDIR(st.st_mode or 0)}
    try:
        result = await asyncio.to_thread(tab.sftp_call, _stat)
    except FileNotFoundError:
        return json_error("路径不存在: %s" % path)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response(result)


# Probe the interactive shell's real cwd via /proc, without touching the
# terminal: walk from the exec channel up to our sshd, then find the
# tty-attached session shell and readlink its /proc/<pid>/cwd.
CWD_PROBE = r"""
P=$$
while [ "$P" -gt 1 ] 2>/dev/null; do
  C=$(cat /proc/$P/comm 2>/dev/null)
  case "$C" in sshd*) break;; esac
  P=$(awk '{print $4}' /proc/$P/stat 2>/dev/null)
  case "$P" in ''|*[!0-9]*) P=1;; esac
done
if [ "$P" -le 1 ] 2>/dev/null; then exit 0; fi
CH=$(ps -eo pid,ppid,tty --no-headers 2>/dev/null | awk -v r="$P" '$2==r && $3!="?" {print $1}' | tail -1)
[ -n "$CH" ] || exit 0
CUR="$CH"
while :; do
  NXT=""
  for k in $(ps -eo pid,ppid,comm --no-headers 2>/dev/null | awk -v p="$CUR" \
      '$2==p && ($3=="bash"||$3=="-bash"||$3=="zsh"||$3=="sh"||$3=="dash"||$3=="ksh"||$3=="fish") {print $1}'); do
    NXT="$k"
  done
  [ -n "$NXT" ] || break
  CUR="$NXT"
done
readlink /proc/$CUR/cwd 2>/dev/null
"""


@_ssh_tab_or_error
async def sftp_cwd(request, tab):
    """Report the interactive shell's current working directory."""
    def _probe():
        stdin, stdout, stderr = tab.client.exec_command(CWD_PROBE, timeout=10)
        stdout.channel.settimeout(10)
        out = stdout.read().decode("utf-8", "replace").strip()
        return out.splitlines()[-1].strip() if out else ""
    try:
        cwd = await asyncio.to_thread(_probe)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    if not cwd.startswith("/"):
        return json_error("无法探测当前目录（不支持的系统？）")
    return web.json_response({"cwd": cwd})


# --------------------------------------------------------------------------
# remote server monitoring (MobaXterm-style bottom bar)

MONITOR_CMD = r'''
echo "ts $(date +%s%3N 2>/dev/null || date +%s000)"
awk '/^cpu /{print "cpu "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9}' /proc/stat 2>/dev/null
awk '/^MemTotal:/{print "mem_total "$2} /^MemAvailable:/{print "mem_avail "$2}
     /^MemFree:/{print "mem_free "$2} /^SwapTotal:/{print "swap_total "$2} /^SwapFree:/{print "swap_free "$2}' /proc/meminfo 2>/dev/null
echo "load $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
echo "uptime $(cut -d. -f1 /proc/uptime 2>/dev/null)"
awk 'NR>2 && $1!="lo:" {gsub(/:/,"",$1); print "net "$1" "$2" "$10}' /proc/net/dev 2>/dev/null
df -kP / 2>/dev/null | awk 'NR==2{print "disk "$2" "$3" "$4}'
. /etc/os-release 2>/dev/null; echo "os ${PRETTY_NAME:-Linux}"
echo "cores $(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 0)"
echo "host $(hostname 2>/dev/null)"
for d in /sys/class/net/*; do
  n=${d##*/}
  [ "$n" = "lo" ] && continue
  s=$(cat "$d/speed" 2>/dev/null)
  [ -n "$s" ] || s=-1
  m=0
  [ -e "$d/master" ] && m=1
  echo "iface $n $s $m"
done
'''

_MON_PREV = {}  # tab id -> previous parsed sample


def _parse_monitor(out):
    d = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        key = parts[0]
        try:
            if key == "cpu":
                d["cpu"] = [int(x) for x in parts[1:9]]
            elif key in ("mem_total", "mem_avail", "mem_free",
                         "swap_total", "swap_free", "uptime", "cores"):
                d[key] = int(parts[1])
            elif key == "ts":
                d["ts"] = int(parts[1])
            elif key == "load":
                d["load"] = [float(x) for x in parts[1:4]]
            elif key == "net":
                d.setdefault("net", {})[parts[1]] = (int(parts[2]), int(parts[3]))
            elif key == "iface":
                name = parts[1]
                try:
                    speed = int(parts[2])
                except ValueError:
                    speed = -1
                d.setdefault("if_speed", {})[name] = speed
                # slaves (bond/team/bridge members) are counted by their
                # master too; keep track so the rate is not summed twice
                if len(parts) > 3 and parts[3] == "1":
                    d.setdefault("net_slaves", set()).add(name)
            elif key == "disk":
                d["disk"] = tuple(int(x) for x in parts[1:4])  # kB total/used/avail
            elif key == "os":
                d["os"] = " ".join(parts[1:])
            elif key == "host":
                d["host"] = " ".join(parts[1:])
        except (ValueError, IndexError):
            pass
    # busybox date has no %N: the "ts" line is then unusable, so fall back to
    # the local clock. Without it the network-rate math below raised KeyError
    # and the whole monitor request returned 500 on BMCs.
    d.setdefault("ts", int(time.time() * 1000))
    return d


@_ssh_tab_or_error
async def tab_monitor(request, tab):
    """One monitoring sample: CPU %, memory, swap, disk, load, net rates."""
    def _run():
        stdin, stdout, stderr = tab.client.exec_command(MONITOR_CMD, timeout=10)
        stdout.channel.settimeout(10)
        return stdout.read().decode("utf-8", "replace")
    try:
        out = await asyncio.to_thread(_run)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    cur = _parse_monitor(out)
    if "cpu" not in cur or "mem_total" not in cur:
        return json_error("无法读取远程系统信息")
    prev = _MON_PREV.get(tab.id)
    _MON_PREV[tab.id] = cur

    # CPU % from /proc/stat jiffy deltas
    cpu_pct = None
    if prev and prev.get("cpu") and cur.get("ts", 0) > prev.get("ts", 0):
        t1, t2 = sum(prev["cpu"]), sum(cur["cpu"])
        i1 = prev["cpu"][3] + prev["cpu"][4]
        i2 = cur["cpu"][3] + cur["cpu"][4]
        if t2 > t1:
            cpu_pct = round(max(0.0, min(100.0, 100.0 * (1 - (i2 - i1) / (t2 - t1)))), 1)

    # network rates from counter deltas
    rx_bps = tx_bps = 0
    link_bps = None
    if prev and prev.get("net") and cur.get("net"):
        dt = max(0.001, (cur["ts"] - prev["ts"]) / 1000.0)
        slaves = cur.get("net_slaves") or set()
        for iface, (rx, tx) in cur["net"].items():
            if iface in slaves:
                continue
            p = prev["net"].get(iface)
            if p and rx >= p[0]:
                rx_bps += (rx - p[0]) / dt
                tx_bps += (tx - p[1]) / dt
    # link capacity (bytes/s) for a fixed, meaningful network bar scale
    cand = [spd * 125000 for name, spd in (cur.get("if_speed") or {}).items()
            if spd > 0 and name not in (cur.get("net_slaves") or set())]
    if cand:
        link_bps = max(cand)

    mt = cur["mem_total"] * 1024
    ma = (cur.get("mem_avail", cur.get("mem_free", 0))) * 1024
    st = cur.get("swap_total", 0) * 1024
    sf = cur.get("swap_free", st // 1024) * 1024
    disk = cur.get("disk")
    res = {
        "host": cur.get("host", ""),
        "os": cur.get("os", ""),
        "cores": cur.get("cores", 0),
        "uptime": cur.get("uptime", 0),
        "cpu_pct": cpu_pct,
        "mem_total": mt, "mem_used": mt - ma,
        "mem_pct": round(100.0 * (mt - ma) / mt, 1) if mt else 0,
        "swap_total": st, "swap_used": st - sf,
        "load": cur.get("load"),
        "net": {"rx": round(rx_bps, 1), "tx": round(tx_bps, 1),
                "link": round(link_bps) if link_bps else None},
        "disk": {"total": disk[0] * 1024, "used": disk[1] * 1024,
                 "pct": round(100.0 * disk[1] / disk[0], 1) if disk and disk[0] else 0}
        if disk else None,
    }
    return web.json_response(res)


@_ssh_tab_or_error
async def sftp_mkdir(request, tab):
    data = await body_json(request)
    try:
        await asyncio.to_thread(
            tab.sftp_call, lambda s: s.mkdir(data["path"]))
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response({"ok": True})


@_ssh_tab_or_error
async def sftp_rm(request, tab):
    data = await body_json(request)
    path = data.get("path", "")
    try:
        def _rm(sftp):
            try:
                sftp.remove(path)
            except IOError:
                _rmtree(sftp, path)

        await asyncio.to_thread(tab.sftp_call, _rm)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response({"ok": True})


def _rmtree(sftp, path):
    for attr in sftp.listdir_attr(path):
        child = path.rstrip("/") + "/" + attr.filename
        if stat.S_ISDIR(attr.st_mode or 0):
            _rmtree(sftp, child)
        else:
            sftp.remove(child)
    sftp.rmdir(path)


@_ssh_tab_or_error
async def sftp_rename(request, tab):
    data = await body_json(request)
    try:
        await asyncio.to_thread(
            tab.sftp_call, lambda s: s.rename(data["from"], data["to"]))
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response({"ok": True})


@_ssh_tab_or_error
async def sftp_upload(request, tab):
    dirpath = request.query.get("dir") or "."
    name = request.query.get("name") or "upload.bin"
    remote = dirpath.rstrip("/") + "/" + name
    # dedicated SFTP channel: concurrent panel ops / other transfers on the
    # shared client would corrupt paramiko's (not thread-safe) sequencing
    try:
        sftp = await asyncio.to_thread(tab.open_sftp_dedicated)
    except Exception as e:  # noqa: BLE001
        return json_error(e)

    def open_remote():
        return sftp.open(remote, "wb")

    try:
        f = await asyncio.to_thread(open_remote)
    except Exception as e:  # noqa: BLE001
        await asyncio.to_thread(sftp.close)
        return json_error(e)
    total = 0
    t0 = time.time()
    aborted = False
    expected = request.content_length or 0
    try:
        while True:
            chunk = await request.content.read(256 * 1024)
            if not chunk:
                break
            await asyncio.to_thread(f.write, chunk)
            total += len(chunk)
    except (ConnectionResetError, ConnectionError, asyncio.CancelledError):
        aborted = True
    finally:
        try:
            await asyncio.to_thread(f.close)
        except Exception:  # noqa: BLE001
            pass
        try:
            await asyncio.to_thread(sftp.close)
        except Exception:  # noqa: BLE001
            pass
    if aborted or (expected and total < expected):
        # client canceled mid-transfer: remove the partial remote file
        try:
            await asyncio.to_thread(tab.sftp_call, lambda s: s.remove(remote))
        except Exception:  # noqa: BLE001
            pass
        return json_error("上传已取消", 499)
    return web.json_response({"ok": True, "bytes": total,
                              "seconds": round(time.time() - t0, 2)})


@_ssh_tab_or_error
async def sftp_download(request, tab):
    path = request.query.get("path")
    if not path:
        return json_error("missing path")
    # dedicated SFTP channel (see sftp_upload)
    try:
        sftp = await asyncio.to_thread(tab.open_sftp_dedicated)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    try:
        st = await asyncio.to_thread(sftp.stat, path)
        if stat.S_ISDIR(st.st_mode or 0):
            await asyncio.to_thread(sftp.close)
            return json_error("is a directory")
        f = await asyncio.to_thread(sftp.open, path, "rb")
    except Exception as e:  # noqa: BLE001
        await asyncio.to_thread(sftp.close)
        return json_error(e, 404)
    resp = web.StreamResponse()
    resp.content_length = st.st_size
    name = path.rsplit("/", 1)[-1]
    resp.headers["Content-Disposition"] = 'attachment; filename="%s"' % name.replace('"', "")
    await resp.prepare(request)
    try:
        while True:
            chunk = await asyncio.to_thread(f.read, 256 * 1024)
            if not chunk:
                break
            await resp.write(chunk)
        await asyncio.to_thread(f.close)
    except Exception:  # noqa: BLE001
        pass
    finally:
        try:
            await asyncio.to_thread(sftp.close)
        except Exception:  # noqa: BLE001
            pass
    return resp


PREVIEW_MAX = 2 * 1024 * 1024          # default cap for in-browser preview
PREVIEW_HARD_MAX = 8 * 1024 * 1024     # upper bound a client may ask for


def _looks_binary(data):
    """Cheap text/binary sniff: NUL byte, or not decodable as utf-8/gbk."""
    if b"\x00" in data:
        return True
    for enc in ("utf-8", "gbk"):
        try:
            data.decode(enc)
            return False
        except UnicodeDecodeError:
            continue
    return True


@_ssh_tab_or_error
async def sftp_read(request, tab):
    """Read a remote file for an in-browser preview.

    Text files are returned as JSON so the SFTP panel can show them on
    double-click without a save dialog; binaries are flagged (`binary`) so the
    UI falls back to a normal download."""
    path = request.query.get("path")
    if not path:
        return json_error("missing path")
    try:
        limit = int(request.query.get("max") or PREVIEW_MAX)
    except ValueError:
        limit = PREVIEW_MAX
    limit = max(1, min(limit, PREVIEW_HARD_MAX))

    def _read(sftp):
        st = sftp.stat(path)
        if stat.S_ISDIR(st.st_mode or 0):
            raise IsADirectoryError("is a directory")
        with sftp.open(path, "rb") as f:
            return st.st_size, f.read(limit)

    try:
        size, data = await asyncio.to_thread(tab.sftp_call, _read)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    name = path.rsplit("/", 1)[-1]
    if _looks_binary(data):
        return web.json_response({"ok": True, "name": name, "size": size,
                                  "binary": True, "text": ""})
    try:
        text = data.decode("utf-8")
        enc = "UTF-8"
    except UnicodeDecodeError:
        text = data.decode("gbk", "replace")
        enc = "GBK"
    return web.json_response({
        "ok": True, "name": name, "size": size,
        "truncated": size > len(data), "binary": False,
        "text": text, "encoding": enc,
    })


# only these codecs may be used when writing back an edited file
WRITE_ENCODINGS = {"UTF-8": "utf-8", "GBK": "gbk", "ASCII": "ascii"}


@_ssh_tab_or_error
async def sftp_write(request, tab):
    """Save edited text back to the remote file (the editor's save button)."""
    data = await body_json(request)
    path = data.get("path") or ""
    if not path:
        return json_error("missing path")
    if not isinstance(data.get("text"), str):
        return json_error("missing text")
    enc = WRITE_ENCODINGS.get(str(data.get("encoding") or "UTF-8").upper())
    if not enc:
        return json_error("unsupported encoding")
    try:
        raw = data["text"].encode(enc)
    except UnicodeEncodeError as e:
        return json_error("内容含有该编码无法表示的字符（%s）" % e)
    eol = data.get("eol")            # keep the file's original line endings
    if eol == "crlf":
        raw = raw.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")

    def _write(sftp):
        with sftp.open(path, "wb") as f:
            f.write(raw)
        return sftp.stat(path)

    try:
        st = await asyncio.to_thread(tab.sftp_call, _write)
    except Exception as e:  # noqa: BLE001
        return json_error(e)
    return web.json_response({"ok": True, "size": st.st_size,
                              "mtime": st.st_mtime})


# --------------------------------------------------------------------------
# API: AI assistant

async def ai_config_get(request):
    return web.json_response(aimod.load_config())


async def ai_config_post(request):
    data = await body_json(request)
    cfg = aimod.save_config(data)
    cfg = dict(cfg)
    return web.json_response(cfg)


async def ai_config_test(request):
    cfg = aimod.load_config()
    if not aimod.config_valid(cfg):
        return web.json_response({"ok": False, "error": "请先配置 API 地址 / Key / 模型"})
    try:
        reply = await aimod.chat_completion(
            cfg, [{"role": "user", "content": "只回复四个字：连接成功"}], timeout=30)
        return web.json_response({"ok": True, "reply": reply[:300]})
    except Exception as e:  # noqa: BLE001
        return web.json_response({"ok": False, "error": str(e)})


async def ai_models(request):
    """Fetch the model list from an OpenAI-compatible gateway."""
    data = await body_json(request)
    base_url = (data.get("base_url") or "").strip().rstrip("/")
    api_key = (data.get("api_key") or "").strip()
    if not base_url or not api_key:
        return json_error("请先填写 API 地址和 Key")
    url = base_url + "/models"
    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(
                    url,
                    headers={"Authorization": "Bearer " + api_key},
                    timeout=aiohttp.ClientTimeout(total=25)) as r:
                text = await r.text()
                if r.status != 200:
                    try:
                        msg = json.loads(text).get("error", {})
                        msg = msg.get("message", text[:200]) if isinstance(msg, dict) else str(msg)
                    except Exception:  # noqa: BLE001
                        msg = text[:200]
                    return json_error("网关返回 %s: %s" % (r.status, msg))
                payload = json.loads(text)
                items = payload.get("data") or payload.get("models") or []
                ids = sorted({m["id"] for m in items
                              if isinstance(m, dict) and m.get("id")})
                return web.json_response({"models": ids[:500]})
    except aiohttp.ClientError as e:
        return json_error("连接失败: %s" % e)
    except ValueError:
        return json_error("网关响应不是 JSON（确认地址以 /v1 结尾？）")


async def agent_exec(tab, cmd):
    """Run a command for the AI agent. Returns (output, exit_code) or raises."""
    if tab is None:
        raise RuntimeError("没有可用的会话标签")
    if tab.kind == "ssh":
        def _exec():
            stdin, stdout, stderr = tab.client.exec_command(cmd, timeout=90)
            stdout.channel.settimeout(90)
            out = stdout.read().decode("utf-8", "replace")
            err = stderr.read().decode("utf-8", "replace")
            code = stdout.channel.recv_exit_status()
            combined = out
            if err:
                combined += ("\n" if out else "") + err
            return combined[:60000], code
        return await asyncio.to_thread(_exec)
    if tab.kind == "local":
        import subprocess
        def _exec():
            r = subprocess.run(cmd, shell=True, capture_output=True, timeout=90)
            out = aimod.decode_bytes(r.stdout)
            err = aimod.decode_bytes(r.stderr)
            combined = out + ("\n" + err if err else "")
            return combined[:60000], r.returncode
        return await asyncio.to_thread(_exec)
    raise RuntimeError("串口会话不支持命令执行")


async def ai_ws(request):
    ws = web.WebSocketResponse(autoping=True)
    await ws.prepare(request)
    history = []          # [{role, content}]
    pending_confirms = {}  # id -> Future(bool)
    stop_flag = False

    async def send(obj):
        try:
            await ws.send_json(obj)
        except Exception:  # noqa: BLE001
            pass

    async def request_confirm(cid, command, explain=None):
        fut = asyncio.get_running_loop().create_future()
        pending_confirms[cid] = fut
        msg = {"type": "confirm", "id": cid, "command": command}
        if explain:
            msg["explain"] = explain
        await send(msg)
        try:
            return await asyncio.wait_for(fut, 300)
        except asyncio.TimeoutError:
            return False
        finally:
            pending_confirms.pop(cid, None)

    async def run_agent(req):
        nonlocal stop_flag
        cfg = aimod.load_config()
        if not aimod.config_valid(cfg):
            await send({"type": "error", "error": "AI 未配置：请在设置中填写 API 地址 / Key / 模型"})
            await send({"type": "done"})
            return

        tab = request.app["tabs"].get(int(req.get("tab_id") or 0))
        user_text = (req.get("text") or "").strip()
        term_ctx = (req.get("term_context") or "").strip()
        if not user_text:
            await send({"type": "error", "error": "消息为空"})
            await send({"type": "done"})
            return

        content = user_text
        if term_ctx:
            content += "\n\n--- 终端最近输出 ---\n" + term_ctx[-6000:]

        history.append({"role": "user", "content": content})

        try:
            messages = [{"role": "system",
                         "content": aimod.AGENT_SYSTEM_PROMPT.format(
                             kind=tab.kind if tab else "none",
                             title=tab.title if tab else "无")}] + history[-24:]

            for _step in range(8):
                if stop_flag:
                    await send({"type": "answer", "text": "⏹ 已按用户要求终止任务。"})
                    break
                await send({"type": "thinking"})
                reply = await aimod.chat_completion(cfg, messages)
                cmd, explain = aimod.parse_command(reply)
                if cmd is None:
                    history.append({"role": "assistant", "content": reply})
                    await send({"type": "answer", "text": reply or "(空响应)"})
                    break

                if cfg.get("confirm", True):
                    allowed = await request_confirm("c%d" % _step, cmd, explain)
                    if stop_flag:
                        await send({"type": "answer", "text": "⏹ 已终止任务。"})
                        break
                    if not allowed:
                        messages.append({"role": "assistant", "content": reply})
                        messages.append({"role": "user",
                                         "content": "（用户拒绝执行该命令。请解释原因，或换一种方案；不需要命令时直接给出最终回答。）"})
                        await send({"type": "cmd_skip", "id": "c%d" % _step,
                                    "command": cmd, "explain": explain or ""})
                        continue

                cmd_msg = {"type": "cmd", "id": "c%d" % _step, "command": cmd}
                if explain:
                    cmd_msg["explain"] = explain
                await send(cmd_msg)
                try:
                    output, code = await agent_exec(tab, cmd)
                    await send({"type": "cmd_output", "id": "c%d" % _step,
                                "output": output[:12000], "code": code})
                except Exception as e:  # noqa: BLE001
                    output, code = "执行失败: %s" % e, -1
                    await send({"type": "cmd_output", "id": "c%d" % _step,
                                "output": str(output), "code": code})
                messages.append({"role": "assistant", "content": reply})
                messages.append({"role": "user",
                                 "content": "命令输出（退出码 %s，已截断）：\n%s" % (code, output[:9000])})
            else:
                await send({"type": "answer", "text": "（达到最大步数限制，任务暂停。可以继续发送消息让它接着做。）"})
                history.append({"role": "assistant", "content": "(达到步数上限)"})
        except asyncio.CancelledError:
            await send({"type": "answer", "text": "⏹ 已打断。"})
            raise
        except Exception as e:  # noqa: BLE001
            await send({"type": "error", "error": str(e)})
        finally:
            await send({"type": "done"})

    task = None
    try:
        async for msg in ws:
            if msg.type != web.WSMsgType.TEXT:
                break
            try:
                req = json.loads(msg.data)
            except ValueError:
                continue
            action = req.get("action")
            if action == "chat":
                if task and not task.done():
                    await send({"type": "error", "error": "上一个任务还在进行中…"})
                    continue
                stop_flag = False
                task = asyncio.ensure_future(run_agent(req))
            elif action == "confirm":
                fut = pending_confirms.get(req.get("id"))
                if fut and not fut.done():
                    fut.set_result(bool(req.get("allow")))
            elif action == "stop":
                stop_flag = True
                # cancel the in-flight agent task: aborts a running API
                # request / command wait immediately instead of waiting
                # for the current step to finish
                if task and not task.done():
                    task.cancel()
                fut = pending_confirms.get(req.get("id"))
                if fut and not fut.done():
                    fut.set_result(False)
            elif action == "clear":
                history.clear()
                await send({"type": "cleared"})
    finally:
        stop_flag = True
        for fut in pending_confirms.values():
            if not fut.done():
                fut.set_result(False)
        if task and not task.done():
            task.cancel()
    return ws


# --------------------------------------------------------------------------
# app keepalive websocket: when the UI window closes (and stays closed for a
# while), the server exits so no SSH sessions are left dangling.

app_wss = set()


async def app_ws(request):
    ws = web.WebSocketResponse(autoping=True, heartbeat=20)
    await ws.prepare(request)
    app_wss.add(ws)
    try:
        async for msg in ws:
            if msg.type in (web.WSMsgType.CLOSE, web.WSMsgType.CLOSING, web.WSMsgType.ERROR):
                break
    finally:
        app_wss.discard(ws)
    return ws


def _write_state(port):
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(
            json.dumps({"port": port, "pid": os.getpid()}), encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass


def _clear_state():
    try:
        if STATE_FILE.exists():
            STATE_FILE.unlink()
    except Exception:  # noqa: BLE001
        pass


def trim_memory():
    """Release memory pages back to the OS (visible in Task Manager)."""
    try:
        import gc
        gc.collect()
        if os.name == "nt":
            import ctypes
            k = ctypes.WinDLL("kernel32", use_last_error=True)
            ps = ctypes.WinDLL("psapi", use_last_error=True)
            k.GetCurrentProcess.restype = ctypes.c_void_p
            ps.EmptyWorkingSet.argtypes = [ctypes.c_void_p]
            ps.EmptyWorkingSet.restype = ctypes.c_int
            ps.EmptyWorkingSet(k.GetCurrentProcess())
    except Exception:  # noqa: BLE001
        pass


def shutdown():
    """Unified exit: clear state file + tray icon, then die."""
    _clear_state()
    tray.stop()
    os._exit(0)


async def api_quit(request):
    """Ask the server to exit (used by uninstall / upgrade / --quit)."""
    asyncio.get_running_loop().call_later(0.05, shutdown)
    return web.json_response({"ok": True})


async def autostart_get(request):
    """Whether WindLite starts (resident) at Windows logon."""
    return web.json_response(autostart.status())


async def autostart_post(request):
    """Turn the logon autostart entry on/off."""
    data = await body_json(request)
    try:
        return web.json_response(autostart.set_enabled(bool(data.get("enabled"))))
    except OSError as e:  # noqa: BLE001
        return json_error("写入启动项失败: %s" % e, 500)


async def update_check(request):
    """Check GitHub / Gitee Releases for a newer WindLite version."""
    force = request.query.get("force", "") in ("1", "true", "yes")
    return web.json_response(await updater.check_update(force=force))


async def update_install(request):
    """One-click update: speed-test sources, download the fastest and install."""
    res = updater.start_install()
    if not res.get("ok"):
        return json_error(res.get("error") or "无法开始更新", status=res.get("status", 400))
    return web.json_response(res)


async def update_install_status(request):
    return web.json_response(updater.install_status())


async def watchdog(app):
    start = time.time()
    idle_since = None
    while True:
        await asyncio.sleep(5)
        tabs = app["tabs"].tabs
        attached = bool(app_wss) or any(t.websockets for t in tabs.values())
        if attached:
            idle_since = None
            continue
        # idle: trim working set so the tray app stays light in Task Manager
        if idle_since is None:
            trim_memory()
            idle_since = time.time()
        elif not RESIDENT and time.time() - idle_since > 15 and time.time() - start > 30:
            print("UI closed, exiting.")
            shutdown()


# --------------------------------------------------------------------------
# app bootstrap

def pick_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


DEFAULT_PORT = 11833


def try_port(preferred):
    """Use the preferred fixed port so browser tabs survive restarts;
    fall back to a random port when it is taken."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(("127.0.0.1", preferred))
        s.close()
        return preferred
    except OSError:
        return pick_port()


def _http_ping(port, timeout=1.5):
    """Cheap local probe (raw socket, no urllib import)."""
    from backend.quickopen import ping
    return ping(port, timeout)


def wait_ready(port, timeout=20.0):
    """Block until the local server answers /api/ping (poll every 25 ms)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _http_ping(port, timeout=0.3):
            return True
        time.sleep(0.025)
    return False


def detect_running():
    """Return the port of an already running WindLite instance, else 0."""
    try:
        d = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        p = int(d.get("port", 0))
    except Exception:  # noqa: BLE001
        return 0
    return p if (p and _http_ping(p)) else 0


def find_edge():  # backwards-compatible alias
    from backend.quickopen import find_edge as _fe
    return _fe()


def open_window(url, prefer_app=False):
    open_url(url, prefer_app)


async def on_startup(app):
    app["tabs"].loop = asyncio.get_running_loop()
    asyncio.get_running_loop().create_task(watchdog(app))
    _prof("on_startup")

    async def _trim_later():
        await asyncio.sleep(12)   # after browser page load settles
        trim_memory()

    asyncio.get_running_loop().create_task(_trim_later())


# Serve index.html with cache-busting version stamps on every asset URL:
# any change to js/css/vendor files changes the version, so the browser can
# never keep running a stale app.js after an update.
import hashlib
import re as _re

_ASSET_URL_RE = _re.compile(r'(src|href)="(/(?:js|css|vendor)/[^"?]+)"')
_index_cache = {"key": None, "body": ""}


def _asset_version():
    h = hashlib.md5()
    for p in sorted((WEB / "js").glob("*")) + \
            sorted((WEB / "css").glob("*")) + sorted((WEB / "vendor").glob("*")):
        if p.is_file():
            h.update(("%s:%d" % (p.name, p.stat().st_mtime)).encode())
    return h.hexdigest()[:8]


async def index(request):
    p = WEB / "index.html"
    try:
        key = (p.stat().st_mtime, _asset_version())
    except OSError:
        return web.FileResponse(p)
    if _index_cache["key"] != key:
        body = p.read_text(encoding="utf-8")
        v = key[1]
        body = _ASSET_URL_RE.sub(
            lambda m: '%s="%s?v=%s"' % (m.group(1), m.group(2), v), body)
        _index_cache["key"] = key
        _index_cache["body"] = body
    resp = web.Response(text=_index_cache["body"], content_type="text/html")
    resp.headers["Cache-Control"] = "no-store"
    return resp


def make_app(port):
    @web.middleware
    async def _no_cache_mw(request, handler):
        """Always revalidate app pages/assets so UI updates show up
        immediately (the browser would otherwise serve a stale cached
        app.js after every restart)."""
        resp = await handler(request)
        if (request.path == "/" or request.path.startswith(
                ("/js/", "/css/", "/vendor/", "/standby"))):
            resp.headers["Cache-Control"] = "no-cache"
        return resp

    app = web.Application(client_max_size=1024 ** 3,  # 1GB uploads
                          middlewares=[_no_cache_mw])
    app["tabs"] = TabManager()
    app.router.add_get("/", index)
    app.router.add_static("/css/", WEB / "css")
    app.router.add_static("/js/", WEB / "js")
    app.router.add_static("/vendor/", WEB / "vendor")

    app.router.add_get("/api/ping", lambda r: web.json_response({"app": "windlite"}))
    app.router.add_post("/api/quit", api_quit)
    app.router.add_get("/api/autostart", autostart_get)
    app.router.add_post("/api/autostart", autostart_post)
    app.router.add_get("/api/version", lambda r: web.json_response({"version": updater.APP_VERSION}))
    app.router.add_get("/api/update/check", update_check)
    app.router.add_post("/api/update/install", update_install)
    app.router.add_get("/api/update/install/status", update_install_status)
    app.router.add_get("/standby.html", lambda r: web.FileResponse(WEB / "standby.html"))
    app.router.add_get("/favicon.ico", lambda r: web.FileResponse(ROOT / "assets" / "icon.ico"))
    app.router.add_get("/api/sessions", sessions_list)
    app.router.add_post("/api/sessions", sessions_save)
    app.router.add_delete("/api/sessions/{sid}", sessions_delete)
    app.router.add_get("/api/macros", macros_list)
    app.router.add_post("/api/macros", macros_save)
    app.router.add_delete("/api/macros/{mid}", macros_delete)

    app.router.add_post("/api/connect", connect)
    app.router.add_get("/api/tabs", tab_list)
    app.router.add_get("/api/tabs/{tid}", tab_info)
    app.router.add_delete("/api/tabs/{tid}", tab_close)
    app.router.add_get("/api/serial/ports", serial_ports)
    app.router.add_get("/api/local/shells", local_shells)

    app.router.add_get("/ws/tab/{tid}", tab_ws)
    app.router.add_get("/ws/app", app_ws)
    app.router.add_get("/ws/ai", ai_ws)

    app.router.add_get("/api/ai/config", ai_config_get)
    app.router.add_post("/api/ai/config", ai_config_post)
    app.router.add_post("/api/ai/test", ai_config_test)
    app.router.add_post("/api/ai/models", ai_models)

    app.router.add_get("/api/tabs/{tid}/sftp/list", sftp_list)
    app.router.add_get("/api/tabs/{tid}/sftp/stat", sftp_stat)
    app.router.add_get("/api/tabs/{tid}/sftp/cwd", sftp_cwd)
    app.router.add_get("/api/tabs/{tid}/monitor", tab_monitor)
    app.router.add_post("/api/tabs/{tid}/sftp/mkdir", sftp_mkdir)
    app.router.add_post("/api/tabs/{tid}/sftp/rm", sftp_rm)
    app.router.add_post("/api/tabs/{tid}/sftp/rename", sftp_rename)
    app.router.add_post("/api/tabs/{tid}/sftp/upload", sftp_upload)
    app.router.add_get("/api/tabs/{tid}/sftp/download", sftp_download)
    app.router.add_get("/api/tabs/{tid}/sftp/read", sftp_read)
    app.router.add_post("/api/tabs/{tid}/sftp/write", sftp_write)
    return app


async def on_cleanup(app):
    app["tabs"].close_all()
    _clear_state()
    tray.stop()


def main():
    _prof("main() enter")
    # single instance: if WindLite is already running, just open a tab
    existing = detect_running()
    _prof("detect_running -> %s" % existing)
    if existing:
        url = "http://127.0.0.1:%d" % existing
        print("WindLite already running at %s" % url)
        if not RESIDENT or "--open" in sys.argv:
            open_window(url, prefer_app="--app" in sys.argv)
        return
    port = try_port(DEFAULT_PORT)
    use_app_window = "--app" in sys.argv   # default: open in the default browser
    app = make_app(port)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    url = "http://127.0.0.1:%d" % port
    print("WindLite running at %s" % url)
    _write_state(port)
    _prof("make_app ready, state written")

    def _tray_later():
        # tray needs pystray + Pillow (slow imports): keep it off the
        # critical path so the HTTP server is ready sooner
        if os.environ.get("WLITE_NO_TRAY"):
            return
        try:
            tray.start(url, on_quit=shutdown)
        except Exception as e:  # noqa: BLE001
            print("tray failed:", e)

    threading.Thread(target=_tray_later, daemon=True).start()

    def _open():
        # resident (logon autostart) launches stay quiet unless --open
        if RESIDENT and "--open" not in sys.argv:
            return
        # open as soon as the server answers instead of a fixed sleep
        if not wait_ready(port):
            print("server did not become ready in time")
            return
        _prof("server ready, opening window")
        try:
            open_window(url, prefer_app=use_app_window)
        except Exception as e:  # noqa: BLE001
            print("window open failed:", e)
        _prof("window launch issued")

    threading.Thread(target=_open, daemon=True).start()
    web.run_app(app, host="127.0.0.1", port=port, print=None,
                access_log=None, shutdown_timeout=1)


if __name__ == "__main__":
    main()
