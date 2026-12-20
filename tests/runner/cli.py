"""Unified Zero-Dependency CLI Orchestrator for Lyricsync v2.0 Testing Architecture."""

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

from .cdp import (
    CdpSession,
    chrome_launch_args,
    cleanup_temp_dir,
    close_cdp_chrome,
    find_free_port,
    make_temp_dir,
    wait_for_cdp_page_ws,
)
from .coverage import compute_v8_coverage, write_html_coverage_report, write_lcov
from .server import TestHttpServer
from .top_level_e2e import run_deployment_suite
from .visual import run_visual_regression


REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def find_browser(kind):
    if kind == "firefox":
        candidates = [
            "firefox",
            "firefox-esr",
            r"C:\Program Files\Mozilla Firefox\firefox.exe",
            r"C:\Program Files (x86)\Mozilla Firefox\firefox.exe",
            r"C:\Program Files\Firefox Developer Edition\firefox.exe",
        ]
    elif kind == "safari":
        candidates = ["safaridriver", "/usr/bin/safaridriver"]
    else:
        candidates = [
            "google-chrome",
            "google-chrome-stable",
            "chromium-browser",
            "chromium",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        ]

    for c in candidates:
        if os.path.isabs(c) and os.path.isfile(c):
            return c
        found = shutil.which(c)
        if found:
            return found
    return None


def _webdriver_req(base_url, method, path, body=None, timeout=30):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(base_url + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def run_safari_webdriver(safaridriver_bin, test_url, server, timeout=120):
    """Zero-dependency W3C WebDriver runner for macOS Safari / WebKit."""
    wd_port = find_free_port()
    proc = subprocess.Popen(
        [safaridriver_bin, "-p", str(wd_port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    wd_base = f"http://127.0.0.1:{wd_port}"
    session_id = None
    try:
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                _webdriver_req(wd_base, "GET", "/status", timeout=2)
                break
            except Exception:
                time.sleep(0.15)
        res = _webdriver_req(wd_base, "POST", "/session", {"capabilities": {"alwaysMatch": {"browserName": "safari"}}})
        session_id = res["value"]["sessionId"]
        _webdriver_req(wd_base, "POST", f"/session/{session_id}/url", {"url": test_url})
        return server.wait_for_report("/__test_report", timeout=timeout)
    finally:
        if session_id:
            try:
                _webdriver_req(wd_base, "DELETE", f"/session/{session_id}", timeout=5)
            except Exception:
                pass
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def run_browser_suite(browser, args):
    browser_bin = find_browser(browser)
    if not browser_bin:
        print(f"ERROR: Could not find {browser} executable.")
        return 1, None, None

    use_coverage = bool(args.coverage and browser == "chromium")
    if args.coverage and browser != "chromium":
        print(f"NOTE: V8 CDP coverage is Chromium-only; running {browser} without --coverage.")

    server = TestHttpServer(REPO_ROOT).start()
    qs = [f"mode={args.mode}", "report=1"]
    if use_coverage:
        qs.append("coverage=1")
    if args.grep:
        qs.append("grep=" + urllib.parse.quote(args.grep))
    if args.shuffle:
        qs.append("shuffle=1")
    if args.seed:
        qs.append(f"seed={args.seed}")
    test_url = f"{server.base_url()}tests/test.html?" + "&".join(qs)

    profile_dir = make_temp_dir(REPO_ROOT, prefix=f"lyricsync-test-{browser}-")
    proc = None
    cdp = None
    cov_raw = None
    data = None

    try:
        if browser == "safari":
            data = run_safari_webdriver(browser_bin, test_url, server, timeout=args.timeout)
        elif browser == "firefox":
            with open(os.path.join(profile_dir, "user.js"), "w", encoding="utf-8") as uf:
                uf.write('user_pref("media.autoplay.default", 0);\n')
                uf.write('user_pref("media.autoplay.blocking_policy", 0);\n')
                uf.write('user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);\n')
                uf.write('user_pref("browser.shell.checkDefaultBrowser", false);\n')
                uf.write('user_pref("browser.startup.homepage_override.mstone", "ignore");\n')
            cmd = [browser_bin, "--headless", "--no-remote", "--profile", profile_dir, test_url]
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            data = server.wait_for_report("/__test_report", timeout=args.timeout)
        else:
            cdp_port = find_free_port()
            cmd = chrome_launch_args(browser_bin, profile_dir, cdp_port=cdp_port, url="about:blank")
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            ws_url = wait_for_cdp_page_ws(cdp_port, timeout=15)
            cdp = CdpSession(ws_url, timeout=30)
            if use_coverage:
                cdp.enable_coverage_with_workers()
            cdp.call("Page.enable")
            cdp.send_async("Page.navigate", {"url": test_url})

            if use_coverage:
                # Periodically snapshot child/worker coverage so terminated workers are never lost
                worker_snapshots = []
                deadline = time.time() + args.timeout
                while time.time() < deadline:
                    data = server.wait_for_report("/__test_report", timeout=0.35)
                    worker_snapshots.extend(cdp.snapshot_child_coverage())
                    if data:
                        break
                if data:
                    main_cov = cdp.collect_all_coverage()
                    cov_raw = {"result": main_cov.get("result", []) + worker_snapshots}
            else:
                data = server.wait_for_report("/__test_report", timeout=args.timeout)
    finally:
        if browser == "chromium":
            close_cdp_chrome(proc, cdp, profile_dir)
        else:
            if proc:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            cleanup_temp_dir(profile_dir)
        server.stop()

    if not data:
        print(f"ERROR: Timed out after {args.timeout}s waiting for {browser} test report.")
        return 1, None, None

    seed_tag = f" / shuffle seed={data.get('seed')}" if data.get("shuffled") else ""
    print(f"\n=== Lyricsync Test Report ({browser} / mode={args.mode}{seed_tag}) ===")
    for r in data["results"]:
        tag = r["status"].upper().ljust(4)
        if r["status"] != "passed" or not args.quiet_pass:
            print(f"  {tag}  {r['fullName']} ({r['durationMs']}ms)")
        if r.get("error"):
            print(f"        {r['error']}")

    print(
        f"\n[{browser.upper()}] TOTAL: {data['total']} | PASSED: {data['passed']} | "
        f"FAILED: {data['failed']} | SKIPPED: {data['skipped']} ({data['durationMs']}ms)"
    )

    if args.junit:
        write_junit_xml(args.junit, data, f"lyricsync-{browser}-{args.mode}")

    exit_code = 0
    if data["failed"] > 0 or data["skipped"] > 0 or data["passed"] == 0:
        exit_code = 1

    cov = None
    if use_coverage and cov_raw:
        cov = compute_v8_coverage(cov_raw, REPO_ROOT, include_sw=True, include_worker=True)
        print("\n=== V8 Precise Line + Branch + Function Coverage Report ===")
        print(f"{'File':<40} {'Line %':>8} {'Lines':>10} {'Branch %':>9} {'Fn %':>7}  Uncovered Lines")
        print("-" * 98)
        per_file_failures = []
        for r in cov["rows"]:
            miss = ",".join(str(x) for x in r["uncovered_lines"][:8])
            if len(r["uncovered_lines"]) > 8:
                miss += f" (+{len(r['uncovered_lines']) - 8})"
            print(
                f"{r['file']:<40} {r['line_pct']:>7.1f}% {r['line_cov']:>4}/{r['line_exec']:<5} "
                f"{r['branch_pct']:>8.1f}% {r['fn_pct']:>6.1f}%  {miss}"
            )
            if args.mode == "all" and r["line_pct"] < args.min_file_line:
                per_file_failures.append((r["file"], r["line_pct"]))

        print("-" * 98)
        t = cov["totals"]
        print(
            f"OVERALL LINE COVERAGE        : {cov['overall_line_pct']:.2f}% "
            f"({t['line_cov']}/{t['line_exec']})   [gate >= {args.min_overall_line}%]"
        )
        print(
            f"OVERALL BRANCH COVERAGE      : {cov['overall_branch_pct']:.2f}% "
            f"({t['branch_cov']}/{t['branch_total']})   [gate >= {args.min_overall_branch}%]"
        )
        print(
            f"OVERALL FUNCTION COVERAGE    : {cov['overall_fn_pct']:.2f}% "
            f"({t['fn_cov']}/{t['fn_total']})"
        )
        print(
            f"CORE + DOMAIN LINE COVERAGE  : {cov['cd_line_pct']:.2f}% "
            f"({t['cd_line_cov']}/{t['cd_line_exec']})   [gate >= {args.min_core_line}%]"
        )
        print(
            f"CORE + DOMAIN BRANCH COVERAGE: {cov['cd_branch_pct']:.2f}% "
            f"({t['cd_branch_cov']}/{t['cd_branch_total']})   [gate >= {args.min_core_branch}%]"
        )

        if args.lcov:
            write_lcov(args.lcov, cov)
            print(f"Wrote LCOV report to {args.lcov}")
        if args.html_coverage:
            write_html_coverage_report(args.html_coverage, cov)
            print(f"Wrote HTML coverage report to {args.html_coverage}")

        if args.mode == "all":
            if cov["overall_line_pct"] < args.min_overall_line:
                print(f"FAIL: Overall line coverage {cov['overall_line_pct']:.2f}% < {args.min_overall_line}%.")
                exit_code = 1
            if cov["overall_branch_pct"] < args.min_overall_branch:
                print(f"FAIL: Overall branch coverage {cov['overall_branch_pct']:.2f}% < {args.min_overall_branch}%.")
                exit_code = 1
            if cov["cd_line_pct"] < args.min_core_line:
                print(f"FAIL: Core+Domain line coverage {cov['cd_line_pct']:.2f}% < {args.min_core_line}%.")
                exit_code = 1
            if cov["cd_branch_pct"] < args.min_core_branch:
                print(f"FAIL: Core+Domain branch coverage {cov['cd_branch_pct']:.2f}% < {args.min_core_branch}%.")
                exit_code = 1
            if per_file_failures:
                for fname, fpct in per_file_failures:
                    print(f"FAIL: Per-file coverage floor violated: {fname} = {fpct:.1f}% < {args.min_file_line}%.")
                exit_code = 1

    write_github_summary(browser, args, data, cov)
    return exit_code, data, cov


def write_junit_xml(path, data, suite_name):
    ts = ET.Element(
        "testsuite",
        name=suite_name,
        tests=str(data["total"]),
        failures=str(data["failed"]),
        skipped=str(data["skipped"]),
        time=f"{data['durationMs'] / 1000.0:.3f}",
    )
    for r in data["results"]:
        tc = ET.SubElement(
            ts,
            "testcase",
            classname=r["suite"],
            name=r["name"],
            time=f"{r['durationMs'] / 1000.0:.3f}",
        )
        if r["status"] == "failed":
            fail = ET.SubElement(tc, "failure", message=r.get("error", "Failed"))
            fail.text = r.get("stack") or r.get("error", "")
        elif r["status"] == "skipped":
            ET.SubElement(tc, "skipped", message=r.get("error", "Skipped"))
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    ET.ElementTree(ts).write(path, encoding="utf-8", xml_declaration=True)


def write_github_summary(browser, args, data, cov):
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary_path:
        return
    with open(summary_path, "a", encoding="utf-8") as f:
        f.write(f"## Lyricsync Browser Tests ({browser} / mode={args.mode})\n\n")
        f.write(
            f"- **Total**: {data['total']} | **Passed**: {data['passed']} | "
            f"**Failed**: {data['failed']} | **Skipped**: {data['skipped']} ({data['durationMs']}ms)\n"
        )
        if cov:
            f.write(
                f"- **Overall**: Line `{cov['overall_line_pct']:.2f}%` (>= {args.min_overall_line}%) | "
                f"Branch `{cov['overall_branch_pct']:.2f}%` (>= {args.min_overall_branch}%) | "
                f"Function `{cov['overall_fn_pct']:.2f}%`\n"
            )
            f.write(
                f"- **Core + Domain**: Line `{cov['cd_line_pct']:.2f}%` (>= {args.min_core_line}%) | "
                f"Branch `{cov['cd_branch_pct']:.2f}%` (>= {args.min_core_branch}%)\n\n"
            )
            f.write("<details><summary>Per-File V8 Line & Branch Coverage</summary>\n\n")
            f.write("| File | Line % | Lines | Branch % | Fn % |\n|---|---:|---:|---:|---:|\n")
            for r in cov["rows"]:
                f.write(
                    f"| `{r['file']}` | {r['line_pct']:.1f}% | {r['line_cov']}/{r['line_exec']} | "
                    f"{r['branch_pct']:.1f}% | {r['fn_pct']:.1f}% |\n"
                )
            f.write("\n</details>\n\n")


def run_static_audit():
    audit_py = os.path.join(REPO_ROOT, "tests", "checks", "static-audit.py")
    res = subprocess.run([sys.executable, audit_py])
    return res.returncode


def main(argv=None):
    parser = argparse.ArgumentParser(description="Lyricsync v2.0 Unified Headless Test, Coverage, Deployment & Visual Runner")
    parser.add_argument("--browser", choices=["chromium", "firefox", "safari", "both"], default="chromium")
    parser.add_argument(
        "--mode",
        choices=["all", "unit", "matrix", "dsp", "accuracy", "integration", "e2e", "security", "leaks", "fuzz", "perf"],
        default="all",
    )
    parser.add_argument("--grep", default="")
    parser.add_argument("--shuffle", action="store_true", help="Randomize test order using a deterministic seed")
    parser.add_argument("--seed", type=int, default=0, help="Explicit PRNG seed for --shuffle")
    parser.add_argument("--coverage", action="store_true", help="Enable V8 CDP Line + Branch + Function coverage")
    parser.add_argument("--min-overall-line", "--min-overall", dest="min_overall_line", type=float, default=92.0)
    parser.add_argument("--min-overall-branch", type=float, default=85.0)
    parser.add_argument("--min-core-line", "--min-core-domain", dest="min_core_line", type=float, default=96.0)
    parser.add_argument("--min-core-branch", type=float, default=90.0)
    parser.add_argument("--min-file-line", type=float, default=85.0)
    parser.add_argument("--deployment", action="store_true", help="Run real top-level /lyricsync/ subpath, offline PWA, file://, strict CSP & heap leak checks")
    parser.add_argument("--visual", action="store_true", help="Run CDP PNG visual regression checks")
    parser.add_argument("--update-baselines", action="store_true", help="Write/overwrite tests/visual/baselines/*.png")
    parser.add_argument("--visual-diff-dir", default="", help="Directory to write actual/diff PNGs on visual failures")
    parser.add_argument("--everything", action="store_true", help="Preset: --browser both --mode all --shuffle --coverage --deployment --visual")
    parser.add_argument("--skip-static", action="store_true")
    parser.add_argument("--skip-suite", action="store_true", help="Skip the main test.html browser suite (useful with --deployment / --visual)")
    parser.add_argument("--quiet-pass", action="store_true", help="Only print failed/skipped individual test lines")
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--junit", default="")
    parser.add_argument("--lcov", default="")
    parser.add_argument("--html-coverage", default="")
    args = parser.parse_args(argv)

    if args.everything:
        args.browser = "both"
        args.mode = "all"
        args.shuffle = True
        args.coverage = True
        args.deployment = True
        args.visual = True

    if not args.skip_static:
        if run_static_audit() != 0:
            sys.exit(1)

    overall_exit = 0

    # 1. Core browser suite(s)
    browsers = ["chromium", "firefox"] if args.browser == "both" else [args.browser]
    if not args.skip_suite:
        for b in browsers:
            if len(browsers) > 1:
                print(f"\n>>> Running {b} suite...")
            rc, _, _ = run_browser_suite(b, args)
            if rc != 0:
                overall_exit = 1

    # 2. Real Top-Level Deployment E2E (Subpath + Strict CSP + Offline PWA + file:// + CDP Heap)
    if args.deployment:
        chrome_bin = find_browser("chromium")
        if not chrome_bin:
            print("ERROR: Chromium required for --deployment suite.")
            sys.exit(1)
        print("\n=== Top-Level Real-Browser Deployment & Security Suite ===")
        dep_results = run_deployment_suite(REPO_ROOT, chrome_bin)
        for r in dep_results:
            tag = r["status"].upper().ljust(4)
            extra = f" - {r['detail']}" if r.get("detail") else ""
            print(f"  {tag}  {r['name']} ({r['durationMs']}ms){extra}")
            if r.get("error"):
                print(f"        {r['error']}")
                overall_exit = 1

    # 3. Visual Regression Suite
    if args.visual or args.update_baselines:
        chrome_bin = find_browser("chromium")
        if not chrome_bin:
            print("ERROR: Chromium required for --visual suite.")
            sys.exit(1)
        print("\n=== Visual Regression Suite (CDP PNG Pixel Diff) ===")
        diff_dir = args.visual_diff_dir or os.path.join(REPO_ROOT, "test-results", "visual-diffs")
        vis_results = run_visual_regression(
            REPO_ROOT,
            chrome_bin,
            update_baselines=args.update_baselines,
            diff_dir=diff_dir,
        )
        for r in vis_results:
            tag = r["status"].upper().ljust(4)
            note = f" ({r['note']})" if r.get("note") else f" (diff={r['diff_pct']}%, max={r.get('max_diff_pct')}%)"
            print(f"  {tag}  {r['name']}{note}")
            if r.get("error"):
                print(f"        {r['error']}")
                overall_exit = 1

    if overall_exit == 0 and not args.skip_suite and len(browsers) > 1:
        print("\nALL BROWSER SUITES PASSED (Chromium + Firefox)!")
    elif overall_exit != 0:
        print("\nFAIL: One or more verification gates failed.")
    sys.exit(overall_exit)


if __name__ == "__main__":
    main()
