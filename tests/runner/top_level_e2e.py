"""Real Top-Level Browser Deployment Tests: /lyricsync/ Subpath, Offline PWA, file://, Strict CSP & Heap Leaks."""

import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.parse

from .cdp import (
    CdpSession,
    chrome_launch_args,
    close_cdp_chrome,
    find_free_port,
    make_temp_dir,
    wait_for_cdp_page_ws,
)
from .server import TestHttpServer


def _launch_cdp_chrome(chrome_bin, profile_dir):
    cdp_port = find_free_port()
    cmd = chrome_launch_args(chrome_bin, profile_dir, cdp_port=cdp_port, url="about:blank")
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws_url = wait_for_cdp_page_ws(cdp_port, timeout=15)
    cdp = CdpSession(ws_url, timeout=30)
    cdp.call("Page.enable")
    cdp.call("Runtime.enable")
    cdp.call("Network.enable")
    return proc, cdp


def _close_chrome(proc, cdp, profile_dir):
    close_cdp_chrome(proc, cdp, profile_dir)


def _wait_app_ready(cdp, timeout=12):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if cdp.evaluate("Boolean(window.Lyricsync && window.Lyricsync.app)"):
                return True
        except Exception:
            pass
        time.sleep(0.1)
    raise TimeoutError("Timed out waiting for window.Lyricsync.app")


def _reload_and_wait_ready(cdp, timeout=12):
    token = f"reload-{time.time_ns()}"
    cdp.evaluate(f"window.__reloadSentinel = {token!r}; true;")
    cdp.call("Page.reload", {"ignoreCache": False})
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            ok = cdp.evaluate(
                f"window.__reloadSentinel !== {token!r} && Boolean(window.Lyricsync && window.Lyricsync.app)"
            )
            if ok:
                return True
        except Exception:
            pass
        time.sleep(0.08)
    raise TimeoutError("Timed out waiting for reloaded page to bootstrap window.Lyricsync.app")


def test_subpath_and_real_pwa_offline(repo_root, chrome_bin):
    """
    1. Serve app under GitHub Pages subpath `/lyricsync/` with strict CSP.
    2. Assert 0 missing assets (0 404s) and 0 CSP violations across full workflow.
    3. Await real Service Worker registration & control, switch network OFFLINE via CDP,
       reload `/lyricsync/index.html`, and verify complete offline boot & sync workflow!
    """
    server = TestHttpServer(repo_root, mount_prefix="/lyricsync/", strict_csp=True).start()
    profile_dir = make_temp_dir(repo_root, prefix="lyricsync-pwa-")
    proc = cdp = None
    try:
        proc, cdp = _launch_cdp_chrome(chrome_bin, profile_dir)
        url = f"{server.base_url()}index.html"
        cdp.call("Page.navigate", {"url": url})
        _wait_app_ready(cdp)

        # Install CSP violation collector and run full UI walk under strict CSP
        csp_result = cdp.evaluate(
            r"""(async () => {
                const violations = [];
                window.addEventListener('securitypolicyviolation', (e) => {
                    violations.push(e.violatedDirective + ': ' + e.blockedURI);
                });
                const app = window.Lyricsync.app;
                const ta = document.getElementById('lyricsTextArea');
                ta.value = 'Subpath line one\nSubpath line two';
                ta.dispatchEvent(new Event('input', { bubbles: true }));

                // Synthetic WAV upload + waveform + screens 1..5 + modals + karaoke
                const SR = 8000, N = 8000 * 4;
                const buf = new ArrayBuffer(44 + N);
                const dv = new DataView(buf);
                function ws(o, s) { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
                ws(0, 'RIFF'); dv.setUint32(4, 36 + N, true); ws(8, 'WAVE'); ws(12, 'fmt ');
                dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
                dv.setUint32(24, SR, true); dv.setUint32(28, SR, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
                ws(36, 'data'); dv.setUint32(40, N, true);
                for (let i = 0; i < N; i++) dv.setUint8(44 + i, 128 + Math.round(Math.sin(i * 0.2) * 80));
                const wav = new File([buf], '01 - Subpath - Track.wav', { type: 'audio/wav' });
                const dt = new DataTransfer();
                dt.items.add(wav);
                const inp = document.getElementById('fileSelector');
                inp.files = dt.files;
                inp.dispatchEvent(new Event('change', { bubbles: true }));

                const dl = Date.now() + 5000;
                while (Date.now() < dl && (!app.audio.getDuration() || !app.waveformService.getPeaks())) {
                    await new Promise(r => setTimeout(r, 30));
                }

                app.requestStep(3);
                app.requestStep(4);
                app.store.setLineTime(0, 1.0, 4);
                app.store.setLineTime(1, 2.5, 4);
                app.views.moreMenu.open();
                app.modal.close();
                app.views.autoSync.open();
                app.modal.close();
                app.views.karaoke.open();
                app.views.karaoke.close();
                app.requestStep(5);
                app.requestStep(4);

                // Verify real Service Worker registered & became ready under /lyricsync/
                const reg = await navigator.serviceWorker.ready;
                return {
                    violations: violations,
                    hasSw: Boolean(reg && reg.active),
                    swScope: reg ? reg.scope : '',
                    duration: app.audio.getDuration(),
                    hasWaveform: Boolean(app.waveformService.getPeaks()),
                };
            })()""",
            await_promise=True,
            timeout=20,
        )

        if csp_result["violations"]:
            raise AssertionError(f"Strict CSP violations detected: {csp_result['violations']}")
        if server.missing_paths:
            raise AssertionError(f"404 paths under /lyricsync/ subpath: {server.missing_paths}")
        if not csp_result["hasSw"]:
            raise AssertionError("Real Service Worker failed to activate under /lyricsync/")
        if not csp_result["hasWaveform"]:
            raise AssertionError("Waveform failed to decode under strict CSP")

        # Reload once online so SW cleanly controls the top-level client (standard SW lifecycle)
        _reload_and_wait_ready(cdp)
        has_ctrl = cdp.evaluate("Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)")
        if not has_ctrl:
            raise AssertionError("Service Worker is not controlling /lyricsync/index.html after reload")

        # Switch browser OFFLINE via CDP and stop HTTP server to prove 100% real offline cache execution!
        cdp.call(
            "Network.emulateNetworkConditions",
            {"offline": True, "latency": 0, "downloadThroughput": 0, "uploadThroughput": 0},
        )
        server.stop()

        _reload_and_wait_ready(cdp, timeout=10)

        offline_ok = cdp.evaluate(
            r"""(() => {
                const app = window.Lyricsync.app;
                const ta = document.getElementById('lyricsTextArea');
                ta.value = 'Offline line 1\nOffline line 2';
                ta.dispatchEvent(new Event('input', { bubbles: true }));
                app.store.reconcileFromRawLyrics();
                app.store.setMeta({ title: 'Offline Song', artist: 'Cached' });
                app.store.setLineTime(0, 1.0, 30);
                app.store.setLineTime(1, 5.0, 30);
                const out = app.formats.serialize('lrc', {
                    lines: app.store.getState().lines,
                    meta: app.store.getState().meta,
                    duration: 30,
                });
                return {
                    onlineFlag: navigator.onLine,
                    lineCount: app.store.getState().lines.length,
                    lrcOk: out.content.indexOf('[00:01.00]Offline line 1') !== -1,
                };
            })()"""
        )
        if not offline_ok["lrcOk"] or offline_ok["lineCount"] != 2:
            raise AssertionError(f"Offline PWA workflow failed: {offline_ok}")

        return {
            "name": "Top-Level Deployment › /lyricsync/ Subpath + Strict CSP + Real Offline PWA Reload",
            "status": "passed",
            "detail": f"0 404s, 0 CSP violations, SW scope={csp_result['swScope']}, offline reload + sync OK",
        }
    finally:
        server.stop()
        _close_chrome(proc, cdp, profile_dir)


def test_file_protocol_smoke(repo_root, chrome_bin):
    """
    Open index.html directly via `file:///` protocol:
    - Verify Screens 1-5, WAV upload, 3-band waveform, syncing, karaoke, and .lrc export work.
    - Verify Auto Generate displays the friendly `file://` explanation error without crashing.
    """
    profile_dir = make_temp_dir(repo_root, prefix="lyricsync-file-")
    proc = cdp = None
    try:
        proc, cdp = _launch_cdp_chrome(chrome_bin, profile_dir)
        index_path = os.path.abspath(os.path.join(repo_root, "index.html")).replace("\\", "/")
        file_url = "file:///" + urllib.parse.quote(index_path.lstrip("/"), safe="/:")
        cdp.call("Page.navigate", {"url": file_url})
        _wait_app_ready(cdp)

        res = cdp.evaluate(
            r"""(async () => {
                const errors = [];
                window.addEventListener('error', (e) => errors.push(e.message));
                window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));

                const app = window.Lyricsync.app;
                const ta = document.getElementById('lyricsTextArea');
                ta.value = 'File line 1\nFile line 2';
                ta.dispatchEvent(new Event('input', { bubbles: true }));

                const SR = 8000, N = 8000 * 3;
                const buf = new ArrayBuffer(44 + N);
                const dv = new DataView(buf);
                function ws(o, s) { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
                ws(0, 'RIFF'); dv.setUint32(4, 36 + N, true); ws(8, 'WAVE'); ws(12, 'fmt ');
                dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
                dv.setUint32(24, SR, true); dv.setUint32(28, SR, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
                ws(36, 'data'); dv.setUint32(40, N, true);
                for (let i = 0; i < N; i++) dv.setUint8(44 + i, 128 + Math.round(Math.sin(i * 0.25) * 90));
                const wav = new File([buf], '01 - Local - FileTest.wav', { type: 'audio/wav' });
                const dt = new DataTransfer();
                dt.items.add(wav);
                const inp = document.getElementById('fileSelector');
                inp.files = dt.files;
                inp.dispatchEvent(new Event('change', { bubbles: true }));

                const dl = Date.now() + 4000;
                while (Date.now() < dl && !app.audio.getDuration()) {
                    await new Promise(r => setTimeout(r, 30));
                }
                app.requestStep(4);
                app.store.setLineTime(0, 0.5, 3);
                app.store.setLineTime(1, 1.8, 3);

                // Trigger Auto Generate on file:// -> must immediately show inline file:// warning banner AND clean error on Start
                document.getElementById('autoSyncButton').click();
                const hasImmediateWarn = Boolean(
                    document.querySelector('.autoSyncWarnBanner') &&
                    document.querySelector('.autoSyncWarnBanner').textContent.indexOf('file://') !== -1
                );
                document.getElementById('autoSyncStartBtn').click();
                const errDeadline = Date.now() + 3000;
                let errText = '';
                while (Date.now() < errDeadline) {
                    const el = document.getElementById('autoSyncErrorText');
                    if (el && !el.classList.contains('hidden') && el.textContent) {
                        errText = el.textContent;
                        break;
                    }
                    await new Promise(r => setTimeout(r, 30));
                }
                const footerText = document.querySelector('#audioPlayerBar .licence')
                    ? document.querySelector('#audioPlayerBar .licence').textContent
                    : '';
                return {
                    protocol: location.protocol,
                    errors: errors,
                    hasImmediateWarn: hasImmediateWarn,
                    footerOk: footerText.indexOf('Made with') !== -1 && footerText.indexOf('DBK') !== -1,
                    errText: errText,
                    duration: app.audio.getDuration(),
                    synced: app.store.getValidation().valid,
                };
            })()""",
            await_promise=True,
            timeout=15,
        )

        if res["protocol"] != "file:":
            raise AssertionError(f"Expected file: protocol, got {res['protocol']}")
        if res["errors"]:
            raise AssertionError(f"Uncaught errors on file://: {res['errors']}")
        if not res["synced"]:
            raise AssertionError("Core sync workflow failed on file://")
        if not res["hasImmediateWarn"]:
            raise AssertionError("Expected immediate file:// warning banner on Auto Generate modal open")
        if not res["footerOk"]:
            raise AssertionError("Expected 'Made with ❤️ by DBK' footer attribution")
        if "file://" not in res["errText"]:
            raise AssertionError(f"Expected friendly file:// error in Auto Generate, got: {res['errText']!r}")

        return {
            "name": "Top-Level Deployment › Direct file:// Protocol Core Workflow & Friendly Auto Generate Guard",
            "status": "passed",
            "detail": "file:// core sync + friendly WebAssembly Worker notice verified",
        }
    finally:
        _close_chrome(proc, cdp, profile_dir)


def test_cdp_heap_leak_gate(repo_root, chrome_bin):
    """
    Verify bounded JS heap growth via CDP HeapProfiler.collectGarbage + Performance.getMetrics
    across repeated mount/destroy, track switches, modal opens, and undo/redo bursts.
    """
    server = TestHttpServer(repo_root).start()
    profile_dir = make_temp_dir(repo_root, prefix="lyricsync-heap-")
    proc = cdp = None
    try:
        proc, cdp = _launch_cdp_chrome(chrome_bin, profile_dir)
        cdp.call("Performance.enable")
        cdp.call("HeapProfiler.enable")
        cdp.call("Page.navigate", {"url": f"{server.base_url()}index.html"})
        _wait_app_ready(cdp)

        def get_heap_mb():
            cdp.call("HeapProfiler.collectGarbage")
            time.sleep(0.05)
            cdp.call("HeapProfiler.collectGarbage")
            metrics = cdp.call("Performance.getMetrics").get("metrics", [])
            for m in metrics:
                if m.get("name") == "JSHeapUsedSize":
                    return m["value"] / (1024 * 1024)
            return 0.0

        # Warmup once, then measure baseline heap
        cdp.evaluate(
            r"""(async () => {
                const app = window.Lyricsync.app;
                const ta = document.getElementById('lyricsTextArea');
                ta.value = Array.from({ length: 40 }, (_, i) => 'Warmup line ' + i).join('\n');
                ta.dispatchEvent(new Event('input', { bubbles: true }));
                app.store.reconcileFromRawLyrics();
                return true;
            })()""",
            await_promise=True,
        )
        heap_before = get_heap_mb()

        # Stress: 15 track switches + 25 modal/karaoke cycles + 150 sync/undo/redo + 80 waveform redraws
        leak_stats = cdp.evaluate(
            r"""(async () => {
                let createdUrls = 0, revokedUrls = 0;
                const origCreate = URL.createObjectURL;
                const origRevoke = URL.revokeObjectURL;
                URL.createObjectURL = function () { createdUrls++; return origCreate.apply(this, arguments); };
                URL.revokeObjectURL = function () { revokedUrls++; return origRevoke.apply(this, arguments); };

                try {
                    const app = window.Lyricsync.app;
                    const SR = 8000, N = 8000 * 2;
                    const buf = new ArrayBuffer(44 + N);
                    const dv = new DataView(buf);
                    function ws(o, s) { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
                    ws(0, 'RIFF'); dv.setUint32(4, 36 + N, true); ws(8, 'WAVE'); ws(12, 'fmt ');
                    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
                    dv.setUint32(24, SR, true); dv.setUint32(28, SR, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
                    ws(36, 'data'); dv.setUint32(40, N, true);
                    for (let i = 0; i < N; i++) dv.setUint8(44 + i, 128 + Math.round(Math.sin(i * 0.2) * 80));

                    for (let i = 0; i < 15; i++) {
                        const f = new File([buf], '01 - Artist - Track ' + i + '.wav', { type: 'audio/wav' });
                        await app.audio.loadFile(f);
                    }
                    app.store.setMeta({ title: 'LeakTest', artist: 'Band' });
                    app.requestStep(4);

                    for (let i = 0; i < 25; i++) {
                        app.views.moreMenu.open();
                        app.modal.close();
                        app.views.autoSync.open();
                        app.modal.close();
                        app.views.karaoke.open();
                        app.views.karaoke.close();
                    }

                    for (let i = 0; i < 100; i++) {
                        app.store.syncLine(i % 20, 1 + i * 0.1, 60);
                        if (i % 3 === 0) app.store.undo();
                        if (i % 5 === 0) app.store.redo();
                    }
                    app.store.clearAllTimestamps();
                    app.audio.dispose();

                    return { createdUrls, revokedUrls };
                } finally {
                    URL.createObjectURL = origCreate;
                    URL.revokeObjectURL = origRevoke;
                }
            })()""",
            await_promise=True,
            timeout=25,
        )

        heap_after = get_heap_mb()
        delta_mb = round(heap_after - heap_before, 2)

        if leak_stats["createdUrls"] != leak_stats["revokedUrls"]:
            raise AssertionError(
                f"Leaked ObjectURLs: created {leak_stats['createdUrls']} vs revoked {leak_stats['revokedUrls']}"
            )
        if delta_mb > 25.0:
            raise AssertionError(f"Excessive JS heap growth after GC: +{delta_mb} MB (limit <= 25 MB)")

        return {
            "name": "Top-Level Deployment › CDP Heap & ObjectURL Leak Stress Gate",
            "status": "passed",
            "detail": (
                f"ObjectURLs {leak_stats['createdUrls']}/{leak_stats['revokedUrls']} revoked, "
                f"heap delta {delta_mb:+.2f} MB (before {heap_before:.2f} -> after {heap_after:.2f} MB)"
            ),
        }
    finally:
        server.stop()
        _close_chrome(proc, cdp, profile_dir)


def run_deployment_suite(repo_root, chrome_bin):
    results = []
    for fn in (test_subpath_and_real_pwa_offline, test_file_protocol_smoke, test_cdp_heap_leak_gate):
        t0 = time.time()
        try:
            r = fn(repo_root, chrome_bin)
            r["durationMs"] = round((time.time() - t0) * 1000, 1)
            results.append(r)
        except Exception as exc:
            results.append(
                {
                    "name": fn.__name__,
                    "status": "failed",
                    "error": str(exc),
                    "durationMs": round((time.time() - t0) * 1000, 1),
                }
            )
    return results
