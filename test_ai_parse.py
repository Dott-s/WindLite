"""Unit tests for backend.ai.parse_command (no network / no window)."""
import json
import sys

sys.path.insert(0, ".")
from backend.ai import parse_command  # noqa: E402


CMD = ("iptables -t nat -A PREROUTING -p tcp --dport 443 "
       "-j DNAT --to-destination 192.168.1.10:443")
EXPLAIN = "把 443 端口转发到 BMC"


def obj(**kw):
    d = {"command": CMD, "explain": EXPLAIN}
    d.update(kw)
    return json.dumps(d, ensure_ascii=False)


def main():
    results = []

    def check(name, reply, expect_cmd, prefix="iptables"):
        got, _ = parse_command(reply)
        ok = (got is not None) == expect_cmd
        if ok and expect_cmd:
            ok = got.startswith(prefix)
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name)

    # --- formats that must still be recognised as commands ---
    check("strict json", obj(), True)
    check("explain first", json.dumps({"explain": EXPLAIN, "command": CMD},
                                      ensure_ascii=False), True)
    check("json in fence", "```json\n" + obj() + "\n```", True)
    check("prose then fence", "我来执行：\n```json\n" + obj() + "\n```", True)
    check("json then prose", obj() + "\n请确认。", True)
    check("prose around json", "现在开始。\n" + obj() + "\n完成。", True)
    check("raw newline in string",
          '{"command": "%s;\niptables -t nat -L", "explain": "%s"}'
          % (CMD, EXPLAIN), True)
    check("trailing comma", obj().replace('"}', '",}'), True)
    check("cmd/steps keys", json.dumps({"cmd": "ip a", "why": "看网卡"},
                                       ensure_ascii=False), True, "ip a")
    check("bash fence after prose", "执行下面命令：\n```bash\nip -br a\n```", True,
          "ip -br a")
    check("whole reply fence", "```\niptables -L\n```", True)
    check("dollar style", "$ uptime", True, "uptime")

    # --- plain answers must NOT be turned into commands ---
    check("plain answer", "当前 CPU 占用 12%，无需额外操作。", False)
    check("braces in prose", "配置结构是 {key: value} 的形式。", False)
    check("python sample", "示例代码：\n```python\nprint({})\n```", False)
    check("empty", "", False)

    failed = [n for n, ok in results if not ok]
    print("\n%d/%d passed" % (len(results) - len(failed), len(results)))
    if failed:
        print("failed:", ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
