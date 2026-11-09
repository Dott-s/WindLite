"""In-process e2e smoke test for WindLite (no window, no watchdog)."""
import asyncio
import json
import sys
import time

sys.path.insert(0, ".")
from aiohttp import web, ClientSession, WSMsgType  # noqa: E402

import app as appmod  # noqa: E402


async def main():
    port = appmod.pick_port()
    application = appmod.make_app(port)
    application["tabs"].loop = asyncio.get_running_loop()
    runner = web.AppRunner(application)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", port)
    await site.start()
    base = "http://127.0.0.1:%d" % port
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok, extra))
        print(("PASS " if ok else "FAIL ") + name + (" | " + str(extra) if extra else ""))

    async with ClientSession() as s:
        # 1. index + static
        r = await s.get(base + "/")
        html = await r.text()
        check("GET /", r.status == 200 and "WindLite" in html)
        for f in ("/vendor/xterm.js", "/vendor/zmodem.js", "/vendor/addon-fit.js",
                  "/js/app.js", "/css/app.css"):
            r = await s.get(base + f)
            body = await r.read()
            check("static " + f, r.status == 200 and len(body) > 100, "%dB" % len(body))

        # 2. local shells
        r = await s.get(base + "/api/local/shells")
        shells = await r.json()
        check("local shells", r.status == 200 and len(shells) >= 2, shells)

        # 3. open local tab
        r = await s.post(base + "/api/connect", json={"kind": "local", "shell": "powershell"})
        info = await r.json()
        check("open local tab", r.status == 200 and "id" in info, info)
        tid = info.get("id")

        # 4. WS terminal I/O (shell startup may have multi-second quiet
        #    gaps — only give up at the overall deadline)
        ws = await s.ws_connect(base + "/ws/tab/%s" % tid)
        await asyncio.sleep(1.0)
        await ws.send_bytes("echo WINDLITE_TEST_MARKER\r".encode())
        got = b""
        deadline = time.time() + 30
        marker_count = 0
        while time.time() < deadline:
            try:
                msg = await ws.receive(timeout=1)
            except Exception:
                continue
            if msg.type == WSMsgType.BINARY:
                got += msg.data
                marker_count += msg.data.count(b"WINDLITE_TEST_MARKER")
                if marker_count >= 2:
                    break
            elif msg.type == WSMsgType.TEXT:
                check("ws control msg", json.loads(msg.data).get("type") in ("ready", "closed"), msg.data)
            else:
                break
        check("ws pty I/O (echo round-trip)", b"WINDLITE_TEST_MARKER" in got,
              "got %d bytes" % len(got))
        await ws.send_str(json.dumps({"type": "resize", "cols": 100, "rows": 40}))
        await asyncio.sleep(0.3)
        await ws.close()

        # 5. tabs list
        r = await s.get(base + "/api/tabs")
        tabs = await r.json()
        check("tabs list", any(t["id"] == tid for t in tabs), tabs)

        # 6. sessions CRUD
        r = await s.post(base + "/api/sessions", json={
            "kind": "ssh", "host": "127.0.0.1", "port": 22,
            "username": "root", "name": "test-session", "group": "test"})
        sess = await r.json()
        r = await s.get(base + "/api/sessions")
        lst = await r.json()
        check("session save+list", any(x["id"] == sess["id"] for x in lst), sess["name"])
        r = await s.delete(base + "/api/sessions/" + sess["id"])
        check("session delete", (await r.json()).get("ok") is True)

        # 7. sftp guard on local tab
        r = await s.get(base + "/api/tabs/%s/sftp/list" % tid)
        check("sftp guard (non-ssh tab rejected)", r.status == 404)
        r = await s.get(base + "/api/tabs/%s/sftp/stat?path=/tmp" % tid)
        check("sftp stat guard (non-ssh tab rejected)", r.status == 404)
        r = await s.get(base + "/api/tabs/%s/sftp/cwd" % tid)
        check("sftp cwd guard (non-ssh tab rejected)", r.status == 404)
        r = await s.get(base + "/api/tabs/%s/monitor" % tid)
        check("monitor guard (non-ssh tab rejected)", r.status == 404)

        # 8. serial ports
        r = await s.get(base + "/api/serial/ports")
        ports = await r.json()
        check("serial ports list", r.status == 200, "%d ports" % len(ports))

        # 9. ssh connect failure path (nothing listening on 127.0.0.1:1)
        r = await s.post(base + "/api/connect", json={
            "kind": "ssh", "host": "127.0.0.1", "port": 1, "username": "root"})
        err = await r.json()
        check("ssh failure returns json error", r.status == 502 and "error" in err,
              str(err.get("error"))[:60])

        # 10. AI config save / agent ws error path / restore
        r = await s.get(base + "/api/ai/config")
        ai_orig = await r.json()
        bad = {"mode": "openai", "base_url": "http://127.0.0.1:1/v1",
               "api_key": "k", "model": "m", "confirm": True}
        r = await s.post(base + "/api/ai/config", json=bad)
        check("ai config save", (await r.json())["base_url"] == bad["base_url"])
        ws = await s.ws_connect(base + "/ws/ai")
        await ws.send_str(json.dumps({
            "action": "chat", "text": "hi", "tab_id": tid, "term_context": ""}))
        events = []
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                msg = await ws.receive(timeout=5)
            except Exception:
                break
            if msg.type != WSMsgType.TEXT:
                break
            events.append(json.loads(msg.data))
            if events[-1].get("type") == "done":
                break
        types = [e["type"] for e in events]
        check("ai agent ws (api-failure path)", "error" in types and "done" in types, types)
        await ws.close()
        r = await s.post(base + "/api/ai/test")
        tr = await r.json()
        check("ai test endpoint (bad cfg rejected)", tr.get("ok") is False, str(tr)[:50])
        r = await s.post(base + "/api/ai/config", json=ai_orig)
        r = await s.get(base + "/api/ai/config")
        check("ai config restore", (await r.json()) == ai_orig)

        # 10b. model list endpoints
        r = await s.post(base + "/api/ai/models",
                         json={"base_url": "http://127.0.0.1:1/v1", "api_key": "x"})
        check("ai models fetch (bad gw errors)", r.status == 400 and "error" in await r.json())
        r = await s.get(base + "/api/ai/oc-models")
        oc = await r.json()
        check("ai oc models (local opencode)", r.status == 200 and len(oc.get("models", [])) > 0,
              "%d models" % len(oc.get("models", [])))

        # 11. close tab
        r = await s.delete(base + "/api/tabs/%s" % tid)
        check("close tab", (await r.json()).get("ok") is True)
        await asyncio.sleep(0.5)

    await runner.cleanup()
    failed = [x for x in results if not x[1]]
    print("\n== %d/%d passed ==" % (len(results) - len(failed), len(results)))
    if failed:
        sys.exit(1)


asyncio.run(main())
