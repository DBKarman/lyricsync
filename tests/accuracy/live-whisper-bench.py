#!/usr/bin/env python3
"""Live Whisper WASM Stereo Music Accuracy Benchmark (for scheduled / [test-wasm] CI)."""

import json
import os
import shutil
import subprocess
import sys
import tempfile

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, REPO_ROOT)

from tests.runner.cdp import (
    CdpSession,
    chrome_launch_args,
    close_cdp_chrome,
    find_free_port,
    make_temp_dir,
    wait_for_cdp_page_ws,
)
from tests.runner.cli import find_browser
from tests.runner.server import TestHttpServer


BENCH_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>Live Whisper WASM Accuracy Gate</title></head>
<body>
<script src="/js/domain/lrc.js"></script>
<script src="/js/domain/vocalIsolator.js"></script>
<script src="/js/domain/aligner.js"></script>
<script src="/js/services/autoSync.js"></script>
<script>
(async function () {
    const SR = 16000;
    const INTRO_SEC = 8.0;
    const LINES = [
        { text: 'And so my fellow Americans' },
        { text: 'ask not what your country can do for you' },
        { text: 'ask what you can do for your country' },
    ];
    let seed = 12345;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; }
    function rms(arr) { let s = 0; for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i]; return Math.sqrt(s / Math.max(1, arr.length)); }
    function encodeWav(left, right) {
        const n = left.length, ch = right ? 2 : 1;
        const buf = new ArrayBuffer(44 + n * ch * 2);
        const v = new DataView(buf);
        function ws(o, s) { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
        ws(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
        v.setUint32(24, SR, true); v.setUint32(28, SR * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
        ws(36, 'data'); v.setUint32(40, n * ch * 2, true);
        let o = 44;
        for (let i = 0; i < n; i++) {
            v.setInt16(o, Math.max(-1, Math.min(1, left[i])) * 32767, true); o += 2;
            if (right) { v.setInt16(o, Math.max(-1, Math.min(1, right[i])) * 32767, true); o += 2; }
        }
        return new File([buf], 'mix.wav', { type: 'audio/wav' });
    }
    function buildMix(vocal, ratio) {
        const introN = Math.round(INTRO_SEC * SR);
        const n = introN + vocal.length + SR;
        const instL = new Float32Array(n), instR = new Float32Array(n), center = new Float32Array(n);
        seed = 12345;
        const chordL = [220, 277.18, 329.63, 440], chordR = [221.3, 278.6, 331.1, 441.7];
        for (let i = 0; i < n; i++) {
            const t = i / SR;
            let gl = 0, gr = 0;
            for (let k = 0; k < chordL.length; k++) {
                for (let h = 1; h <= 4; h++) {
                    gl += Math.sin(2 * Math.PI * chordL[k] * h * t) / h;
                    gr += Math.sin(2 * Math.PI * chordR[k] * h * t + 0.7 * h) / h;
                }
            }
            instL[i] = 0.18 * gl + 0.08 * rnd();
            instR[i] = 0.18 * gr + 0.08 * rnd();
            // Center-panned bass + kick (beat 1 & 3) + sharp broadband snare crack (beat 2 & 4)
            const barT = t % 1.0;
            const kick = (barT < 0.09 || (barT >= 0.5 && barT < 0.59)) ? 0.75 * Math.sin(2 * Math.PI * 72 * t) : 0;
            const snarePos = barT >= 0.25 && barT < 0.28 ? barT - 0.25 : (barT >= 0.75 && barT < 0.78 ? barT - 0.75 : -1);
            const snare = snarePos >= 0 ? 0.55 * Math.exp(-snarePos / 0.008) * rnd() : 0;
            center[i] = 0.45 * Math.sin(2 * Math.PI * 55 * t) + kick + snare;
        }
        const g = (ratio * rms(vocal)) / Math.max(1e-9, rms(instL) * 0.5 + rms(instR) * 0.5 + rms(center));
        const left = new Float32Array(n), right = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const vi = i - introN;
            const voc = vi >= 0 && vi < vocal.length ? vocal[vi] : 0;
            left[i] = voc + g * (instL[i] + center[i]);
            right[i] = voc + g * (instR[i] + center[i]);
        }
        let peak = 0;
        for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
        const norm = peak > 0.95 ? 0.95 / peak : 1;
        for (let i = 0; i < n; i++) { left[i] *= norm; right[i] *= norm; }
        return { left, right };
    }
    try {
        const resp = await fetch('https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav');
        if (!resp.ok) throw new Error('jfk fetch ' + resp.status);
        const ab = await resp.arrayBuffer();
        const decoded = await new AudioContext({ sampleRate: SR }).decodeAudioData(ab.slice(0));
        const vocal = new Float32Array(decoded.getChannelData(0));

        const svc = window.Lyricsync.Services.AutoSync.createAutoSyncService({
            aligner: window.Lyricsync.Domain.Aligner,
            vocalIsolator: window.Lyricsync.Domain.VocalIsolator,
        });
        const modelId = 'onnx-community/whisper-base.en_timestamped';
        const clean = await svc.run({ file: encodeWav(vocal, null), lines: LINES, modelId: modelId, isolateVocals: false });
        const truth = clean.lines.map(l => Math.round((l.time + INTRO_SEC) * 100) / 100);

        const mix = buildMix(vocal, 1.5);
        const res = await svc.run({ file: encodeWav(mix.left, mix.right), lines: LINES, modelId: modelId, isolateVocals: true, includeWords: true });
        const times = res.lines.map(l => l.time);
        const errs = times.map((t, i) => Math.abs(t - truth[i]));
        const maxErr = Math.round(Math.max.apply(null, errs) * 100) / 100;
        const meanErr = Math.round((errs.reduce((a, b) => a + b, 0) / errs.length) * 100) / 100;
        svc.dispose();

        const ok = res.matchedLineCount === 3 && maxErr <= 0.75 && meanErr <= 0.40;
        await fetch('/__wasm_report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok, modelId, introSec: INTRO_SEC, times, truth, maxErr, meanErr, matchedLines: res.matchedLineCount, pass2RecoveredGaps: res.pass2RecoveredGaps || 0 }),
        });
    } catch (err) {
        await fetch('/__wasm_report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }),
        });
    }
})();
</script>
</body>
</html>
"""


def main():
    chrome = find_browser("chromium")
    if not chrome:
        print("ERROR: Chromium not found.")
        sys.exit(1)

    server = TestHttpServer(
        REPO_ROOT,
        extra_routes={"/__wasm_bench.html": ("text/html; charset=utf-8", BENCH_HTML)},
    ).start()
    profile_dir = make_temp_dir(REPO_ROOT, prefix="lyricsync-live-wasm-")
    proc = None
    cdp = None
    try:
        cdp_port = find_free_port()
        proc = subprocess.Popen(
            chrome_launch_args(chrome, profile_dir, cdp_port=cdp_port, url="about:blank"),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        ws_url = wait_for_cdp_page_ws(cdp_port, timeout=15)
        cdp = CdpSession(ws_url, timeout=30)
        cdp.call("Page.enable")
        cdp.send_async("Page.navigate", {"url": f"{server.base_url()}__wasm_bench.html"})
        res = server.wait_for_report("/__wasm_report", timeout=240)
        print(json.dumps(res, indent=2))
        if not res or not res.get("ok"):
            sys.exit(1)
    finally:
        close_cdp_chrome(proc, cdp, profile_dir)
        server.stop()


if __name__ == "__main__":
    main()
