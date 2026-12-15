"""Tab implementations: SSH / local PTY / serial, with threaded readers
that push output to attached aiohttp websockets."""
import asyncio
import collections
import threading
import time

# paramiko / pyserial are imported lazily inside the tab classes:
# saves ~12 MB of memory until an SSH / serial session is actually opened.


def _sftp_channel_dead(exc):
    """True when the cached SFTP channel is gone: the server closed it, or it
    rejected the sftp subsystem request (paramiko then only says
    "Channel closed." / "Socket is closed")."""
    msg = str(exc).lower()
    return "channel closed" in msg or "socket is closed" in msg


class BaseTab:
    def __init__(self, loop, tid, kind, title):
        self.loop = loop
        self.id = tid
        self.kind = kind          # ssh | local | serial
        self.title = title
        self.status = "connecting"  # connecting | connected | closed
        self.error = None
        self.running = True
        self.websockets = set()
        self.write_lock = asyncio.Lock()
        self._thread = None
        # output printed before the first websocket attaches (async connect):
        # replayed on attach so the terminal does not lose the login banner
        self._prebuf = collections.deque()
        self._prebuf_len = 0
        self.PREBUF_MAX = 256 * 1024
        # in-flight broadcast() tasks: _finish() waits for them so the client
        # sees the tail output BEFORE the "closed" control message (otherwise
        # the front-end prints its disconnect banner in between and escape
        # sequences from the tail interleave with it)
        self._pending_sends = collections.deque()

    # ---- output path (called from reader thread) ----
    def _emit(self, data: bytes):
        if not self.running or self.loop is None:
            return
        if not self.websockets:
            self._buffer(data)
            return
        fut = asyncio.run_coroutine_threadsafe(self.broadcast(data), self.loop)
        self._pending_sends.append(fut)
        while self._pending_sends and self._pending_sends[0].done():
            self._pending_sends.popleft()

    def _buffer(self, data: bytes):
        self._prebuf.append(data)
        self._prebuf_len += len(data)
        while self._prebuf_len > self.PREBUF_MAX and len(self._prebuf) > 1:
            self._prebuf_len -= len(self._prebuf.popleft())

    async def attach(self, ws):
        """Register a websocket and replay output printed before it existed."""
        self.websockets.add(ws)
        chunks, self._prebuf = list(self._prebuf), collections.deque()
        self._prebuf_len = 0
        for c in chunks:
            try:
                await ws.send_bytes(c)
            except Exception:
                break

    async def broadcast(self, data: bytes):
        for ws in list(self.websockets):
            try:
                await ws.send_bytes(data)
            except Exception:
                self.websockets.discard(ws)

    async def send_control(self, obj: dict):
        for ws in list(self.websockets):
            try:
                await ws.send_json(obj)
            except Exception:
                self.websockets.discard(ws)

    def _finish(self, error=None):
        if not self.running:
            return
        self.running = False
        self.status = "closed"
        self.error = str(error) if error else None
        # let the already-queued output tasks finish first (capped, so a stuck
        # websocket can never block the reader thread forever)
        deadline = time.monotonic() + 1.0
        while self._pending_sends and time.monotonic() < deadline:
            fut = self._pending_sends.popleft()
            try:
                fut.result(timeout=max(0.0, deadline - time.monotonic()))
            except Exception:  # noqa: BLE001
                pass
        asyncio.run_coroutine_threadsafe(
            self.send_control({"type": "closed", "error": self.error}), self.loop
        )

    def start_reader(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    # ---- IO interface (called via asyncio.to_thread) ----
    def write(self, data: bytes):
        raise NotImplementedError

    def resize(self, cols, rows):
        pass

    def close(self):
        self.running = False
        self.status = "closed"
        self._prebuf.clear()
        self._prebuf_len = 0

    def info(self):
        return {"id": self.id, "kind": self.kind, "title": self.title,
                "status": self.status, "error": self.error,
                "byte_backspace": bool(getattr(self, "byte_backspace", False))}


class SshTab(BaseTab):
    def __init__(self, loop, tid, params):
        super().__init__(loop, tid, "ssh",
                         "%s@%s" % (params.get("username") or "root", params.get("host")))
        self.params = params
        self.client = None
        self.chan = None
        self.byte_backspace = False
        self._sftp = None
        self._sftp_lock = threading.RLock()

    # blocking; run in a worker thread
    def connect(self):
        host = self.params.get("host")
        port = int(self.params.get("port") or 22)
        username = self.params.get("username") or "root"
        password = self.params.get("password") or None
        key_path = self.params.get("key_path") or None
        passphrase = self.params.get("passphrase") or None

        import paramiko  # lazy
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        kwargs = dict(
            hostname=host, port=port, username=username,
            timeout=15, banner_timeout=15, auth_timeout=15,
            allow_agent=True, look_for_keys=True,
        )
        if key_path:
            kwargs["key_filename"] = key_path
            kwargs["passphrase"] = passphrase
            kwargs["look_for_keys"] = False
            kwargs["allow_agent"] = False
        elif password:
            kwargs["password"] = password
            kwargs["look_for_keys"] = False
            kwargs["allow_agent"] = False
        client.connect(**kwargs)
        transport = client.get_transport()
        transport.set_keepalive(30)
        self.client = client
        # C/POSIX locales make readline count UTF-8 bytes as columns; expose
        # that so the terminal frontend can repair backspace redraws.
        try:
            _stdin, stdout, _stderr = client.exec_command(
                'printf "%s|%s|%s" "$LC_ALL" "$LC_CTYPE" "$LANG"', timeout=4)
            stdout.channel.settimeout(4)
            raw_loc = stdout.read(256).decode("utf-8", "replace").strip()
            eff = next((p.strip() for p in raw_loc.split("|") if p.strip()), "")
            low = eff.lower().replace("_", "-")
            self.byte_backspace = not ("utf-8" in low or "utf8" in low)
        except Exception:  # noqa: BLE001
            self.byte_backspace = False
        self.chan = client.invoke_shell(
            term="xterm-256color",
            width=int(self.params.get("cols") or 80),
            height=int(self.params.get("rows") or 24),
        )
        self.status = "connected"
        return self

    def _run(self):
        try:
            while self.running:
                try:
                    data = self.chan.recv(8192)
                except Exception as e:  # noqa: BLE001
                    self._finish(e)
                    return
                if not data:
                    break
                self._emit(data)
            self._finish()
        finally:
            self.close()

    def write(self, data: bytes):
        if self.chan:
            self.chan.sendall(data)

    def resize(self, cols, rows):
        if self.chan:
            try:
                self.chan.resize_pty(cols, rows)
            except Exception:  # noqa: BLE001
                pass

    def sftp_client(self):
        with self._sftp_lock:
            if self._sftp is None:
                self._sftp = self.client.open_sftp()
            return self._sftp

    def sftp_call(self, fn, *args, **kwargs):
        """Run fn(sftp, *args, **kwargs) under a lock: paramiko's
        SFTPClient is NOT thread-safe, so all operations on the shared
        client must serialize."""
        sftp = self.sftp_client()
        with self._sftp_lock:
            try:
                return fn(sftp, *args, **kwargs)
            except Exception as e:
                # the channel was closed/rejected by the server: drop it so the
                # next attempt opens a fresh one instead of failing forever
                if _sftp_channel_dead(e):
                    self._drop_sftp()
                raise

    def _drop_sftp(self):
        """Forget the shared SFTP client (caller holds self._sftp_lock)."""
        sftp, self._sftp = self._sftp, None
        if sftp is not None:
            try:
                sftp.close()
            except Exception:  # noqa: BLE001
                pass

    def open_sftp_dedicated(self):
        """A private SFTP channel for bulk transfers; independent of the
        shared client so concurrent transfers/panel ops cannot corrupt
        each other's packet sequencing."""
        sftp = self.client.open_sftp()
        try:
            sftp.get_channel().settimeout(120)
        except Exception:  # noqa: BLE001
            pass
        return sftp

    def drop_client(self):
        """Close the ssh client/channel without touching reader state (used by
        a failed or abandoned background connect)."""
        chan, self.chan = self.chan, None
        client, self.client = self.client, None
        for c in (chan, client):
            try:
                if c:
                    c.close()
            except Exception:  # noqa: BLE001
                pass

    def close(self):
        self.running = False
        self.status = "closed"
        self._prebuf.clear()
        self._prebuf_len = 0
        with self._sftp_lock:
            self._drop_sftp()
        self.drop_client()


class LocalTab(BaseTab):
    SHELLS = {
        "powershell": ["powershell.exe", "-NoLogo"],
        "pwsh": ["pwsh.exe", "-NoLogo"],
        "cmd": ["cmd.exe"],
        "wsl": ["wsl.exe", "--cd", "~"],
    }

    def __init__(self, loop, tid, params):
        shell = params.get("shell") or "powershell"
        super().__init__(loop, tid, "local", shell)
        from winpty import PtyProcess
        argv = self.SHELLS.get(shell, self.SHELLS["powershell"])
        self.proc = PtyProcess.spawn(argv, dimensions=(
            int(params.get("rows") or 24), int(params.get("cols") or 80)))

    def _run(self):
        try:
            while self.running:
                try:
                    s = self.proc.read(65536)
                except Exception as e:  # noqa: BLE001
                    self._finish(e)
                    return
                if s:
                    self._emit(s.encode("utf-8", "replace"))
                    continue
                if not self.proc.isalive():
                    # drain whatever is left
                    try:
                        while True:
                            s = self.proc.read(65536)
                            if not s:
                                break
                            self._emit(s.encode("utf-8", "replace"))
                    except Exception:  # noqa: BLE001
                        pass
                    self._finish()
                    return
                time.sleep(0.02)
        finally:
            self.close()

    def write(self, data: bytes):
        if self.proc and self.proc.isalive():
            try:
                self.proc.write(data.decode("utf-8", "replace"))
            except Exception:  # noqa: BLE001
                pass

    def resize(self, cols, rows):
        try:
            self.proc.setwinsize(rows, cols)
        except Exception:  # noqa: BLE001
            pass

    def close(self):
        self.running = False
        self.status = "closed"
        try:
            self.proc.terminate(force=True)
        except Exception:  # noqa: BLE001
            pass


class SerialTab(BaseTab):
    def __init__(self, loop, tid, params):
        port = params.get("serial_port")
        baud = int(params.get("baud") or 115200)
        super().__init__(loop, tid, "serial", "%s@%d" % (port, baud))
        import serial  # lazy
        self.ser = serial.Serial(
            port=port, baudrate=baud, bytesize=8, parity="N", stopbits=1,
            timeout=0.05, write_timeout=10)

    def _run(self):
        try:
            while self.running:
                try:
                    data = self.ser.read(4096)
                except Exception as e:  # noqa: BLE001
                    self._finish(e)
                    return
                if data:
                    self._emit(data)
            self._finish()
        finally:
            self.close()

    def write(self, data: bytes):
        if self.ser and self.ser.is_open:
            try:
                self.ser.write(data)
                self.ser.flush()
            except Exception:  # noqa: BLE001
                pass

    def close(self):
        self.running = False
        self.status = "closed"
        try:
            if self.ser and self.ser.is_open:
                self.ser.close()
        except Exception:  # noqa: BLE001
            pass


def _ssh_key(params):
    """Fingerprint used to avoid dialling the same host twice in parallel."""
    auth = "key:%s" % params.get("key_path") if params.get("key_path") else \
        ("pw" if params.get("password") else "agent")
    return "%s@%s:%s|%s" % (params.get("username") or "root",
                            params.get("host"), params.get("port") or 22, auth)


class TabManager:
    def __init__(self, loop=None):
        self.loop = loop
        self.tabs = {}
        self._next = 1

    def _new_id(self):
        tid = self._next
        self._next += 1
        return tid

    async def open_ssh(self, params):
        """Return the tab immediately (status "connecting") and dial in the
        background: the UI can show the tab right away instead of waiting for
        the ssh timeout when the host is down."""
        key = _ssh_key(params)
        for t in self.tabs.values():
            if t.kind == "ssh" and t.status == "connecting" and \
                    getattr(t, "conn_key", None) == key:
                return t          # same target already dialling: reuse it
        tab = SshTab(self.loop, self._new_id(), params)
        tab.conn_key = key
        self.tabs[tab.id] = tab
        threading.Thread(target=self._dial_ssh, args=(tab,), daemon=True).start()
        return tab

    def _dial_ssh(self, tab):
        try:
            tab.connect()
        except Exception as e:  # noqa: BLE001
            tab.drop_client()
            tab._finish("connect failed: %s" % e)
            return
        if not tab.running:                 # closed while we were dialling
            tab.drop_client()
            return
        tab.start_reader()
        try:
            asyncio.run_coroutine_threadsafe(
                tab.send_control({"type": "ready", "tab": tab.info()}), self.loop)
        except Exception:  # noqa: BLE001
            pass

    async def open_local(self, params):
        tab = LocalTab(self.loop, self._new_id(), params)
        self.tabs[tab.id] = tab
        tab.status = "connected"
        tab.start_reader()
        return tab

    async def open_serial(self, params):
        tab = SerialTab(self.loop, self._new_id(), params)
        self.tabs[tab.id] = tab
        tab.status = "connected"
        tab.start_reader()
        return tab

    def get(self, tid):
        return self.tabs.get(tid)

    def close(self, tid):
        tab = self.tabs.pop(tid, None)
        if tab:
            tab.close()

    def close_all(self):
        for tid in list(self.tabs):
            self.close(tid)
