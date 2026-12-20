"""Zero-dependency Chrome DevTools Protocol (CDP) client with multi-target coverage support."""

import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import uuid


def make_temp_dir(repo_root, prefix="tmp-"):
    """Create a real non-virtualized temp dir (avoids Windows Store Python MSIX %TEMP% sandboxing)."""
    base = os.path.join(repo_root, "test-results", ".tmp")
    os.makedirs(base, exist_ok=True)
    path = os.path.join(base, f"{prefix}{uuid.uuid4().hex[:10]}")
    os.makedirs(path, exist_ok=True)
    return path


def cleanup_temp_dir(path):
    if not path:
        return
    for _ in range(8):
        if not os.path.exists(path):
            break
        shutil.rmtree(path, ignore_errors=True)
        if os.path.exists(path):
            time.sleep(0.12)


def find_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def chrome_launch_args(chrome_bin, profile_dir, cdp_port=None, url="about:blank", extra_flags=None):
    cmd = [
        chrome_bin,
        "--headless=new",
        "--disable-gpu",
        "--autoplay-policy=no-user-gesture-required",
        f"--user-data-dir={profile_dir}",
    ]
    if os.name != "nt":
        cmd.append("--no-sandbox")
    if extra_flags:
        cmd.extend(extra_flags)
    if cdp_port:
        cmd.append(f"--remote-debugging-port={cdp_port}")
    cmd.append(url)
    return cmd


def close_cdp_chrome(proc, cdp, profile_dir):
    if cdp:
        try:
            cdp.call("Browser.close", timeout=3)
        except Exception:
            pass
        cdp.close()
    if proc:
        try:
            proc.terminate()
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    time.sleep(0.15)
    cleanup_temp_dir(profile_dir)


class MinimalWebSocket:
    """Minimal RFC 6455 WebSocket client over Python stdlib sockets."""

    def __init__(self, ws_url, timeout=30):
        parsed = urllib.parse.urlparse(ws_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query

        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))

        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("WebSocket handshake closed unexpectedly")
            buf += chunk
        header, remainder = buf.split(b"\r\n\r\n", 1)
        if b"101" not in header.split(b"\r\n", 1)[0]:
            raise RuntimeError(f"WebSocket upgrade failed: {header!r}")
        self._buf = bytearray(remainder)
        self._send_lock = threading.Lock()

    def _read_exact(self, n):
        while len(self._buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("WebSocket EOF")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def send_text(self, text):
        payload = text.encode("utf-8")
        mask = os.urandom(4)
        header = bytearray([0x81])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        with self._send_lock:
            self.sock.sendall(bytes(header) + masked)

    def _send_pong(self, payload):
        mask = os.urandom(4)
        header = bytearray([0x8A, 0x80 | min(125, len(payload))])
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload[:125]))
        with self._send_lock:
            self.sock.sendall(bytes(header) + masked)

    def recv_text(self):
        chunks = []
        while True:
            b1, b2 = self._read_exact(2)
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else None
            data = self._read_exact(length)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if opcode == 0x8:
                raise RuntimeError("WebSocket closed by browser")
            if opcode == 0x9:
                self._send_pong(data)
                continue
            if opcode == 0xA:
                continue
            chunks.append(data)
            if fin:
                return b"".join(chunks).decode("utf-8")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def wait_for_cdp_page_ws(cdp_port, timeout=15):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json/list", timeout=2) as r:
                targets = json.loads(r.read().decode("utf-8"))
                for t in targets:
                    if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                        return t["webSocketDebuggerUrl"]
        except Exception:
            time.sleep(0.12)
    raise RuntimeError(f"Timed out connecting to Chrome CDP on port {cdp_port}")


class CdpSession:
    """Threaded CDP client supporting flat child sessions (iframes, Web Workers, Service Workers)."""

    def __init__(self, ws_url, timeout=30):
        self.ws = MinimalWebSocket(ws_url, timeout=timeout)
        self._lock = threading.Lock()
        self._next_id = 1
        self._pending = {}
        self._event_handlers = {}
        self._child_sessions = {}
        self._collected_worker_coverage = []
        self._snapshot_lock = threading.Lock()
        self._bootstrapping = 0
        self._closed = False
        self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
        self._reader_thread.start()

    def on(self, method, handler):
        with self._lock:
            self._event_handlers.setdefault(method, []).append(handler)

    def _read_loop(self):
        while not self._closed:
            try:
                raw = self.ws.recv_text()
            except Exception:
                break
            try:
                msg = json.loads(raw)
            except Exception:
                continue

            if "id" in msg:
                req_id = msg["id"]
                with self._lock:
                    entry = self._pending.pop(req_id, None)
                if entry is not None:
                    ev, box = entry
                    box["msg"] = msg
                    ev.set()
            elif "method" in msg:
                method = msg["method"]
                with self._lock:
                    handlers = list(self._event_handlers.get(method, []))
                for h in handlers:
                    try:
                        h(msg)
                    except Exception:
                        pass

        # Wake any waiting callers if socket dropped
        with self._lock:
            for ev, box in self._pending.values():
                box["error"] = RuntimeError("CDP connection closed")
                ev.set()
            self._pending.clear()

    def call(self, method, params=None, session_id=None, timeout=30):
        with self._lock:
            req_id = self._next_id
            self._next_id += 1
            ev = threading.Event()
            box = {}
            self._pending[req_id] = (ev, box)

        payload = {"id": req_id, "method": method, "params": params or {}}
        if session_id:
            payload["sessionId"] = session_id
        self.ws.send_text(json.dumps(payload))

        if not ev.wait(timeout=timeout):
            with self._lock:
                self._pending.pop(req_id, None)
            raise TimeoutError(f"CDP call timed out: {method}")

        if "error" in box:
            raise box["error"]
        msg = box["msg"]
        if "error" in msg:
            raise RuntimeError(f"CDP error in {method}: {msg['error']}")
        return msg.get("result", {})

    def send_async(self, method, params=None, session_id=None):
        with self._lock:
            req_id = self._next_id
            self._next_id += 1
        payload = {"id": req_id, "method": method, "params": params or {}}
        if session_id:
            payload["sessionId"] = session_id
        self.ws.send_text(json.dumps(payload))

    def enable_coverage_with_workers(self):
        """Enable V8 precise coverage on the main page AND auto-attached Web/Service Workers."""
        self.call("Profiler.enable")
        self.call("Profiler.startPreciseCoverage", {"callCount": True, "detailed": True})
        self.call("Runtime.enable")
        self.call("Runtime.addBinding", {"name": "__cdpFlushWorkerCoverage"})

        def handle_binding(msg):
            params = msg.get("params", {})
            if params.get("name") != "__cdpFlushWorkerCoverage":
                return
            token = params.get("payload", "")

            def do_flush():
                try:
                    # Wait briefly if a worker attach bootstrap is mid-flight
                    for _ in range(15):
                        with self._lock:
                            busy = self._bootstrapping
                        if busy == 0:
                            break
                        time.sleep(0.01)
                    snaps = self.snapshot_child_coverage()
                    if snaps:
                        with self._lock:
                            self._collected_worker_coverage.extend(snaps)
                finally:
                    try:
                        self.send_async(
                            "Runtime.evaluate",
                            {
                                "expression": (
                                    f"window.__cdpFlushCallbacks && window.__cdpFlushCallbacks[{json.dumps(token)}] "
                                    f"&& window.__cdpFlushCallbacks[{json.dumps(token)}]()"
                                )
                            },
                        )
                    except Exception:
                        pass

            threading.Thread(target=do_flush, daemon=True).start()

        def handle_attach(msg):
            params = msg.get("params", {})
            sid = params.get("sessionId")
            tinfo = params.get("targetInfo", {})
            ttype = tinfo.get("type", "")
            if not sid:
                return

            with self._lock:
                self._bootstrapping += 1

            def bootstrap_child():
                try:
                    if "worker" in ttype:
                        with self._lock:
                            self._child_sessions[sid] = tinfo
                        self.call("Profiler.enable", session_id=sid, timeout=5)
                        self.call(
                            "Profiler.startPreciseCoverage",
                            {"callCount": True, "detailed": True},
                            session_id=sid,
                            timeout=5,
                        )
                except Exception:
                    pass
                finally:
                    with self._lock:
                        self._bootstrapping = max(0, self._bootstrapping - 1)
                    try:
                        self.call("Runtime.runIfWaitingForDebugger", session_id=sid, timeout=5)
                    except Exception:
                        pass

            threading.Thread(target=bootstrap_child, daemon=True).start()

        def handle_detach(msg):
            sid = msg.get("params", {}).get("sessionId")
            if sid:
                with self._lock:
                    self._child_sessions.pop(sid, None)

        self.on("Runtime.bindingCalled", handle_binding)
        self.on("Target.attachedToTarget", handle_attach)
        self.on("Target.detachedFromTarget", handle_detach)
        self.call(
            "Target.setAutoAttach",
            {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True},
        )

    def collect_all_coverage(self):
        """Collect merged V8 script coverage from main page + all attached & flushed child/worker sessions."""
        merged_scripts = []
        main_res = self.call("Profiler.takePreciseCoverage")
        merged_scripts.extend(main_res.get("result", []))

        with self._snapshot_lock:
            with self._lock:
                child_sids = list(self._child_sessions.keys())
                flushed = list(self._collected_worker_coverage)

            merged_scripts.extend(flushed)
            for sid in child_sids:
                try:
                    res = self.call("Profiler.takePreciseCoverage", session_id=sid, timeout=8)
                    merged_scripts.extend(res.get("result", []))
                except Exception:
                    pass

        try:
            self.call("Profiler.stopPreciseCoverage")
        except Exception:
            pass
        return {"result": merged_scripts}

    def snapshot_child_coverage(self):
        """Snapshot coverage from active child/worker sessions before they terminate."""
        with self._snapshot_lock:
            with self._lock:
                child_sids = list(self._child_sessions.keys())
            out = []
            for sid in child_sids:
                try:
                    res = self.call("Profiler.takePreciseCoverage", session_id=sid, timeout=8)
                    out.extend(res.get("result", []))
                except Exception:
                    pass
            return out

    def evaluate(self, expression, await_promise=True, timeout=30):
        res = self.call(
            "Runtime.evaluate",
            {
                "expression": expression,
                "returnByValue": True,
                "awaitPromise": await_promise,
            },
            timeout=timeout,
        )
        if "exceptionDetails" in res:
            desc = res["exceptionDetails"].get("text", "Runtime exception")
            exc = res["exceptionDetails"].get("exception", {})
            raise RuntimeError(f"{desc}: {exc.get('description', '')}")
        return res.get("result", {}).get("value")

    def close(self):
        self._closed = True
        self.ws.close()
