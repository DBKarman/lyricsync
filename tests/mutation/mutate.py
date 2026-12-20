#!/usr/bin/env python3
"""
Zero-Dependency Mutation Testing Engine for Lyricsync Core & Domain.

Injects deterministic semantic mutations into isolated copies of js/core/ and js/domain/
files, runs the fast headless Chromium test suite against each mutant, and reports the
Mutation Score (% killed) with exact file/line/patch details for any surviving mutant.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, REPO_ROOT)

from tests.runner.cdp import (
    CdpSession,
    chrome_launch_args,
    cleanup_temp_dir,
    close_cdp_chrome,
    find_free_port,
    make_temp_dir,
    wait_for_cdp_page_ws,
)
from tests.runner.cli import find_browser
from tests.runner.server import TestHttpServer


# Curated high-signal mutation operators covering critical domain/core invariants
CURATED_MUTANTS = [
    ("js/core/eventBus.js", "return fn !== handler;", "return fn === handler;", "Break unsubscribe filter check"),
    ("js/core/commands.js", "if (!command || !command.id || typeof command.run !== 'function')", "if (false)", "Remove command registration validation"),
    ("js/core/commands.js", "if (!cmd.allowInInput && editable) continue;", "if (false) continue;", "Disable input-element shortcut scoping"),
    ("js/core/debug.js", "if (history.length > maxEntries) history.shift();", "if (false) history.shift();", "Remove debug history cap"),
    ("js/core/store.js", "if (state.history.length > maxHistory) state.history.shift();", "if (false) state.history.shift();", "Remove undo history cap"),
    ("js/core/store.js", "state.options.holdToSync = false;", "/* mutated: skip mutual exclusion */", "Break wordByWord -> holdToSync mutual exclusion"),
    ("js/core/store.js", "if (state.lines.length <= 1) return { ok: false, reason: 'last_line' };", "if (false) return { ok: false, reason: 'last_line' };", "Remove last-line deletion guard"),
    ("js/core/store.js", "strategies.revertWordsToFirstWord(state.lines);", "/* mutated: skip revert */", "Disable first-word timestamp revert when disabling wordByWord"),
    ("js/domain/lrc.js", "if (t + 1e-4 < lastSyncedTime)", "if (t + 1e-4 > lastSyncedTime)", "Invert out-of-order validation check"),
    ("js/domain/lrc.js", "if (clamped + 1e-4 < prev)", "if (clamped + 1e-4 > prev)", "Invert isTimeValidForLine guard"),
    ("js/domain/lrc.js", "if (nextTime - line.endTime > 0.5)", "if (nextTime - line.endTime > 50.0)", "Break Hold-to-Sync clear-line threshold"),
    ("js/domain/lrc.js", "return cleaned || 'lyrics';", "return cleaned;", "Allow empty sanitized filename"),
    ("js/domain/syncStrategies.js", "if (typeof line.time === 'number' && endCandidate > line.time + 0.15)", "if (typeof line.time === 'number' && endCandidate > line.time + 5.0)", "Break Hold-to-Sync minimum hold duration"),
    ("js/domain/syncStrategies.js", "const stepAdvance = dualPaired ? 2 : 1;", "const stepAdvance = 1;", "Break Dual-Language step-by-2 advance"),
    ("js/domain/formats.js", "if (nextBoundary !== null && end > nextBoundary)", "if (false)", "Disable SRT/VTT overlapping endTime clamping"),
    ("js/domain/formats.js", ".replace(/-->/g, '->')", ".replace(/-->/g, '-->')", "Disable SRT --> arrow neutralization"),
    ("js/domain/formats.js", ".replace(/&/g, '&amp;')", ".replace(/&/g, '&')", "Disable WebVTT & escaping"),
    ("js/domain/aligner.js", "const LEADING_SKIP = typeof opts.leadingSkip === 'number' ? opts.leadingSkip : -0.015;", "const LEADING_SKIP = 0.05;", "Break earliest-chorus leading-skip tie-breaker"),
    ("js/domain/aligner.js", "if (bestSim < 0.78 && lenA >= 4 && lenB >= 4)", "if (bestSim < 0.78 && lenA >= 2 && lenB >= 2)", "Break 4-char phonetic collision guard"),
    ("js/domain/aligner.js", "if (span <= stretchThreshold)", "if (true)", "Disable Whisper DTW pause-stretch repair"),
    ("js/domain/vocalIsolator.js", "return midEnergy > 1e-8 && sideEnergy / midEnergy > 0.015;", "return false;", "Disable stereo center-vocal separation detection"),
    ("js/domain/vocalIsolator.js", "const minRun = 3;", "const minRun = 1;", "Disable 150ms transient click rejection in detectFirstVocalSec"),
    ("js/domain/lrc.js", "if (oldNorm === String(nextTokens[j].text || '').toLowerCase())", "if (false)", "Break word-level LCS timestamp preservation on typo edit"),
    ("js/core/store.js", "if (Number.isFinite(offsetMs) && offsetMs !== 0)", "if (false)", "Disable [offset:ms] shift on LRC import"),
    ("js/domain/syncStrategies.js", "if (prevWordTime !== null && candidate + 1e-4 < prevWordTime)", "if (false)", "Disable monotonic intra-line word sync guard"),
    ("js/domain/vocalIsolator.js", "const hMask = h2 / (h2 + hpssStrength * p2 + 1e-12);", "const hMask = 1.0;", "Disable 2D HPSS center-percussion suppression"),
    ("js/domain/aligner.js", "if (sim12 >= 0.72)", "if (false)", "Disable 1-to-2 compound word DP transition"),
    ("js/domain/aligner.js", "if (activeFrames >= 2 && quietFrames >= 2 && totalMass > 0.1)", "if (false)", "Disable vocal-activity-guided solo-skipping interpolation"),
]


def run_single_mutant(chrome_bin, work_dir, rel_path, orig_src, target, replacement, timeout=25):
    full_path = os.path.join(work_dir, rel_path.replace("/", os.sep))
    if target not in orig_src:
        return "invalid", f"Target snippet not found in {rel_path}"

    mutated = orig_src.replace(target, replacement, 1)
    with open(full_path, "w", encoding="utf-8") as f:
        f.write(mutated)

    server = TestHttpServer(work_dir).start()
    profile_dir = make_temp_dir(REPO_ROOT, prefix="lyricsync-mut-")
    proc = None
    cdp = None
    try:
        # Run fast deterministic unit + matrix + dsp + accuracy + integration layers (~2s)
        test_url = f"{server.base_url()}tests/test.html?mode=all&report=1"
        cdp_port = find_free_port()
        proc = subprocess.Popen(
            chrome_launch_args(chrome_bin, profile_dir, cdp_port=cdp_port, url="about:blank"),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        ws_url = wait_for_cdp_page_ws(cdp_port, timeout=15)
        cdp = CdpSession(ws_url, timeout=30)
        cdp.call("Page.enable")
        cdp.send_async("Page.navigate", {"url": test_url})
        data = server.wait_for_report("/__test_report", timeout=timeout)
        if not data:
            return "killed", "timed out (mutant broke execution)"
        if data.get("failed", 0) > 0:
            first_fail = next((r["fullName"] for r in data.get("results", []) if r["status"] == "failed"), "failed")
            return "killed", first_fail
        return "survived", "All tests passed despite mutation!"
    finally:
        close_cdp_chrome(proc, cdp, profile_dir)
        server.stop()
        # Restore original file immediately for next mutant
        with open(full_path, "w", encoding="utf-8") as f:
            f.write(orig_src)


def main():
    parser = argparse.ArgumentParser(description="Lyricsync Zero-Dependency Core+Domain Mutation Tester")
    parser.add_argument("--min-score", type=float, default=85.0)
    args = parser.parse_args()

    chrome_bin = find_browser("chromium")
    if not chrome_bin:
        print("ERROR: Chromium not found for mutation testing.")
        sys.exit(1)

    work_dir = make_temp_dir(REPO_ROOT, prefix="lyricsync-mutation-repo-")
    try:
        shutil.copytree(
            REPO_ROOT,
            work_dir,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns(".git", "test-results", "__pycache__"),
        )

        # Cache original file sources
        sources = {}
        for rel, _, _, _ in CURATED_MUTANTS:
            if rel not in sources:
                with open(os.path.join(work_dir, rel.replace("/", os.sep)), encoding="utf-8") as f:
                    sources[rel] = f.read()

        killed = 0
        survived = []
        invalid = []
        t0 = time.time()

        print(f"=== Lyricsync Mutation Testing ({len(CURATED_MUTANTS)} Core + Domain Mutants) ===")
        for idx, (rel, target, repl, desc) in enumerate(CURATED_MUTANTS, start=1):
            status, detail = run_single_mutant(chrome_bin, work_dir, rel, sources[rel], target, repl)
            if status == "killed":
                killed += 1
                print(f"  KILLED    [{idx:02d}/{len(CURATED_MUTANTS)}] {rel} - {desc}")
            elif status == "invalid":
                invalid.append((rel, desc, detail))
                print(f"  INVALID   [{idx:02d}/{len(CURATED_MUTANTS)}] {rel} - {desc} ({detail})")
            else:
                survived.append((rel, desc))
                print(f"  SURVIVED  [{idx:02d}/{len(CURATED_MUTANTS)}] {rel} - {desc}")

        valid_total = len(CURATED_MUTANTS) - len(invalid)
        score = round((killed * 100.0) / max(1, valid_total), 1)
        elapsed = round(time.time() - t0, 1)
        print("-" * 74)
        print(
            f"MUTATION SCORE: {score:.1f}% ({killed}/{valid_total} killed, {len(survived)} survived, "
            f"{len(invalid)} invalid) in {elapsed}s  [gate >= {args.min_score}%]"
        )

        if invalid or score < args.min_score:
            sys.exit(1)
    finally:
        cleanup_temp_dir(work_dir)


if __name__ == "__main__":
    main()
