#!/usr/bin/env python3
"""Layer 0 Static, SAST & Hygiene Audit for Lyricsync (GitHub Pages + PWA)."""

import json
import os
import re
import sys
import xml.etree.ElementTree as ET

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
errors = []


def read_text(rel_path):
    with open(os.path.join(REPO_ROOT, rel_path), encoding="utf-8") as f:
        return f.read()


def exists(rel_path):
    return os.path.isfile(os.path.join(REPO_ROOT, rel_path))


def strip_js_comments(src):
    # Remove /* ... */ block comments and // line comments (preserving string literals)
    pattern = re.compile(
        r"""("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|/(?:\\.|[^/\\\n])+/[gimsuy]*)|//[^\n]*|/\*[\s\S]*?\*/"""
    )
    return pattern.sub(lambda m: m.group(1) if m.group(1) is not None else "", src)


def main():
    html = read_text("index.html")
    sw = read_text("sw.js")
    css = read_text("style.css")
    manifest_raw = read_text("manifest.json")
    test_html = read_text("tests/test.html")
    app_js = read_text("js/app.js")

    # 1. HTML Integrity: unique IDs, label[for], aria-labelledby, single <main>, no inline handlers/javascript:
    ids = re.findall(r'\bid="([^"]+)"', html)
    id_counts = {}
    for i in ids:
        id_counts[i] = id_counts.get(i, 0) + 1
    for k, count in id_counts.items():
        if count > 1:
            errors.append(f"Duplicate HTML id='{k}' found {count} times in index.html")

    for target_id in re.findall(r'<label[^>]*\bfor="([^"]+)"', html):
        if target_id not in id_counts:
            errors.append(f"<label for='{target_id}'> points to non-existent id in index.html")

    for attr_val in re.findall(r'\baria-labelledby="([^"]+)"', html):
        for target_id in attr_val.split():
            if target_id not in id_counts:
                errors.append(f"aria-labelledby='{target_id}' points to non-existent id in index.html")

    main_count = len(re.findall(r"<main\b", html))
    if main_count != 1:
        errors.append(f"Expected exactly 1 <main> landmark in index.html, found {main_count}")

    if re.search(r"\bon[a-z]+\s*=", html, re.IGNORECASE):
        errors.append("Inline event handler attribute (on*=) found in index.html (breaks strict CSP)")
    if re.search(r'href\s*=\s*["\']\s*javascript:', html, re.IGNORECASE):
        errors.append("Unsafe javascript: URL found in index.html")

    # Verify every static byId('...') in js/app.js exists in index.html
    for ref_id in re.findall(r"""\bbyId\(\s*['"]([^'"]+)['"]\s*\)""", app_js):
        if ref_id not in id_counts:
            errors.append(f"js/app.js references byId('{ref_id}') which does not exist in index.html")

    # 2. GitHub Pages relative paths & 3-way asset parity
    html_local_refs = set()
    for ref in re.findall(r'(?:src|href)="([^"]+)"', html):
        if ref.startswith(("http://", "https://", "#", "mailto:", "data:")):
            continue
        if ref.startswith("/"):
            errors.append(f"Root-relative path '{ref}' in index.html breaks GitHub Pages subpath hosting")
            continue
        html_local_refs.add(ref)
        if not exists(ref):
            errors.append(f"Missing local asset referenced in index.html: {ref}")

    sw_assets = set()
    for asset in re.findall(r"'(\./[^']+)'", sw):
        rel = asset[2:]
        if not rel:
            continue
        sw_assets.add(rel)
        if not exists(rel):
            errors.append(f"Missing local asset listed in sw.js ASSETS: {rel}")

    for ref in sorted(html_local_refs - sw_assets):
        errors.append(f"Asset '{ref}' is referenced by index.html but missing from sw.js ASSETS")

    prod_js_files = []
    for root_dir, _, files in os.walk(os.path.join(REPO_ROOT, "js")):
        for fname in files:
            if not fname.endswith(".js"):
                continue
            rel = os.path.relpath(os.path.join(root_dir, fname), REPO_ROOT).replace("\\", "/")
            prod_js_files.append(rel)
            if rel not in sw_assets:
                errors.append(f"Production JS file '{rel}' is missing from sw.js ASSETS")
    prod_js_files.sort()

    for src in re.findall(r'<script[^>]*\bsrc="([^"]+)"', test_html):
        if src.startswith(("http://", "https://")):
            continue
        resolved = os.path.normpath(os.path.join(REPO_ROOT, "tests", src))
        if not os.path.isfile(resolved):
            errors.append(f"Missing script referenced in tests/test.html: {src}")

    # Verify worker relative ES module imports resolve to existing files in sw.js
    for rel in prod_js_files:
        if not rel.startswith("js/workers/"):
            continue
        wsrc = read_text(rel)
        for imp in re.findall(r"""from\s+['"](\.[^'"]+)['"]""", wsrc):
            resolved = os.path.normpath(os.path.join(os.path.dirname(rel), imp)).replace("\\", "/")
            if not exists(resolved):
                errors.append(f"Broken ES module import '{imp}' in {rel} (missing {resolved})")
            elif resolved not in sw_assets:
                errors.append(f"Worker dependency '{resolved}' imported by {rel} is missing from sw.js ASSETS")

    # 3. PWA manifest & SVG
    try:
        manifest = json.loads(manifest_raw)
        for field in ("name", "short_name", "start_url", "display", "icons"):
            if not manifest.get(field):
                errors.append(f"manifest.json missing required field '{field}'")
        if str(manifest.get("start_url", "")).startswith("/"):
            errors.append("manifest.json start_url must be relative for GitHub Pages")
        for icon in manifest.get("icons", []):
            icon_rel = re.sub(r"^\./", "", icon.get("src", ""))
            if not exists(icon_rel):
                errors.append(f"manifest.json icon missing on disk: {icon.get('src')}")
    except Exception as exc:
        errors.append(f"manifest.json validation error: {exc}")

    try:
        root_svg = ET.fromstring(read_text("icon.svg"))
        if not root_svg.tag.endswith("svg"):
            errors.append("icon.svg root element must be <svg>")
    except Exception as exc:
        errors.append(f"icon.svg XML validation error: {exc}")

    # 4. CSS sanity & classic palette guard
    open_b, close_b = css.count("{"), css.count("}")
    if open_b != close_b:
        errors.append(f"style.css has unbalanced braces: {open_b} '{{' vs {close_b} '}}'")
    if re.search(r"position\s*:\s*auto\b", css):
        errors.append("style.css contains invalid 'position: auto'")
    if re.search(r"padding\s*:\s*[^;]*\b\d+x\b", css):
        errors.append("style.css contains invalid CSS unit 'x' in padding")
    for color in ("#131417", "#000000", "#1f2839", "#49fc7c", "#2874ed", "#22b9e3", "#f5ff00", "#ff6bd6", "#121212"):
        if color not in css.lower():
            errors.append(f"style.css missing required palette color {color}")

    # 5. Repo-Wide Hygiene: Strictly ZERO literal em-dashes anywhere & NO embed-lyrics feature
    text_exts = (".js", ".html", ".css", ".md", ".json", ".ps1", ".py", ".yml", ".yaml")
    for root, dirs, files in os.walk(REPO_ROOT):
        dirs[:] = [d for d in dirs if d not in (".git", "test-results", "__pycache__")]
        for fn in files:
            if not fn.lower().endswith(text_exts):
                continue
            full_p = os.path.join(root, fn)
            rel_p = os.path.relpath(full_p, REPO_ROOT).replace("\\", "/")
            try:
                with open(full_p, "r", encoding="utf-8") as tf:
                    if "\u2014" in tf.read():
                        errors.append(f"Literal em-dash (U+2014) found in {rel_p} (use '-' instead)")
            except Exception:
                pass

    more_menu_code = strip_js_comments(read_text("js/ui/moreMenuView.js"))
    if re.search(r"""['"][^'"]*embed[^'"]*['"]""", more_menu_code, re.IGNORECASE):
        errors.append("Forbidden 'embed lyrics' UI string found in js/ui/moreMenuView.js")

    # 6. Production JS security & hygiene gate (XSS/CSP sinks, strict mode, pinned CDN, UI em-dash)
    ui_prefixes = ("js/ui/", "js/commands/", "js/controllers/", "js/services/")
    for rel in prod_js_files + ["sw.js"]:
        src = read_text(rel)
        code = strip_js_comments(src)
        m_html = re.search(r"\.(innerHTML|outerHTML)\s*=", code)
        if m_html:
            errors.append(f"Unsafe DOM HTML sink ({m_html.group(1)}) found in {rel}")
        if re.search(r"\binsertAdjacentHTML\s*\(", code):
            errors.append(f"Unsafe insertAdjacentHTML() found in {rel}")
        if re.search(r"document\.write\s*\(", code):
            errors.append(f"Unsafe document.write() found in {rel}")
        if re.search(r"\beval\s*\(", code) or re.search(r"\bnew\s+Function\s*\(", code):
            errors.append(f"Unsafe dynamic code evaluation found in {rel}")
        if re.search(r"""['"]\s*javascript:""", code, re.IGNORECASE):
            errors.append(f"Unsafe javascript: URI found in {rel}")
        if not rel.startswith("js/workers/") and "'use strict';" not in src:
            errors.append(f"Classic script {rel} is missing 'use strict';")
        for cdn_url in re.findall(r"https://cdn\.jsdelivr\.net/[^\s'\"]+", src):
            if not re.search(r"@\d+\.\d+\.\d+", cdn_url):
                errors.append(f"Unpinned CDN URL in {rel}: {cdn_url}")

    # 7. Release, Changelog, License & PWA Icon Integrity
    if exists("Licence"):
        errors.append("Legacy 'Licence' file found; use standard 'LICENSE'")
    if not exists("LICENSE"):
        errors.append("Missing root 'LICENSE' file")
    elif "MIT License" not in read_text("LICENSE"):
        errors.append("LICENSE file must contain 'MIT License'")

    if exists("Version Changes"):
        errors.append("Legacy 'Version Changes' file found; use standard 'CHANGELOG.md'")
    if not exists("CHANGELOG.md"):
        errors.append("Missing root 'CHANGELOG.md' file")
    else:
        changelog = read_text("CHANGELOG.md")
        ch_versions = re.findall(r"^##\s+\[(\d+\.\d+\.\d+)\]", changelog, re.MULTILINE)
        if not ch_versions:
            errors.append("CHANGELOG.md must contain Keep-a-Changelog headings like '## [6.0.0]'")
        else:
            if len(ch_versions) != len(set(ch_versions)):
                errors.append(f"CHANGELOG.md contains duplicate version headings: {ch_versions}")
            top_version = ch_versions[0]
            lrc_src = read_text("js/domain/lrc.js")
            m_app_ver = re.search(r"const\s+APP_VERSION\s*=\s*['\"]([^'\"]+)['\"]", lrc_src)
            if not m_app_ver or m_app_ver.group(1) != top_version:
                errors.append(
                    f"Version mismatch: js/domain/lrc.js APP_VERSION={m_app_ver.group(1) if m_app_ver else None!r} "
                    f"!= CHANGELOG.md top version {top_version!r}"
                )
            m_sw_ver = re.search(r"const\s+CACHE_NAME\s*=\s*['\"]lyricsync-v([^'\"]+)['\"]", sw)
            if not m_sw_ver or not m_sw_ver.group(1).startswith(top_version):
                errors.append(
                    f"Version mismatch: sw.js CACHE_NAME='lyricsync-v{m_sw_ver.group(1) if m_sw_ver else ''}' "
                    f"must match CHANGELOG.md version {top_version!r}"
                )

    if not exists("apple-touch-icon.png"):
        errors.append("Missing apple-touch-icon.png for iOS PWA Home Screen")
    else:
        with open(os.path.join(REPO_ROOT, "apple-touch-icon.png"), "rb") as pf:
            if pf.read(8) != b"\x89PNG\r\n\x1a\n":
                errors.append("apple-touch-icon.png is not a valid PNG file")
        if "apple-touch-icon.png" not in sw_assets:
            errors.append("apple-touch-icon.png is missing from sw.js ASSETS")

    # 8. SEO & Search Indexing Integrity (robots.txt, sitemap.xml, favicons, og-image.png, JSON-LD)
    for seo_file in ("robots.txt", "sitemap.xml", "favicon.ico", "favicon-48x48.png", "icon-192.png", "og-image.png"):
        if not exists(seo_file):
            errors.append(f"Missing SEO asset: {seo_file}")
    m_jsonld = re.search(r'<script\s+type="application/ld\+json">([\s\S]*?)</script>', html)
    if not m_jsonld:
        errors.append("index.html missing application/ld+json structured data")
    else:
        try:
            json.loads(m_jsonld.group(1))
        except Exception as exc:
            errors.append(f"index.html JSON-LD failed JSON validation: {exc}")
    if exists("sitemap.xml"):
        try:
            sm_root = ET.fromstring(read_text("sitemap.xml"))
            if not sm_root.tag.endswith("urlset"):
                errors.append("sitemap.xml root must be <urlset>")
        except Exception as exc:
            errors.append(f"sitemap.xml failed XML validation: {exc}")

    if errors:
        print(f"STATIC AUDIT FAILED ({len(errors)} error(s)):")
        for err in errors:
            print(f"  - {err}")
        sys.exit(1)

    print(
        f"STATIC AUDIT PASSED: {len(id_counts)} unique IDs, {len(html_local_refs)} index.html assets, "
        f"{len(sw_assets)} sw.js assets, {len(prod_js_files)} prod JS files, release/changelog/SAST/CSP/palette clean."
    )


if __name__ == "__main__":
    main()
