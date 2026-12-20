(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Full-screen Live Karaoke Preview Overlay.
     * Shows Previous / Active (with word-by-word highlight if present) / Next lines
     * and allows flagging any off-beat line with F to inspect it in the table.
     */
    function createKaraokeView(deps) {
        const overlay = deps.overlay;
        const trackTitleEl = deps.trackTitleEl;
        const prevLineEl = deps.prevLineEl;
        const currentLineEl = deps.currentLineEl;
        const nextLineEl = deps.nextLineEl;
        const flagBtn = deps.flagBtn;
        const closeBtn = deps.closeBtn;
        const backBtn = deps.backBtn;
        const playBtn = deps.playBtn;
        const fwdBtn = deps.fwdBtn;
        const seekBar = deps.seekBar;
        const timeEl = deps.timeEl;

        const store = deps.store;
        const audio = deps.audio;
        const lrc = deps.lrc;
        const notifications = deps.notifications;

        let openState = false;
        let currentActiveIdx = -1;
        let prevLineIdx = -1;
        let nextLineIdx = -1;
        let previousFocus = null;
        let isSeekingBar = false;

        function onOverlayKeydown(e) {
            if (!openState || e.key !== 'Tab') return;
            const focusables = Array.prototype.slice
                .call(overlay.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])'))
                .filter(function (el) {
                    return !el.closest('.hidden') && el.offsetParent !== null;
                });
            if (focusables.length === 0) return;

            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement;
            if (e.shiftKey) {
                if (active === first || !overlay.contains(active)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (active === last || !overlay.contains(active)) {
                e.preventDefault();
                first.focus();
            }
        }

        function appendWordSpans(container, line, currentTime, allowWordMode) {
            const hasTimedWords =
                Array.isArray(line.words) && line.words.length > 0 && lrc.hasWordTimings([line]);

            if (allowWordMode && hasTimedWords) {
                const activeWordIdx = lrc.findActiveWordIndex(line, currentTime);
                line.words.forEach(function (w, i) {
                    const span = document.createElement('span');
                    span.className = 'karaokeWord';
                    if (activeWordIdx >= 0) {
                        if (i < activeWordIdx) span.classList.add('is-sung');
                        else if (i === activeWordIdx) span.classList.add('is-active');
                    }
                    span.textContent = w.text + (i < line.words.length - 1 ? ' ' : '');
                    container.appendChild(span);
                });
            } else {
                container.textContent = line.text || '♪';
            }
        }

        function renderHeaderTitle(st) {
            const meta = st.meta;
            const titleText =
                meta.title || meta.artist
                    ? (meta.title || 'Untitled') + (meta.artist ? ' - ' + meta.artist : '')
                    : 'Live Karaoke Preview';
            trackTitleEl.textContent = titleText;
            if (st.options && st.options.wordByWord) {
                trackTitleEl.appendChild(document.createTextNode(' '));
                const modeTag = document.createElement('span');
                modeTag.className = 'alphaTag';
                modeTag.textContent = 'WORD-BY-WORD';
                trackTitleEl.appendChild(modeTag);
            }
        }

        function renderCurrentLineContent(activeLines, currentTime, wordByWordMode) {
            currentLineEl.textContent = '';
            currentLineEl.classList.toggle('is-word-mode', Boolean(wordByWordMode));
            if (!activeLines || activeLines.length === 0) {
                currentLineEl.textContent = '♪';
                return;
            }

            if (activeLines.length === 1) {
                appendWordSpans(currentLineEl, activeLines[0], currentTime, wordByWordMode || lrc.hasWordTimings([activeLines[0]]));
                return;
            }

            activeLines.forEach(function (line, idx) {
                if (!line || (!line.text && !lrc.hasWordTimings([line]))) return;
                const sub = document.createElement('div');
                sub.className = 'karaokeSubLine' + (idx > 0 ? ' karaokeSubLineSecondary' : '');
                const useWordsForSub =
                    idx === 0 ? wordByWordMode || lrc.hasWordTimings([line]) : lrc.hasWordTimings([line]);
                appendWordSpans(sub, line, currentTime, useWordsForSub);
                currentLineEl.appendChild(sub);
            });

            if (currentLineEl.childNodes.length === 0) {
                currentLineEl.textContent = '♪';
            }
        }

        function updateFlagButtonVisual(st) {
            const isFlagged =
                currentActiveIdx >= 0 &&
                Array.isArray(st.flaggedIndices) &&
                st.flaggedIndices.indexOf(currentActiveIdx) !== -1;
            flagBtn.classList.toggle('is-flagged', isFlagged);
            flagBtn.setAttribute('aria-pressed', isFlagged ? 'true' : 'false');
            flagBtn.textContent = isFlagged ? '⚑ Flagged (F)' : 'Flag Line (F)';
            currentLineEl.classList.toggle('is-flagged-line', isFlagged);
        }

        function updateDisplay(snap) {
            if (!openState) return;
            const st = store.getState();
            const lines = st.lines;
            const wordByWordMode = Boolean(st.options && st.options.wordByWord);
            const t = snap ? snap.currentTime : audio.getCurrentTime();
            const dur = snap ? snap.duration : audio.getDuration();

            timeEl.textContent = lrc.formatDisplayTime(t) + ' / ' + lrc.formatDisplayTime(dur);
            if (seekBar && !isSeekingBar) {
                seekBar.value = String(dur > 0 ? Math.round((t / dur) * 1000) : 0);
            }

            const activeIndices = lrc.findActiveLineIndices(lines, t);
            if (activeIndices.length === 0) {
                currentActiveIdx = -1;
                prevLineIdx = -1;
                prevLineEl.textContent = '';
                prevLineEl.classList.remove('karaokeLineClickable');
                currentLineEl.textContent = '♪';
                currentLineEl.classList.toggle('is-word-mode', wordByWordMode);
                const firstSyncedIdx = lines.findIndex(function (l) {
                    return typeof l.time === 'number' && l.text;
                });
                nextLineIdx = firstSyncedIdx;
                nextLineEl.textContent = firstSyncedIdx !== -1 ? lines[firstSyncedIdx].text : '';
                nextLineEl.classList.toggle('karaokeLineClickable', firstSyncedIdx !== -1);
                updateFlagButtonVisual(st);
                return;
            }

            const firstIdx = activeIndices[0];
            const lastIdx = activeIndices[activeIndices.length - 1];
            currentActiveIdx = firstIdx;

            // Previous line (clickable to jump back)
            prevLineIdx = firstIdx > 0 ? firstIdx - 1 : -1;
            prevLineEl.textContent = prevLineIdx !== -1 ? lines[prevLineIdx].text || '' : '';
            prevLineEl.classList.toggle(
                'karaokeLineClickable',
                prevLineIdx !== -1 && typeof lines[prevLineIdx].time === 'number'
            );

            // Active line(s) - supports Word-by-Word highlighting & Dual-Language paired display
            const activeLines = activeIndices.map(function (i) {
                return lines[i];
            });
            renderCurrentLineContent(activeLines, t, wordByWordMode);

            // Next line (clickable to jump forward)
            nextLineIdx = lastIdx + 1 < lines.length ? lastIdx + 1 : -1;
            nextLineEl.textContent = nextLineIdx !== -1 ? lines[nextLineIdx].text || '' : '';
            nextLineEl.classList.toggle(
                'karaokeLineClickable',
                nextLineIdx !== -1 && typeof lines[nextLineIdx].time === 'number'
            );

            updateFlagButtonVisual(st);
        }

        function open() {
            previousFocus = document.activeElement;
            const st = store.getState();
            renderHeaderTitle(st);
            const playing = audio.isPlaying();
            playBtn.textContent = playing ? 'Pause' : 'Play';
            playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
            openState = true;
            overlay.classList.remove('hidden');
            updateDisplay();
            closeBtn.focus();
        }

        function close() {
            if (!openState) return;
            openState = false;
            overlay.classList.add('hidden');
            if (previousFocus && typeof previousFocus.focus === 'function') {
                previousFocus.focus();
            }
            previousFocus = null;
        }

        function flagActiveLine() {
            if (!openState || currentActiveIdx === -1) return;
            const added = store.toggleFlagLine(currentActiveIdx);
            store.selectLine(currentActiveIdx, { scroll: true });
            notifications.info(
                added
                    ? 'Flagged line ' + (currentActiveIdx + 1) + ' for touch-up.'
                    : 'Unflagged line ' + (currentActiveIdx + 1) + '.',
                2000
            );
        }

        function onSeekBack() { audio.seekBy(-5); }
        function onTogglePlay() { audio.togglePlay(); }
        function onSeekFwd() { audio.seekBy(5); }
        function onPrevLineClick() {
            const line = prevLineIdx >= 0 ? store.getState().lines[prevLineIdx] : null;
            if (line && typeof line.time === 'number') audio.seekTo(line.time);
        }
        function onNextLineClick() {
            const line = nextLineIdx >= 0 ? store.getState().lines[nextLineIdx] : null;
            if (line && typeof line.time === 'number') audio.seekTo(line.time);
        }
        function onSeekBarDown() { isSeekingBar = true; }
        function onSeekBarInput() {
            const dur = audio.getDuration();
            if (dur > 0 && seekBar) {
                const sec = (Number(seekBar.value) / 1000) * dur;
                timeEl.textContent = lrc.formatDisplayTime(sec) + ' / ' + lrc.formatDisplayTime(dur);
                if (!isSeekingBar && typeof audio.seekTo === 'function') audio.seekTo(sec);
            }
        }
        function onSeekBarChange() {
            isSeekingBar = false;
            const dur = audio.getDuration();
            if (dur > 0 && seekBar && typeof audio.seekTo === 'function') {
                audio.seekTo((Number(seekBar.value) / 1000) * dur);
            }
        }

        closeBtn.addEventListener('click', close);
        flagBtn.addEventListener('click', flagActiveLine);
        backBtn.addEventListener('click', onSeekBack);
        playBtn.addEventListener('click', onTogglePlay);
        fwdBtn.addEventListener('click', onSeekFwd);
        prevLineEl.addEventListener('click', onPrevLineClick);
        nextLineEl.addEventListener('click', onNextLineClick);
        if (seekBar) {
            seekBar.addEventListener('pointerdown', onSeekBarDown);
            seekBar.addEventListener('input', onSeekBarInput);
            seekBar.addEventListener('change', onSeekBarChange);
        }
        overlay.addEventListener('keydown', onOverlayKeydown);

        const unsubTick = audio.on('tick', updateDisplay);
        const unsubPlay = audio.on('playstate', function (evt) {
            playBtn.textContent = evt.playing ? 'Pause' : 'Play';
            playBtn.setAttribute('aria-pressed', evt.playing ? 'true' : 'false');
        });
        const unsubStore = store.subscribe(function (state, changeType) {
            if (!openState) return;
            if (changeType === 'options' || changeType === 'meta') {
                renderHeaderTitle(state);
            }
            if (changeType === 'options' || changeType === 'lines') {
                updateDisplay();
            }
        });

        return {
            open: open,
            close: close,
            isOpen: function () {
                return openState;
            },
            flagActiveLine: flagActiveLine,
            destroy: function () {
                unsubTick();
                unsubPlay();
                unsubStore();
                closeBtn.removeEventListener('click', close);
                flagBtn.removeEventListener('click', flagActiveLine);
                backBtn.removeEventListener('click', onSeekBack);
                playBtn.removeEventListener('click', onTogglePlay);
                fwdBtn.removeEventListener('click', onSeekFwd);
                prevLineEl.removeEventListener('click', onPrevLineClick);
                nextLineEl.removeEventListener('click', onNextLineClick);
                if (seekBar) {
                    seekBar.removeEventListener('pointerdown', onSeekBarDown);
                    seekBar.removeEventListener('input', onSeekBarInput);
                    seekBar.removeEventListener('change', onSeekBarChange);
                }
                overlay.removeEventListener('keydown', onOverlayKeydown);
            },
        };
    }

    Lyricsync.UI.createKaraokeView = createKaraokeView;
})(window);
