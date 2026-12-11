"""AI assistant backend: OpenAI-compatible API."""
import json
import re
from pathlib import Path

import aiohttp

DATA_DIR = Path.home() / ".windterm-lite"
AI_CONFIG_FILE = DATA_DIR / "ai.json"

DEFAULT_CONFIG = {
    "mode": "openai",       # kept for config compatibility
    "base_url": "https://api.openai.com/v1",
    "api_key": "",
    "model": "gpt-4o-mini",
    "confirm": True,        # ask user before running AI commands
}

AGENT_SYSTEM_PROMPT = """你是一个终端运维助手，帮助用户管理远程服务器。

当前环境：
- 会话类型: {kind} ({title})
- 用户在终端里的最近输出会附在消息末尾（如有）。

规则：
1. 当你需要执行命令来完成任务时，只回复一个 JSON 对象，不要包含任何其他文字：
   {{"command": "要执行的命令", "explain": "用一句简体中文说明这条命令的作用"}}
   explain 字段必填，让不懂命令的用户也能明白这条命令要做什么。
2. 收到命令输出后，继续分析并决定下一步（同样只回复 JSON）。
3. 任务完成、或不需要执行命令时，用简体中文给出最终回答（纯文本，可适度使用 markdown）。
4. 危险操作（rm -rf、mkfs、dd、reboot、修改分区、kill 关键进程等）必须先说明风险并等待用户确认。
5. 命令要适合当前会话类型（SSH 为远端 Linux shell）。尽量让单条命令自包含。"""


def load_config():
    cfg = dict(DEFAULT_CONFIG)
    if AI_CONFIG_FILE.exists():
        try:
            cfg.update(json.loads(AI_CONFIG_FILE.read_text(encoding="utf-8")))
        except Exception:  # noqa: BLE001
            pass
    return cfg


def save_config(cfg):
    clean = {k: cfg.get(k, DEFAULT_CONFIG.get(k)) for k in DEFAULT_CONFIG}
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    AI_CONFIG_FILE.write_text(
        json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    return clean


def config_valid(cfg):
    return bool(cfg.get("base_url") and cfg.get("api_key") and cfg.get("model"))


# --------------------------------------------------------------------------
# OpenAI-compatible chat completion

async def chat_completion(cfg, messages, timeout=120):
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    headers = {"Authorization": "Bearer " + cfg["api_key"]}
    body = {"model": cfg["model"], "messages": messages, "temperature": 0.2}
    async with aiohttp.ClientSession() as session:
        async with session.post(url, json=body, headers=headers,
                                timeout=aiohttp.ClientTimeout(total=timeout)) as r:
            text = await r.text()
            if r.status != 200:
                try:
                    err = json.loads(text).get("error", {})
                    msg = err.get("message") if isinstance(err, dict) else str(err)
                except Exception:  # noqa: BLE001
                    msg = text[:300]
                raise RuntimeError("API %s: %s" % (r.status, msg or "请求失败"))
            data = json.loads(text)
            try:
                return data["choices"][0]["message"]["content"] or ""
            except (KeyError, IndexError, TypeError) as e:
                raise RuntimeError("API 响应格式异常: %s" % e)


# --------------------------------------------------------------------------
# command extraction from LLM reply

_CMD_KEYS = ("command", "cmd", "shell", "script")
_EXPLAIN_KEYS = ("explain", "description", "why", "reason", "note")
_SHELL_LANGS = frozenset((
    "bash", "sh", "shell", "zsh", "console", "shell-session", "shellsession"))


def _repair_json(s):
    """Best-effort fix for the two things models get wrong most often:
    raw newlines/tabs inside strings, and trailing commas."""
    out = []
    in_str = False
    esc = False
    n = len(s)
    i = 0
    while i < n:
        ch = s[i]
        if in_str:
            if esc:
                out.append(ch)
                esc = False
            elif ch == "\\":
                out.append(ch)
                esc = True
            elif ch == '"':
                out.append(ch)
                in_str = False
            elif ch == "\r":
                if i + 1 < n and s[i + 1] == "\n":
                    i += 1
                out.append("\\n")
            elif ch == "\n":
                out.append("\\n")
            elif ch == "\t":
                out.append("\\t")
            else:
                out.append(ch)
        else:
            if ch == '"':
                in_str = True
                out.append(ch)
            elif ch == ",":
                j = i + 1
                while j < n and s[j] in " \t\r\n":
                    j += 1
                if j < n and s[j] in "}]":   # trailing comma
                    pass
                else:
                    out.append(ch)
            else:
                out.append(ch)
        i += 1
    return "".join(out)


def _loads_lenient(s):
    try:
        return json.loads(s)
    except ValueError:
        pass
    try:
        return json.loads(_repair_json(s))
    except ValueError:
        return None


def _match_brace(text, start):
    """Return the balanced {...} substring starting at text[start] == '{'."""
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def _iter_json_objects(text):
    """Yield every JSON object found anywhere in text (tolerates prose
    before/after the object and slightly invalid JSON)."""
    dec = json.JSONDecoder()
    i = text.find("{")
    while i >= 0:
        obj = None
        end = i + 1
        try:
            obj, end = dec.raw_decode(text, i)
        except ValueError:
            seg = _match_brace(text, i)
            if seg:
                obj = _loads_lenient(seg)
                end = i + len(seg)
        if obj is not None:
            yield obj
            i = text.find("{", end)
        else:
            i = text.find("{", i + 1)


def _cmd_from_obj(obj):
    if isinstance(obj, list):
        parts = [str(x).strip() for x in obj if isinstance(x, (str, int, float))]
        parts = [p for p in parts if p]
        return "\n".join(parts) or None, None
    if not isinstance(obj, dict):
        return None, None
    command = None
    for k in _CMD_KEYS:
        v = obj.get(k)
        if isinstance(v, str) and v.strip():
            command = v.strip()
            break
        if isinstance(v, list) and v:
            c, _ = _cmd_from_obj(v)
            if c:
                command = c
                break
    if not command:
        return None, None
    explain = None
    for k in _EXPLAIN_KEYS:
        v = obj.get(k)
        if isinstance(v, (str, int, float)) and str(v).strip():
            explain = str(v).strip()
            break
    return command, explain


def _from_json_text(text):
    for obj in _iter_json_objects(text):
        cmd, explain = _cmd_from_obj(obj)
        if cmd:
            return cmd, explain
    return None, None


def parse_command(reply):
    """Return (command, explain) if the reply asks for a command.

    Tolerant on purpose: models often wrap the JSON in prose or a code fence,
    or emit raw newlines inside string values. If any of that happens the old
    parser gave up and the raw JSON was shown in the chat as the final answer.
    explain is a one-line description of what the command does, or None."""
    t = (reply or "").strip()
    if not t:
        return None, None

    # 1) JSON object anywhere in the reply (also covers fences / prose)
    cmd, explain = _from_json_text(t)
    if cmd:
        return cmd, explain

    # 2) fenced code block covering (almost) the whole reply
    m = re.fullmatch(r"```([a-zA-Z0-9_+-]*)[ \t]*\r?\n(.*?)\r?\n?```", t, re.S)
    if m:
        body = m.group(2).strip()
        if body:
            return body, None

    # 3) any fenced block explicitly tagged as a shell language
    for m in re.finditer(r"```([a-zA-Z0-9_+-]*)[ \t]*\r?\n(.*?)```", t, re.S):
        lang = (m.group(1) or "").lower()
        body = m.group(2).strip()
        if body and (lang in _SHELL_LANGS or
                     body.startswith(("sudo ", "iptables ", "$ "))):
            return (body[2:].strip() if body.startswith("$ ") else body), None

    # 4) "$ cmd" style
    if t.startswith("$ "):
        return t[2:].strip(), None
    return None, None


def decode_bytes(b):
    for enc in ("utf-8", "gbk"):
        try:
            return b.decode(enc)
        except (UnicodeDecodeError, ValueError):
            continue
    return b.decode("utf-8", "replace")
