"""Update checker + one-click updater for GitHub / Gitee Releases."""
import asyncio
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

APP_VERSION = "1.0.1"

REPOS = {
    "github": {
        "label": "GitHub",
        "api": "https://api.github.com/repos/Dott-s/WindLite/releases?per_page=10",
        "web": "https://github.com/Dott-s/WindLite/releases",
    },
    "gitee": {
        "label": "Gitee",
        "api": "https://gitee.com/api/v5/repos/deng-xingxin/wind-lite/releases?per_page=10",
        "web": "https://gitee.com/deng-xingxin/wind-lite/releases",
    },
}

_CACHE = {"ts": 0.0, "data": None}
_CACHE_TTL = 300.0

_SPEED_SAMPLE = 256 * 1024       # bytes sampled per source for the speed test
_SPEED_TIMEOUT = 6.0             # seconds cap for one source probe
_SPEED_MIN_TIME = 0.001

_INSTALL_LOCK = threading.Lock()
_INSTALL_STATE = {
    "ok": True,
    "phase": "idle",             # idle | checking | testing | downloading | installing | error
    "message": "",
    "tag": "",
    "source": "",
    "source_label": "",
    "url": "",
    "bytes": 0,
    "total": 0,
    "speed": 0.0,
    "tests": [],
    "error": "",
    "started_at": 0.0,
    "updated_at": 0.0,
}
_ACTIVE_PHASES = ("checking", "testing", "downloading", "installing")


def _parse_version(tag):
    """Return a comparable tuple from tags like v1.2.3 / 1.2 / 1.2.3-beta."""
    if not tag:
        return None
    m = re.search(r"(\d+)(?:\.(\d+))?(?:\.(\d+))?", str(tag))
    if not m:
        return None
    return tuple(int(x or 0) for x in m.groups())


def _is_prerelease(rel):
    if rel.get("prerelease") or rel.get("draft"):
        return True
    tag = str(rel.get("tag_name") or "").lower()
    return any(x in tag for x in ("alpha", "beta", "rc", "pre"))


def _clean_release(source, rel):
    tag = str(rel.get("tag_name") or rel.get("name") or "").strip()
    ver = _parse_version(tag)
    if not ver:
        return None
    assets = []
    for a in rel.get("assets") or []:
        url = a.get("browser_download_url") or a.get("url") or ""
        if not url:
            continue
        assets.append({
            "name": a.get("name") or url.rsplit("/", 1)[-1],
            "url": url,
            "size": a.get("size") or 0,
        })
    info = REPOS[source]
    return {
        "source": source,
        "source_label": info["label"],
        "tag": tag,
        "version": ver,
        "name": rel.get("name") or tag,
        "notes": rel.get("body") or "",
        "url": rel.get("html_url") or info["web"],
        "published_at": rel.get("published_at") or rel.get("created_at") or "",
        "assets": assets,
    }


def _fetch_json(url, headers):
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=10) as resp:
        if resp.status != 200:
            raise RuntimeError("API HTTP %s" % resp.status)
        raw = resp.read()
    return json.loads(raw.decode("utf-8", "replace"))


def _fetch_source_sync(source):
    info = REPOS[source]
    headers = {
        "Accept": "application/vnd.github+json" if source == "github" else "application/json",
        "User-Agent": "WindLite-Updater/" + APP_VERSION,
    }
    data = _fetch_json(info["api"], headers)
    if not isinstance(data, list):
        raise RuntimeError("%s API returned non-list" % info["label"])
    releases = []
    for rel in data:
        if not isinstance(rel, dict) or _is_prerelease(rel):
            continue
        clean = _clean_release(source, rel)
        if clean:
            releases.append(clean)
    releases.sort(key=lambda r: r["version"], reverse=True)
    return releases


async def _fetch_source(source):
    return await asyncio.to_thread(_fetch_source_sync, source)


async def check_update(force=False):
    now = time.time()
    if not force and _CACHE["data"] and now - _CACHE["ts"] < _CACHE_TTL:
        return _CACHE["data"]

    errors = []
    releases = []
    by_source = {}
    try:
        results = await asyncio.gather(
            *[_fetch_source(s) for s in REPOS],
            return_exceptions=True,
        )
        for source, result in zip(REPOS, results):
            if isinstance(result, Exception):
                errors.append("%s: %s" % (REPOS[source]["label"], result))
            else:
                by_source[source] = result
                releases.extend(result)
    except Exception as e:  # noqa: BLE001
        errors.append(str(e))

    current = _parse_version(APP_VERSION)
    best = None
    if releases:
        releases.sort(key=lambda r: r["version"], reverse=True)
        best = releases[0]

    if best:
        has_update = best["version"] > current
        sources = []
        for source, rels in by_source.items():
            match = next((r for r in rels if r["version"] == best["version"]), None)
            if match:
                sources.append({
                    "source": match["source"],
                    "source_label": match["source_label"],
                    "url": match["url"],
                    "assets": match["assets"],
                })
        payload = {
            "ok": True,
            "current": APP_VERSION,
            "latest": best["tag"],
            "latest_version": ".".join(str(x) for x in best["version"]),
            "has_update": has_update,
            "name": best["name"],
            "notes": best["notes"],
            "url": best["url"],
            "source": best["source"],
            "source_label": best["source_label"],
            "published_at": best["published_at"],
            "assets": best["assets"],
            "sources": sources,
            "errors": errors,
            "checked_at": int(now),
        }
    else:
        payload = {
            "ok": not errors or len(errors) < len(REPOS),
            "current": APP_VERSION,
            "latest": None,
            "latest_version": None,
            "has_update": False,
            "name": "",
            "notes": "",
            "url": "",
            "source": "",
            "source_label": "",
            "published_at": "",
            "assets": [],
            "sources": [],
            "errors": errors,
            "message": "暂未找到 Release 发布版本" if len(errors) < len(REPOS)
                       else "检查更新失败",
            "checked_at": int(now),
        }
    if not errors:
        _CACHE["ts"] = now
        _CACHE["data"] = payload
    return payload


# --------------------------------------------------------------------------
# one-click update: speed-test sources, download fastest, run installer

def _installer_candidates(info):
    """Collect the setup.exe download URL from each release source."""
    sources = info.get("sources") or []
    if not sources:
        sources = [{
            "source": info.get("source") or "",
            "source_label": info.get("source_label") or "",
            "url": info.get("url") or "",
            "assets": info.get("assets") or [],
        }]
    out = []
    seen = set()
    for src in sources:
        assets = src.get("assets") or []
        pick = None
        for a in assets:
            name = str(a.get("name") or "").lower()
            if re.search(r"(setup|installer).*\.exe$", name):
                pick = a
                break
        if pick is None:
            for a in assets:
                if str(a.get("name") or "").lower().endswith(".exe"):
                    pick = a
                    break
        if not pick or not pick.get("url"):
            continue
        url = pick["url"]
        if url in seen:
            continue
        seen.add(url)
        out.append({
            "source": src.get("source") or "",
            "source_label": src.get("source_label") or src.get("source") or "",
            "url": url,
            "name": pick.get("name") or url.rsplit("/", 1)[-1],
            "size": int(pick.get("size") or 0),
        })
    return out


def _probe_speed(cand):
    """Download a small byte range and report throughput (bytes/sec)."""
    url = cand["url"]
    t0 = time.perf_counter()
    got = 0
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": "WindLite-Updater/" + APP_VERSION,
            "Accept": "*/*",
            "Range": "bytes=0-%d" % (_SPEED_SAMPLE - 1),
        })
        with urllib.request.urlopen(req, timeout=_SPEED_TIMEOUT) as resp:
            deadline = t0 + _SPEED_TIMEOUT
            while got < _SPEED_SAMPLE and time.perf_counter() < deadline:
                chunk = resp.read(min(16384, _SPEED_SAMPLE - got))
                if not chunk:
                    break
                got += len(chunk)
        elapsed = max(time.perf_counter() - t0, _SPEED_MIN_TIME)
        if got <= 0:
            raise RuntimeError("empty response")
        return {
            "source": cand["source"],
            "source_label": cand["source_label"],
            "ok": True,
            "speed": got / elapsed,
            "bytes": got,
            "elapsed_ms": int(elapsed * 1000),
            "error": "",
        }
    except Exception as e:  # noqa: BLE001
        elapsed = max(time.perf_counter() - t0, _SPEED_MIN_TIME)
        return {
            "source": cand["source"],
            "source_label": cand["source_label"],
            "ok": False,
            "speed": 0.0,
            "bytes": got,
            "elapsed_ms": int(elapsed * 1000),
            "error": str(e),
        }


def _rank_sources(candidates):
    """Probe all candidates in parallel and sort fastest-first."""
    if not candidates:
        return [], []
    tests = [None] * len(candidates)
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(candidates)) as pool:
        futs = {pool.submit(_probe_speed, c): i for i, c in enumerate(candidates)}
        for fut in concurrent.futures.as_completed(futs):
            idx = futs[fut]
            try:
                tests[idx] = fut.result()
            except Exception as e:  # noqa: BLE001
                c = candidates[idx]
                tests[idx] = {
                    "source": c["source"], "source_label": c["source_label"],
                    "ok": False, "speed": 0.0, "bytes": 0,
                    "elapsed_ms": 0, "error": str(e),
                }
    ranked = list(zip(candidates, tests))
    ranked.sort(key=lambda pair: (pair[1]["ok"], pair[1]["speed"]), reverse=True)
    return tests, [c for c, _ in ranked]


def _set_state(**kw):
    with _INSTALL_LOCK:
        _INSTALL_STATE.update(kw)
        _INSTALL_STATE["updated_at"] = time.time()


def install_status():
    with _INSTALL_LOCK:
        st = dict(_INSTALL_STATE)
        st["tests"] = [dict(t) for t in _INSTALL_STATE.get("tests") or []]
    return st


def auto_update_supported():
    if os.name != "nt":
        return False
    if getattr(sys, "frozen", False) or "__compiled__" in globals():
        return True
    return Path(sys.executable).name.lower() == "windlite.exe"


def _download_to(cand, dest):
    req = urllib.request.Request(cand["url"], headers={
        "User-Agent": "WindLite-Updater/" + APP_VERSION,
        "Accept": "*/*",
    })
    t0 = time.perf_counter()
    last_update = 0.0
    got = 0
    with urllib.request.urlopen(req, timeout=30) as resp, open(dest, "wb") as f:
        clen = resp.headers.get("Content-Length")
        try:
            total = int(clen) if clen else 0
        except (TypeError, ValueError):
            total = 0
        if not total:
            total = int(cand.get("size") or 0)
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            now = time.perf_counter()
            if now - last_update >= 0.15:
                last_update = now
                _set_state(bytes=got, total=total or got,
                           speed=got / max(now - t0, _SPEED_MIN_TIME))
    if got <= 0:
        raise RuntimeError("下载内容为空")
    expected = int(cand.get("size") or 0)
    if expected and got != expected:
        raise RuntimeError("下载文件大小不匹配（%s/%s）" % (got, expected))
    with open(dest, "rb") as f:
        magic = f.read(2)
    if magic != b"MZ":
        raise RuntimeError("下载的安装包不是有效的 Windows 程序")
    _set_state(bytes=got, total=got,
               speed=got / max(time.perf_counter() - t0, _SPEED_MIN_TIME))


def _launch_installer(installer, tag):
    """Silently install, then restart WindLite (runs detached from this process)."""
    exe = Path(sys.executable).resolve()
    app_dir = exe.parent
    bat = installer.parent / "windlite_run_update.cmd"
    lines = [
        "@echo off",
        'start "" /wait "%s" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART '
        '/CLOSEAPPLICATIONS /DIR="%s" /TASKS=""' % (installer, app_dir),
        'start "" "%s"' % exe,
        '(goto) 2>nul & del "%~f0"',
    ]
    try:
        bat.write_text("\r\n".join(lines) + "\r\n", encoding="mbcs")
    except (LookupError, UnicodeEncodeError):
        bat.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | \
        getattr(subprocess, "DETACHED_PROCESS", 0)
    subprocess.Popen(
        ["cmd.exe", "/c", str(bat)],
        cwd=str(installer.parent),
        creationflags=flags,
        close_fds=True,
    )


def _install_worker():
    try:
        _set_state(phase="checking", message="正在检查最新版本…")
        info = asyncio.run(check_update(force=True))
        if not info.get("ok"):
            raise RuntimeError((info.get("errors") or ["检查更新失败"])[0])
        if not info.get("has_update"):
            raise RuntimeError(info.get("message") or "当前已是最新版本")
        tag = info.get("latest") or ""
        candidates = _installer_candidates(info)
        if not candidates:
            raise RuntimeError("未找到可下载的安装包")

        _set_state(phase="testing", tag=tag,
                   message="正在测试 GitHub / Gitee 下载速度，选择最快源…",
                   tests=[], source="", source_label="", url="",
                   bytes=0, total=0, speed=0.0, error="")
        tests, ranked = _rank_sources(candidates)
        _set_state(tests=tests, message="正在选择最快的下载源…")

        dest_dir = Path(tempfile.gettempdir()) / "WindLiteUpdate"
        dest_dir.mkdir(parents=True, exist_ok=True)
        safe_tag = re.sub(r"[^0-9A-Za-z._-]+", "_", tag or "latest")
        dest = dest_dir / ("WindLite-%s-setup.exe" % safe_tag)
        errors = []
        chosen = None
        for cand in ranked:
            try:
                if dest.exists():
                    dest.unlink()
                _set_state(phase="downloading", source=cand["source"],
                           source_label=cand["source_label"], url=cand["url"],
                           total=int(cand.get("size") or 0), bytes=0, speed=0.0,
                           message="正在从 %s 下载…" % cand["source_label"])
                _download_to(cand, dest)
                chosen = cand
                break
            except Exception as e:  # noqa: BLE001
                errors.append("%s: %s" % (cand.get("source_label") or cand.get("source"), e))
                try:
                    if dest.exists():
                        dest.unlink()
                except OSError:
                    pass
        if not chosen:
            raise RuntimeError("下载安装包失败：" + "；".join(errors))

        _set_state(phase="installing", message="下载完成，正在启动安装程序并自动重启…",
                   source=chosen["source"], source_label=chosen["source_label"])
        _launch_installer(dest, tag)
    except Exception as e:  # noqa: BLE001
        _set_state(phase="error", error=str(e), message="更新失败：" + str(e))


def start_install():
    if not auto_update_supported():
        return {"ok": False, "status": 400, "error": "当前运行方式不支持一键更新（请使用安装版 WindLite）"}
    with _INSTALL_LOCK:
        if _INSTALL_STATE["phase"] in _ACTIVE_PHASES:
            return {"ok": False, "status": 409, "error": "更新任务已在进行中"}
        _INSTALL_STATE.update({
            "ok": True,
            "phase": "checking",
            "message": "正在准备更新…",
            "tag": "",
            "source": "",
            "source_label": "",
            "url": "",
            "bytes": 0,
            "total": 0,
            "speed": 0.0,
            "tests": [],
            "error": "",
            "started_at": time.time(),
            "updated_at": time.time(),
        })
    threading.Thread(target=_install_worker, daemon=True).start()
    return {"ok": True, "state": install_status()}
