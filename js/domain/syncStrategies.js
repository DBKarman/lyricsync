(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Domain = Lyricsync.Domain || {};

    /**
     * @typedef {Object} LyricWord
     * @property {string} text
     * @property {number|null} time
     */

    /**
     * @typedef {Object} LyricLine
     * @property {string} text
     * @property {number|null} time
     * @property {number|null} endTime
     * @property {LyricWord[]|null} words
     */

    /**
     * @typedef {Object} SyncOptions
     * @property {boolean} wordByWord
     * @property {boolean} dualLanguage
     * @property {boolean} holdToSync
     * @property {boolean} autoClearLaterOnResync
     * @property {boolean} showWaveform
     * @property {boolean} draftAutoSave
     */

    function roundTime(seconds) {
        return Math.round(seconds * 1000) / 1000;
    }

    function clearLaterConflictingTimestamps(lines, startIdx, candidate, options) {
        if (!options.autoClearLaterOnResync) return;
        for (let i = startIdx; i < lines.length; i++) {
            if (typeof lines[i].time === 'number' && lines[i].time + 1e-4 < candidate) {
                lines[i].time = null;
                lines[i].endTime = null;
                if (Array.isArray(lines[i].words)) {
                    lines[i].words.forEach(function (w) {
                        w.time = null;
                    });
                }
            }
        }
    }

    function isDualPairStart(lines, idx, options) {
        return Boolean(
            options.dualLanguage &&
                idx % 2 === 0 &&
                idx + 1 < lines.length &&
                lines[idx].text.trim() !== '' &&
                lines[idx + 1].text.trim() !== ''
        );
    }

    /**
     * Pure sync-mode strategy algorithms operating on line arrays.
     * Decoupled from Store history & notifications so new sync modes plug in cleanly.
     */
    const SyncStrategies = {
        roundTime: roundTime,

        ensureWordsOnLines: function (lines, lrc) {
            for (let i = 0; i < lines.length; i++) {
                if (!Array.isArray(lines[i].words)) {
                    lines[i].words = lrc.tokenizeWords(lines[i].text);
                }
            }
        },

        /**
         * Revert word-by-word lines back to line-level timestamps anchored at the first word's
         * timestamp (or first timed word if word 0 is untimed), clearing per-word arrays.
         */
        revertWordsToFirstWord: function (lines) {
            let changed = false;
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (!Array.isArray(line.words)) continue;
                changed = true;
                if (line.words.length > 0) {
                    let firstTime = null;
                    if (typeof line.words[0].time === 'number' && Number.isFinite(line.words[0].time)) {
                        firstTime = line.words[0].time;
                    } else {
                        for (let w = 0; w < line.words.length; w++) {
                            if (typeof line.words[w].time === 'number' && Number.isFinite(line.words[w].time)) {
                                firstTime = line.words[w].time;
                                break;
                            }
                        }
                    }
                    if (firstTime !== null) {
                        line.time = firstTime;
                    }
                }
                line.words = null;
            }
            return changed;
        },

        /**
         * Standard line sync (and Dual-Language paired sync when options.dualLanguage is ON).
         */
        applyLineSync: function (ctx) {
            const lines = ctx.lines;
            const lrc = ctx.lrc;
            const options = ctx.options;
            if (lines.length === 0) return { ok: false, reason: 'empty' };

            const idx = Math.max(0, Math.min(ctx.index, lines.length - 1));
            const candidate = roundTime(lrc.clampTime(ctx.currentTime - ctx.timeOffset, ctx.maxDuration));

            if (options.autoClearLaterOnResync && !lrc.isTimeValidForLine(lines, idx, candidate)) {
                return { ok: false, reason: 'before_previous', candidate: candidate };
            }

            if (typeof ctx.beforeMutate === 'function') ctx.beforeMutate();

            const dualPaired = isDualPairStart(lines, idx, options);
            lines[idx].time = candidate;
            if (dualPaired) {
                lines[idx + 1].time = candidate;
            }

            const stepAdvance = dualPaired ? 2 : 1;
            clearLaterConflictingTimestamps(lines, idx + stepAdvance, candidate, options);

            const nextSelected =
                idx + stepAdvance < lines.length ? idx + stepAdvance : lines.length - 1;

            return {
                ok: true,
                index: idx,
                time: candidate,
                dualPaired: dualPaired,
                nextSelected: nextSelected,
                nextWordIndex: 0,
                affectedIndices: dualPaired ? [idx, idx + 1] : [idx],
            };
        },

        /**
         * Word-by-Word (Enhanced LRC) sync strategy.
         */
        applyWordSync: function (ctx) {
            const lines = ctx.lines;
            const lrc = ctx.lrc;
            const options = ctx.options;
            if (lines.length === 0) return { ok: false, reason: 'empty' };

            SyncStrategies.ensureWordsOnLines(lines, lrc);
            const idx = Math.max(0, Math.min(ctx.selectedIndex, lines.length - 1));
            const line = lines[idx];
            const words = line.words || [];

            if (words.length === 0) {
                return SyncStrategies.applyLineSync({
                    lines: lines,
                    lrc: lrc,
                    options: options,
                    index: idx,
                    currentTime: ctx.currentTime,
                    timeOffset: ctx.timeOffset,
                    maxDuration: ctx.maxDuration,
                    beforeMutate: ctx.beforeMutate,
                });
            }

            const wIdx = Math.max(0, Math.min(ctx.selectedWordIndex, words.length - 1));
            const candidate = roundTime(lrc.clampTime(ctx.currentTime - ctx.timeOffset, ctx.maxDuration));

            if (options.autoClearLaterOnResync) {
                if (wIdx === 0 && !lrc.isTimeValidForLine(lines, idx, candidate)) {
                    return { ok: false, reason: 'before_previous', candidate: candidate };
                }
                if (wIdx > 0) {
                    let prevWordTime = null;
                    for (let p = wIdx - 1; p >= 0; p--) {
                        if (typeof words[p].time === 'number' && Number.isFinite(words[p].time)) {
                            prevWordTime = words[p].time;
                            break;
                        }
                    }
                    if (prevWordTime !== null && candidate + 1e-4 < prevWordTime) {
                        return { ok: false, reason: 'before_previous', candidate: candidate };
                    }
                }
            }

            if (typeof ctx.beforeMutate === 'function') ctx.beforeMutate();

            const dualPaired = isDualPairStart(lines, idx, options);
            words[wIdx].time = candidate;
            if (wIdx === 0 || line.time === null) {
                line.time = candidate;
                if (dualPaired) {
                    lines[idx + 1].time = candidate;
                }
            }

            let nextSelected = idx;
            let nextWordIndex = wIdx;
            let rolledToNextLine = false;

            if (wIdx + 1 < words.length) {
                nextWordIndex = wIdx + 1;
            } else {
                const stepAdvance = dualPaired ? 2 : 1;
                clearLaterConflictingTimestamps(lines, idx + stepAdvance, candidate, options);
                if (idx + stepAdvance < lines.length) {
                    nextSelected = idx + stepAdvance;
                    nextWordIndex = 0;
                    rolledToNextLine = true;
                }
            }

            return {
                ok: true,
                index: idx,
                wordIndex: wIdx,
                time: candidate,
                dualPaired: dualPaired,
                nextSelected: nextSelected,
                nextWordIndex: nextWordIndex,
                scrolled: rolledToNextLine,
            };
        },

        /**
         * Hold-to-Sync start strategy (keydown / pointerdown).
         */
        applyHoldStart: function (ctx) {
            const lines = ctx.lines;
            const lrc = ctx.lrc;
            const options = ctx.options;
            if (lines.length === 0) return { ok: false, reason: 'empty' };

            const idx = Math.max(0, Math.min(ctx.index, lines.length - 1));
            const candidate = roundTime(lrc.clampTime(ctx.currentTime - ctx.timeOffset, ctx.maxDuration));

            if (options.autoClearLaterOnResync && !lrc.isTimeValidForLine(lines, idx, candidate)) {
                return { ok: false, reason: 'before_previous', candidate: candidate };
            }

            if (typeof ctx.beforeMutate === 'function') ctx.beforeMutate();

            const dualPaired = isDualPairStart(lines, idx, options);
            lines[idx].time = candidate;
            lines[idx].endTime = null;
            if (dualPaired) {
                lines[idx + 1].time = candidate;
                lines[idx + 1].endTime = null;
            }

            clearLaterConflictingTimestamps(lines, idx + (dualPaired ? 2 : 1), candidate, options);

            return {
                ok: true,
                index: idx,
                time: candidate,
                dualPaired: dualPaired,
            };
        },

        /**
         * Hold-to-Sync release strategy (keyup / pointerup).
         */
        applyHoldEnd: function (ctx) {
            const lines = ctx.lines;
            const lrc = ctx.lrc;
            const options = ctx.options;
            const idx = ctx.holdingLineIndex;
            const line = lines[idx];
            if (idx === -1 || !line) return { ok: false };

            const endCandidate = roundTime(lrc.clampTime(ctx.currentTime - ctx.timeOffset, ctx.maxDuration));
            const dualPaired =
                options.dualLanguage &&
                idx % 2 === 0 &&
                idx + 1 < lines.length &&
                typeof lines[idx + 1].time === 'number' &&
                Math.abs(lines[idx + 1].time - line.time) < 0.005;

            if (typeof line.time === 'number' && endCandidate > line.time + 0.15) {
                line.endTime = endCandidate;
                if (dualPaired) {
                    lines[idx + 1].endTime = endCandidate;
                }
            }

            const advance = dualPaired ? 2 : 1;
            const nextSelected = idx + advance < lines.length ? idx + advance : lines.length - 1;

            return {
                ok: true,
                index: idx,
                endTime: line.endTime,
                nextSelected: nextSelected,
            };
        },

        /**
         * Shift every synced line, endTime, and word timestamp by deltaSeconds.
         */
        applyBatchShift: function (lines, deltaSeconds, maxDuration, lrc) {
            for (let i = 0; i < lines.length; i++) {
                const l = lines[i];
                if (typeof l.time === 'number') {
                    l.time = Math.round(lrc.clampTime(l.time + deltaSeconds, maxDuration) * 100) / 100;
                }
                if (typeof l.endTime === 'number') {
                    l.endTime = Math.round(lrc.clampTime(l.endTime + deltaSeconds, maxDuration) * 100) / 100;
                }
                if (Array.isArray(l.words)) {
                    for (let w = 0; w < l.words.length; w++) {
                        if (typeof l.words[w].time === 'number') {
                            l.words[w].time =
                                Math.round(lrc.clampTime(l.words[w].time + deltaSeconds, maxDuration) * 100) / 100;
                        }
                    }
                }
            }
        },
    };

    Lyricsync.Domain.SyncStrategies = SyncStrategies;
})(window);
