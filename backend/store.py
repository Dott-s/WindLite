"""Session storage for WindLite (JSON file in ~/.windterm-lite)."""
import json
import os
import time
import uuid
from pathlib import Path

DATA_DIR = Path.home() / ".windterm-lite"
SESSIONS_FILE = DATA_DIR / "sessions.json"

FIELDS = (
    "id", "name", "group", "kind", "host", "port", "username",
    "auth_method", "password", "key_path", "passphrase",
    "serial_port", "baud", "created", "updated",
)


class SessionStore:
    def __init__(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self._sessions = {}
        if SESSIONS_FILE.exists():
            try:
                self._sessions = json.loads(SESSIONS_FILE.read_text(encoding="utf-8"))
                if not isinstance(self._sessions, dict):
                    self._sessions = {}
            except Exception:
                self._sessions = {}

    def list(self):
        return sorted(self._sessions.values(), key=lambda s: (s.get("group") or "", s.get("name") or ""))

    def save(self, sess):
        clean = {k: sess.get(k) for k in FIELDS}
        now = time.time()
        if not clean.get("id"):
            clean["id"] = uuid.uuid4().hex[:8]
            clean["created"] = now
        clean["updated"] = now
        if not clean.get("name"):
            if clean.get("kind") == "serial":
                clean["name"] = "%s@%s" % (clean.get("serial_port"), clean.get("baud"))
            else:
                clean["name"] = "%s@%s" % (clean.get("username") or "root", clean.get("host") or "?")
        self._sessions[clean["id"]] = clean
        self._flush()
        return clean

    def delete(self, sid):
        self._sessions.pop(sid, None)
        self._flush()

    def _flush(self):
        tmp = SESSIONS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._sessions, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, SESSIONS_FILE)
