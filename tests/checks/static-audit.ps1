$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$errors = [System.Collections.Generic.List[string]]::new()

function Add-AuditError([string]$msg) {
    $errors.Add($msg)
}

function Resolve-RepoPath([string]$rel) {
    return Join-Path $repoRoot ($rel -replace '/', '\')
}

function Strip-JsComments([string]$src) {
    $re = [regex]'("(?:\\.|[^"\\])*"|''(?:\\.|[^''\\])*''|/(?:\\.|[^/\\\n])+/[gimsuy]*)|//[^\n]*|/\*[\s\S]*?\*/'
    return $re.Replace($src, { param($m) if ($m.Groups[1].Success) { $m.Groups[1].Value } else { "" } })
}

$html = Get-Content -Raw -LiteralPath (Resolve-RepoPath "index.html")
$sw = Get-Content -Raw -LiteralPath (Resolve-RepoPath "sw.js")
$css = Get-Content -Raw -LiteralPath (Resolve-RepoPath "style.css")
$manifestRaw = Get-Content -Raw -LiteralPath (Resolve-RepoPath "manifest.json")
$testHtml = Get-Content -Raw -LiteralPath (Resolve-RepoPath "tests/test.html")
$appJs = Get-Content -Raw -LiteralPath (Resolve-RepoPath "js/app.js")

# 1. HTML Integrity & JS byId binding
$idCounts = @{}
foreach ($m in [regex]::Matches($html, '\bid="([^"]+)"')) {
    $id = $m.Groups[1].Value
    $idCounts[$id] = if ($idCounts.ContainsKey($id)) { $idCounts[$id] + 1 } else { 1 }
}
foreach ($k in $idCounts.Keys) {
    if ($idCounts[$k] -gt 1) { Add-AuditError "Duplicate HTML id='$k' found $($idCounts[$k]) times in index.html" }
}
foreach ($m in [regex]::Matches($html, '<label[^>]*\bfor="([^"]+)"')) {
    $targetId = $m.Groups[1].Value
    if (-not $idCounts.ContainsKey($targetId)) { Add-AuditError "<label for='$targetId'> points to non-existent id in index.html" }
}
foreach ($m in [regex]::Matches($html, '\baria-labelledby="([^"]+)"')) {
    foreach ($targetId in ($m.Groups[1].Value -split '\s+')) {
        if ($targetId -and -not $idCounts.ContainsKey($targetId)) { Add-AuditError "aria-labelledby='$targetId' points to non-existent id in index.html" }
    }
}
if (([regex]::Matches($html, '<main\b')).Count -ne 1) { Add-AuditError "Expected exactly 1 <main> landmark in index.html" }
if ($html -match '(?i)\bon[a-z]+\s*=') { Add-AuditError "Inline event handler attribute (on*=) found in index.html" }
if ($html -match '(?i)href\s*=\s*["'']\s*javascript:') { Add-AuditError "Unsafe javascript: URL found in index.html" }

foreach ($m in [regex]::Matches($appJs, '\bbyId\(\s*[''"]([^''"]+)[''"]\s*\)')) {
    $refId = $m.Groups[1].Value
    if (-not $idCounts.ContainsKey($refId)) { Add-AuditError "js/app.js references byId('$refId') missing from index.html" }
}

# 2. Relative GitHub Pages paths & 3-way asset parity
$htmlLocalRefs = [System.Collections.Generic.HashSet[string]]::new()
foreach ($m in [regex]::Matches($html, '(?:src|href)="([^"]+)"')) {
    $ref = $m.Groups[1].Value
    if ($ref -match '^(https?://|#|mailto:|data:)') { continue }
    if ($ref.StartsWith('/')) { Add-AuditError "Root-relative path '$ref' in index.html breaks GitHub Pages subpath hosting"; continue }
    [void]$htmlLocalRefs.Add($ref)
    if (-not (Test-Path -LiteralPath (Resolve-RepoPath $ref))) { Add-AuditError "Missing local asset referenced in index.html: $ref" }
}

$swAssets = [System.Collections.Generic.HashSet[string]]::new()
foreach ($m in [regex]::Matches($sw, "'(\./[^']+)'")) {
    $asset = $m.Groups[1].Value.Substring(2)
    if ($asset -eq '') { continue }
    [void]$swAssets.Add($asset)
    if (-not (Test-Path -LiteralPath (Resolve-RepoPath $asset))) { Add-AuditError "Missing local asset listed in sw.js ASSETS: $asset" }
}

foreach ($ref in $htmlLocalRefs) {
    if (-not $swAssets.Contains($ref)) { Add-AuditError "Asset '$ref' is referenced by index.html but missing from sw.js ASSETS" }
}

$allProdJs = Get-ChildItem -Path (Resolve-RepoPath "js") -Recurse -File -Filter "*.js"
foreach ($f in $allProdJs) {
    $rel = $f.FullName.Substring($repoRoot.Length + 1) -replace '\\', '/'
    if (-not $swAssets.Contains($rel)) { Add-AuditError "Production JS file '$rel' is missing from sw.js ASSETS" }
    if ($rel -match '^js/workers/') {
        $wsrc = Get-Content -Raw -LiteralPath $f.FullName
        foreach ($im in [regex]::Matches($wsrc, 'from\s+[''"](\.[^''"]+)[''"]')) {
            $imp = $im.Groups[1].Value
            $resolvedFull = [System.IO.Path]::GetFullPath((Join-Path $f.DirectoryName ($imp -replace '/', '\')))
            $resolvedRel = $resolvedFull.Substring($repoRoot.Length + 1) -replace '\\', '/'
            if (-not (Test-Path -LiteralPath $resolvedFull)) {
                Add-AuditError "Broken ES module import '$imp' in $rel"
            } elseif (-not $swAssets.Contains($resolvedRel)) {
                Add-AuditError "Worker dependency '$resolvedRel' missing from sw.js ASSETS"
            }
        }
    }
}

foreach ($m in [regex]::Matches($testHtml, '<script[^>]*\bsrc="([^"]+)"')) {
    $src = $m.Groups[1].Value
    if ($src -match '^https?://') { continue }
    $resolved = [System.IO.Path]::GetFullPath((Join-Path (Resolve-RepoPath "tests") ($src -replace '/', '\')))
    if (-not (Test-Path -LiteralPath $resolved)) { Add-AuditError "Missing script referenced in tests/test.html: $src" }
}

# 3. PWA manifest.json & icon.svg
try {
    $manifest = $manifestRaw | ConvertFrom-Json
    foreach ($field in @("name", "short_name", "start_url", "display", "icons")) {
        if (-not $manifest.$field) { Add-AuditError "manifest.json missing required field '$field'" }
    }
    if ($manifest.start_url.StartsWith('/')) { Add-AuditError "manifest.json start_url must be relative" }
    foreach ($icon in $manifest.icons) {
        $iconRel = $icon.src -replace '^\./', ''
        if (-not (Test-Path -LiteralPath (Resolve-RepoPath $iconRel))) { Add-AuditError "manifest.json icon missing: $($icon.src)" }
    }
} catch { Add-AuditError "manifest.json failed JSON validation: $($_.Exception.Message)" }

try {
    [xml]$svgXml = Get-Content -Raw -LiteralPath (Resolve-RepoPath "icon.svg")
    if ($svgXml.DocumentElement.LocalName -ne 'svg') { Add-AuditError "icon.svg root element must be <svg>" }
} catch { Add-AuditError "icon.svg failed XML validation: $($_.Exception.Message)" }

# 4. CSS sanity & palette guard
if (([regex]::Matches($css, '\{')).Count -ne ([regex]::Matches($css, '\}')).Count) { Add-AuditError "style.css has unbalanced braces" }
if ($css -match 'position\s*:\s*auto\b') { Add-AuditError "style.css contains invalid 'position: auto'" }
if ($css -match 'padding\s*:\s*[^;]*\b\d+x\b') { Add-AuditError "style.css contains invalid CSS unit 'x' in padding" }
foreach ($color in @('#131417', '#000000', '#1f2839', '#49fc7c', '#2874ed', '#22b9e3', '#f5ff00', '#ff6bd6', '#121212')) {
    if ($css.ToLowerInvariant().IndexOf($color) -lt 0) { Add-AuditError "style.css missing required palette color $color" }
}

# 5. Repo-Wide Hygiene: Strictly ZERO literal em-dashes anywhere & NO embed-lyrics feature
$textExts = @('.js', '.html', '.css', '.md', '.json', '.ps1', '.py', '.yml', '.yaml')
$allTextFiles = Get-ChildItem -Path $repoRoot -Recurse -File | Where-Object {
    $_.FullName -notmatch '\\\.git\\|\\test-results\\|\\__pycache__\\' -and ($textExts -contains $_.Extension.ToLowerInvariant())
}
foreach ($tf in $allTextFiles) {
    $tRaw = Get-Content -Raw -LiteralPath $tf.FullName -Encoding UTF8
    if ($tRaw -and $tRaw.Contains([char]0x2014)) {
        $tRel = $tf.FullName.Substring($repoRoot.Length + 1) -replace '\\', '/'
        Add-AuditError "Literal em-dash (U+2014) found in $tRel (use '-' instead)"
    }
}
$moreMenuCode = Strip-JsComments (Get-Content -Raw -LiteralPath (Resolve-RepoPath "js/ui/moreMenuView.js"))
if ($moreMenuCode -match '(?i)[''"][^''"]*embed[^''"]*[''"]') { Add-AuditError "Forbidden 'embed lyrics' UI string found in js/ui/moreMenuView.js" }

# 6. Production JS security & hygiene gate
$swItem = Get-Item -LiteralPath (Resolve-RepoPath "sw.js")
foreach ($f in (@($allProdJs) + @($swItem))) {
    $rel = $f.FullName.Substring($repoRoot.Length + 1) -replace '\\', '/'
    $src = Get-Content -Raw -LiteralPath $f.FullName
    $code = Strip-JsComments $src
    if ($code -match '\.(innerHTML|outerHTML)\s*=') { Add-AuditError "Unsafe DOM HTML sink ($($Matches[1])) found in $rel" }
    if ($code -match '\binsertAdjacentHTML\s*\(') { Add-AuditError "Unsafe insertAdjacentHTML() found in $rel" }
    if ($code -match 'document\.write\s*\(') { Add-AuditError "Unsafe document.write() found in $rel" }
    if ($code -match '\beval\s*\(' -or $code -match '\bnew\s+Function\s*\(') { Add-AuditError "Unsafe dynamic code evaluation found in $rel" }
    if ($code -match '(?i)[''"]\s*javascript:') { Add-AuditError "Unsafe javascript: URI found in $rel" }
    if ($rel -notmatch '^js/workers/' -and $src -notmatch "'use strict';") { Add-AuditError "Classic script $rel is missing 'use strict';" }
    foreach ($cm in [regex]::Matches($src, 'https://cdn\.jsdelivr\.net/[^\s''"]+')) {
        if ($cm.Value -notmatch '@\d+\.\d+\.\d+') { Add-AuditError "Unpinned CDN URL in ${rel}: $($cm.Value)" }
    }
}

# 7. Release, Changelog, License & PWA Icon Integrity
if (Test-Path -LiteralPath (Join-Path $repoRoot "Licence")) {
    Add-AuditError "Legacy 'Licence' file found; use standard 'LICENSE'"
}
$licensePath = Join-Path $repoRoot "LICENSE"
if (-not (Test-Path -LiteralPath $licensePath)) {
    Add-AuditError "Missing root 'LICENSE' file"
} elseif ((Get-Content -Raw -LiteralPath $licensePath) -notmatch "MIT License") {
    Add-AuditError "LICENSE file must contain 'MIT License'"
}

if (Test-Path -LiteralPath (Join-Path $repoRoot "Version Changes")) {
    Add-AuditError "Legacy 'Version Changes' file found; use standard 'CHANGELOG.md'"
}
$changelogPath = Join-Path $repoRoot "CHANGELOG.md"
if (-not (Test-Path -LiteralPath $changelogPath)) {
    Add-AuditError "Missing root 'CHANGELOG.md' file"
} else {
    $changelogRaw = Get-Content -Raw -LiteralPath $changelogPath -Encoding UTF8
    $chMatches = [regex]::Matches($changelogRaw, '(?m)^##\s+\[(\d+\.\d+\.\d+)\]')
    if ($chMatches.Count -eq 0) {
        Add-AuditError "CHANGELOG.md must contain Keep-a-Changelog headings like '## [6.0.0]'"
    } else {
        $chVersions = @($chMatches | ForEach-Object { $_.Groups[1].Value })
        if (($chVersions | Select-Object -Unique).Count -ne $chVersions.Count) {
            Add-AuditError "CHANGELOG.md contains duplicate version headings"
        }
        $topVer = $chVersions[0]
        $lrcSrc = Get-Content -Raw -LiteralPath (Join-Path $repoRoot "js\domain\lrc.js") -Encoding UTF8
        $mAppVer = [regex]::Match($lrcSrc, "const\s+APP_VERSION\s*=\s*['""]([^'""]+)['""]")
        if (-not $mAppVer.Success -or $mAppVer.Groups[1].Value -ne $topVer) {
            Add-AuditError "Version mismatch: js/domain/lrc.js APP_VERSION != CHANGELOG.md top version ($topVer)"
        }
        $mSwVer = [regex]::Match($sw, "const\s+CACHE_NAME\s*=\s*['""]lyricsync-v([^'""]+)['""]")
        if (-not $mSwVer.Success -or -not $mSwVer.Groups[1].Value.StartsWith($topVer)) {
            Add-AuditError "Version mismatch: sw.js CACHE_NAME must match CHANGELOG.md version ($topVer)"
        }
    }
}

$appleIconPath = Join-Path $repoRoot "apple-touch-icon.png"
if (-not (Test-Path -LiteralPath $appleIconPath)) {
    Add-AuditError "Missing apple-touch-icon.png for iOS PWA Home Screen"
} else {
    $iconBytes = [System.IO.File]::ReadAllBytes($appleIconPath)
    if ($iconBytes.Length -lt 8 -or $iconBytes[0] -ne 0x89 -or $iconBytes[1] -ne 0x50 -or $iconBytes[2] -ne 0x4E -or $iconBytes[3] -ne 0x47) {
        Add-AuditError "apple-touch-icon.png is not a valid PNG file"
    }
    if (-not ($swAssets -contains "apple-touch-icon.png")) {
        Add-AuditError "apple-touch-icon.png is missing from sw.js ASSETS"
    }
}

# 8. SEO & Search Indexing Integrity (robots.txt, sitemap.xml, favicons, og-image.png, JSON-LD)
foreach ($seoFile in @("robots.txt", "sitemap.xml", "favicon.ico", "favicon-48x48.png", "icon-192.png", "og-image.png")) {
    if (-not (Test-Path -LiteralPath (Resolve-RepoPath $seoFile))) {
        Add-AuditError "Missing SEO asset: $seoFile"
    }
}
$jsonLdMatch = [regex]::Match($html, '<script\s+type="application/ld\+json">([\s\S]*?)</script>')
if (-not $jsonLdMatch.Success) {
    Add-AuditError "index.html missing application/ld+json structured data"
} else {
    try {
        $null = $jsonLdMatch.Groups[1].Value | ConvertFrom-Json
    } catch {
        Add-AuditError "index.html JSON-LD failed JSON validation: $($_.Exception.Message)"
    }
}
if (Test-Path -LiteralPath (Resolve-RepoPath "sitemap.xml")) {
    try {
        [xml]$smXml = Get-Content -Raw -LiteralPath (Resolve-RepoPath "sitemap.xml")
        if ($smXml.DocumentElement.LocalName -ne 'urlset') { Add-AuditError "sitemap.xml root must be <urlset>" }
    } catch {
        Add-AuditError "sitemap.xml failed XML validation: $($_.Exception.Message)"
    }
}

if ($errors.Count -gt 0) {
    Write-Host "STATIC AUDIT FAILED ($($errors.Count) error(s)):" -ForegroundColor Red
    foreach ($e in $errors) { Write-Host "  - $e" -ForegroundColor Red }
    exit 1
}

Write-Host ("STATIC AUDIT PASSED: {0} unique IDs, {1} index.html assets, {2} sw.js assets, {3} prod JS files, release/changelog/SAST/CSP/palette clean." -f $idCounts.Count, $htmlLocalRefs.Count, $swAssets.Count, $allProdJs.Count) -ForegroundColor Green
exit 0
