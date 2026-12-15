"""Update checker: query GitHub / Gitee Releases and compare with this build."""
import asyncio
import json
import re
import time
import urllib.request

APP_VERSION = "1.0.0"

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
    try:
        results = await asyncio.gather(
            *[_fetch_source(s) for s in REPOS],
            return_exceptions=True,
        )
        for source, result in zip(REPOS, results):
            if isinstance(result, Exception):
                errors.append("%s: %s" % (REPOS[source]["label"], result))
            else:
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
            "errors": errors,
            "message": "暂未找到 Release 发布版本" if len(errors) < len(REPOS)
                       else "检查更新失败",
            "checked_at": int(now),
        }
    if not errors:
        _CACHE["ts"] = now
        _CACHE["data"] = payload
    return payload
