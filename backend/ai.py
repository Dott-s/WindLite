"""AI assistant backend: OpenAI-compatible API / local opencode runner."""
import asyncio
import json
import re
from pathlib import Path

import aiohttp

DATA_DIR = Path.home() / ".windterm-lite"
AI_CONFIG_FILE = DATA_DIR / "ai.json"

DEFAULT_CONFIG = {
    "mode": "openai",       # openai | opencode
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
    if cfg.get("mode") == "opencode":
        return True  # no key needed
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
# local opencode runner

async def opencode_run(prompt, model=None, timeout=300):
    cmd = ["opencode", "run"]
    if model:
        cmd += ["--model", model]
    cmd += [prompt[:28000]]
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        raise RuntimeError("opencode 执行超时")
    return out.decode("utf-8", "replace").strip()


# --------------------------------------------------------------------------
# command extraction from LLM reply

def parse_command(reply):
    """Return (command, explain) if the reply is (only) a command instruction.

    explain is a one-line description of what the command does, provided by
    the model; None when absent (older models / plain formats)."""
    t = (reply or "").strip()
    if not t:
        return None, None

    def _explain_from(j):
        ex = j.get("explain") or j.get("description") or j.get("why")
        return str(ex).strip() if ex else None

    # strict: whole reply is JSON {"command": "...", "explain": "..."}
    try:
        j = json.loads(t)
        if isinstance(j, dict) and j.get("command"):
            return str(j["command"]).strip(), _explain_from(j)
    except ValueError:
        pass
    # fenced code block covering (almost) the whole reply
    m = re.search(r"^```[a-zA-Z]*\s*\n(.*?)\n```\s*$", t, re.S)
    if m:
        return m.group(1).strip(), None
    # "$ cmd" style
    if t.startswith("$ "):
        return t[2:].strip(), None
    # JSON embedded after "command:" prefix
    m = re.search(r'\{"command"\s*:\s*"((?:[^"\\]|\\.)*)"(?:\s*,\s*"(?:explain|description)"\s*:\s*"((?:[^"\\]|\\.)*)")?\s*\}', t)
    if m and len(t) < 500:
        cmd = m.group(1).replace('\\"', '"').strip()
        ex = m.group(2)
        return cmd, (ex.replace('\\"', '"').strip() if ex else None)
    return None, None


def decode_bytes(b):
    for enc in ("utf-8", "gbk"):
        try:
            return b.decode(enc)
        except (UnicodeDecodeError, ValueError):
            continue
    return b.decode("utf-8", "replace")
