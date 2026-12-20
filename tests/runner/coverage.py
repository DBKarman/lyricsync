"""True V8 Line + Branch + Function Coverage Engine with LCOV & HTML Reporting."""

import html as html_mod
import os
import re


PUNCT_RE = re.compile(r"^[\}\]\)\;,\s]+$")
ELSE_RE = re.compile(r"^\}\s*(?:else|catch|finally)\b")


def discover_prod_js_files(repo_root, include_sw=True, include_worker=True):
    files_out = []
    js_root = os.path.join(repo_root, "js")
    for root, _, files in os.walk(js_root):
        for fn in files:
            if not fn.endswith(".js"):
                continue
            rel = os.path.relpath(os.path.join(root, fn), repo_root).replace("\\", "/")
            if not include_worker and rel == "js/workers/whisperWorker.js":
                continue
            files_out.append(rel)
    if include_sw and os.path.isfile(os.path.join(repo_root, "sw.js")):
        files_out.append("sw.js")
    files_out.sort()
    return files_out


def _build_line_offsets(source):
    """Return list of (line_no_1idx, start_offset, end_offset, raw_text, is_executable)."""
    entries = []
    pos = 0
    in_block = False
    for idx, raw_line in enumerate(source.split("\n"), start=1):
        line_len = len(raw_line)
        start = pos
        end = pos + line_len
        pos += line_len + 1
        trimmed = raw_line.strip()

        executable = True
        if in_block:
            if "*/" in trimmed:
                in_block = False
            executable = False
        elif not trimmed or trimmed.startswith("//") or trimmed in ("'use strict';", '"use strict";'):
            executable = False
        elif trimmed.startswith("/*"):
            if "*/" not in trimmed:
                in_block = True
            executable = False
        elif PUNCT_RE.match(trimmed) or ELSE_RE.match(trimmed):
            executable = False

        entries.append((idx, start, end, raw_line, executable))
    return entries


def _offset_to_line(line_entries, offset):
    lo, hi = 0, len(line_entries) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        _, s, e, _, _ = line_entries[mid]
        if offset < s:
            hi = mid - 1
        elif offset > e:
            lo = mid + 1
        else:
            return line_entries[mid][0]
    return line_entries[min(len(line_entries) - 1, max(0, lo))][0]


def compute_v8_coverage(cdp_result, repo_root, include_sw=True, include_worker=True):
    """
    Compute precise Line, Branch (V8 detailed sub-ranges), and Function coverage
    across all production JS files (merging multiple iframe/worker/SW script loads).
    """
    all_js = discover_prod_js_files(repo_root, include_sw=include_sw, include_worker=include_worker)

    # Match both root http://127.0.0.1:PORT/js/... and subpath http://127.0.0.1:PORT/lyricsync/js/...
    url_re = re.compile(r"^http://127\.0\.0\.1:\d+(?:/[^/]+)?/(js/[^?]+\.js|sw\.js)(?:\?.*)?$")
    scripts_by_rel = {}
    for script in cdp_result.get("result", []):
        m = url_re.match(script.get("url", ""))
        if m:
            scripts_by_rel.setdefault(m.group(1), []).append(script)

    rows = []
    file_details = {}
    totals = {
        "line_cov": 0, "line_exec": 0,
        "branch_cov": 0, "branch_total": 0,
        "fn_cov": 0, "fn_total": 0,
        "cd_line_cov": 0, "cd_line_exec": 0,
        "cd_branch_cov": 0, "cd_branch_total": 0,
    }

    for rel in all_js:
        full_path = os.path.join(repo_root, rel.replace("/", os.sep))
        with open(full_path, encoding="utf-8") as f:
            source = f.read()
        src_len = len(source)
        line_entries = _build_line_offsets(source)

        merged_hit = bytearray(src_len)
        # Track unique functions by (startOffset, endOffset) and unique V8 branch blocks by (fn_key, start, end)
        fn_hits = {}
        branch_hits = {}

        for script in scripts_by_rel.get(rel, []):
            exec_hit = bytearray(src_len)
            all_ranges = []

            for fn in script.get("functions", []):
                ranges = fn.get("ranges", [])
                if not ranges:
                    continue
                root_r = ranges[0]
                rs = max(0, min(src_len, int(root_r["startOffset"])))
                re_ = max(0, min(src_len, int(root_r["endOffset"])))
                if re_ <= rs:
                    continue

                is_top_module = (rs == 0 and re_ >= src_len - 2)
                fn_key = (rs, re_)
                root_cnt = int(root_r["count"])
                if not is_top_module:
                    fn_hits[fn_key] = max(fn_hits.get(fn_key, 0), root_cnt)

                for rg_idx, rg in enumerate(ranges):
                    s = max(0, min(src_len, int(rg["startOffset"])))
                    e = max(0, min(src_len, int(rg["endOffset"])))
                    cnt = int(rg["count"])
                    if e > s:
                        all_ranges.append((e - s, s, e, cnt))
                        # Detailed nested V8 ranges inside an executed block represent true branches
                        if rg_idx > 0 and fn.get("isBlockCoverage"):
                            bkey = (rs, re_, s, e)
                            branch_hits[bkey] = max(branch_hits.get(bkey, 0), cnt)

            # Apply longest-first so nested zero-count branches override their enclosing parent range
            all_ranges.sort(key=lambda r: (-r[0], r[1]))
            for _, s, e, cnt in all_ranges:
                val = 1 if cnt > 0 else 0
                exec_hit[s:e] = bytes([val]) * (e - s)

            for idx in range(src_len):
                if exec_hit[idx]:
                    merged_hit[idx] = 1

        # Compute line coverage (strict: if an executable line has an uncovered inner branch, mark partial!)
        file_line_exec = 0
        file_line_cov = 0
        uncovered_lines = []
        partial_lines = []
        line_status = {}

        for line_no, start, end, raw_line, executable in line_entries:
            if not executable:
                line_status[line_no] = "nonexec"
                continue
            file_line_exec += 1
            scan_end = min(src_len, end)
            hit_chars = 0
            miss_chars = 0
            for c in range(start, scan_end):
                if not source[c].isspace():
                    if merged_hit[c]:
                        hit_chars += 1
                    else:
                        miss_chars += 1
            if hit_chars > 0:
                file_line_cov += 1
                if miss_chars > 0:
                    partial_lines.append(line_no)
                    line_status[line_no] = "partial"
                else:
                    line_status[line_no] = "covered"
            else:
                uncovered_lines.append(line_no)
                line_status[line_no] = "uncovered"

        # Compute branch coverage from V8 detailed block ranges + function entry branches
        # Every function itself contributes 1 branch (entered vs not entered), plus each V8 block sub-range.
        # Unexecuted files (no script loaded) get 0% branch coverage.
        if scripts_by_rel.get(rel):
            file_fn_total = max(1, len(fn_hits))
            file_fn_cov = sum(1 for c in fn_hits.values() if c > 0) if fn_hits else (1 if file_line_cov > 0 else 0)
            file_br_total = len(branch_hits) + len(fn_hits)
            file_br_cov = sum(1 for c in branch_hits.values() if c > 0) + sum(1 for c in fn_hits.values() if c > 0)
            if file_br_total == 0:
                file_br_total = 1
                file_br_cov = 1 if file_line_cov > 0 else 0
        else:
            file_fn_total = 1
            file_fn_cov = 0
            file_br_total = 1
            file_br_cov = 0

        uncovered_branch_lines = sorted(
            {_offset_to_line(line_entries, s) for (_, _, s, _), cnt in branch_hits.items() if cnt == 0}
        )

        line_pct = round((file_line_cov * 100.0 / file_line_exec), 1) if file_line_exec else 100.0
        branch_pct = round((file_br_cov * 100.0 / file_br_total), 1) if file_br_total else 100.0
        fn_pct = round((file_fn_cov * 100.0 / file_fn_total), 1) if file_fn_total else 100.0

        row = {
            "file": rel,
            "line_cov": file_line_cov,
            "line_exec": file_line_exec,
            "line_pct": line_pct,
            "branch_cov": file_br_cov,
            "branch_total": file_br_total,
            "branch_pct": branch_pct,
            "fn_cov": file_fn_cov,
            "fn_total": file_fn_total,
            "fn_pct": fn_pct,
            "uncovered_lines": uncovered_lines,
            "partial_lines": partial_lines,
            "uncovered_branch_lines": uncovered_branch_lines,
        }
        rows.append(row)
        file_details[rel] = {
            "source": source,
            "line_status": line_status,
            "row": row,
        }

        totals["line_cov"] += file_line_cov
        totals["line_exec"] += file_line_exec
        totals["branch_cov"] += file_br_cov
        totals["branch_total"] += file_br_total
        totals["fn_cov"] += file_fn_cov
        totals["fn_total"] += file_fn_total
        if rel.startswith("js/core/") or rel.startswith("js/domain/"):
            totals["cd_line_cov"] += file_line_cov
            totals["cd_line_exec"] += file_line_exec
            totals["cd_branch_cov"] += file_br_cov
            totals["cd_branch_total"] += file_br_total

    overall_line_pct = round((totals["line_cov"] * 100.0 / totals["line_exec"]), 2) if totals["line_exec"] else 0.0
    overall_branch_pct = (
        round((totals["branch_cov"] * 100.0 / totals["branch_total"]), 2) if totals["branch_total"] else 0.0
    )
    overall_fn_pct = round((totals["fn_cov"] * 100.0 / totals["fn_total"]), 2) if totals["fn_total"] else 0.0
    cd_line_pct = round((totals["cd_line_cov"] * 100.0 / totals["cd_line_exec"]), 2) if totals["cd_line_exec"] else 0.0
    cd_branch_pct = (
        round((totals["cd_branch_cov"] * 100.0 / totals["cd_branch_total"]), 2) if totals["cd_branch_total"] else 0.0
    )

    return {
        "rows": rows,
        "details": file_details,
        "overall_line_pct": overall_line_pct,
        "overall_branch_pct": overall_branch_pct,
        "overall_fn_pct": overall_fn_pct,
        "cd_line_pct": cd_line_pct,
        "cd_branch_pct": cd_branch_pct,
        "totals": totals,
    }


def write_lcov(path, cov):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for row in cov["rows"]:
            rel = row["file"]
            detail = cov["details"][rel]
            f.write(f"SF:{rel}\n")
            for line_no, status in sorted(detail["line_status"].items()):
                if status == "nonexec":
                    continue
                hit = 0 if status == "uncovered" else 1
                f.write(f"DA:{line_no},{hit}\n")
            f.write(f"LF:{row['line_exec']}\n")
            f.write(f"LH:{row['line_cov']}\n")
            f.write(f"BRF:{row['branch_total']}\n")
            f.write(f"BRH:{row['branch_cov']}\n")
            f.write(f"FNF:{row['fn_total']}\n")
            f.write(f"FNH:{row['fn_cov']}\n")
            f.write("end_of_record\n")


def write_html_coverage_report(path, cov):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'>",
        "<title>Lyricsync V8 Coverage Report</title>",
        "<style>",
        "body{font-family:ui-monospace,Menlo,Consolas,monospace;background:#131417;color:#e2e8f0;margin:20px;font-size:13px}",
        "h1,h2{color:#22b9e3}table{border-collapse:collapse;width:100%;margin-bottom:24px}",
        "th,td{border:1px solid #2c3346;padding:6px 10px;text-align:right}th:first-child,td:first-child{text-align:left}",
        "th{background:#1f2839;color:#22b9e3}.ok{color:#49fc7c}.warn{color:#f5ff00}.bad{color:#ff6b6b}",
        "details{margin-bottom:10px;background:#1a202d;border:1px solid #2c3346;border-radius:4px;padding:6px 10px}",
        "summary{cursor:pointer;font-weight:700}pre{margin:8px 0 0;overflow:auto;font-size:12px;line-height:1.4}",
        ".ln-cov{background:rgba(73,252,124,0.08)}.ln-part{background:rgba(245,255,0,0.16)}.ln-miss{background:rgba(255,107,107,0.22)}",
        "</style></head><body>",
        "<h1>Lyricsync V8 Line + Branch + Function Coverage</h1>",
        f"<p><strong>Overall:</strong> Line {cov['overall_line_pct']:.2f}% | Branch {cov['overall_branch_pct']:.2f}% | Function {cov['overall_fn_pct']:.2f}% &nbsp;&bull;&nbsp; "
        f"<strong>Core + Domain:</strong> Line {cov['cd_line_pct']:.2f}% | Branch {cov['cd_branch_pct']:.2f}%</p>",
        "<table><thead><tr><th>File</th><th>Line %</th><th>Lines</th><th>Branch %</th><th>Branches</th><th>Fn %</th><th>Uncovered Lines</th></tr></thead><tbody>",
    ]
    for r in cov["rows"]:
        cls = "ok" if r["line_pct"] >= 92 else ("warn" if r["line_pct"] >= 85 else "bad")
        miss_txt = ", ".join(str(x) for x in r["uncovered_lines"][:15])
        if len(r["uncovered_lines"]) > 15:
            miss_txt += f" (+{len(r['uncovered_lines']) - 15})"
        parts.append(
            f"<tr><td>{html_mod.escape(r['file'])}</td><td class='{cls}'>{r['line_pct']:.1f}%</td>"
            f"<td>{r['line_cov']}/{r['line_exec']}</td><td>{r['branch_pct']:.1f}%</td>"
            f"<td>{r['branch_cov']}/{r['branch_total']}</td><td>{r['fn_pct']:.1f}%</td>"
            f"<td>{html_mod.escape(miss_txt)}</td></tr>"
        )
    parts.append("</tbody></table><h2>Source Drilldown</h2>")
    for r in cov["rows"]:
        detail = cov["details"][r["file"]]
        parts.append(
            f"<details><summary>{html_mod.escape(r['file'])} - Line {r['line_pct']:.1f}% | Branch {r['branch_pct']:.1f}%</summary><pre>"
        )
        for idx, line in enumerate(detail["source"].split("\n"), start=1):
            st = detail["line_status"].get(idx, "nonexec")
            cls = "ln-cov" if st == "covered" else ("ln-part" if st == "partial" else ("ln-miss" if st == "uncovered" else ""))
            span = f"<span class='{cls}'>{idx:4d} | {html_mod.escape(line)}</span>\n" if cls else f"{idx:4d} | {html_mod.escape(line)}\n"
            parts.append(span)
        parts.append("</pre></details>")
    parts.append("</body></html>")
    with open(path, "w", encoding="utf-8") as f:
        f.write("".join(parts))
