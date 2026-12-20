(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Domain = Lyricsync.Domain || {};

    /**
     * Clamp a timestamp in seconds to [0, maxSeconds].
     */
    function clampTime(seconds, maxSeconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
            return 0;
        }
        if (typeof maxSeconds === 'number' && Number.isFinite(maxSeconds) && maxSeconds >= 0) {
            return Math.min(seconds, maxSeconds);
        }
        return seconds;
    }

    /**
     * Format seconds to standard LRC timestamp "mm:ss.xx" (centiseconds).
     * Rounds safely so 1.996s -> "00:02.00" and 0.05s -> "00:00.05".
     */
    function formatLrcTime(seconds) {
        const safe = clampTime(seconds);
        const totalCentiseconds = Math.round(safe * 100);
        const centiseconds = totalCentiseconds % 100;
        const totalSeconds = Math.floor(totalCentiseconds / 100);
        const secs = totalSeconds % 60;
        const mins = Math.floor(totalSeconds / 60);

        return (
            String(mins).padStart(2, '0') +
            ':' +
            String(secs).padStart(2, '0') +
            '.' +
            String(centiseconds).padStart(2, '0')
        );
    }

    /**
     * Format seconds to "HH:MM:SS,mmm" (SRT) or "HH:MM:SS.mmm" (WebVTT).
     */
    function formatSubtitleTime(seconds, decimalSeparator) {
        const safe = clampTime(seconds);
        const totalMs = Math.round(safe * 1000);
        const ms = totalMs % 1000;
        const totalSecs = Math.floor(totalMs / 1000);
        const secs = totalSecs % 60;
        const totalMins = Math.floor(totalSecs / 60);
        const mins = totalMins % 60;
        const hours = Math.floor(totalMins / 60);

        return (
            String(hours).padStart(2, '0') +
            ':' +
            String(mins).padStart(2, '0') +
            ':' +
            String(secs).padStart(2, '0') +
            (decimalSeparator || '.') +
            String(ms).padStart(3, '0')
        );
    }

    function formatSrtTime(seconds) {
        return formatSubtitleTime(seconds, ',');
    }

    function formatVttTime(seconds) {
        return formatSubtitleTime(seconds, '.');
    }

    /**
     * Format seconds to human-readable "m:ss" for the audio player display.
     */
    function formatDisplayTime(seconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
            return '0:00';
        }
        const floored = Math.floor(seconds);
        const mins = Math.floor(floored / 60);
        const secs = floored % 60;
        return mins + ':' + String(secs).padStart(2, '0');
    }

    /**
     * Format seconds to "m:ss.t" (tenths of a second) for precise waveform hover readouts.
     */
    function formatDisplayTimeTenths(seconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
            return '0:00.0';
        }
        const totalTenths = Math.round(seconds * 10);
        const tenths = totalTenths % 10;
        const totalSecs = Math.floor(totalTenths / 10);
        const secs = totalSecs % 60;
        const mins = Math.floor(totalSecs / 60);
        return mins + ':' + String(secs).padStart(2, '0') + '.' + tenths;
    }

    /**
     * Parse an LRC timestamp string ("mm:ss.xx", "m:ss.xxx", "mm:ss") into seconds.
     * Returns null if invalid.
     */
    function parseLrcTime(str) {
        if (typeof str !== 'string') return null;
        const trimmed = str.trim();
        const match = /^(\d{1,4}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(trimmed);
        if (!match) return null;

        const mins = parseInt(match[1], 10);
        const secs = parseInt(match[2], 10);
        let frac = 0;
        if (match[3] !== undefined) {
            frac = parseInt(match[3], 10) / Math.pow(10, match[3].length);
        }
        return mins * 60 + secs + frac;
    }

    /**
     * Parse subtitle timestamp "HH:MM:SS,mmm" or "MM:SS.mmm" into seconds.
     */
    function parseSubtitleTime(str) {
        if (typeof str !== 'string') return null;
        const trimmed = str.trim();
        const match = /^(?:(\d{1,2}):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})$/.exec(trimmed);
        if (!match) return null;
        const hours = match[1] ? parseInt(match[1], 10) : 0;
        const mins = parseInt(match[2], 10);
        const secs = parseInt(match[3], 10);
        const frac = parseInt(match[4], 10) / Math.pow(10, match[4].length);
        return hours * 3600 + mins * 60 + secs + frac;
    }

    /**
     * Detect whether a text string looks like an .lrc file with time tags.
     */
    function hasLrcTimestamps(text) {
        if (typeof text !== 'string') return false;
        return /\[\d{1,4}:[0-5]\d(?:\.\d{1,3})?\]/.test(text);
    }

    /**
     * Split a lyric line into word tokens for Word-by-Word (Enhanced LRC) syncing.
     */
    function tokenizeWords(text) {
        const trimmed = String(text || '').trim();
        if (!trimmed) return [];
        return trimmed.split(/\s+/).map(function (word) {
            return { text: word, time: null };
        });
    }

    /**
     * Parse Enhanced LRC inline word timestamps "<mm:ss.xx>Word <mm:ss.xx>Word".
     */
    function parseEnhancedWords(rawText) {
        const wordRegex = /<(\d{1,4}:[0-5]\d(?:\.\d{1,3})?)>([^<]*)/g;
        const words = [];
        let match;
        while ((match = wordRegex.exec(rawText)) !== null) {
            const parsedTime = parseLrcTime(match[1]);
            const segment = match[2].trim();
            if (segment) {
                words.push({ text: segment, time: parsedTime });
            }
        }
        if (words.length === 0) {
            return { plainText: rawText.trim(), words: null };
        }
        return {
            plainText: words
                .map(function (w) {
                    return w.text;
                })
                .join(' '),
            words: words,
        };
    }

    /**
     * Parse an existing .lrc (or Enhanced .lrc) file into metadata and timed lines.
     */
    function parseLrc(text) {
        const meta = {
            title: '',
            artist: '',
            album: '',
            by: '',
            offset: 0,
        };
        const timedLines = [];
        const untimedLines = [];

        if (typeof text !== 'string') {
            return { meta: meta, lines: [] };
        }

        const rawLines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
        const tagRegex = /^\s*\[([a-zA-Z]+)\s*:\s*(.*?)\s*\]\s*$/;
        const timeTagGlobalRegex = /\[(\d{1,4}:[0-5]\d(?:\.\d{1,3})?)\]/g;

        for (let i = 0; i < rawLines.length; i++) {
            const rawLine = rawLines[i];

            const times = [];
            let match;
            timeTagGlobalRegex.lastIndex = 0;
            while ((match = timeTagGlobalRegex.exec(rawLine)) !== null) {
                const parsed = parseLrcTime(match[1]);
                if (parsed !== null) {
                    times.push(parsed);
                }
            }

            if (times.length > 0) {
                const body = rawLine.replace(timeTagGlobalRegex, '').trim();
                const enhanced = parseEnhancedWords(body);
                for (let t = 0; t < times.length; t++) {
                    const entry = {
                        text: enhanced.plainText,
                        time: times[t],
                        endTime: null,
                        words:
                            enhanced.words && times.length === 1
                                ? enhanced.words.map(function (w) {
                                      return { text: w.text, time: w.time };
                                  })
                                : null,
                        order: timedLines.length,
                    };
                    timedLines.push(entry);
                }
                continue;
            }

            const metaMatch = tagRegex.exec(rawLine);
            if (metaMatch) {
                const key = metaMatch[1].toLowerCase();
                const value = metaMatch[2].trim();
                if (key === 'ti') meta.title = value;
                else if (key === 'ar') meta.artist = value;
                else if (key === 'al') meta.album = value;
                else if (key === 'by') meta.by = value;
                else if (key === 'offset') {
                    const num = parseInt(value, 10);
                    if (Number.isFinite(num)) meta.offset = num;
                }
                continue;
            }

            if (rawLine.trim() !== '') {
                untimedLines.push({ text: rawLine, time: null, endTime: null, words: null });
            }
        }

        if (timedLines.length > 0) {
            timedLines.sort(function (a, b) {
                if (a.time !== b.time) return a.time - b.time;
                return a.order - b.order;
            });
            return {
                meta: meta,
                lines: timedLines.map(function (item) {
                    return {
                        text: item.text,
                        time: item.time,
                        endTime: item.endTime,
                        words: item.words,
                    };
                }),
            };
        }

        return { meta: meta, lines: untimedLines };
    }

    const APP_VERSION = '6.1.0';

    function sanitizeSingleLine(str) {
        return String(str || '').replace(/[\r\n]+/g, ' ').trim();
    }

    function buildLrcHeaders(meta, duration) {
        const out = [];
        const artist = sanitizeSingleLine(meta && meta.artist);
        const album = sanitizeSingleLine(meta && meta.album);
        const title = sanitizeSingleLine(meta && meta.title);
        const by = sanitizeSingleLine(meta && meta.by);

        if (artist) out.push('[ar:' + artist + ']');
        if (album) out.push('[al:' + album + ']');
        if (title) out.push('[ti:' + title + ']');
        if (by) out.push('[by:' + by + ']');
        if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
            out.push('[length:' + formatLrcTime(duration) + ']');
        }
        out.push('[re:Lyricsync]');
        out.push('[ve:' + APP_VERSION + ']');
        out.push('');
        return out;
    }

    function maybeAppendEndClearLine(out, lines, idx, ts, emitEndClear) {
        const line = lines[idx];
        if (!emitEndClear || typeof line.endTime !== 'number' || !Number.isFinite(line.endTime) || line.endTime <= ts) {
            return;
        }
        const next = lines[idx + 1];
        const nextTime = next && typeof next.time === 'number' ? next.time : Infinity;
        if (nextTime - line.endTime > 0.5) {
            out.push('[' + formatLrcTime(line.endTime) + ']');
        }
    }

    /**
     * Generate a standard-compliant .lrc file string.
     */
    function generateLrc(options) {
        const lines = options.lines || [];
        const out = buildLrcHeaders(options.meta || {}, options.duration);
        const emitEndClear = Boolean(options.emitEndClearLines);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const ts = typeof line.time === 'number' && Number.isFinite(line.time) ? line.time : 0;
            out.push('[' + formatLrcTime(ts) + ']' + sanitizeSingleLine(line.text));
            maybeAppendEndClearLine(out, lines, i, ts, emitEndClear);
        }

        return out.join('\n') + '\n';
    }

    /**
     * Generate an Enhanced LRC (.lrc) file with inline <mm:ss.xx> word timestamps.
     */
    function generateEnhancedLrc(options) {
        const lines = options.lines || [];
        const out = buildLrcHeaders(options.meta || {}, options.duration);
        const emitEndClear = Boolean(options.emitEndClearLines);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const ts = typeof line.time === 'number' && Number.isFinite(line.time) ? line.time : 0;

            if (Array.isArray(line.words) && line.words.length > 0) {
                const hasTimedWord = line.words.some(function (w) {
                    return typeof w.time === 'number' && Number.isFinite(w.time);
                });
                if (hasTimedWord) {
                    const parts = line.words.map(function (w) {
                        const wt = typeof w.time === 'number' && Number.isFinite(w.time) ? w.time : ts;
                        return '<' + formatLrcTime(wt) + '>' + sanitizeSingleLine(w.text);
                    });
                    out.push('[' + formatLrcTime(ts) + ']' + parts.join(' '));
                    maybeAppendEndClearLine(out, lines, i, ts, emitEndClear);
                    continue;
                }
            }

            out.push('[' + formatLrcTime(ts) + ']' + sanitizeSingleLine(line.text));
            maybeAppendEndClearLine(out, lines, i, ts, emitEndClear);
        }

        return out.join('\n') + '\n';
    }

    /**
     * Check whether any line contains word-level timestamps.
     */
    function hasWordTimings(lines) {
        if (!Array.isArray(lines)) return false;
        return lines.some(function (line) {
            return (
                Array.isArray(line.words) &&
                line.words.some(function (w) {
                    return typeof w.time === 'number' && Number.isFinite(w.time);
                })
            );
        });
    }

    /**
     * Validate sync state across all lines.
     */
    function validateSyncState(lines) {
        const totalCount = lines.length;
        let syncedCount = 0;
        let unsyncedCount = 0;
        const outOfOrderIndices = [];
        let lastSyncedTime = -1;

        for (let i = 0; i < totalCount; i++) {
            const t = lines[i].time;
            if (typeof t === 'number' && Number.isFinite(t) && t >= 0) {
                syncedCount++;
                if (t + 1e-4 < lastSyncedTime) {
                    outOfOrderIndices.push(i);
                } else {
                    lastSyncedTime = t;
                }
            } else {
                unsyncedCount++;
            }
        }

        return {
            valid: totalCount > 0 && unsyncedCount === 0 && outOfOrderIndices.length === 0,
            totalCount: totalCount,
            syncedCount: syncedCount,
            unsyncedCount: unsyncedCount,
            outOfOrderIndices: outOfOrderIndices,
        };
    }

    /**
     * Check whether candidateTime is >= every synced line preceding `index`.
     */
    function isTimeValidForLine(lines, index, candidateTime) {
        const clamped = clampTime(candidateTime);
        for (let i = 0; i < index; i++) {
            const prev = lines[i] && lines[i].time;
            if (typeof prev === 'number' && Number.isFinite(prev)) {
                if (clamped + 1e-4 < prev) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Find the active lyric line index (or indices sharing the active timestamp) at `currentTime`.
     */
    function findActiveLineIndex(lines, currentTime) {
        if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) {
            return -1;
        }
        let activeIndex = -1;
        let activeTime = -1;

        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].time;
            if (typeof t !== 'number' || !Number.isFinite(t)) {
                continue;
            }
            if (t <= currentTime + 0.02 && t >= activeTime) {
                activeTime = t;
                activeIndex = i;
            }
        }

        return activeIndex;
    }

    /**
     * Find all line indices sharing the active timestamp (supports Dual-Language paired lines).
     */
    function findActiveLineIndices(lines, currentTime) {
        const activeIdx = findActiveLineIndex(lines, currentTime);
        if (activeIdx === -1) return [];
        const activeTime = lines[activeIdx].time;
        const result = [];
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].time;
            if (typeof t === 'number' && Math.abs(t - activeTime) < 0.005) {
                result.push(i);
            }
        }
        return result;
    }

    /**
     * Find active word index inside an Enhanced LRC line at `currentTime`.
     */
    function findActiveWordIndex(line, currentTime) {
        if (!line || !Array.isArray(line.words) || line.words.length === 0) return -1;
        if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) return -1;
        let activeIdx = -1;
        let activeTime = -1;
        for (let i = 0; i < line.words.length; i++) {
            const t = line.words[i].time;
            if (typeof t === 'number' && Number.isFinite(t) && t <= currentTime + 0.02 && t >= activeTime) {
                activeTime = t;
                activeIdx = i;
            }
        }
        return activeIdx;
    }

    /**
     * Reconcile edited plain-text lyrics with existing timed lines via LCS,
     * preserving timestamps, endTime, and word timings for unchanged lines.
     */
    function reconcileLyrics(oldLines, newText) {
        const normalized = (newText || '').replace(/\r\n?/g, '\n');
        const newTexts = normalized.split('\n');

        if (newTexts.length === 1 && newTexts[0] === '') {
            return [];
        }

        function cloneEntry(oldItem, text) {
            return {
                text: text,
                time: oldItem.time,
                endTime: typeof oldItem.endTime === 'number' ? oldItem.endTime : null,
                words: Array.isArray(oldItem.words)
                    ? oldItem.words.map(function (w) {
                          return { text: w.text, time: w.time };
                      })
                    : null,
            };
        }

        function blankEntry(text) {
            return { text: text, time: null, endTime: null, words: null };
        }

        if (!oldLines || oldLines.length === 0) {
            return newTexts.map(blankEntry);
        }

        const n = oldLines.length;
        const m = newTexts.length;

        if (n * m > 1000000) {
            const indexMap = new Map();
            for (let k = 0; k < n; k++) {
                const txt = oldLines[k].text;
                if (!indexMap.has(txt)) indexMap.set(txt, []);
                indexMap.get(txt).push(k);
            }
            let minOldIdx = 0;
            return newTexts.map(function (t) {
                const positions = indexMap.get(t);
                if (positions) {
                    while (positions.length > 0 && positions[0] < minOldIdx) {
                        positions.shift();
                    }
                    if (positions.length > 0) {
                        const matchIdx = positions.shift();
                        minOldIdx = matchIdx + 1;
                        return cloneEntry(oldLines[matchIdx], t);
                    }
                }
                return blankEntry(t);
            });
        }

        const dp = new Array(n + 1);
        for (let i = 0; i <= n; i++) {
            dp[i] = new Int32Array(m + 1);
        }

        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                if (oldLines[i].text === newTexts[j]) {
                    dp[i][j] = dp[i + 1][j + 1] + 1;
                } else {
                    dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
                }
            }
        }

        const result = new Array(m);
        let i = 0;
        let j = 0;
        while (j < m) {
            if (i < n && oldLines[i].text === newTexts[j]) {
                result[j] = cloneEntry(oldLines[i], newTexts[j]);
                i++;
                j++;
            } else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) {
                i++;
            } else {
                result[j] = blankEntry(newTexts[j]);
                j++;
            }
        }

        return result;
    }

    /**
     * Word-level LCS reconciliation: preserves existing word timestamps for unchanged
     * tokens when a user fixes a typo on a Word-by-Word synced lyric line.
     */
    function reconcileWords(oldWords, newText) {
        const nextTokens = tokenizeWords(newText);
        if (!Array.isArray(oldWords) || oldWords.length === 0 || nextTokens.length === 0) {
            return nextTokens;
        }
        const n = oldWords.length;
        const m = nextTokens.length;
        const dp = new Array(n + 1);
        for (let i = 0; i <= n; i++) dp[i] = new Int32Array(m + 1);

        for (let i = n - 1; i >= 0; i--) {
            const oldNorm = String(oldWords[i].text || '').toLowerCase();
            for (let j = m - 1; j >= 0; j--) {
                if (oldNorm === String(nextTokens[j].text || '').toLowerCase()) {
                    dp[i][j] = dp[i + 1][j + 1] + 1;
                } else {
                    dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
                }
            }
        }

        let i = 0;
        let j = 0;
        while (j < m) {
            if (i < n && String(oldWords[i].text || '').toLowerCase() === String(nextTokens[j].text || '').toLowerCase()) {
                nextTokens[j].time =
                    typeof oldWords[i].time === 'number' && Number.isFinite(oldWords[i].time)
                        ? oldWords[i].time
                        : null;
                i++;
                j++;
            } else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) {
                i++;
            } else {
                j++;
            }
        }
        return nextTokens;
    }

    /**
     * Clean raw pasted lyrics text (remove blank lines / section markers / extra spaces).
     */
    function cleanLyricsText(text, options) {
        const opts = options || {};
        let lines = (text || '').replace(/\r\n?/g, '\n').split('\n');

        lines = lines.map(function (l) {
            const trimmed = l.trim();
            return opts.collapseSpaces ? trimmed.replace(/[ \t]{2,}/g, ' ') : trimmed;
        });

        if (opts.removeSectionHeaders) {
            lines = lines.filter(function (l) {
                return !/^\[[^\]]+\]$/.test(l);
            });
        }

        if (opts.removeBlankLines) {
            lines = lines.filter(function (l) {
                return l.length > 0;
            });
        }

        return lines.join('\n');
    }

    /**
     * Sanitize a string for safe use as a download filename.
     */
    function sanitizeFilename(name) {
        const cleaned = String(name || '')
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^\.+|\.+$/g, '');
        return cleaned || 'lyrics';
    }

    /**
     * Attempt to extract artist and song title from an audio filename.
     */
    function parseMetadataFromFilename(filename) {
        if (!filename) return { artist: '', title: '' };
        let base = filename.replace(/\.[^.]+$/, '').trim();
        base = base.replace(/^\d{1,3}\s*[.)\-\u2013\u2014]\s*/, '').trim();

        const parts = base.split(/\s+[-\u2013\u2014]\s+/);
        if (parts.length >= 2) {
            return {
                artist: parts[0].trim(),
                title: parts.slice(1).join(' - ').trim(),
            };
        }
        return { artist: '', title: base };
    }

    const LRC = {
        APP_VERSION: APP_VERSION,
        clampTime: clampTime,
        formatLrcTime: formatLrcTime,
        formatSrtTime: formatSrtTime,
        formatVttTime: formatVttTime,
        formatDisplayTime: formatDisplayTime,
        formatDisplayTimeTenths: formatDisplayTimeTenths,
        parseLrcTime: parseLrcTime,
        parseSubtitleTime: parseSubtitleTime,
        hasLrcTimestamps: hasLrcTimestamps,
        tokenizeWords: tokenizeWords,
        reconcileWords: reconcileWords,
        parseEnhancedWords: parseEnhancedWords,
        parseLrc: parseLrc,
        generateLrc: generateLrc,
        generateEnhancedLrc: generateEnhancedLrc,
        hasWordTimings: hasWordTimings,
        validateSyncState: validateSyncState,
        isTimeValidForLine: isTimeValidForLine,
        findActiveLineIndex: findActiveLineIndex,
        findActiveLineIndices: findActiveLineIndices,
        findActiveWordIndex: findActiveWordIndex,
        reconcileLyrics: reconcileLyrics,
        cleanLyricsText: cleanLyricsText,
        sanitizeFilename: sanitizeFilename,
        parseMetadataFromFilename: parseMetadataFromFilename,
    };

    Lyricsync.Domain.LRC = LRC;
    Lyricsync.LRC = LRC;
})(window);
