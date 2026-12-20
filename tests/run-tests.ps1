param(
    [ValidateSet("all", "unit", "matrix", "dsp", "accuracy", "integration", "e2e", "security", "leaks", "fuzz", "perf")]
    [string]$Mode = "all",
    [ValidateSet("chromium", "firefox", "safari", "both")]
    [string]$Browser = "chromium",
    [string]$Grep = "",
    [switch]$Shuffle,
    [int]$Seed = 0,
    [switch]$Coverage,
    [switch]$Deployment,
    [switch]$Visual,
    [switch]$UpdateBaselines,
    [switch]$Everything,
    [switch]$SkipStatic,
    [switch]$SkipSuite,
    [switch]$QuietPass,
    [double]$MinOverallLine = 92.0,
    [double]$MinOverallBranch = 85.0,
    [double]$MinCoreLine = 96.0,
    [double]$MinCoreBranch = 90.0,
    [double]$MinFileLine = 85.0,
    [string]$Lcov = "",
    [string]$HtmlCoverage = "",
    [string]$JUnit = ""
)

$ErrorActionPreference = "Stop"

# Locate Python 3 (delegates to unified zero-dependency tests/runner/cli.py)
$pyCmd = $null
foreach ($cand in @("python", "python3", "py")) {
    if (Get-Command $cand -ErrorAction SilentlyContinue) {
        $pyCmd = $cand
        break
    }
}

if (-not $pyCmd) {
    Write-Error "Python 3 is required to run the unified Lyricsync v2.0 test runner. Run tests/checks/static-audit.ps1 for Layer 0 static checks."
    exit 1
}

$pyArgs = @(
    (Join-Path $PSScriptRoot "run-tests.py"),
    "--browser", $Browser,
    "--mode", $Mode,
    "--min-overall-line", "$MinOverallLine",
    "--min-overall-branch", "$MinOverallBranch",
    "--min-core-line", "$MinCoreLine",
    "--min-core-branch", "$MinCoreBranch",
    "--min-file-line", "$MinFileLine"
)

if (-not [string]::IsNullOrWhiteSpace($Grep)) { $pyArgs += @("--grep", $Grep) }
if ($Shuffle) { $pyArgs += "--shuffle" }
if ($Seed -ne 0) { $pyArgs += @("--seed", "$Seed") }
if ($Coverage) { $pyArgs += "--coverage" }
if ($Deployment) { $pyArgs += "--deployment" }
if ($Visual) { $pyArgs += "--visual" }
if ($UpdateBaselines) { $pyArgs += "--update-baselines" }
if ($Everything) { $pyArgs += "--everything" }
if ($SkipStatic) { $pyArgs += "--skip-static" }
if ($SkipSuite) { $pyArgs += "--skip-suite" }
if ($QuietPass) { $pyArgs += "--quiet-pass" }
if (-not [string]::IsNullOrWhiteSpace($Lcov)) { $pyArgs += @("--lcov", $Lcov) }
if (-not [string]::IsNullOrWhiteSpace($HtmlCoverage)) { $pyArgs += @("--html-coverage", $HtmlCoverage) }
if (-not [string]::IsNullOrWhiteSpace($JUnit)) { $pyArgs += @("--junit", $JUnit) }

& $pyCmd @pyArgs
exit $LASTEXITCODE
