# About Lyricsync

An `.lrc` synchronized lyrics creator & editor hosted on GitHub Pages at https://dbkarman.github.io/lyricsync/ (also installable as an offline PWA or runnable locally by opening `index.html`).

Everything runs 100% locally in your browser with zero build step, no server uploads, and no cookies.

> For the full User Guide, Architecture Reference, Developer Recipes, and Testing/CI documentation, see **[DOCUMENTATION.md](DOCUMENTATION.md)**.

## Features

- **Classic 4-Step Workflow + Dedicated `⚙` Options**: Enter Lyrics → Upload File → Song Info → Synchronise Lines, with a permanent cog (`⚙`) Options button for opt-in power modes so existing users keep the exact familiar workflow.
- **Import & Cleanup on Screen 1**: Drag-and-drop, paste, or import existing `.lrc`, Enhanced `.lrc`, `.srt`, `.vtt`, or `.txt` files; one-click cleanup for blank lines and `[Verse]`/`[Chorus]` section headers; smart LCS reconciliation preserves timestamps when editing lyrics.
- **Zero-Dependency Audio Tag Reader**: Automatically reads ID3v2 (`TIT2`, `TPE1`, `TALB`, `USLT`, `SYLT`), ID3v1, FLAC Vorbis Comments, OGG Vorbis/Opus, and MP4/M4A tags (plus filename fallback), and offers one-click import if embedded lyrics are found.
- **Spotify Mix / Rekordbox 3-Band Audio Waveform**: Continuous, unipolar (bottom-aligned) flat polygon area chart over `#121212` computed via a fast 2-pole Butterworth SVF crossover into independent jagged **Lows (`#1D44B8`)**, **Mids (`#CE7E2C`)**, and **Highs (`#E8F4FA`)** envelopes with exact flat overlap fills (burnt brown `#784118` for Lows+Mids, warm cream `#EFE4D1` base for all 3 bands combined), hover timestamp tag, and synced lyric tick markers.
- **Opt-In Sync Modes (Options Screen)**:
  - **Hold-to-Sync (Start & End Timing)**
  - **Safe Single-Line Re-Sync** (disable auto-clearing later timestamps)
  - **Global Batch Timestamp Shift** (`±seconds`)
  - **Alpha Features (`ALPHA`)**:
    - **Word-by-Word Syncing (Enhanced LRC `<mm:ss.xx>`)** - displays per-word timestamps on the selected line, word-by-word Live Karaoke & `.lrc` previews, and reverts every line to its first word's timestamp when turned off.
    - **Dual-Language / Paired Lines Mode** (1 tap syncs Original + Translation to the same timestamp)
- **Multi-Format Export (`More ▾` next to `Generate File`)**:
  - Standard `.lrc` & **Preview & Copy `.lrc`** to clipboard, **Other Formats (`BETA`, neon yellow)** (`.srt`, `.vtt`, `.txt`), plus **Alpha Features (`ALPHA`)** at the bottom (Word-by-Word Sync toggle, Dual-Language toggle, and Enhanced `.lrc` export).
- **In-Browser Auto Generate (`BETA`, WebAssembly Whisper)**: Click the **`Auto Generate` (BETA)** button next to `Sync Line`, press `A`, or open `More ▾ → Auto Generate (BETA)` on Screen 4 to run **100% locally** in your browser via WebAssembly (running again cleanly overwrites previous timestamps with 1-click Undo via `Ctrl+Z`):
  - **3 Accuracy Engine Tiers** with download sizes displayed underneath: **Fast** (`~39 MB`), **Balanced** (`~73 MB`, default), and **Accurate** (`~150 MB`), cached offline after first download.
  - **Multilanguage Toggle** (99 languages, off by default with an inline warning that it decreases accuracy for English songs) revealing the Vocal Language selector when enabled.
  - **Raw-Default Audio + Read-Only VAD + Complementary Pass 2**: Feeds Whisper natural DC/rumble-cleaned raw audio by default while running read-only spectral vocal-activity analysis (`js/domain/vocalIsolator.js`) for Vocal-VAD intro/solo skipping, onset attack snapping, and solo-skipping interpolation. **Isolate vocals from music** is opt-in (off by default, noted as *May improve accuracy for some songs, not recommended*), while Pass 2 automatically applies complementary vocal isolation only to unmatched gaps buried under heavy instruments.
  - Pause-aware Vocal-VAD chunking, overlap midpoint stitching, hallucination/loop filtering, hierarchical forced alignment (`js/domain/aligner.js`) with compound/split word matching, temporal outlier pruning, uncertain line flagging (`⚑`) with a 5-second red/yellow alert flash on completion, optional Word-by-Word & Dual-Language timings, and 1-click Undo (`Ctrl+Z`).
- **Live Karaoke Preview (`V`)**: Watch synced lyrics play back in real time (with word-level highlighting) and press `F` to flag off-beat lines for touch-up.
- **Offline PWA & Session Draft Recovery**: Installable on desktop/mobile from GitHub Pages, with crash-safe `sessionStorage` draft recovery (cleared when tab closes).

## Keyboard Shortcuts (Synchronise Lines Screen)

| Key | Action |
|---|---|
| `Space` | Play / Pause |
| `P` / `Shift` | Sync selected line (or word / hold in active mode) |
| `J` / `↓` | Select next line |
| `K` / `↑` | Select previous line |
| `H` / `L` | Seek `-2s` / `+2s` |
| `←` / `→` | Seek `-5s` / `+5s` |
| `R` | Replay 1.5s before selected line |
| `I` | Insert instrumental break timestamp |
| `,` / `.` | Playback speed slower / faster (`0.5x` – `1.5x`) |
| `M` | Mute / Unmute |
| `0` / `Home` | Jump to start of audio |
| `[` / `]` | Nudge selected timestamp `-0.1s` / `+0.1s` |
| `Backspace` / `Delete` | Clear selected line timestamp |
| `Enter` | Edit selected line (`Enter` saves, `Esc` cancels) |
| `A` | Open AI Auto-Sync (in-browser Whisper WASM) |
| `V` | Toggle Live Karaoke Preview (`F` flags active line) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |

You can also click a synced timestamp to seek audio to that time, or **double-click** a timestamp to type an exact `mm:ss.xx` value.

## Architecture

```text
lyricsync/
├── index.html                   # Classic Lyricsync UI + Options + Karaoke Preview
├── style.css                    # Classic Lyricsync styling (desktop & mobile >= 376px)
├── icon.svg / manifest.json / sw.js  # Offline PWA assets (network-first) for GitHub Pages
├── js/
│   ├── core/                    # eventBus.js, debug.js (?debug=1), store.js, commands.js
│   ├── domain/                  # lrc.js, syncStrategies.js, vocalIsolator.js, aligner.js, formats.js (.lrc, .elrc, .srt, .vtt, .txt)
│   ├── services/                # tagReader.js, audio.js, download.js, waveform.js, draftStorage.js, autoSync.js
│   ├── workers/                 # whisperWorker.js, whisperChunkHelpers.js (WASM Whisper Tiny, Base & Small)
│   ├── controllers/             # workflowController.js (navigation, upload, batch shift, export)
│   ├── commands/                # defaultCommands.js (declarative shortcuts & Help entries)
│   ├── ui/                      # notifications, modal, nav, lyrics, upload, songInfo, options, syncTable, waveform, playerBar, moreMenu, autoSync, karaoke
│   └── app.js                   # Thin composition root
├── tests/                       # Comprehensive 10-layer zero-dependency v2.0 test architecture
│   ├── checks/                  # Layer 0 static, SAST, ID binding, palette & PWA audits
│   ├── framework/               # Modular browser TestFramework v3 (assertions, FakeClock, isolation/leaks, WCAG contrast/A11y/layout, fixtures, shuffled runner)
│   ├── runner/                  # Unified Python 3 CLI, HTTP/CSP/Mock-CDN server, multi-target CDP client, V8 Line+Branch+Function coverage (LCOV+HTML), top-level deployment E2E, PNG visual diff
│   ├── unit/                    # Unit suites covering every JS module + real whisperWorker.js Module Worker
│   ├── matrix/                  # Option interlinking, 7-mode x 5-format round-trip matrix (35 cells), 500-step Store state-machine fuzzing
│   ├── dsp/                     # Quantitative FFT vocal isolation SNR & 3-band Spotify waveform crossover assertions
│   ├── accuracy/                # 19-scenario real-song Aligner accuracy corpus & live Whisper stereo music benchmark
│   ├── integration/             # Service Worker (100% V8 coverage), PWA manifest, format/service round-trips
│   ├── security/                # XSS sinks, CRLF header injection, prototype pollution & global leak sentinels
│   ├── leaks/                   # ObjectURL, AudioContext, DOM listener & destroy() resource leak sentinels
│   ├── fuzz/                    # Seeded PRNG property-based fuzzing (TagReader, LRC, Aligner, VocalIsolator, Waveform)
│   ├── perf/                    # Algorithmic, 4-min DSP, 1,000-line DOM patching & 60fps Canvas budgets
│   ├── e2e/                     # Real iframe full-app E2E (workflow, sync-modes, exports/AI, complete shortcuts, 6-breakpoint responsive/WCAG contrast/classic-theme/A11y)
│   ├── visual/baselines/        # 12 golden CDP PNG visual regression baselines (desktop, 844px narrow, 376px mobile, modals, karaoke, 3-band waveform closeup)
│   ├── mutation/                # Core + Domain mutation testing engine (28 curated mutants)
│   ├── test.html                # Interactive browser test runner with mode pills, grep & Shuffle toggle
│   └── run-tests.ps1 / run-tests.py  # Unified Chromium / Firefox / Safari headless CLI runners
└── .github/workflows/ci.yml     # 7-job GitHub Actions CI (Static/SAST, Chromium + V8 Line/Branch/Per-File gates, Firefox Required, Deployment+Visual Diff, Safari/WebKit, Mutation, Live WASM)
```

## Running Tests

- **In a browser**: Open `tests/test.html` (supports `?mode=all|unit|matrix|dsp|accuracy|integration|e2e|security|leaks|fuzz|perf`, `?grep=...`, and `?shuffle=1&seed=...`).
- **Layer 0 static & SAST audit**:
  - Windows: `pwsh -NoProfile -File tests/checks/static-audit.ps1`
  - Linux/macOS: `python3 tests/checks/static-audit.py`
- **Full CLI suite + V8 Line/Branch/Per-File coverage + Deployment + Visual Regression (Windows)**:
  - Everything (Chromium + Firefox): `pwsh -NoProfile -File tests/run-tests.ps1 -Browser both -Mode all -Coverage -Deployment -Visual -Shuffle`
  - Update visual baselines after intentional UI changes: `pwsh -NoProfile -File tests/run-tests.ps1 -Browser chromium -SkipStatic -SkipSuite -UpdateBaselines`
  - Filter by suite or name: `-Mode unit|matrix|dsp|accuracy|integration|e2e|security|leaks|fuzz|perf` and `-Grep "..."`
- **Cross-platform Python 3 CLI (Linux/macOS/Windows, zero pip dependencies)**:
  - Chromium + strict coverage gates + LCOV/HTML reports: `python3 tests/run-tests.py --browser chromium --mode all --shuffle --coverage --lcov test-results/lcov.info --html-coverage test-results/coverage.html`
  - Firefox compatibility: `python3 tests/run-tests.py --browser firefox --mode all --shuffle`
  - Real `/lyricsync/` subpath + strict CSP + offline PWA + `file://` + heap leak + visual diff: `python3 tests/run-tests.py --browser chromium --skip-static --skip-suite --deployment --visual`
  - Mutation testing (`js/core/` + `js/domain/`): `python3 tests/mutation/mutate.py --min-score 85`
- **GitHub Actions CI**: Enforces Layer 0 static/SAST/palette audit, Chromium shuffled full suite with hard V8 coverage gates (**≥ 92% overall line**, **≥ 85% overall branch**, **≥ 96% core+domain line**, **≥ 90% core+domain branch**, **≥ 85% per-file line floor** including `whisperWorker.js` & `sw.js`), **required Firefox cross-browser pass**, **real deployment + PNG visual regression diffing**, **macOS Safari/WebKit compatibility**, and scheduled/manual (`[test-mutation]` / `[test-wasm]`) mutation testing & live Whisper stereo music accuracy benchmarks.

## Changelog & License

- See **[CHANGELOG.md](CHANGELOG.md)** for full release history.
- Licensed under the **[MIT License](LICENSE)** - Made with ❤️ by [DBKarman](https://github.com/DBKarman).
