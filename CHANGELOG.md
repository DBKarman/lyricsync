# Changelog

All notable changes to Lyricsync are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [6.1.0] - 2026-12-20

Audio Accuracy Engine upgrade and cleaner Auto Generate controls.

### Added
- **3-Tier Accuracy Engine Selector**: Replaced the model dropdown with three visual options showing download sizes underneath: **Fast** (`~39 MB`), **Balanced** (`~73 MB`, default), and **Accurate** (`~150 MB`).
- **Multilanguage Toggle**: Added a dedicated Multilanguage toggle (99 languages) with an inline warning (`Decreases accuracy for English songs`) that reveals the Vocal Language selector when enabled.
- **Read-Only Spectral Vocal-Activity Analysis & Raw Audio Conditioning**: Added `analyzeVocalActivity()` and `prepareRawAudioForWhisper()` (DC-offset removal, gentle 75 Hz sub-sonic rumble high-pass, and soft peak normalization) so raw natural audio keeps full Vocal-VAD intro/solo skipping, vocal-onset snapping, and solo-skipping interpolation without spectral isolation artifacts.
- **Complementary Dual-Strategy Pass 2 Gap Recovery**: When Isolate Vocals is OFF (default), Pass 1 runs on clean raw audio and Pass 2 automatically applies full Mid/Side + 2D HPSS vocal isolation strictly to missed gaps buried under heavy instruments.

### Changed
- **Isolate Vocals Default OFF**: Changed `Isolate vocals from music` to default OFF with an inline warning (`May improve accuracy for some songs, not recommended`).

---

## [6.0.0] - 2026-12-20

Complete architecture, syncing, AI, waveform, UX, and testing overhaul while preserving the classic Lyricsync look on desktop and mobile.

### Added
- **In-Browser Auto Generate (`BETA`)**:
  - Local WebAssembly Whisper transcription (`Transformers.js v3`) running in a dedicated Web Worker with quantized Whisper Tiny (~39 MB), Base (~73 MB), and Small (~150 MB) models, cached offline after first download.
  - Pure-JS single-pass STFT vocal isolation (2D Harmonic-Percussive Source Separation + Mid/Side stereo center-channel Wiener masking + vocal formant EQ), Vocal-VAD windowing, overlap midpoint stitching, hierarchical forced alignment (compound/split word matching, temporal outlier pruning, anchor-bounded local re-alignment, syllable-weighted Enhanced LRC timings), and targeted Pass 2 gap recovery.
  - Uncertain/estimated line flagging (`⚑`) with a 5-second red/yellow alert flash (10 pulses) on completion, live elapsed timer, offline cache indicator, overwrite notice, and 1-click Undo (`Ctrl+Z`).
- **3-Band Audio Waveform Visualizer**:
  - Spotify Mix / Rekordbox style dark-mode 3-band polygon waveform (`Lows`, `Mids`, `Highs`, overlap blend layers over `#121212`) with clickable/draggable seeking, double-click play/pause, hover time readout, and synced/flagged/out-of-order markers.
- **Sync Studio & Live Karaoke Preview (`V`)**:
  - Sync status strip (`Synced: X / Y`, `Next Unsynced`, `⚑ Flagged`, `⚠ Out of Order`, `Follow`, `Undo` / `Redo`), inline timestamp & text editing, mobile `Edit Time` button, instrumental break (`I`), context replay (`R`), playback speed (`0.5x`-`1.5x`), mute (`M`), jump to start (`0` / `Home`), `Ctrl+S` export shortcut, and Media Session controls.
  - Full-screen **Live Karaoke Preview (`V`)** with word-level highlighting, seekable progress bar, clickable prev/next lines, and `F` line flagging.
- **Opt-In Sync Modes & Alpha Features (`⚙` Options + `More ▾` Menu)**:
  - **Hold-to-Sync (Start & End Timing)**, **Safe Single-Line Re-Sync**, **Auto-follow playback**, **Batch Timestamp Shift**, and positive/negative reaction time offset (for Bluetooth audio latency).
  - **Alpha Features (`ALPHA`)**: **Word-by-Word Syncing (Enhanced LRC `<mm:ss.xx>`)** with per-word chips, live word preview on all playing rows, inline word timestamp editing/nudging, automatic revert-to-first-word when turned off, and automatic purple **`Generate Enhanced LRC (ALPHA)`** default export button when word sync is used; plus **Dual-Language / Paired Lines Mode**.
- **Multi-Format Export & Import**:
  - `More ▾` menu next to `Generate File` for Standard `.lrc`, **Preview & Copy**, **Other Formats (`BETA`)** (`.srt`, `.vtt`, `.txt`), and **Enhanced `.lrc` (`ALPHA`)**.
  - Drag-and-drop, paste, and file import on Screen 1 for `.lrc`, Enhanced `.lrc`, `.srt`, `.vtt`, and `.txt` (with `[offset:±ms]` support), plus lyric cleanup tools (`Remove Blank Lines`, `Strip [Sections]`, `Trim Spaces`, `Clear`), live line/word counter, and smart timestamp preservation on edits.
- **Zero-Dependency Architecture & Built-In Tag Reader**:
  - Replaced legacy jQuery and `jsmediatags.js` with clean modular vanilla JS, O(1) table row patching, centralized Undo/Redo history, and a pure-JS binary tag reader (ID3v1/v2 including `USLT`/`SYLT`, FLAC, OGG/Opus, MP4/M4A, and filename fallback).
- **Offline PWA, Session Drafts & Preferences**:
  - Network-first Service Worker (`sw.js`), `manifest.json`, SVG + `apple-touch-icon.png` icons, crash-safe `sessionStorage` draft recovery, and zero-cookie `localStorage` preferences with Reset Preferences.
- **Automated Testing & CI**:
  - Zero-dependency cross-browser test suite (170 tests across Chromium and Firefox, V8 line/branch/function coverage gates, real subpath/CSP/offline PWA/`file://`/heap-leak checks, 12 golden PNG visual baselines, 28-mutant mutation testing, and GitHub Actions CI).

### Changed
- Replaced the top-bar Options button permanently with a clean cog icon (`⚙`), added guided `Next ->` buttons on Screens 1-3, unified the cyan audio picker across browsers, added an optional `Synced By` (`[by:...]`) tag, and updated footer attribution to `Made with ❤️ by DBK` (auto-hidden below `1100px`).
- Standardized repository files (`LICENSE`, `CHANGELOG.md`, `DOCUMENTATION.md`).

### Fixed
- Eliminated `innerHTML` XSS and HTML entity bugs, keyboard shortcut leaks inside inputs, centisecond rounding issues, timer/listener/ObjectURL leaks, GitHub Pages subpath links, word-timestamp loss on typo edits, intra-line word ordering, premature `Generate File` wrapping at `660px`-`919px`, and badge contrast issues.

---

## [5.3.3]

### Added
- Alert for Firefox Mobile users when the browser renames `.lrc` downloads to `.txt`.

## [5.3.2]

### Fixed
- Scrolling issue and mobile touchscreen audio time adjustment.

## [5.3.1]

### Added
- Restored reaction time offset selector.

## [5.3.0]

### Changed
- Major overhaul to mobile display support (stable down to `376px` width); moved song information inputs onto a dedicated screen so the top bar collapses cleanly on mobile.

### Fixed
- Extra `]` appended to `.lrc` timestamps and progress loss when switching screens.

## [5.2.0]

### Added
- Automatic metadata extraction from uploaded audio files, sync-completeness export guard, and Firefox warning popup fix.

## [5.0.0]

### Added
- Line insertion and deletion, inline warnings replacing `alert()`, missing-field visual highlights on Song Info, and navigation guard blocking the Sync screen without uploaded audio.

## [4.0.0]

### Added
- Inline lyric editing on the syncing screen, real-time syncing visual feedback, album tag support, default Help menu on step 3, and Firefox initial-line selection fix.
