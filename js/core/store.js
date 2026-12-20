(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Core = Lyricsync.Core || {};

    const DEFAULT_MAX_HISTORY = 60;

    /**
     * @typedef {Object} SongMeta
     * @property {string} title
     * @property {string} artist
     * @property {string} album
     * @property {string} by
     */

    /**
     * @typedef {Object} AppState
     * @property {number} step
     * @property {number} lastMainStep
     * @property {string} rawLyricsText
     * @property {import('../domain/syncStrategies.js').LyricLine[]} lines
     * @property {number} selectedIndex
     * @property {number} selectedWordIndex
     * @property {number} editingIndex
     * @property {number} editingTimeIndex
     * @property {number} holdingLineIndex
     * @property {number[]} flaggedIndices
     * @property {SongMeta} meta
     * @property {number} timeOffset
     * @property {import('../domain/syncStrategies.js').SyncOptions} options
     * @property {File|null} audioFile
     * @property {number} audioDuration
     * @property {boolean} hasUnsavedChanges
     */

    function cloneLine(item) {
        return {
            text: item.text || '',
            time: typeof item.time === 'number' && Number.isFinite(item.time) ? item.time : null,
            endTime: typeof item.endTime === 'number' && Number.isFinite(item.endTime) ? item.endTime : null,
            words: Array.isArray(item.words)
                ? item.words.map(function (w) {
                      return {
                          text: w.text,
                          time: typeof w.time === 'number' && Number.isFinite(w.time) ? w.time : null,
                      };
                  })
                : null,
        };
    }

    function cloneLines(lines) {
        return lines.map(cloneLine);
    }

    function linesToText(lines) {
        return lines
            .map(function (item) {
                return item.text || '';
            })
            .join('\n');
    }

    /**
     * Focused centralized Store: state container, selectors, Undo/Redo history, and snapshot I/O.
     * Delegates sync-mode algorithms to `Lyricsync.Domain.SyncStrategies`.
     */
    function createStore(deps) {
        const lrc = (deps && deps.lrc) || Lyricsync.Domain.LRC;
        const strategies = (deps && deps.strategies) || Lyricsync.Domain.SyncStrategies;
        const maxHistory = (deps && deps.maxHistory) || DEFAULT_MAX_HISTORY;

        /** @type {AppState} */
        const state = {
            step: 1,
            lastMainStep: 1,
            rawLyricsText: '',
            lines: [],
            selectedIndex: 0,
            selectedWordIndex: 0,
            editingIndex: -1,
            editingTimeIndex: -1,
            holdingLineIndex: -1,
            flaggedIndices: [],
            meta: { title: '', artist: '', album: '', by: '' },
            timeOffset: 0.15,
            options: {
                wordByWord: false,
                dualLanguage: false,
                holdToSync: false,
                autoClearLaterOnResync: true,
                showWaveform: true,
                draftAutoSave: true,
                autoFollowPlayback: false,
            },
            audioFile: null,
            audioDuration: 0,
            hasUnsavedChanges: false,
            history: [],
            future: [],
        };

        const subscribers = [];

        function getState() {
            return state;
        }

        function subscribe(listener) {
            subscribers.push(listener);
            return function unsubscribe() {
                const idx = subscribers.indexOf(listener);
                if (idx !== -1) subscribers.splice(idx, 1);
            };
        }

        function notify(changeType, payload) {
            const snapshot = subscribers.slice();
            for (let i = 0; i < snapshot.length; i++) {
                snapshot[i](state, changeType, payload || {});
            }
        }

        function pushHistory() {
            state.history.push({
                lines: cloneLines(state.lines),
                selectedIndex: state.selectedIndex,
                selectedWordIndex: state.selectedWordIndex,
                flaggedIndices: state.flaggedIndices.slice(),
                wordByWord: state.options.wordByWord,
                holdToSync: state.options.holdToSync,
            });
            if (state.history.length > maxHistory) state.history.shift();
            state.future = [];
            state.hasUnsavedChanges = true;
        }

        function clampSelection() {
            if (state.lines.length === 0) {
                state.selectedIndex = 0;
                state.selectedWordIndex = 0;
                return;
            }
            state.selectedIndex = Math.max(0, Math.min(state.selectedIndex, state.lines.length - 1));
            const line = state.lines[state.selectedIndex];
            state.selectedWordIndex =
                line && Array.isArray(line.words) && line.words.length > 0
                    ? Math.max(0, Math.min(state.selectedWordIndex, line.words.length - 1))
                    : 0;
        }

        function resolveMaxDuration(maxDuration) {
            if (typeof maxDuration === 'number' && Number.isFinite(maxDuration) && maxDuration > 0) {
                return maxDuration;
            }
            return state.audioDuration > 0 ? state.audioDuration : undefined;
        }

        // ================= SELECTORS =================
        function hasLyrics() {
            return state.rawLyricsText.trim().length > 0 || state.lines.length > 0;
        }
        function hasAudio() {
            return state.audioFile !== null;
        }
        function hasRequiredSongInfo() {
            return state.meta.title.trim() !== '' && state.meta.artist.trim() !== '';
        }
        function canUndo() {
            return state.history.length > 0;
        }
        function canRedo() {
            return state.future.length > 0;
        }
        function getValidation() {
            return lrc.validateSyncState(state.lines);
        }

        // ================= NAVIGATION & OPTIONS =================
        function setStep(stepNumber) {
            const next = Math.max(1, Math.min(5, Number(stepNumber) || 1));
            if (state.step === next) return false;
            const prev = state.step;
            if (prev >= 1 && prev <= 4) state.lastMainStep = prev;
            state.step = next;
            notify('step', { prev: prev, next: next });
            return true;
        }

        function setOption(key, value) {
            if (!Object.prototype.hasOwnProperty.call(state.options, key)) return false;
            const boolVal = Boolean(value);
            if (state.options[key] === boolVal) return false;

            const wasWordByWord = state.options.wordByWord;
            const turningOffWordByWord =
                (key === 'wordByWord' && !boolVal) || (key === 'holdToSync' && boolVal && wasWordByWord);

            if (turningOffWordByWord && lrc.hasWordTimings(state.lines)) {
                pushHistory();
            }

            state.options[key] = boolVal;

            if (key === 'wordByWord' && boolVal) {
                state.options.holdToSync = false;
                strategies.ensureWordsOnLines(state.lines, lrc);
            } else if (turningOffWordByWord) {
                state.options.wordByWord = false;
                strategies.revertWordsToFirstWord(state.lines);
                state.selectedWordIndex = 0;
            } else if (key === 'holdToSync' && boolVal) {
                state.options.wordByWord = false;
            }

            notify('options', { key: key, value: boolVal, options: state.options });
            if (key === 'wordByWord' || key === 'dualLanguage' || key === 'holdToSync') {
                notify('lines', { reason: 'optionChange', fullRender: true });
            }
            return true;
        }

        // ================= LYRICS & METADATA =================
        function setRawLyrics(text, source) {
            const next = typeof text === 'string' ? text : '';
            if (state.rawLyricsText === next) return;
            state.rawLyricsText = next;
            notify('rawLyrics', { text: next, source: source || 'user' });
        }

        function reconcileFromRawLyrics() {
            const reconciled = lrc.reconcileLyrics(state.lines, state.rawLyricsText);
            const changed =
                reconciled.length !== state.lines.length ||
                reconciled.some(function (line, idx) {
                    const prev = state.lines[idx];
                    return line.text !== prev.text || line.time !== prev.time || line.endTime !== prev.endTime;
                });

            if (changed) {
                state.lines = reconciled;
                if (state.options.wordByWord) strategies.ensureWordsOnLines(state.lines, lrc);
                clampSelection();
                state.editingIndex = -1;
                state.editingTimeIndex = -1;
                notify('lines', { reason: 'reconcile', fullRender: true });
            } else if (state.options.wordByWord) {
                strategies.ensureWordsOnLines(state.lines, lrc);
            }
        }

        function importParsedLrc(parsed) {
            if (!parsed || !Array.isArray(parsed.lines) || parsed.lines.length === 0) return false;
            state.lines = cloneLines(parsed.lines);

            // Apply LRC [offset:+/-ms] tag (+ shifts earlier, - shifts later) when present
            const offsetMs = parsed.meta && typeof parsed.meta.offset === 'number' ? parsed.meta.offset : 0;
            if (Number.isFinite(offsetMs) && offsetMs !== 0) {
                strategies.applyBatchShift(state.lines, -offsetMs / 1000, resolveMaxDuration(), lrc);
            }

            if (lrc.hasWordTimings(state.lines)) {
                state.options.wordByWord = true;
                state.options.holdToSync = false;
                strategies.ensureWordsOnLines(state.lines, lrc);
                notify('options', { key: 'wordByWord', value: true, options: state.options });
            } else if (state.options.wordByWord) {
                strategies.ensureWordsOnLines(state.lines, lrc);
            }

            state.rawLyricsText = linesToText(state.lines);
            state.selectedIndex = 0;
            state.selectedWordIndex = 0;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.flaggedIndices = [];
            state.history = [];
            state.future = [];
            state.hasUnsavedChanges = true;

            if (parsed.meta) fillEmptyMeta(parsed.meta, 'import');
            notify('rawLyrics', { text: state.rawLyricsText, source: 'import' });
            notify('lines', { reason: 'import', fullRender: true });
            return true;
        }

        function setMeta(partial, source) {
            let changed = false;
            ['title', 'artist', 'album', 'by'].forEach(function (field) {
                if (Object.prototype.hasOwnProperty.call(partial, field)) {
                    const val = String(partial[field] == null ? '' : partial[field]);
                    if (state.meta[field] !== val) {
                        state.meta[field] = val;
                        changed = true;
                    }
                }
            });
            if (changed) notify('meta', { updated: partial, source: source || 'user' });
        }

        function fillEmptyMeta(partial, source) {
            const toApply = {};
            ['title', 'artist', 'album', 'by'].forEach(function (field) {
                if (partial[field] && state.meta[field].trim() === '') {
                    toApply[field] = String(partial[field]).trim();
                }
            });
            if (Object.keys(toApply).length > 0) {
                setMeta(toApply, source || 'autofill');
                return true;
            }
            return false;
        }

        function setTimeOffset(seconds) {
            const val = parseFloat(seconds);
            const next = Number.isFinite(val) && val >= -2 && val <= 2 ? Math.round(val * 1000) / 1000 : 0.15;
            if (state.timeOffset === next) return;
            state.timeOffset = next;
            notify('offset', { timeOffset: next });
        }

        function setAudioFile(file) {
            state.audioFile = file || null;
            state.audioDuration = 0;
            state.holdingLineIndex = -1;
            notify('audio', { file: state.audioFile });
        }

        function setAudioDuration(duration) {
            const val = Number.isFinite(duration) && duration > 0 ? duration : 0;
            if (state.audioDuration === val) return;
            state.audioDuration = val;
            notify('audioDuration', { duration: val });
        }

        // ================= SELECTION & INLINE EDITING =================
        function selectLine(index, options) {
            if (state.lines.length === 0) return;
            const clamped = Math.max(0, Math.min(index, state.lines.length - 1));
            const prev = state.selectedIndex;
            const shouldScroll = Boolean(options && options.scroll);
            if (prev === clamped && !shouldScroll) return;
            state.selectedIndex = clamped;
            if (prev !== clamped) state.selectedWordIndex = 0;
            notify('selection', { prev: prev, index: clamped, wordIndex: state.selectedWordIndex, scroll: shouldScroll });
        }

        function selectWord(lineIndex, wordIndex) {
            if (lineIndex < 0 || lineIndex >= state.lines.length) return;
            strategies.ensureWordsOnLines(state.lines, lrc);
            const prevLine = state.selectedIndex;
            const line = state.lines[lineIndex];
            const wordCount = line.words ? line.words.length : 0;
            state.selectedIndex = lineIndex;
            state.selectedWordIndex = wordCount > 0 ? Math.max(0, Math.min(wordIndex, wordCount - 1)) : 0;
            notify('lines', { reason: 'wordSelect', patchedIndices: [prevLine, lineIndex] });
        }

        function startEditing(index) {
            if (index < 0 || index >= state.lines.length) return false;
            const prev = state.selectedIndex;
            state.selectedIndex = index;
            state.editingTimeIndex = -1;
            state.editingIndex = index;
            notify('editing', { index: index, patchedIndices: [prev, index] });
            return true;
        }

        function commitEdit(newText) {
            if (state.editingIndex === -1) return false;
            const idx = state.editingIndex;
            state.editingIndex = -1;

            if (typeof newText === 'string' && state.lines[idx] && newText !== state.lines[idx].text) {
                pushHistory();
                const prevWords = state.lines[idx].words;
                state.lines[idx].text = newText;
                state.lines[idx].words =
                    state.options.wordByWord || Array.isArray(prevWords)
                        ? lrc.reconcileWords(prevWords, newText)
                        : null;
                state.rawLyricsText = linesToText(state.lines);
                notify('rawLyrics', { text: state.rawLyricsText, source: 'edit' });
                notify('lines', { reason: 'edit', patchedIndices: [idx] });
                return true;
            }
            notify('editing', { index: -1, patchedIndices: [idx] });
            return false;
        }

        function cancelEdit() {
            if (state.editingIndex === -1) return false;
            const idx = state.editingIndex;
            state.editingIndex = -1;
            notify('editing', { index: -1, patchedIndices: [idx] });
            return true;
        }

        function startEditingTime(index) {
            if (index < 0 || index >= state.lines.length) return false;
            const prev = state.selectedIndex;
            state.selectedIndex = index;
            state.editingIndex = -1;
            state.editingTimeIndex = index;
            notify('editingTime', { index: index, patchedIndices: [prev, index] });
            return true;
        }

        function commitEditTime(rawTimeStr, maxDuration) {
            if (state.editingTimeIndex === -1) return { ok: false };
            const idx = state.editingTimeIndex;
            state.editingTimeIndex = -1;

            const trimmed = String(rawTimeStr || '').trim();
            if (trimmed === '') {
                clearLineTime(idx);
                return { ok: true, cleared: true };
            }
            const parsed = lrc.parseLrcTime(trimmed);
            if (parsed === null) {
                notify('editingTime', { index: -1, patchedIndices: [idx] });
                return { ok: false, reason: 'invalid_format' };
            }
            setLineTime(idx, parsed, maxDuration);
            return { ok: true, time: parsed };
        }

        function cancelEditTime() {
            if (state.editingTimeIndex === -1) return false;
            const idx = state.editingTimeIndex;
            state.editingTimeIndex = -1;
            notify('editingTime', { index: -1, patchedIndices: [idx] });
            return true;
        }

        // ================= SYNC ACTIONS (DELEGATED TO SYNC STRATEGIES) =================
        function syncLine(index, currentTime, maxDuration) {
            const res = strategies.applyLineSync({
                lines: state.lines,
                lrc: lrc,
                options: state.options,
                index: index,
                currentTime: currentTime,
                timeOffset: state.timeOffset,
                maxDuration: resolveMaxDuration(maxDuration),
                beforeMutate: pushHistory,
            });
            if (!res.ok) return res;

            state.selectedIndex = res.nextSelected;
            state.selectedWordIndex = res.nextWordIndex;
            notify('lines', {
                reason: 'sync',
                index: res.index,
                dualPaired: res.dualPaired,
                nextSelected: res.nextSelected,
                patchedIndices: state.options.autoClearLaterOnResync
                    ? null
                    : res.affectedIndices.concat([res.nextSelected]),
                scroll: true,
            });
            return res;
        }

        function syncWord(currentTime, maxDuration) {
            const prevSelected = state.selectedIndex;
            const res = strategies.applyWordSync({
                lines: state.lines,
                lrc: lrc,
                options: state.options,
                selectedIndex: state.selectedIndex,
                selectedWordIndex: state.selectedWordIndex,
                currentTime: currentTime,
                timeOffset: state.timeOffset,
                maxDuration: resolveMaxDuration(maxDuration),
                beforeMutate: pushHistory,
            });
            if (!res.ok) return res;

            state.selectedIndex = res.nextSelected;
            state.selectedWordIndex = res.nextWordIndex;
            const patched = res.scrolled
                ? null
                : res.dualPaired
                ? [prevSelected, res.index + 1, res.nextSelected]
                : [prevSelected, res.nextSelected];
            notify('lines', {
                reason: 'syncWord',
                index: res.index,
                wordIndex: res.wordIndex,
                dualPaired: Boolean(res.dualPaired),
                patchedIndices: patched,
                scroll: Boolean(res.scrolled),
            });
            return res;
        }

        function beginHoldSync(index, currentTime, maxDuration) {
            const res = strategies.applyHoldStart({
                lines: state.lines,
                lrc: lrc,
                options: state.options,
                index: index,
                currentTime: currentTime,
                timeOffset: state.timeOffset,
                maxDuration: resolveMaxDuration(maxDuration),
                beforeMutate: pushHistory,
            });
            if (!res.ok) return res;

            state.holdingLineIndex = res.index;
            notify('lines', { reason: 'holdStart', index: res.index, fullRender: true });
            return res;
        }

        function endHoldSync(currentTime, maxDuration) {
            const holdingIdx = state.holdingLineIndex;
            const res = strategies.applyHoldEnd({
                lines: state.lines,
                lrc: lrc,
                options: state.options,
                holdingLineIndex: holdingIdx,
                currentTime: currentTime,
                timeOffset: state.timeOffset,
                maxDuration: resolveMaxDuration(maxDuration),
            });
            state.holdingLineIndex = -1;
            if (!res.ok) return res;

            state.selectedIndex = res.nextSelected;
            notify('lines', {
                reason: 'holdEnd',
                index: res.index,
                patchedIndices: [holdingIdx, holdingIdx + 1, res.nextSelected],
                scroll: true,
            });
            return res;
        }

        function insertInstrumentalBreak(currentTime, maxDuration) {
            const candidate = strategies.roundTime(
                lrc.clampTime(currentTime - state.timeOffset, resolveMaxDuration(maxDuration))
            );
            const insertAt = Math.max(0, Math.min(state.selectedIndex, state.lines.length));
            pushHistory();
            state.lines.splice(insertAt, 0, { text: '', time: candidate, endTime: null, words: null });
            state.selectedIndex = Math.min(insertAt + 1, state.lines.length - 1);
            state.selectedWordIndex = 0;
            state.rawLyricsText = linesToText(state.lines);
            notify('rawLyrics', { text: state.rawLyricsText, source: 'instrumental' });
            notify('lines', { reason: 'instrumental', index: insertAt, fullRender: true, scroll: true });
            return { ok: true, index: insertAt, time: candidate };
        }

        // ================= ROW & TIMESTAMP MUTATIONS =================
        function setLineTime(index, seconds, maxDuration) {
            const line = state.lines[index];
            if (!line) return false;
            const maxDur = resolveMaxDuration(maxDuration);
            const rounded = Math.round(lrc.clampTime(seconds, maxDur) * 100) / 100;
            if (line.time === rounded) {
                notify('editingTime', { index: -1, patchedIndices: [index] });
                return false;
            }
            const delta = typeof line.time === 'number' ? rounded - line.time : 0;

            pushHistory();
            line.time = rounded;
            if (typeof line.endTime === 'number' && delta !== 0) {
                line.endTime = Math.round(lrc.clampTime(line.endTime + delta, maxDur) * 100) / 100;
            }
            if (Array.isArray(line.words) && delta !== 0) {
                line.words.forEach(function (w) {
                    if (typeof w.time === 'number') {
                        w.time = Math.round(lrc.clampTime(w.time + delta, maxDur) * 100) / 100;
                    }
                });
            }
            notify('lines', { reason: 'setTime', patchedIndices: [index, index + 1] });
            return true;
        }

        function nudgeLine(index, deltaSeconds, maxDuration) {
            const line = state.lines[index];
            if (!line || typeof line.time !== 'number') return false;
            return setLineTime(index, line.time + deltaSeconds, maxDuration);
        }

        function setWordTime(lineIndex, wordIndex, seconds, maxDuration) {
            const line = state.lines[lineIndex];
            if (!line || !Array.isArray(line.words) || !line.words[wordIndex]) return false;
            const maxDur = resolveMaxDuration(maxDuration);
            const rounded = Math.round(lrc.clampTime(seconds, maxDur) * 100) / 100;
            if (line.words[wordIndex].time === rounded) return false;
            pushHistory();
            line.words[wordIndex].time = rounded;
            if (wordIndex === 0 || line.time === null) {
                line.time = rounded;
            }
            notify('lines', { reason: 'setWordTime', patchedIndices: [lineIndex] });
            return true;
        }

        function nudgeWord(lineIndex, wordIndex, deltaSeconds, maxDuration) {
            const line = state.lines[lineIndex];
            if (!line || !Array.isArray(line.words) || !line.words[wordIndex]) return false;
            const w = line.words[wordIndex];
            if (typeof w.time !== 'number') return false;
            return setWordTime(lineIndex, wordIndex, w.time + deltaSeconds, maxDuration);
        }

        function clearWordTime(lineIndex, wordIndex) {
            const line = state.lines[lineIndex];
            if (!line || !Array.isArray(line.words) || !line.words[wordIndex]) return false;
            if (typeof line.words[wordIndex].time !== 'number') return false;
            pushHistory();
            line.words[wordIndex].time = null;
            const firstRemaining = line.words.find(function (w) {
                return typeof w.time === 'number' && Number.isFinite(w.time);
            });
            if (!firstRemaining) {
                line.time = null;
                line.endTime = null;
            } else if (wordIndex === 0) {
                line.time = firstRemaining.time;
            }
            notify('lines', { reason: 'clearWordTime', patchedIndices: [lineIndex] });
            return true;
        }

        function clearAllFlags() {
            if (state.flaggedIndices.length === 0) return false;
            const prev = state.flaggedIndices.slice();
            state.flaggedIndices = [];
            notify('lines', { reason: 'clearFlags', patchedIndices: prev });
            return true;
        }

        function shiftAllTimestamps(deltaSeconds, maxDuration) {
            const hasAny = state.lines.some(function (l) {
                return typeof l.time === 'number';
            });
            if (!hasAny || !Number.isFinite(deltaSeconds) || deltaSeconds === 0) return false;
            pushHistory();
            strategies.applyBatchShift(state.lines, deltaSeconds, resolveMaxDuration(maxDuration), lrc);
            notify('lines', { reason: 'shiftAll', delta: deltaSeconds, fullRender: true });
            return true;
        }

        function clearLineTime(index) {
            const line = state.lines[index];
            if (!line || typeof line.time !== 'number') return false;
            pushHistory();
            line.time = null;
            line.endTime = null;
            if (Array.isArray(line.words)) {
                line.words.forEach(function (w) {
                    w.time = null;
                });
            }
            if (index === state.selectedIndex) state.selectedWordIndex = 0;
            notify('lines', { reason: 'clearTime', patchedIndices: [index, index + 1] });
            return true;
        }

        function clearAllTimestamps() {
            const hasAny = state.lines.some(function (l) {
                return typeof l.time === 'number';
            });
            if (!hasAny) return false;
            pushHistory();
            state.lines.forEach(function (l) {
                l.time = null;
                l.endTime = null;
                if (Array.isArray(l.words)) {
                    l.words.forEach(function (w) {
                        w.time = null;
                    });
                }
            });
            state.selectedIndex = 0;
            state.selectedWordIndex = 0;
            notify('lines', { reason: 'clearAll', fullRender: true });
            return true;
        }

        function insertLineAfter(index, initialText, startEdit) {
            const safeIdx = Math.max(-1, Math.min(index, state.lines.length - 1));
            pushHistory();
            const insertAt = safeIdx + 1;
            const text = initialText || '';
            state.lines.splice(insertAt, 0, {
                text: text,
                time: null,
                endTime: null,
                words: state.options.wordByWord ? lrc.tokenizeWords(text) : null,
            });
            state.selectedIndex = insertAt;
            state.selectedWordIndex = 0;
            state.editingIndex = startEdit ? insertAt : -1;
            state.editingTimeIndex = -1;
            state.rawLyricsText = linesToText(state.lines);
            notify('rawLyrics', { text: state.rawLyricsText, source: 'insert' });
            notify('lines', { reason: 'insert', index: insertAt, fullRender: true });
            return insertAt;
        }

        function removeLineAt(index) {
            if (state.lines.length <= 1) return { ok: false, reason: 'last_line' };
            if (index < 0 || index >= state.lines.length) return { ok: false, reason: 'out_of_bounds' };
            pushHistory();
            state.lines.splice(index, 1);
            state.flaggedIndices = state.flaggedIndices
                .filter(function (f) {
                    return f !== index;
                })
                .map(function (f) {
                    return f > index ? f - 1 : f;
                });
            if (state.selectedIndex >= state.lines.length) state.selectedIndex = state.lines.length - 1;
            else if (index < state.selectedIndex) state.selectedIndex = Math.max(0, state.selectedIndex - 1);
            state.selectedWordIndex = 0;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.rawLyricsText = linesToText(state.lines);
            notify('rawLyrics', { text: state.rawLyricsText, source: 'remove' });
            notify('lines', { reason: 'remove', index: index, fullRender: true });
            return { ok: true };
        }

        function toggleFlagLine(index) {
            if (index < 0 || index >= state.lines.length) return false;
            const pos = state.flaggedIndices.indexOf(index);
            if (pos === -1) state.flaggedIndices.push(index);
            else state.flaggedIndices.splice(pos, 1);
            notify('lines', { reason: 'flag', patchedIndices: [index] });
            return pos === -1;
        }

        function applyHistoryEntry(entry, reason) {
            state.lines = entry.lines;
            state.selectedIndex = entry.selectedIndex;
            state.selectedWordIndex = entry.selectedWordIndex || 0;
            if (Array.isArray(entry.flaggedIndices)) {
                state.flaggedIndices = entry.flaggedIndices.slice();
            }
            let optionsChanged = false;
            if (typeof entry.wordByWord === 'boolean' && state.options.wordByWord !== entry.wordByWord) {
                state.options.wordByWord = entry.wordByWord;
                optionsChanged = true;
            }
            if (typeof entry.holdToSync === 'boolean' && state.options.holdToSync !== entry.holdToSync) {
                state.options.holdToSync = entry.holdToSync;
                optionsChanged = true;
            }
            if (state.options.wordByWord && state.options.holdToSync) {
                state.options.holdToSync = false;
                optionsChanged = true;
            }
            clampSelection();
            state.rawLyricsText = linesToText(state.lines);
            if (optionsChanged) {
                notify('options', { key: 'wordByWord', value: state.options.wordByWord, options: state.options });
            }
            notify('rawLyrics', { text: state.rawLyricsText, source: reason });
            notify('lines', { reason: reason, fullRender: true });
        }

        function undo() {
            if (state.history.length === 0) return false;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.holdingLineIndex = -1;
            state.future.push({
                lines: cloneLines(state.lines),
                selectedIndex: state.selectedIndex,
                selectedWordIndex: state.selectedWordIndex,
                flaggedIndices: state.flaggedIndices.slice(),
                wordByWord: state.options.wordByWord,
                holdToSync: state.options.holdToSync,
            });
            applyHistoryEntry(state.history.pop(), 'undo');
            return true;
        }

        function redo() {
            if (state.future.length === 0) return false;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.holdingLineIndex = -1;
            state.history.push({
                lines: cloneLines(state.lines),
                selectedIndex: state.selectedIndex,
                selectedWordIndex: state.selectedWordIndex,
                flaggedIndices: state.flaggedIndices.slice(),
                wordByWord: state.options.wordByWord,
                holdToSync: state.options.holdToSync,
            });
            applyHistoryEntry(state.future.pop(), 'redo');
            return true;
        }

        function applyAutoSyncResult(alignment, options) {
            if (!alignment || !Array.isArray(alignment.lines) || alignment.lines.length === 0) {
                return false;
            }
            const opts = options || {};
            pushHistory();
            // Completely overwrite any previous Auto Generate or manual timings/words/flags
            state.lines = cloneLines(alignment.lines);
            state.selectedIndex = 0;
            state.selectedWordIndex = 0;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.holdingLineIndex = -1;

            if (opts.flagEstimated && Array.isArray(alignment.estimatedLineIndices)) {
                state.flaggedIndices = alignment.estimatedLineIndices.slice();
            } else {
                state.flaggedIndices = [];
            }

            if (typeof opts.includeWords === 'boolean') {
                const wantWords = opts.includeWords;
                if (wantWords) {
                    const changed = !state.options.wordByWord || state.options.holdToSync;
                    state.options.wordByWord = true;
                    state.options.holdToSync = false;
                    strategies.ensureWordsOnLines(state.lines, lrc);
                    if (changed) {
                        notify('options', { key: 'wordByWord', value: true, options: state.options });
                    }
                } else {
                    const changed = state.options.wordByWord;
                    state.options.wordByWord = false;
                    strategies.revertWordsToFirstWord(state.lines);
                    if (changed) {
                        notify('options', { key: 'wordByWord', value: false, options: state.options });
                    }
                }
            } else if (state.options.wordByWord) {
                strategies.ensureWordsOnLines(state.lines, lrc);
            }

            notify('lines', { reason: 'autoSync', fullRender: true });
            return true;
        }

        function markSaved() {
            state.hasUnsavedChanges = false;
            notify('saved', {});
        }

        function exportSnapshot() {
            return {
                version: 1,
                savedAt: Date.now(),
                rawLyricsText: state.rawLyricsText,
                lines: cloneLines(state.lines),
                flaggedIndices: state.flaggedIndices.slice(),
                meta: Object.assign({}, state.meta),
                timeOffset: state.timeOffset,
                options: Object.assign({}, state.options),
            };
        }

        function restoreSnapshot(snap) {
            if (!snap || typeof snap !== 'object') return false;
            if (snap.options && typeof snap.options === 'object') {
                Object.keys(state.options).forEach(function (k) {
                    if (typeof snap.options[k] === 'boolean') state.options[k] = snap.options[k];
                });
                if (state.options.wordByWord && state.options.holdToSync) {
                    state.options.holdToSync = false;
                }
            }
            if (typeof snap.timeOffset === 'number' && Number.isFinite(snap.timeOffset) && snap.timeOffset >= -2 && snap.timeOffset <= 2) {
                state.timeOffset = Math.round(snap.timeOffset * 1000) / 1000;
            }
            if (snap.meta && typeof snap.meta === 'object') {
                ['title', 'artist', 'album', 'by'].forEach(function (f) {
                    state.meta[f] = String(snap.meta[f] || '');
                });
            }
            if (Array.isArray(snap.lines)) state.lines = cloneLines(snap.lines);
            if (state.options.wordByWord) strategies.ensureWordsOnLines(state.lines, lrc);
            state.rawLyricsText =
                typeof snap.rawLyricsText === 'string' ? snap.rawLyricsText : linesToText(state.lines);
            state.selectedIndex = 0;
            state.selectedWordIndex = 0;
            state.editingIndex = -1;
            state.editingTimeIndex = -1;
            state.holdingLineIndex = -1;
            state.flaggedIndices = Array.isArray(snap.flaggedIndices)
                ? snap.flaggedIndices.filter(function (idx) {
                      return typeof idx === 'number' && idx >= 0 && idx < state.lines.length;
                  })
                : [];
            state.history = [];
            state.future = [];
            clampSelection();

            notify('options', { options: state.options });
            notify('offset', { timeOffset: state.timeOffset });
            notify('meta', { updated: state.meta, source: 'restore' });
            notify('rawLyrics', { text: state.rawLyricsText, source: 'restore' });
            notify('lines', { reason: 'restore', fullRender: true });
            return true;
        }

        return {
            getState: getState,
            subscribe: subscribe,
            hasLyrics: hasLyrics,
            hasAudio: hasAudio,
            hasRequiredSongInfo: hasRequiredSongInfo,
            canUndo: canUndo,
            canRedo: canRedo,
            getValidation: getValidation,
            setStep: setStep,
            setOption: setOption,
            setRawLyrics: setRawLyrics,
            reconcileFromRawLyrics: reconcileFromRawLyrics,
            importParsedLrc: importParsedLrc,
            setMeta: setMeta,
            fillEmptyMeta: fillEmptyMeta,
            setTimeOffset: setTimeOffset,
            setAudioFile: setAudioFile,
            setAudioDuration: setAudioDuration,
            selectLine: selectLine,
            selectWord: selectWord,
            startEditing: startEditing,
            commitEdit: commitEdit,
            cancelEdit: cancelEdit,
            startEditingTime: startEditingTime,
            commitEditTime: commitEditTime,
            cancelEditTime: cancelEditTime,
            syncLine: syncLine,
            syncWord: syncWord,
            beginHoldSync: beginHoldSync,
            endHoldSync: endHoldSync,
            insertInstrumentalBreak: insertInstrumentalBreak,
            setLineTime: setLineTime,
            nudgeLine: nudgeLine,
            setWordTime: setWordTime,
            nudgeWord: nudgeWord,
            clearWordTime: clearWordTime,
            shiftAllTimestamps: shiftAllTimestamps,
            clearLineTime: clearLineTime,
            clearAllTimestamps: clearAllTimestamps,
            insertLineAfter: insertLineAfter,
            removeLineAt: removeLineAt,
            toggleFlagLine: toggleFlagLine,
            clearAllFlags: clearAllFlags,
            undo: undo,
            redo: redo,
            applyAutoSyncResult: applyAutoSyncResult,
            markSaved: markSaved,
            exportSnapshot: exportSnapshot,
            restoreSnapshot: restoreSnapshot,
        };
    }

    Lyricsync.Core.createStore = createStore;
})(window);
