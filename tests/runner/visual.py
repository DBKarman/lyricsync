"""Zero-dependency PNG decoder/encoder & visual regression suite via Chrome DevTools Protocol."""

import base64
import os
import shutil
import struct
import subprocess
import tempfile
import time
import zlib

from .cdp import (
    CdpSession,
    chrome_launch_args,
    close_cdp_chrome,
    find_free_port,
    make_temp_dir,
    wait_for_cdp_page_ws,
)
from .server import TestHttpServer


PNG_SIG = b"\x89PNG\r\n\x1a\n"


def _paeth(a, b, c):
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def decode_png_rgba(png_bytes):
    """Pure-Python PNG decoder supporting 8-bit RGB (type 2) and RGBA (type 6)."""
    if not png_bytes.startswith(PNG_SIG):
        raise ValueError("Invalid PNG signature")

    pos = 8
    width = height = bit_depth = color_type = 0
    idat = bytearray()

    while pos < len(png_bytes):
        length = struct.unpack("!I", png_bytes[pos : pos + 4])[0]
        ctype = png_bytes[pos + 4 : pos + 8]
        chunk = png_bytes[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, comp, filt, interlace = struct.unpack("!IIBBBBB", chunk)
            if bit_depth != 8 or color_type not in (2, 6) or interlace != 0:
                raise ValueError(f"Unsupported PNG format: bit_depth={bit_depth}, color_type={color_type}")
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break

    bpp = 4 if color_type == 6 else 3
    stride = width * bpp
    raw = zlib.decompress(bytes(idat))

    recon = bytearray(height * stride)
    src = 0
    for y in range(height):
        flt = raw[src]
        src += 1
        row_start = y * stride
        prev_start = (y - 1) * stride
        for x in range(stride):
            v = raw[src]
            src += 1
            a = recon[row_start + x - bpp] if x >= bpp else 0
            b = recon[prev_start + x] if y > 0 else 0
            c = recon[prev_start + x - bpp] if (y > 0 and x >= bpp) else 0
            if flt == 0:
                recon[row_start + x] = v
            elif flt == 1:
                recon[row_start + x] = (v + a) & 0xFF
            elif flt == 2:
                recon[row_start + x] = (v + b) & 0xFF
            elif flt == 3:
                recon[row_start + x] = (v + ((a + b) >> 1)) & 0xFF
            elif flt == 4:
                recon[row_start + x] = (v + _paeth(a, b, c)) & 0xFF
            else:
                raise ValueError(f"Unknown PNG filter {flt}")

    if bpp == 4:
        return width, height, bytes(recon)

    rgba = bytearray(width * height * 4)
    j = 0
    for i in range(0, len(recon), 3):
        rgba[j] = recon[i]
        rgba[j + 1] = recon[i + 1]
        rgba[j + 2] = recon[i + 2]
        rgba[j + 3] = 255
        j += 4
    return width, height, bytes(rgba)


def encode_png_rgba(width, height, rgba_bytes):
    """Pure-Python 8-bit RGBA PNG encoder."""
    def make_chunk(ctype, data):
        return (
            struct.pack("!I", len(data))
            + ctype
            + data
            + struct.pack("!I", zlib.crc32(ctype + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)
    stride = width * 4
    raw = bytearray((stride + 1) * height)
    dst = 0
    for y in range(height):
        raw[dst] = 0
        dst += 1
        row = rgba_bytes[y * stride : (y + 1) * stride]
        raw[dst : dst + stride] = row
        dst += stride
    compressed = zlib.compress(bytes(raw), 6)
    return PNG_SIG + make_chunk(b"IHDR", ihdr) + make_chunk(b"IDAT", compressed) + make_chunk(b"IEND", b"")


def diff_pngs(baseline_bytes, actual_bytes, channel_tol=24, neighbor_aa=True):
    """
    Compare two PNG images. When neighbor_aa=True, tolerates 1px font subpixel
    anti-aliasing shifts between OS font rasterizers while catching any layout,
    color, badge, overlap, or waveform regression.
    Returns (diff_pct, diff_png_bytes_or_none, reason).
    """
    bw, bh, brgba = decode_png_rgba(baseline_bytes)
    aw, ah, argba = decode_png_rgba(actual_bytes)
    if bw != aw or bh != ah:
        return 100.0, actual_bytes, f"Dimension mismatch: baseline {bw}x{bh} vs actual {aw}x{ah}"

    total = bw * bh
    stride = bw * 4
    changed = 0
    diff_out = bytearray(argba)

    for y in range(bh):
        row = y * stride
        for x in range(bw):
            idx = row + x * 4
            r1, g1, b1 = brgba[idx], brgba[idx + 1], brgba[idx + 2]
            r2, g2, b2 = argba[idx], argba[idx + 1], argba[idx + 2]
            if (
                abs(r1 - r2) <= channel_tol
                and abs(g1 - g2) <= channel_tol
                and abs(b1 - b2) <= channel_tol
            ):
                # Dim unchanged pixels in diff map so red highlights pop clearly
                diff_out[idx] = r2 // 3
                diff_out[idx + 1] = g2 // 3
                diff_out[idx + 2] = b2 // 3
                diff_out[idx + 3] = 255
                continue

            matched_neighbor = False
            if neighbor_aa:
                y0 = max(0, y - 1)
                y1 = min(bh - 1, y + 1)
                x0 = max(0, x - 1)
                x1 = min(bw - 1, x + 1)
                for ny in range(y0, y1 + 1):
                    nrow = ny * stride
                    for nx in range(x0, x1 + 1):
                        nidx = nrow + nx * 4
                        if (
                            abs(brgba[nidx] - r2) <= channel_tol
                            and abs(brgba[nidx + 1] - g2) <= channel_tol
                            and abs(brgba[nidx + 2] - b2) <= channel_tol
                        ):
                            matched_neighbor = True
                            break
                    if matched_neighbor:
                        break

            if matched_neighbor:
                diff_out[idx] = r2 // 3
                diff_out[idx + 1] = g2 // 3
                diff_out[idx + 2] = b2 // 3
                diff_out[idx + 3] = 255
            else:
                changed += 1
                diff_out[idx] = 255
                diff_out[idx + 1] = 36
                diff_out[idx + 2] = 66
                diff_out[idx + 3] = 255

    diff_pct = round((changed * 100.0) / max(1, total), 3)
    diff_png = encode_png_rgba(bw, bh, bytes(diff_out)) if changed > 0 else None
    return diff_pct, diff_png, ""


VISUAL_SETUP_JS = r"""
(async function () {
    const app = window.Lyricsync.app;
    const store = app.store;

    // Build deterministic 3-band synthetic stereo WAV (bass 80Hz + mid 900Hz + high 5500Hz)
    const SR = 22050;
    const DUR = 12;
    const N = SR * DUR;
    const buf = new ArrayBuffer(44 + N * 4);
    const view = new DataView(buf);
    function ws(o, s) { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); }
    ws(0, 'RIFF'); view.setUint32(4, 36 + N * 4, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
    view.setUint32(24, SR, true); view.setUint32(28, SR * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true);
    ws(36, 'data'); view.setUint32(40, N * 4, true);
    let off = 44;
    for (let i = 0; i < N; i++) {
        const t = i / SR;
        const beat = Math.max(0, 1 - ((t % 0.5) / 0.16));
        const low = 0.45 * beat * Math.sin(2 * Math.PI * 75 * t);
        const midEnv = (t > 1.2 && t < 10.8) ? (0.45 + 0.4 * Math.sin(t * 1.7)) : 0.12;
        const mid = 0.35 * midEnv * Math.sin(2 * Math.PI * 880 * t);
        const hiSpike = ((t * 4) % 1) < 0.08 ? 0.38 : 0.05;
        const hi = hiSpike * Math.sin(2 * Math.PI * 5600 * t);
        const l = Math.max(-1, Math.min(1, low + mid + hi));
        const r = Math.max(-1, Math.min(1, low + mid * 0.9 - hi * 0.8));
        view.setInt16(off, l * 32767, true); off += 2;
        view.setInt16(off, r * 32767, true); off += 2;
    }
    const wav = new File([buf], '01 - Daft Punk - Digital Love.wav', { type: 'audio/wav' });

    const ta = document.getElementById('lyricsTextArea');
    ta.value = [
        'Last night I had a dream about you',
        'In this dream I am dancing right beside you',
        'And it looked like everyone was having fun',
        'Why do not you play the game'
    ].join('\n');
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    const dt = new DataTransfer();
    dt.items.add(wav);
    const inp = document.getElementById('fileSelector');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (app.audio.getDuration() > 10 && app.waveformService.getPeaks()) break;
        await new Promise(r => setTimeout(r, 30));
    }

    store.reconcileFromRawLyrics();
    store.setLineTime(0, 1.5, 12);
    store.setLineTime(1, 4.2, 12);
    store.setLineTime(2, 7.8, 12);
    store.setMeta({ title: 'Digital Love', artist: 'Daft Punk', album: 'Discovery' });
    // Visit steps 2 & 3 briefly so nav ready-hint pulse timers are cleared deterministically
    app.requestStep(2);
    app.requestStep(3);
    app.requestStep(4);
    app.notifications.destroy();
    return true;
})();
"""


SCENARIOS = [
    {
        "name": "screen1_lyrics_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": "window.Lyricsync.app.requestStep(1); window.Lyricsync.app.notifications.destroy();",
    },
    {
        "name": "screen2_upload_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": "window.Lyricsync.app.requestStep(2); window.Lyricsync.app.notifications.destroy();",
    },
    {
        "name": "screen3_song_info_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": "window.Lyricsync.app.requestStep(3); window.Lyricsync.app.notifications.destroy();",
    },
    {
        "name": "screen4_standard_waveform_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.store.setOption('wordByWord', false);"
            "window.Lyricsync.app.store.setOption('dualLanguage', false);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(5.0);"
            "window.Lyricsync.app.store.selectLine(1);"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "screen4_word_by_word_dual_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.store.setOption('wordByWord', true);"
            "window.Lyricsync.app.store.setOption('dualLanguage', true);"
            "window.Lyricsync.app.store.selectLine(0);"
            "window.Lyricsync.app.store.syncWord(1.65, 12);"
            "window.Lyricsync.app.store.syncWord(2.15, 12);"
            "window.Lyricsync.app.store.selectLine(0);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(2.05);"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "screen4_narrow_desktop_844",
        "width": 844,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.store.setOption('wordByWord', false);"
            "window.Lyricsync.app.store.setOption('dualLanguage', false);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(5.0);"
            "window.Lyricsync.app.store.selectLine(1);"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "screen4_mobile_376",
        "width": 376,
        "height": 780,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.store.setOption('wordByWord', false);"
            "window.Lyricsync.app.store.setOption('dualLanguage', false);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(5.0);"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "screen5_options_alpha_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.requestStep(5);"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "modal_more_menu_mobile_376",
        "width": 376,
        "height": 780,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.views.moreMenu.open();"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "modal_auto_generate_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.views.autoSync.open();"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "overlay_karaoke_word_mode_desktop",
        "width": 1280,
        "height": 820,
        "max_diff_pct": 1.5,
        "setup": (
            "window.Lyricsync.app.modal.close();"
            "window.Lyricsync.app.store.setOption('wordByWord', true);"
            "window.Lyricsync.app.store.selectLine(0);"
            "window.Lyricsync.app.store.syncWord(1.65, 12);"
            "window.Lyricsync.app.store.syncWord(2.15, 12);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(2.05);"
            "window.Lyricsync.app.views.karaoke.open();"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
    {
        "name": "waveform_3band_closeup",
        "width": 900,
        "height": 760,
        "clip_selector": "#waveformContainer",
        "channel_tol": 8,
        "neighbor_aa": False,
        "max_diff_pct": 0.4,
        "setup": (
            "window.Lyricsync.app.views.karaoke.close();"
            "window.Lyricsync.app.modal.close();"
            "window.Lyricsync.app.store.setOption('wordByWord', false);"
            "window.Lyricsync.app.requestStep(4);"
            "window.Lyricsync.app.audio.seekTo(0);"
            "window.Lyricsync.app.views.waveform.draw();"
            "window.Lyricsync.app.notifications.destroy();"
        ),
    },
]


def run_visual_regression(repo_root, chrome_bin, update_baselines=False, diff_dir=None):
    """Capture screenshots via CDP and diff against tests/visual/baselines/*.png."""
    baselines_dir = os.path.join(repo_root, "tests", "visual", "baselines")
    os.makedirs(baselines_dir, exist_ok=True)
    if diff_dir:
        os.makedirs(diff_dir, exist_ok=True)

    server = TestHttpServer(repo_root).start()
    profile_dir = make_temp_dir(repo_root, prefix="lyricsync-visual-")
    proc = None
    cdp = None
    cdp_port = find_free_port()

    results = []
    try:
        cmd = chrome_launch_args(
            chrome_bin,
            profile_dir,
            cdp_port=cdp_port,
            url="about:blank",
            extra_flags=["--hide-scrollbars", "--force-device-scale-factor=1"],
        )
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ws_url = wait_for_cdp_page_ws(cdp_port, timeout=15)
        cdp = CdpSession(ws_url, timeout=30)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]})
        cdp.call("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 820, "deviceScaleFactor": 1, "mobile": False})
        cdp.call("Page.navigate", {"url": f"{server.base_url()}index.html"})

        # Wait for app bootstrap
        deadline = time.time() + 10
        while time.time() < deadline:
            ready = cdp.evaluate("Boolean(window.Lyricsync && window.Lyricsync.app)")
            if ready:
                break
            time.sleep(0.1)

        cdp.evaluate(VISUAL_SETUP_JS, await_promise=True, timeout=15)

        for sc in SCENARIOS:
            cdp.call(
                "Emulation.setDeviceMetricsOverride",
                {
                    "width": sc["width"],
                    "height": sc["height"],
                    "deviceScaleFactor": 1,
                    "mobile": sc["width"] <= 659,
                },
            )
            cdp.evaluate(
                f"(async () => {{ {sc['setup']}; window.dispatchEvent(new Event('resize')); "
                "await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()",
                await_promise=True,
            )

            cap_params = {"format": "png"}
            if sc.get("clip_selector"):
                rect = cdp.evaluate(
                    f"(() => {{ const r = document.querySelector({sc['clip_selector']!r}).getBoundingClientRect(); "
                    "return { x: Math.max(0, Math.floor(r.left)), y: Math.max(0, Math.floor(r.top)), "
                    "width: Math.max(1, Math.floor(r.width)), height: Math.max(1, Math.floor(r.height)), scale: 1 }; })()"
                )
                cap_params["clip"] = rect

            shot = cdp.call("Page.captureScreenshot", cap_params)
            actual_bytes = base64.b64decode(shot["data"])
            baseline_path = os.path.join(baselines_dir, sc["name"] + ".png")

            if update_baselines or not os.path.isfile(baseline_path):
                with open(baseline_path, "wb") as f:
                    f.write(actual_bytes)
                results.append(
                    {
                        "name": sc["name"],
                        "status": "passed",
                        "diff_pct": 0.0,
                        "note": "baseline written",
                    }
                )
                continue

            with open(baseline_path, "rb") as f:
                baseline_bytes = f.read()

            diff_pct, diff_png, reason = diff_pngs(
                baseline_bytes,
                actual_bytes,
                channel_tol=sc.get("channel_tol", 24),
                neighbor_aa=sc.get("neighbor_aa", True),
            )
            passed = (not reason) and (diff_pct <= sc["max_diff_pct"])
            if not passed and diff_dir:
                with open(os.path.join(diff_dir, sc["name"] + ".actual.png"), "wb") as f:
                    f.write(actual_bytes)
                if diff_png:
                    with open(os.path.join(diff_dir, sc["name"] + ".diff.png"), "wb") as f:
                        f.write(diff_png)

            results.append(
                {
                    "name": sc["name"],
                    "status": "passed" if passed else "failed",
                    "diff_pct": diff_pct,
                    "max_diff_pct": sc["max_diff_pct"],
                    "error": reason or (f"Visual diff {diff_pct}% > {sc['max_diff_pct']}%" if not passed else ""),
                }
            )
    finally:
        close_cdp_chrome(proc, cdp, profile_dir)
        server.stop()

    return results
