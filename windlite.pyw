"""WindLite 快捷方式启动器。

点击行为：
- 服务已在运行 -> 直接在默认浏览器打开一个新标签页（连上现有实例）
- 服务未运行 -> 后台启动服务（pythonw，无控制台），服务自己会打开浏览器
"""
import json
import subprocess
import sys
import urllib.request
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
STATE = Path.home() / ".windterm-lite" / "runtime.json"


def alive(port):
    try:
        with urllib.request.urlopen(
                "http://127.0.0.1:%d/api/ping" % port, timeout=2) as r:
            return b"windlite" in r.read()
    except Exception:  # noqa: BLE001
        return False


def main():
    port = None
    try:
        port = int(json.loads(
            STATE.read_text(encoding="utf-8")).get("port", 0))
    except Exception:  # noqa: BLE001
        pass
    if port and alive(port):
        webbrowser.open("http://127.0.0.1:%d/" % port)
        return
    # not running: start it (app opens the browser itself)
    subprocess.Popen(
        [sys.executable, str(HERE / "app.py")],
        cwd=str(HERE),
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


main()
