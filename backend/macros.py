"""Saved command macros (JSON list in ~/.windterm-lite/macros.json)."""
import json
import os
import time
import uuid
from pathlib import Path

DATA_DIR = Path.home() / ".windterm-lite"
MACROS_FILE = DATA_DIR / "macros.json"


class MacroStore:
    """User-maintained list of frequently used commands.

    The order in the file is the display order in the sidebar, so saving an
    existing macro keeps its position (only the fields are updated).
    """

    def __init__(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self._items = []
        if MACROS_FILE.exists():
            try:
                data = json.loads(MACROS_FILE.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    self._items = [m for m in data if isinstance(m, dict) and m.get("id")]
            except Exception:
                self._items = []

    def list(self):
        return list(self._items)

    def save(self, data):
        command = str(data.get("command") or "").strip()
        if not command:
            raise ValueError("命令不能为空")
        name = str(data.get("name") or "").strip()
        if not name:
            name = command.splitlines()[0].strip()[:40] or "未命名命令"

        now = time.time()
        mid = str(data.get("id") or "").strip()
        item = next((m for m in self._items if m.get("id") == mid), None) if mid else None
        if item is None:
            item = {"id": uuid.uuid4().hex[:8], "created": now}
            self._items.append(item)
        item.update({
            "name": name,
            "command": command,
            "auto_enter": bool(data.get("auto_enter", True)),
            "updated": now,
        })
        self._flush()
        return item

    def delete(self, mid):
        self._items = [m for m in self._items if m.get("id") != mid]
        self._flush()

    def _flush(self):
        tmp = MACROS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._items, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, MACROS_FILE)
