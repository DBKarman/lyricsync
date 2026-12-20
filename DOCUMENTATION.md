# Lyricsync Documentation

> **Version**: 6.0.0  
> **Live App**: <https://dbkarman.github.io/lyricsync/>  
> **License**: MIT (Copyright © 2022 DBKarman)

Lyricsync is a **100% browser-local, zero-dependency, offline-capable `.lrc` synchronized lyrics creator and editor**. Every feature — audio playback, binary tag reading, waveform visualization, multi-format import/export, live karaoke preview, and optional WebAssembly Whisper AI Auto-Sync — runs directly on the user's device with **no build step, no backend server, no cookies, and no audio uploads**.

---

## Table of Contents

1. [Design Principles & Boundaries](#1-design-principles--boundaries)
2. [Quick Start & Deployment](#2-quick-start--deployment)
3. [User Guide](#3-user-guide)
   - [Step 1 — Enter Lyrics](#step-1--enter-lyrics)
   - [Step 2 — Upload File](#step-2--upload-file)
   - [Step 3 — Song Info](#step-3--song-info)
   - [Step 4 — Synchronise Lines](#step-4--synchronise-lines)
   - [Step 5 — Options & Sync Modes](#step-5--options--sync-modes)
   - [In-Browser AI Auto-Sync (Whisper WASM)](#in-browser-ai-auto-sync-whisper-wasm)
   - [Keyboard Shortcuts & Controls](#keyboard-shortcuts--controls)
4. [Supported Formats & Binary Tag Specification](#4-supported-formats--binary-tag-specification)
5. [Architecture & Module Reference](#5-architecture--module-reference)
   - [Layered Architecture](#layered-architecture)
   - [Module Directory Reference](#module-directory-reference)
   - [Core State Model](#core-state-model)
   - [Performance Design](#performance-design)
   - [Security, Privacy & Classic Theme Invariants](#security-privacy--classic-theme-invariants)
6. [Developer & Extensibility Guide](#6-developer--extensibility-guide)
7. [Testing & CI Pipeline](#7-testing--ci-pipeline)
8. [Browser Support & Troubleshooting](#8-browser-support--troubleshooting)

---

## 1. Design Principles & Boundaries

- **Zero Build Step & Zero npm Runtime Dependencies**: All production code consists of plain HTML, CSS, and classic `<script defer>` files under `js/` (plus an ES module Web Worker for optional Whisper WASM). Static hosting on GitHub Pages works directly from the repository root.
- **100% Client-Side Privacy**: Audio files and lyrics never leave the browser. Session recovery uses `sessionStorage` only (cleared automatically when the tab closes; zero cookies, zero tracking).
- **Classic Lyricsync Look Preserved**: Power features (Word-by-Word, Dual-Language, Hold-to-Sync, AI Auto-Sync, multi-format exports, Karaoke Preview) are tucked cleanly into the **Options** screen and the **`More ▾`** menu next to **Generate File**, keeping the classic Lyricsync layout and palette intact across desktop and mobile (`>= 376px`).
- **Explicit Scope Boundary**: Lyricsync exports sidecar text formats (`.lrc`, Enhanced `.lrc`, `.srt`, `.vtt`, `.txt`). It intentionally **does not** rewrite or embed lyrics back into binary audio files.

---

## 2. Quick Start & Deployment

### Hosted on GitHub Pages
Open <https://dbkarman.github.io/lyricsync/>. All asset references in `index.html`, `manifest.json`, and `sw.js` are relative (`./` or `js/...`) so the app works identically at the domain root or under a `/lyricsync/` repository subpath.

### Installing as an Offline PWA
When served over HTTPS (GitHub Pages) or `localhost`, `js/app.js` registers `sw.js` using a **network-first with offline cache fallback** strategy:
- Online: always fetches fresh deployments immediately and updates the cache.
- Offline: seamlessly serves every cached app asset so Lyricsync works without an internet connection.

### Running Locally
- **Recommended (enables Service Worker & AI Auto-Sync Web Worker)**: Serve the repository folder with any local static HTTP server (e.g. `python3 -m http.server 8000` or VS Code Live Server) and visit `http://localhost:8000/`.
- **Direct file open (`file://`)**: Double-click `index.html`. Core syncing, tag reading, waveform rendering, karaoke preview, and all exports work offline. *(Note: browsers restrict Web Workers and Service Workers on `file://`, so AI Auto-Sync displays a helpful notice recommending HTTP/HTTPS when opened via `file://`.)*

---

## 3. User Guide

### Step 1 — Enter Lyrics
- Paste or type plain lyrics into the main text area (`#lyricsTextArea`).
- **Auto-Import Existing Timed Files**:
  - Click **Import `.lrc` / `.srt`**, drag-and-drop a file onto the text area, or **paste `.lrc` / `.srt` / `.vtt` content directly**.
  - Existing line timestamps, Enhanced LRC word timings (`<mm:ss.xx>`), and metadata tags (`[ti:]`, `[ar:]`, `[al:]`, `[by:]`) are automatically imported and preserved.
- **One-Click Cleanup Helpers**:
  - **Remove Blank Lines**: strips empty lines cleanly.
  - **Strip `[Sections]`**: removes headers such as `[Verse 1]`, `[Chorus]`, and `[Bridge]`.
- **Non-Destructive Editing (LCS Reconciliation)**: Returning to Screen 1 to fix a typo or insert a new line reconciles against your existing synced rows via Longest Common Subsequence (LCS), keeping timestamps, end times, and word timings intact on all unchanged lines.

### Step 2 — Upload File
- Click the file picker (`#fileSelector`) or **drag-and-drop** any browser-playable audio file (MP3, WAV, FLAC, OGG, Opus, M4A, AAC, WebM).
- **Automatic Metadata Extraction**: Lyricsync's built-in binary `TagReader` reads tags locally without uploading anything, falling back to `Artist - Title` filename parsing when binary tags are absent.
- **Embedded Lyrics Detection**: If the audio file contains embedded ID3v2 `USLT` (unsynced) or `SYLT` (synced) lyrics or Vorbis/MP4 lyrics tags, a one-click **Load Into Lyrics** prompt appears.
- **Waveform Decoding**: Audio is decoded asynchronously via Web Audio API into a clickable peak strip shown above the seek bar on Screen 4 (files >120 MB skip waveform decoding automatically to protect mobile memory).
- **Mid-Session Track Switching**: Uploading a new audio file later updates duration and waveform while preserving your already-synced timestamps.

### Step 3 — Song Info
- Review or edit **Song Name** (required for timed exports), **Artist Name** (required for timed exports), and **Album Name** (optional).
- **Adjust Time Offset**: Subtracts your reaction delay (`0.000s` to `0.500s`, default `-0.150s`) when stamping lines during live playback.
- Press `Enter` in the form to jump straight to **Synchronise Lines**, or click **Sync modes & advanced options…** to open Screen 5.

### Step 4 — Synchronise Lines
- **Standard Syncing**: Press `Space` to play, then press `P`, `Shift`, or click **Sync Line** as each line begins.
- **Direct Timestamp Interaction**:
  - **Single-click** any synced timestamp to seek audio directly to that moment.
  - **Double-click** any timestamp cell to type an exact `mm:ss.xx` value (`Enter` saves, `Esc` cancels, empty clears).
- **Inline Text Editing**: **Double-click** any lyric cell or press `Enter` on the selected row (`Enter` saves, `Esc` cancels). Changes sync back to Screen 1 automatically.
- **Row Management**: Use `+` / `×` row buttons to insert a line below (opening inline edit immediately) or delete a row (guarded so at least 1 line always remains).
- **Spotify Mix / Rekordbox 3-Band Waveform**: Click or drag anywhere along the continuous unipolar (bottom-aligned) filled polygon waveform above the seek bar against `#121212`. Three independent jagged amplitude envelopes render with flat solid overlap fills — **Cobalt Blue (`#1D44B8`)** for top Lows (`< 250 Hz`), **Warm Amber-Orange (`#CE7E2C`)** for top Mids (`250 Hz–3 kHz`), **Crisp Ice-White (`#E8F4FA`)** for sharp High spikes (`> 3 kHz`), **Dark Burnt Brown (`#784118`)** for Lows+Mids overlap, and **Warm Cream (`#EFE4D1`)** for all 3 bands combined at the base — with hover timestamp preview and green synced line ticks.
- **Instrumental Breaks**: Press `I` to insert an empty timestamped break line (`♪ instrumental break`) at the current playback time.
- **Live Karaoke Preview (`V`)**: Opens a full-screen preview showing Previous / Active / Next lines (with word-level fill for Enhanced LRC and stacked display for Dual-Language). Press `F` while watching to flag (`⚑`) an off-beat line for quick touch-up.
- **Generate File & `More ▾` Menu**:
  - **Generate File** validates required Song Info, checks for unsynced or out-of-order lines (jumping directly to the first issue), exports standard `.lrc` (or Enhanced `.lrc` when Word-by-Word timings exist), and marks the session saved.
  - **`More ▾`** opens **Preview & Copy `.lrc`** (or Enhanced `.lrc` in Word-by-Word mode), **Download Standard `.lrc`**, **Other Formats (`BETA`, neon yellow)** (**`.srt`**, **`.vtt`**, **`.txt`**), **Auto Generate (`BETA`, neon yellow)**, **Live Karaoke Preview**, **Instrumental Break**, **±0.1s Batch Shift**, **Sync Options**, **Playback Speed (`0.5x`–`1.5x`)**, and **Alpha Features (`ALPHA`)** at the bottom (**Word-by-Word Sync**, **Dual-Language Mode**, and **Enhanced `.lrc`**).

### Step 5 — Options & Sync Modes
All advanced sync modes are **OFF by default** so existing Lyricsync users keep the exact classic workflow. Word-by-Word and Dual-Language live in the dedicated **Alpha Features (`ALPHA`)** section at the bottom of the Options tab:

| Option | Behavior |
|---|---|
| **Hold-to-Sync (Start & End Timing)** | Hold `P`, `Shift`, or **Hold Sync** when a line begins and release when it ends to record both `time` and `endTime`. Standard `.lrc` emits clear-line timestamps when gaps exceed `0.5s`; `.srt`/`.vtt` use exact end times. Releases shorter than `0.15s` record start time only. Mutually exclusive with Word-by-Word. |
| **Auto-clear later timestamps on re-sync** | ON by default: re-syncing an earlier line past later timestamps clears conflicting downstream times. Turn **OFF** for Safe Single-Line Re-Sync (out-of-order rows are flagged on export). |
| **Show Audio Waveform** | Shows/hides the clickable waveform strip above the seek bar. |
| **Crash-Safe Session Draft** | Debounces snapshots of lyrics, timestamps, metadata, and options into `sessionStorage` so accidental refreshes show a **Restore Draft / Dismiss** banner. |
| **Batch Shift All Timestamps** | Shifts every synced line, `endTime`, and word timestamp by a custom `±seconds` value (or quick `-0.1s` / `+0.1s`), clamped to `[0, duration]` and fully Undoable. |
| **Word-by-Word Syncing (Enhanced LRC) — `ALPHA`** | Splits the selected line into interactive word chips visibly displaying each word's timestamp. Live Karaoke Preview and Preview `.lrc` display word-by-word output while enabled. Turning this mode OFF automatically reverts every line's timestamp to its first word and clears per-word timings (undoable via `Ctrl+Z`). Mutually exclusive with Hold-to-Sync. |
| **Dual-Language / Paired Lines Mode — `ALPHA`** | Treats consecutive even/odd lines (Original + Translation) as pairs. One tap stamps both lines with the same timestamp and advances by 2 rows; selecting an odd row allows individual touch-up. Subtitle exports (`.srt`/`.vtt`) automatically merge paired timestamps into two-line cues. |

### In-Browser Auto Generate (`BETA` — Whisper WASM + Vocal Isolation)
Click the prominent **`Auto Generate` (BETA)** button right next to **Sync Line** on Screen 4 (or press **`A`** / open **`More ▾ → Auto Generate (BETA)`**). Each new Auto Generate run cleanly overwrites any previous Auto Generate or manual timestamps, word timings, and flags (with single-step `Ctrl+Z` Undo):
1. Decodes and resamples the uploaded audio locally to **16 kHz stereo PCM** (preserving L/R channels) via `OfflineAudioContext`.
2. Runs pure-JS single-pass **STFT 2D Harmonic-Percussive Source Separation (HPSS) + Mid/Side stereo center-channel vocal isolation & formant EQ** (`js/domain/vocalIsolator.js`, enabled by default and toggleable in the modal): attenuates `< 170 Hz` kick/sub-bass rumble, strips center-panned snare/clap/percussion transients via branchless 5-frame × 5-bin 2D median Wiener masking, suppresses wide stereo guitars/pads with a temporally + spectrally smoothed Mid/Side Wiener mask, gently boosts `900–4,400 Hz` vocal formants, and emits a synchronized `vocalActivity` (`vocalProb`, `flux`, `rms`) curve + sustained vocal onset time.
3. Launches a dedicated module Web Worker (`js/workers/whisperWorker.js`) running **`@huggingface/transformers@3.5.1`** (`device: 'wasm'`, `dtype: 'q8'`, single-threaded for universal compatibility without COOP/COEP headers).
4. Downloads a quantized Whisper Timestamped model once (cached locally in browser Cache Storage for future offline runs):
   - **Whisper Base - English** (`onnx-community/whisper-base.en_timestamped`, ~73 MB) — default, balanced speed & accuracy.
   - **Whisper Small - English** (`onnx-community/whisper-small.en_timestamped`, ~150 MB) — highest music accuracy.
   - **Whisper Base - Multilingual** (`onnx-community/whisper-base_timestamped`, ~73 MB) — 99 languages with auto-detect or explicit language selection.
   - **Whisper Small - Multilingual** (`onnx-community/whisper-small_timestamped`, ~150 MB) — 99 languages, highest music accuracy.
   - **Whisper Tiny - English** (`onnx-community/whisper-tiny.en_timestamped`, ~39 MB) — fastest download & inference.
   - **Whisper Tiny - Multilingual** (`onnx-community/whisper-tiny_timestamped`, ~39 MB) — 99 languages, fastest.
5. Uses **Vocal-VAD region detection** (`detectVocalRegions`) to skip pure instrumental intros/drops/solos and slices vocal regions into **pause-aware ~18-second overlapping windows (~3.0-second overlap)** with `condition_on_previous_text: false`, **Overlap Midpoint Stitching** (replacing degraded trailing window-edge tokens with cleaner next-window interior tokens), RMS normalization, hallucination filtering, and word-to-segment fallback.
6. Aligns recognized ASR tokens to your exact lyrics via **hierarchical IDF-weighted semi-global Needleman-Wunsch forced alignment** (`js/domain/aligner.js`), handling:
   - Sung English contractions (`gonna`/`going to`, `I'm`/`I am`, etc.), 4+ letter phonetic homophones, and **1-to-2 / 2-to-1 compound/split word DP transitions** (`"everybody"` ↔ `"every"+"body"`, `"in"+"to"` ↔ `"into"`)
   - **Pass 1b Temporal Outlier Pruning** + **Pass 1c Anchor-Bounded Local Re-Alignment** that rescues noisy verses strictly between neighboring strong anchors without jumping across verses
   - Leading-skip tie-breaking so Line 1 anchors to its earliest occurrence instead of jumping to a later chorus
   - **Whisper DTW pause-stretch repair** + **vocal-onset attack snapping** (`snapToVocalOnset`) + **vocal-activity-guided solo-skipping interpolation** (`interpolateLinesAlongVocals`) + **syllable-weighted Enhanced LRC word timing**
   - **Two-Pass Targeted Gap Recovery (`transcribe_range`)**: automatically re-transcribes up to 3 unmatched gaps on the warm worker using mono-EQ (`disableCenterMask: true`) to rescue stereo-widened / double-tracked choruses and quiet intros.
7. Unmatched/interpolated lines can be auto-flagged (`⚑`) for quick touch-up, closing the modal mid-run immediately terminates the worker cleanly, and a single **`Ctrl+Z`** undoes the entire Auto-Sync atomically.

### Keyboard Shortcuts & Controls

*(All sync shortcuts are automatically scoped to Screen 4 and disabled while typing inside inputs, textareas, selects, or inline editors.)*

| Shortcut | Action |
|---|---|
| `Space` | Play / Pause (works in Sync Studio & Karaoke Preview) |
| `P` / `Shift` | Sync selected line (or word / hold in active mode) |
| `J` / `↓` | Select next line |
| `K` / `↑` | Select previous line |
| `H` / `L` | Seek `-2s` / `+2s` |
| `←` / `→` | Seek `-5s` / `+5s` |
| `R` | Context Replay (`1.5s` before selected line) |
| `I` | Insert instrumental break timestamp |
| `,` / `.` (or `-` / `=`) | Playback speed slower / faster (`0.5x` – `1.5x`) |
| `M` | Mute / Unmute |
| `0` / `Home` | Jump to start (`0:00`) |
| `[` / `]` | Nudge selected timestamp `-0.1s` / `+0.1s` |
| `Backspace` / `Delete` | Clear selected line timestamp |
| `Enter` | Edit selected line (`Enter` saves, `Esc` cancels; ignored when a button/link has focus) |
| `A` | Open AI Auto-Sync modal |
| `V` | Toggle Live Karaoke Preview (`F` flags active line, `Esc` closes) |
| `Ctrl+Z` | Undo (up to 60 steps) |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo |
| `Esc` | Close active modal or Karaoke overlay |

---

## 4. Supported Formats & Binary Tag Specification

### Export & Import Formats (`js/domain/formats.js`)

| Format | Extension | Export | Import | Notes |
|---|---|:---:|:---:|---|
| **Standard LRC** | `.lrc` | Yes | Yes | Centisecond precision `[mm:ss.xx]`, metadata headers (`[ar:]`, `[al:]`, `[ti:]`, `[by:]`, `[length:]`, `[re:Lyricsync]`), optional Hold-to-Sync clear lines, strips word tags for universal player compatibility, UTF-8 BOM stripped on import, multi-timestamp line expansion. Always available via `More ▾ → Download Standard .lrc`. |
| **Enhanced LRC** | `.lrc` (`elrc`) | Yes | Yes | Inline word timings `[00:01.00]<00:01.00>Word <00:01.40>Two` (plus paired Dual-Language timestamps and optional clear lines). Auto-enables Word-by-Word mode on import; notifies if exported without word timings. |
| **SubRip Subtitles** | `.srt` | Yes | Yes | `HH:MM:SS,mmm --> HH:MM:SS,mmm`; merges Dual-Language paired timestamps into stacked two-line cues, clamps overlapping/out-of-duration `endTime` values, sanitizes `-->` in lyric text, strips HTML tags on import. |
| **WebVTT Captions** | `.vtt` | Yes | Yes | `WEBVTT` header with `HH:MM:SS.mmm` cues; merges Dual-Language pairs, clamps `endTime`, spec-escapes `&`, `<`, `>`, and `-->` with lossless round-trip import. |
| **Plain Lyrics** | `.txt` | Yes | Yes | Exportable at any time (does not require synced timestamps or Song Info). |

### Binary Audio Tag Reader (`js/services/tagReader.js`)
Slices only the head (`<= 512 KB`) and tail (`128 B`, plus trailing `512 KB` for late-`moov` M4A files) so multi-hundred-MB FLAC/WAV files parse in milliseconds:

- **MP3 (ID3v2.2 / v2.3 / v2.4)**: `TIT2`/`TT2`, `TPE1`/`TP1`, `TALB`/`TAL`, `USLT` (unsynced lyrics), `SYLT` (millisecond synced lyrics), extended headers (`0x40`), and ISO-8859-1 / UTF-8 / UTF-16LE / UTF-16BE encodings.
- **MP3 (ID3v1)**: 128-byte tail tag fallback.
- **FLAC**: Vorbis Comment metadata block (`TITLE`, `ARTIST`, `ALBUM`, `LYRICS`, `UNSYNCEDLYRICS`).
- **OGG Vorbis & OGG Opus**: `\x03vorbis` and `OpusTags` comment headers.
- **MP4 / M4A / AAC**: `ftyp` → `moov` → `udta` → `meta` → `ilst` (`©nam`, `©ART`, `©alb`, `©lyr`), including files where `moov` sits after `mdat`.
- **Fallback**: Extracts `Artist - Title` (stripping track numbers like `01 - ` or `07. `) from filenames when tags are missing or unreadable.

---

## 5. Architecture & Module Reference

### Layered Architecture

Lyricsync follows a strict unidirectional layered architecture under the single global namespace `window.Lyricsync` (zero leaked globals — enforced by automated tests):

```mermaid
flowchart TD
    APP["js/app.js (Thin Composition Root)"]
    CTRL["Controllers & Commands\nworkflowController.js • defaultCommands.js"]
    UI["UI Views (13 Modules)\nnav • lyrics • upload • songInfo • options\nsyncTable • waveform • playerBar • moreMenu\nautoSync • karaoke • modal • notifications"]
    CORE["Core\neventBus.js • store.js • commands.js • debug.js"]
    DOMAIN["Pure Domain (Zero DOM)\nlrc.js • syncStrategies.js • vocalIsolator.js\naligner.js • formats.js"]
    SVC["Browser Services\ntagReader • audio • download • waveform\ndraftStorage • autoSync"]
    WORKER["Web Worker (ES Module)\nwhisperWorker.js → whisperChunkHelpers.js"]

    APP --> CTRL
    APP --> UI
    CTRL --> CORE
    CTRL --> SVC
    CTRL --> DOMAIN
    UI --> CORE
    UI --> SVC
    UI --> DOMAIN
    CORE --> DOMAIN
    SVC --> DOMAIN
    SVC --> WORKER
```

### Module Directory Reference

| Layer | File | Responsibility |
|---|---|---|
| **Core** | `js/core/eventBus.js` | Lightweight pub/sub (`on`, `once`, `off`, `emit`, `clear`). |
| | `js/core/debug.js` | Opt-in diagnostic tracer (`?debug=1` or `Lyricsync.setDebug(true)`), zero overhead when disabled. |
| | `js/core/commands.js` | Declarative command & shortcut registry, input-element scoping, auto-generated Help text. |
| | `js/core/store.js` | Centralized state container, selectors, Undo/Redo stack (`maxHistory: 60`), snapshot export/restore. |
| **Domain** | `js/domain/lrc.js` | Pure timestamp math, LRC/Enhanced LRC parse & generate, validation, active line/word lookup, LCS reconciliation, filename sanitization. |
| | `js/domain/syncStrategies.js` | Pure sync algorithms (`applyLineSync`, `applyWordSync`, `applyHoldStart`, `applyHoldEnd`, `applyBatchShift`). |
| | `js/domain/vocalIsolator.js` | Pure-JS 1024-pt STFT Mid/Side Wiener center-channel vocal isolator, vocal formant EQ, RMS envelope, and vocal onset detector. |
| | `js/domain/aligner.js` | Pure forced-alignment engine (contractions, phonetic/CJK tokenizer, IDF-weighted Needleman-Wunsch DP, silence-gap clustering, pause-stretch repair, interpolation). |
| | `js/domain/formats.js` | Pluggable importer/exporter registry (`.lrc`, `.elrc`, `.srt`, `.vtt`, `.txt`). |
| **Services** | `js/services/tagReader.js` | Zero-dependency binary audio metadata & lyrics reader. |
| | `js/services/audio.js` | `<audio>` controller, `requestAnimationFrame` tick loop, Media Session API, Object URL lifecycle. |
| | `js/services/download.js` | Blob download, `FileReader` text import, clipboard copy, Firefox Mobile detection. |
| | `js/services/waveform.js` | Web Audio API peak extractor with stale-generation cancellation & 120 MB guard. |
| | `js/services/draftStorage.js` | Debounced `sessionStorage` draft persistence resilient to quota/security errors. |
| | `js/services/autoSync.js` | 16 kHz stereo `OfflineAudioContext` resampler, vocal isolation orchestration, & Whisper Worker lifecycle/cancellation. |
| **Workers** | `js/workers/whisperWorker.js` | Module Web Worker loading `@huggingface/transformers@3.5.1` (`q8` WASM Whisper Base & Tiny). |
| | `js/workers/whisperChunkHelpers.js` | Pure testable ES module helpers (`buildWhisperCallOptions`, `buildSmartAudioWindows`, `normalizeWindowSlice`, `isHallucinatedChunkText`, `mergeWindowChunks`, `transcribeChunkSafe`). |
| **Controllers** | `js/controllers/workflowController.js` | Step validation guards (1–5), audio upload orchestration, embedded lyrics import, batch shift, format export. |
| **Commands** | `js/commands/defaultCommands.js` | All built-in keyboard shortcuts, Hold-to-Sync `keyup`/`blur` release hooks, and Help/More commands. |
| **UI Views** | `js/ui/*.js` (13 modules) | Independent DOM views subscribing to `Store` & `AudioService` (`notifications`, `modal`, `navView`, `lyricsView`, `uploadView`, `songInfoView`, `optionsView`, `syncTableView`, `waveformView`, `playerBarView`, `moreMenuView`, `autoSyncView`, `karaokeView`). |
| **Bootstrap** | `js/app.js` | Wires services, store, controller, commands, views, `beforeunload` guard, Service Worker registration, and `window.Lyricsync.app`. |

### Core State Model

```js
// LyricLine
{
    text: string,
    time: number | null,      // Start time in seconds
    endTime: number | null,   // Optional end time (Hold-to-Sync / SRT / VTT / AI Auto-Sync)
    words: Array<{ text: string, time: number | null }> | null
}

// AppState (js/core/store.js)
{
    step: 1 | 2 | 3 | 4 | 5,  // 1=Lyrics, 2=Upload, 3=SongInfo, 4=Sync, 5=Options
    lastMainStep: 1 | 2 | 3 | 4,
    rawLyricsText: string,
    lines: LyricLine[],
    selectedIndex: number,
    selectedWordIndex: number,
    editingIndex: number,
    editingTimeIndex: number,
    holdingLineIndex: number,
    flaggedIndices: number[],
    meta: { title, artist, album, by },
    timeOffset: number,       // Default 0.15s
    options: {
        wordByWord: false,
        dualLanguage: false,
        holdToSync: false,
        autoClearLaterOnResync: true,
        showWaveform: true,
        draftAutoSave: true
    },
    audioFile: File | null,
    audioDuration: number,
    hasUnsavedChanges: boolean
}
```

### Performance Design
- **Delegated Events & Targeted $O(1)$ DOM Row Patching**: `SyncTableView` uses 2 delegated listeners on `tbody` (zero per-row click closures even on 1,000-line songs) and replaces only the affected `<tr>` elements listed in `payload.patchedIndices` on single-row timestamp edits, word clicks, and flag toggles (1,000-line single-row patch completes in `< 15 ms` without touching sibling DOM nodes).
- **Clean Resource & Listener Lifecycles**: Every service and view exposes `destroy()` / `dispose()` (wired through `Lyricsync.app.destroy()`), releasing DOM listeners, `AudioContext`, `ObjectURL`s, Media Session handlers, Web Workers, and timers without leaks.
- **Throttled Worker Progress IPC**: `whisperWorker.js` throttles rapid byte-chunk download events so concurrent ONNX model downloads update UI smoothly without flooding the main thread.
- **Large-File Reconciliation**: `LRC.reconcileLyrics` uses exact LCS DP for typical songs (`n * m <= 1,000,000`) and seamlessly switches to an $O(N + M)$ monotonic position-index map for massive transcripts (>1,000 lines).
- **Fast Forced Alignment**: `Aligner.alignTokenSequences` pre-indexes unique normalized tokens into a dense `Float32Array` similarity lookup table with reusable Levenshtein scratch buffers and an exact length-difference lower-bound reject (400-word alignment completes in ~`2–5 ms`), falling back to linear greedy matching above 8M DP cells.

### Security, Privacy & Classic Theme Invariants
- **XSS-Safe Rendering (Enforced by SAST Static Audit)**: All user lyrics, filenames, and binary audio tags are rendered exclusively via `textContent` / `.value` — never `innerHTML`. Layer 0 static audits (`static-audit.ps1` / `static-audit.py`) hard-fail if `innerHTML`, `outerHTML`, `document.write`, `eval`, or `new Function` appear in any production JS module.
- **Full Keyboard Accessibility**: Modals (`#modalBackdrop`) and Live Karaoke Preview (`#karaokeOverlay`) enforce `Tab` / `Shift+Tab` focus traps and restore focus to the triggering control on close; Word-by-Word chips render as accessible `<button>` elements.
- **Strict Classic Theme Guard (Automated Hard Fail)**:
  - `#topBar`: `#000000` (`rgb(0, 0, 0)`)
  - `body`: `#131417` desktop (`> 659px`) / `#2e3132` mobile (`<= 659px`)
  - `#syncLyricsScreen`: `#1f2839` (`rgb(31, 40, 57)`)
  - `#syncButton`: `#2874ed` (`rgb(40, 116, 237)`)
  - `#GenerateFileButton`: `#49fc7c` (`rgb(73, 252, 124)`)
- **Pinned External CDN**: The only optional external network request is `@huggingface/transformers@3.5.1` (pinned exact version, enforced by Layer 0 static audit) + Hugging Face Whisper Tiny model weights when a user explicitly starts AI Auto-Sync.

---

## 6. Developer & Extensibility Guide

### Adding a New Export or Import Format
Register directly on `Lyricsync.app.formats` (or inside `js/domain/formats.js`):
```js
formats.registerExporter({
    id: 'ass',
    label: 'SubStation Alpha (.ass)',
    extension: 'ass',
    mimeType: 'text/plain;charset=utf-8',
    requiresSync: true,
    serialize: function (payload) {
        // payload = { lines, meta, duration, emitEndClearLines }
        return '...';
    },
});
```

### Adding a New Keyboard Shortcut
Register a declarative command in `js/commands/defaultCommands.js`:
```js
commands.register({
    id: 'sync.myAction',
    shortcutDisplay: 'Q',            // Auto-populates HELP modal
    description: 'Describe action',
    matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'q'; },
    when: inSyncStudio,
    run: function (ctx, event) { /* ... */ },
});
```

### Debugging & Live Runtime Inspection
- Append **`?debug=1`** to the URL (or run `Lyricsync.setDebug(true)` in DevTools) to trace every store transition, executed command, and audio event.
- Inspect live state anytime in DevTools via:
  - `Lyricsync.app.store.getState()`
  - `Lyricsync.app.debug.getHistory()`
  - `Lyricsync.app.formats.listExporters()`

### Adding a New Production JS File
Whenever you add a file under `js/`:
1. Add `<script src="js/..." defer></script>` in dependency order to `index.html`.
2. Add `'./js/...'` to `ASSETS` in `sw.js` and bump `CACHE_NAME`.
3. Add `<script src="../js/..."></script>` to `tests/test.html` and add unit tests under `tests/unit/`.
4. Run `pwsh -NoProfile -File tests/checks/static-audit.ps1` (or `python3 tests/checks/static-audit.py`) to verify 100% asset parity.

---

## 7. Testing & CI Pipeline

Lyricsync ships with a **comprehensive v2.0 zero-dependency testing architecture** covering **Chromium**, **Mozilla Firefox**, and **macOS Safari/WebKit**, with zero npm/pip build tools required:

| Layer | Location | What It Verifies |
|---|---|---|
| **Layer 0 — Static, SAST & Hygiene Audit** | `tests/checks/static-audit.ps1`, `static-audit.py` | Duplicate HTML IDs, `js/app.js` `byId()` ↔ `index.html` binding parity, broken/root-relative paths, `index.html` ↔ `sw.js` parity, worker relative ES imports, `'use strict'`, CSS balance, `manifest.json`/`icon.svg`, SAST sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, inline `on*=`, `javascript:`, `document.write`, `eval`, `new Function` across `js/` + `sw.js`), zero UI em dashes, strictly no embed-lyrics UI, pinned CDN URLs, and classic palette guard (`#131417`, `#000000`, `#1f2839`, `#49fc7c`, `#2874ed`, `#22b9e3`, `#f5ff00`, `#ff6bd6`, `#121212`). |
| **Layer 1 — Unit & Real Worker Suites** | `tests/unit/*.test.js` | Every JS module across Core, Domain, Services, Controllers, Commands, all 13 UI Views (with deterministic `FakeClock` timer tests), `whisperChunkHelpers.js`, and real Module Web Worker execution of `js/workers/whisperWorker.js` against the local `/__mock_cdn/transformers.js` mock CDN (97.8% real V8 coverage). |
| **Layer 2 — Combinatorial Matrix & State Machine** | `tests/matrix/*.test.js` | Exhaustive cross-surface option interlinking (Options ↔ More ▾ ↔ Auto Generate ↔ Sync Studio ↔ Karaoke ↔ Import ↔ Undo/Redo), 7 valid sync modes × 5 export formats × re-import round-trips (35 cells), and 500-step seeded stateful Store state-machine fuzzing with snapshot isomorphism. |
| **Layer 3 — Quantitative DSP & Audio Physics** | `tests/dsp/*.dsp.test.js` | FFT frequency response & stereo SNR dB gain for `VocalIsolator`, transient click rejection, and 250 Hz / 3 kHz Butterworth crossover separation & pink-noise cream base overlap for the Spotify Mix 3-band waveform. |
| **Layer 4 — Musical Alignment Accuracy Corpus** | `tests/accuracy/aligner-corpus.test.js`, `live-whisper-bench.py` | 13 real-song alignment scenarios (3s/15s/45s intros, 20s bridges, 3× chorus, earliest-chorus anchoring, 40% Whisper WER, fast rap, CJK/Spanish/Arabic, Dual+Word) plus scheduled/`[test-wasm]` live Whisper WASM stereo music accuracy gate. |
| **Layer 5 — Integration, Security & Resource Leaks** | `tests/integration/`, `tests/security/`, `tests/leaks/` | Service Worker `sw.js` (100% V8 line & branch coverage), XSS & CRLF header injection & `__proto__` draft pollution defenses, and ObjectURL / `AudioContext` / DOM listener / `destroy()` leak sentinels. |
| **Layer 6 — Fuzz & Performance Budgets** | `tests/fuzz/fuzz.test.js`, `tests/perf/perf.test.js` | 670+ seeded PRNG fuzz iterations (incl. NaN/Inf/clipped PCM) + algorithmic, 4-min DSP, 1,000-line DOM patching, and 60fps `WaveformView` budgets. |
| **Layer 7 — Full-App E2E, Shortcuts, WCAG Contrast & A11y** | `tests/e2e/*.e2e.test.js` | Real `index.html` in isolated iframes testing real audio playback, every sync mode, every keyboard shortcut (incl. `Home`, `Delete`, `-`/`=`, `Meta+Z`, `Ctrl+Shift+Z`, focused-button `Enter`), and 6 responsive breakpoints (`376px`–`1920px`) with WCAG contrast math, mobile touch targets, zero overflow/overlap, and classic palette guards. |
| **Layer 8 — Real Top-Level Deployment & Visual Regression** | `tests/runner/top_level_e2e.py`, `tests/runner/visual.py`, `tests/visual/baselines/` | Real top-level Chromium `/lyricsync/` subpath + strict CSP + Service Worker offline reload & sync, direct `file:///` protocol core workflow + friendly Auto Generate guard, CDP `HeapProfiler.collectGarbage` leak stress gate, and 9 golden CDP PNG pixel-diff visual baselines (with red diff PNGs on failure). |
| **Layer 9 — V8 Line/Branch/Per-File Coverage & Mutation Testing** | `tests/runner/coverage.py`, `tests/mutation/mutate.py` | Multi-target CDP V8 Line + Branch + Function coverage (including `whisperWorker.js` & `sw.js`) with LCOV + HTML reports and hard CI gates (**≥ 92% overall line**, **≥ 85% overall branch**, **≥ 96% core+domain line**, **≥ 90% core+domain branch**, **≥ 85% per-file line floor**), plus 22-mutant Core+Domain mutation testing (`≥ 85%` gate; verified at `100%`). |
| **Layer 10 — 7-Job Multi-Engine GitHub Actions CI** | `.github/workflows/ci.yml` | `static-sast-audit` → `chromium-full-and-coverage` (shuffled + V8 gates + LCOV/HTML artifacts) + `firefox-compatibility` (required shuffled pass) + `real-deployment-and-visual` + `webkit-safari-compatibility` (macOS `safaridriver`) + scheduled/manual `mutation-testing` (`[test-mutation]`) & `live-whisper-wasm-accuracy` (`[test-wasm]`). |

### Running Tests Locally

```powershell
# Layer 0 static & SAST audit (Windows / Linux)
pwsh -NoProfile -File tests/checks/static-audit.ps1
python3 tests/checks/static-audit.py

# Run everything on BOTH Chromium & Firefox (shuffled + V8 coverage + Deployment + Visual Regression)
pwsh -NoProfile -File tests/run-tests.ps1 -Browser both -Mode all -Coverage -Deployment -Visual -Shuffle

# Filter by suite or name
pwsh -NoProfile -File tests/run-tests.ps1 -Browser chromium -Mode matrix
pwsh -NoProfile -File tests/run-tests.ps1 -Browser firefox -Mode e2e
pwsh -NoProfile -File tests/run-tests.ps1 -Browser both -Grep "Classic"

# Update visual regression PNG baselines after intentional UI changes
pwsh -NoProfile -File tests/run-tests.ps1 -Browser chromium -SkipStatic -SkipSuite -UpdateBaselines

# Cross-platform Python 3 runner (Linux/macOS/Windows — zero pip dependencies)
python3 tests/run-tests.py --browser both --mode all --shuffle --coverage --deployment --visual --lcov test-results/lcov.info --html-coverage test-results/coverage.html
python3 tests/mutation/mutate.py --min-score 85
```

You can also open `tests/test.html` directly in any browser for an interactive runner with 10 suite pills, live grep filtering, and one-click `Shuffle`.

---

## 8. Browser Support & Troubleshooting

### Verified Browser Matrix
- **Desktop**: Chrome / Chromium, Edge, Firefox (automated CI required pass), Safari (modern Web Audio / File API).
- **Mobile**: Chrome Android, Safari iOS, Firefox Android (responsive layout tested down to `376px`; Firefox Android shows a helpful notice if `.lrc` downloads are renamed to `.txt` by the OS/browser).

### Common Troubleshooting
- **AI Auto-Sync says `file://` is blocked**: Open Lyricsync over GitHub Pages (`https://`) or a local HTTP server (`http://localhost:...`). Browsers block WebAssembly Module Workers from `file://` origins.
- **Audio file fails to decode**: Verify the codec is supported by your browser (MP3 and WAV work universally; FLAC/OGG/M4A depend on OS/browser codecs). Click *"supported formats & browsers"* on Screen 2 for a quick matrix.
- **Waveform does not appear**: Check **Options → Show Audio Waveform** is enabled, and note files larger than `120 MB` skip waveform decoding to prevent mobile browser out-of-memory crashes.
- **Firefox Mobile saved `.lrc` as `.txt`**: Rename the downloaded file extension from `.txt` back to `.lrc` — the file contents are standard UTF-8 `.lrc`.
