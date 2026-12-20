(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5];

    /**
     * "More ▾" menu modal next to Generate File:
     * Alternate export formats (.srt, .vtt, Enhanced .lrc, .txt), Preview & Copy .lrc,
     * Live Karaoke Preview, Playback Speed, Batch Shift, and Instrumental Break.
     * (Intentionally excludes embedding lyrics into audio files.)
     */
    function createMoreMenuView(deps) {
        const modal = deps.modal;
        const store = deps.store;
        const audio = deps.audio;
        const formats = deps.formats;
        const lrc = deps.lrc;
        const download = deps.download;
        const notifications = deps.notifications;
        const onExportFormat = deps.onExportFormat;
        const onOpenAutoSync = deps.onOpenAutoSync;
        const onOpenKaraoke = deps.onOpenKaraoke;
        const onOpenOptions = deps.onOpenOptions;
        const onInsertInstrumental = deps.onInsertInstrumental;
        const onBatchShift = deps.onBatchShift;

        function createBadge(text, className) {
            const span = document.createElement('span');
            span.className = className;
            span.textContent = text;
            return span;
        }

        function createSectionHeading(text, badgeText, badgeClass) {
            const h4 = document.createElement('h4');
            h4.className = 'moreMenuHeading';
            h4.appendChild(document.createTextNode(text));
            if (badgeText) {
                h4.appendChild(document.createTextNode(' '));
                h4.appendChild(createBadge(badgeText, badgeClass));
            }
            return h4;
        }

        function createMenuButton(item) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className =
                'moreMenuBtn' +
                (item.highlight ? ' moreMenuHighlight' : '') +
                (item.active ? ' activeSpeed' : '');
            if (typeof item.active === 'boolean') {
                b.setAttribute('aria-pressed', item.active ? 'true' : 'false');
            }
            b.appendChild(document.createTextNode(item.label));
            if (item.badge) {
                b.appendChild(document.createTextNode(' '));
                b.appendChild(createBadge(item.badge, item.badgeClass || 'betaTag'));
            }
            if (item.suffix) {
                b.appendChild(document.createTextNode(' ' + item.suffix));
            }
            b.addEventListener('click', item.action);
            return b;
        }

        function openPreviewModal() {
            const st = store.getState();
            const useEnhanced = st.options.wordByWord || lrc.hasWordTimings(st.lines);
            const formatId = useEnhanced ? 'elrc' : 'lrc';
            const serialized = formats.serialize(formatId, {
                lines: st.lines,
                meta: st.meta,
                duration: audio.getDuration(),
                emitEndClearLines: st.options.holdToSync,
            });

            const modalTitle = useEnhanced
                ? { text: 'Preview Enhanced .lrc (Word-by-Word)', badge: 'ALPHA', badgeClass: 'alphaTag' }
                : 'Preview .lrc';

            modal.open(modalTitle, function (body) {
                const pre = document.createElement('pre');
                pre.className = 'lrcPreviewPre';
                pre.textContent = serialized.content;
                body.appendChild(pre);

                const btnRow = document.createElement('div');
                btnRow.className = 'optionRow';

                const copyBtn = document.createElement('button');
                copyBtn.type = 'button';
                copyBtn.className = 'miniActionBtn miniActionPrimary';
                copyBtn.textContent = 'Copy to Clipboard';
                copyBtn.addEventListener('click', function () {
                    download.copyToClipboard(serialized.content).then(
                        function () {
                            notifications.info('Copied .lrc to clipboard.', 2500);
                        },
                        function () {
                            notifications.warn('Could not access clipboard. Select and copy manually.', 3500);
                        }
                    );
                });

                const dlBtn = document.createElement('button');
                dlBtn.type = 'button';
                dlBtn.className = 'miniActionBtn';
                dlBtn.textContent = 'Download ' + serialized.filename;
                dlBtn.addEventListener('click', function () {
                    modal.close();
                    onExportFormat(formatId);
                });

                btnRow.appendChild(copyBtn);
                btnRow.appendChild(dlBtn);
                body.appendChild(btnRow);
            });
        }

        function buildCompatibilitySummary(state) {
            const notes = [];
            const hasWords = state.options.wordByWord || lrc.hasWordTimings(state.lines);
            if (hasWords) {
                notes.push(
                    'Word-by-Word: saved in Enhanced .lrc; Standard .lrc, .srt, and .vtt export clean line timings for universal player compatibility.'
                );
            }
            if (state.options.dualLanguage) {
                notes.push(
                    'Dual-Language: pairs share timestamps in .lrc and merge into stacked 2-line cues in .srt / .vtt.'
                );
            }
            if (state.options.holdToSync) {
                notes.push(
                    'Hold-to-Sync: end times export as exact non-overlapping durations in .srt / .vtt and clear lines in .lrc.'
                );
            }
            return notes;
        }

        function renderMenuBody(body, focusActionId) {
            body.textContent = '';
            const st = store.getState();
            const useEnhancedPreview = st.options.wordByWord || lrc.hasWordTimings(st.lines);

            // Section 1: Export & Preview
            const exportSec = document.createElement('div');
            exportSec.className = 'moreMenuSection';
            exportSec.appendChild(createSectionHeading('Export & Preview'));

            const compatNotes = buildCompatibilitySummary(st);
            if (compatNotes.length > 0) {
                const noteEl = document.createElement('p');
                noteEl.className = 'moreMenuCompatNote';
                noteEl.textContent = compatNotes.join('\n');
                exportSec.appendChild(noteEl);
            }

            const expGrid = document.createElement('div');
            expGrid.className = 'moreMenuGrid';

            const primaryExportItems = [
                {
                    label: useEnhancedPreview ? 'Preview & Copy Enhanced .lrc' : 'Preview & Copy .lrc',
                    badge: useEnhancedPreview ? 'ALPHA' : null,
                    badgeClass: 'alphaTag',
                    action: function () {
                        openPreviewModal();
                    },
                },
                {
                    label: 'Download Standard .lrc',
                    action: function () {
                        modal.close();
                        onExportFormat('lrc');
                    },
                },
            ];

            primaryExportItems.forEach(function (item) {
                expGrid.appendChild(createMenuButton(item));
            });
            exportSec.appendChild(expGrid);
            body.appendChild(exportSec);

            // Section 1b: Other Downloadable Formats (Beta)
            const otherFmtSec = document.createElement('div');
            otherFmtSec.className = 'moreMenuSection';
            otherFmtSec.appendChild(createSectionHeading('Other Formats', 'BETA', 'betaTag'));

            const otherFmtGrid = document.createElement('div');
            otherFmtGrid.className = 'moreMenuGrid';

            const betaExportItems = [
                {
                    label: 'Download .srt (Subtitles)',
                    action: function () {
                        modal.close();
                        onExportFormat('srt');
                    },
                },
                {
                    label: 'Download .vtt (WebVTT)',
                    action: function () {
                        modal.close();
                        onExportFormat('vtt');
                    },
                },
                {
                    label: 'Download .txt (Plain Lyrics)',
                    action: function () {
                        modal.close();
                        onExportFormat('txt');
                    },
                },
            ];

            betaExportItems.forEach(function (item) {
                otherFmtGrid.appendChild(createMenuButton(item));
            });
            otherFmtSec.appendChild(otherFmtGrid);
            body.appendChild(otherFmtSec);

            // Section 2: Sync Tools
            const toolsSec = document.createElement('div');
            toolsSec.className = 'moreMenuSection';
            toolsSec.appendChild(createSectionHeading('Sync Tools'));

            const toolsGrid = document.createElement('div');
            toolsGrid.className = 'moreMenuGrid';

            const toolItems = [
                {
                    label: 'Auto Generate',
                    badge: 'BETA',
                    badgeClass: 'betaTag',
                    suffix: '(A)',
                    highlight: true,
                    action: function () {
                        modal.close();
                        if (typeof onOpenAutoSync === 'function') onOpenAutoSync();
                    },
                },
                {
                    label: 'Live Karaoke Preview (V)',
                    action: function () {
                        modal.close();
                        onOpenKaraoke();
                    },
                },
                {
                    label: 'Insert Instrumental Break (I)',
                    action: function () {
                        modal.close();
                        onInsertInstrumental();
                    },
                },
                {
                    label: 'Shift All Times -0.1s',
                    action: function () {
                        onBatchShift(-0.1);
                    },
                },
                {
                    label: 'Shift All Times +0.1s',
                    action: function () {
                        onBatchShift(0.1);
                    },
                },
                {
                    label: 'Open Sync Options (Modes)',
                    action: function () {
                        modal.close();
                        onOpenOptions();
                    },
                },
                {
                    label: 'Undo (Ctrl+Z)',
                    action: function () {
                        if (store.undo()) notifications.info('Undid last action.', 1800);
                        else notifications.warn('Nothing to undo.', 1800);
                    },
                },
                {
                    label: 'Redo (Ctrl+Y)',
                    action: function () {
                        if (store.redo()) notifications.info('Redid action.', 1800);
                        else notifications.warn('Nothing to redo.', 1800);
                    },
                },
                {
                    label: 'Clear All Timestamps',
                    action: function () {
                        modal.close();
                        if (store.clearAllTimestamps()) {
                            notifications.info('Cleared all timestamps (Ctrl+Z undoes).', 3000);
                        } else {
                            notifications.warn('No timestamps to clear.', 2200);
                        }
                    },
                },
            ];

            if (Array.isArray(st.flaggedIndices) && st.flaggedIndices.length > 0) {
                toolItems.push({
                    label: 'Jump to Next Flagged (⚑ ' + st.flaggedIndices.length + ')',
                    action: function () {
                        modal.close();
                        const sorted = store.getState().flaggedIndices.slice().sort(function (a, b) { return a - b; });
                        const cur = store.getState().selectedIndex;
                        let next = sorted.find(function (idx) { return idx > cur; });
                        if (next === undefined) next = sorted[0];
                        store.selectLine(next, { scroll: true });
                        const target = store.getState().lines[next];
                        if (target && typeof target.time === 'number') audio.seekTo(target.time);
                    },
                });
                toolItems.push({
                    label: 'Clear All Flags (⚑)',
                    action: function () {
                        store.clearAllFlags();
                        notifications.info('Cleared all line flags.', 2000);
                        renderMenuBody(body);
                    },
                });
            }

            toolItems.forEach(function (item) {
                toolsGrid.appendChild(createMenuButton(item));
            });
            toolsSec.appendChild(toolsGrid);
            body.appendChild(toolsSec);

            // Section 3: Playback Speed
            const speedSec = document.createElement('div');
            speedSec.className = 'moreMenuSection';
            speedSec.appendChild(createSectionHeading('Playback Speed (Shortcuts: , / .)'));

            const speedRow = document.createElement('div');
            speedRow.className = 'speedRow';
            const curRate = audio.getPlaybackRate();

            SPEEDS.forEach(function (rate) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'moreMenuBtn' + (Math.abs(curRate - rate) < 0.01 ? ' activeSpeed' : '');
                b.textContent = rate.toFixed(rate === 1 || rate === 0.5 || rate === 1.5 ? 1 : 2) + 'x';
                b.addEventListener('click', function () {
                    audio.setPlaybackRate(rate);
                    speedRow.querySelectorAll('button').forEach(function (el) {
                        el.classList.remove('activeSpeed');
                    });
                    b.classList.add('activeSpeed');
                    notifications.info('Playback speed: ' + rate + 'x', 1800);
                });
                speedRow.appendChild(b);
            });

            speedSec.appendChild(speedRow);
            body.appendChild(speedSec);

            // Section 4: Alpha Features (Word-by-Word & Dual-Language, live-linked to store)
            const alphaSec = document.createElement('div');
            alphaSec.className = 'moreMenuSection moreMenuAlphaSection';
            alphaSec.appendChild(createSectionHeading('Alpha Features', 'ALPHA', 'alphaTag'));

            const alphaGrid = document.createElement('div');
            alphaGrid.className = 'moreMenuGrid';

            const alphaItems = [
                {
                    id: 'toggleWordByWord',
                    label: 'Word-by-Word Sync: ' + (st.options.wordByWord ? 'ON' : 'OFF'),
                    badge: 'ALPHA',
                    badgeClass: 'alphaTag',
                    active: st.options.wordByWord,
                    action: function () {
                        store.setOption('wordByWord', !store.getState().options.wordByWord);
                        renderMenuBody(body, 'toggleWordByWord');
                    },
                },
                {
                    id: 'toggleDualLanguage',
                    label: 'Dual-Language Mode: ' + (st.options.dualLanguage ? 'ON' : 'OFF'),
                    badge: 'ALPHA',
                    badgeClass: 'alphaTag',
                    active: st.options.dualLanguage,
                    action: function () {
                        store.setOption('dualLanguage', !store.getState().options.dualLanguage);
                        renderMenuBody(body, 'toggleDualLanguage');
                    },
                },
                {
                    label: 'Enhanced .lrc (Word-by-Word)',
                    badge: 'ALPHA',
                    badgeClass: 'alphaTag',
                    action: function () {
                        modal.close();
                        onExportFormat('elrc');
                    },
                },
            ];

            let focusTarget = null;
            alphaItems.forEach(function (item) {
                const btn = createMenuButton(item);
                if (item.id) btn.dataset.menuAction = item.id;
                if (focusActionId && item.id === focusActionId) focusTarget = btn;
                alphaGrid.appendChild(btn);
            });
            alphaSec.appendChild(alphaGrid);
            body.appendChild(alphaSec);

            if (focusTarget && typeof focusTarget.focus === 'function') {
                focusTarget.focus();
            }
        }

        function open() {
            modal.open('More Export Formats & Sync Tools', function (body) {
                renderMenuBody(body);
            });
        }

        return {
            open: open,
            openPreviewModal: openPreviewModal,
        };
    }

    Lyricsync.UI.createMoreMenuView = createMoreMenuView;
})(window);
