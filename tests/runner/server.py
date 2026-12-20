"""Multi-mode local HTTP server for Lyricsync tests (root, subpath, strict CSP, mock CDN)."""

import http.server
import json
import os
import socketserver
import sys
import threading
import urllib.parse


MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".wav": "audio/wav",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
}

STRICT_CSP = (
    "default-src 'self'; "
    "script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'; "
    "style-src 'self'; "
    "img-src 'self' data: blob:; "
    "media-src 'self' blob:; "
    "connect-src 'self' https://huggingface.co https://cdn.jsdelivr.net; "
    "worker-src 'self' blob:; "
    "object-src 'none'; "
    "base-uri 'self'"
)

MOCK_TRANSFORMERS_ESM = r"""
export const env = {
    allowLocalModels: true,
    useBrowserCache: false,
    backends: {
        onnx: {
            wasm: {
                numThreads: 4,
                proxy: true,
            },
        },
    },
};

let loadCount = 0;
let disposedCount = 0;

export async function pipeline(task, modelId, opts) {
    const mode = new URL(import.meta.url).searchParams.get('mode') || 'ok';
    if (mode === 'import_fail') {
        throw new Error('Mock CDN load error');
    }
    loadCount++;

    const cb = opts && typeof opts.progress_callback === 'function' ? opts.progress_callback : null;
    if (cb) {
        cb({ file: 'onnx/encoder_model_quantized.onnx', status: 'initiate', total: 1000, loaded: 0 });
        cb({ file: 'onnx/encoder_model_quantized.onnx', status: 'progress', total: 1000, loaded: 250 });
        cb({ file: 'onnx/encoder_model_quantized.onnx', status: 'progress', total: 1000, loaded: 250 });
        cb({ file: 'onnx/encoder_model_quantized.onnx', status: 'progress', total: 1000, loaded: 750 });
        cb({ file: 'onnx/encoder_model_quantized.onnx', status: 'done', total: 1000, loaded: 1000 });
        cb({ file: 'tokenizer.json', status: 'progress', progress: 50 });
        cb(null);
    }

    if (mode === 'pipeline_error') {
        throw new Error('Mock model pipeline failure');
    }

    async function run(audioSlice, callOpts) {
        if (mode === 'word_fallback' && callOpts && callOpts.return_timestamps === 'word') {
            throw new Error('Word timestamps unsupported');
        }
        if (mode === 'transcribe_error') {
            throw new Error('Mock inference error');
        }
        const durSec = audioSlice ? audioSlice.length / 16000 : 1.0;
        const langTag = callOpts && callOpts.language ? callOpts.language : 'default';
        return {
            chunks: [
                { text: '[Music]', timestamp: [0.0, 0.2] },
                { text: 'Hello', timestamp: [0.25, Math.min(durSec, 0.75)] },
                { text: 'world', timestamp: [0.75, Math.min(durSec, 1.35)] },
                { text: langTag, timestamp: [1.35, Math.min(durSec, 1.75)] },
            ],
        };
    }

    run.dispose = async function () {
        disposedCount++;
    };
    run.meta = { task, modelId, loadCount, getDisposed: () => disposedCount };
    return run;
}
"""


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError, OSError)):
            return
        super().handle_error(request, client_address)


class TestHttpServer:
    """Thread-safe local HTTP test server with subpath, CSP, and mock CDN support."""

    def __init__(self, repo_root, mount_prefix="/", strict_csp=False, extra_routes=None):
        self.repo_root = os.path.abspath(repo_root)
        self.mount_prefix = "/" + mount_prefix.strip("/") + "/" if mount_prefix.strip("/") else "/"
        self.strict_csp = strict_csp
        self.extra_routes = dict(extra_routes or {})
        self.reports = {}
        self.report_events = {}
        self.missing_paths = []
        self._lock = threading.Lock()
        self._httpd = None
        self.port = 0

    def wait_for_report(self, endpoint="/__test_report", timeout=90):
        with self._lock:
            ev = self.report_events.setdefault(endpoint, threading.Event())
        ev.wait(timeout=timeout)
        with self._lock:
            return self.reports.get(endpoint)

    def reset_report(self, endpoint="/__test_report"):
        with self._lock:
            self.reports.pop(endpoint, None)
            if endpoint in self.report_events:
                self.report_events[endpoint].clear()

    def base_url(self):
        return f"http://127.0.0.1:{self.port}{self.mount_prefix}"

    def start(self):
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt, *a):
                pass

            def _send_bytes(self, status, data, content_type, extra_headers=None):
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                if parent.strict_csp and content_type.startswith("text/html"):
                    self.send_header("Content-Security-Policy", STRICT_CSP)
                if extra_headers:
                    for k, v in extra_headers.items():
                        self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                parsed = urllib.parse.urlparse(self.path)
                path = parsed.path
                if path in ("/__test_report", "/__e2e_report", "/__visual_report", "/__wasm_report"):
                    length = int(self.headers.get("Content-Length", "0"))
                    raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                    try:
                        payload = json.loads(raw)
                    except Exception:
                        payload = {"raw": raw}
                    with parent._lock:
                        parent.reports[path] = payload
                        ev = parent.report_events.setdefault(path, threading.Event())
                        ev.set()
                    self._send_bytes(200, b"ok", "text/plain; charset=utf-8")
                    return
                self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")

            def do_GET(self):
                parsed = urllib.parse.urlparse(self.path)
                path = parsed.path

                if path in parent.extra_routes:
                    ctype, body = parent.extra_routes[path]
                    data = body.encode("utf-8") if isinstance(body, str) else body
                    self._send_bytes(200, data, ctype)
                    return

                # Mock CDN endpoint for local deterministic whisperWorker.js testing
                if path == "/__mock_cdn/transformers.js":
                    qs = urllib.parse.parse_qs(parsed.query)
                    if qs.get("mode", [""])[0] == "http_404":
                        self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")
                        return
                    self._send_bytes(200, MOCK_TRANSFORMERS_ESM.encode("utf-8"), "application/javascript; charset=utf-8")
                    return

                # Strip configured mount prefix (supports both `/` and `/lyricsync/`)
                if parent.mount_prefix != "/":
                    if path == parent.mount_prefix.rstrip("/"):
                        self.send_response(302)
                        self.send_header("Location", parent.mount_prefix)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    if not path.startswith(parent.mount_prefix):
                        with parent._lock:
                            parent.missing_paths.append(path)
                        self._send_bytes(404, b"Outside mount prefix", "text/plain; charset=utf-8")
                        return
                    rel = path[len(parent.mount_prefix):]
                else:
                    rel = path.lstrip("/")

                if not rel or rel.endswith("/"):
                    rel = rel + "index.html"

                full_path = os.path.abspath(os.path.join(parent.repo_root, rel.replace("/", os.sep)))
                if not full_path.startswith(parent.repo_root) or not os.path.isfile(full_path):
                    with parent._lock:
                        parent.missing_paths.append(path)
                    self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")
                    return

                ext = os.path.splitext(full_path)[1].lower()
                ctype = MIME_TYPES.get(ext, "application/octet-stream")
                with open(full_path, "rb") as f:
                    data = f.read()
                self._send_bytes(200, data, ctype)

        self._httpd = ThreadedTCPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        threading.Thread(target=self._httpd.serve_forever, daemon=True).start()
        return self

    def stop(self):
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
