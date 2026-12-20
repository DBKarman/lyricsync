(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Bottom sticky #audioPlayerBar view.
     * Supports standard Sync, Word-by-Word label, Hold-to-Sync press/release,
     * scrubber (with pointercancel fix), current/duration display, and More ▾ menu trigger.
     */
    function createPlayerBarView(deps) {
        const scrubber = deps.scrubber;
        const timeDisplay = deps.timeDisplay;
        const syncButton = deps.syncButton;
        const autoSyncButton = deps.autoSyncButton;
        const backwardButton = deps.backwardButton;
        const playButton = deps.playButton;
        const forwardButton = deps.forwardButton;
        const hintsButton = deps.hintsButton;
        const volumeSlider = deps.volumeSlider;
        const generateFileButton = deps.generateFileButton;
        const moreExportButton = deps.moreExportButton;
        const store = deps.store;
        const audio = deps.audio;
        const lrc = deps.lrc;
        const commands = deps.commands;

        let isScrubbing = false;
        let isHoldingButton = false;
        let lastEnhancedState = null;

        function updateSyncButtonLabel(state) {
            if (state.options.wordByWord) {
                syncButton.textContent = 'Sync Word';
            } else if (state.options.holdToSync) {
                syncButton.textContent = state.holdingLineIndex !== -1 ? 'Release End' : 'Hold Sync';
            } else {
                syncButton.textContent = 'Sync Line';
            }
            syncButton.classList.toggle('is-holding', state.holdingLineIndex !== -1);
        }

        function updateGenerateButton(state) {
            const hasWords = lrc.hasWordTimings(state.lines);
            if (hasWords === lastEnhancedState) return;
            lastEnhancedState = hasWords;
            generateFileButton.classList.toggle('is-enhanced-lrc', hasWords);
            generateFileButton.textContent = '';
            if (hasWords) {
                const label = document.createElement('span');
                label.className = 'generateBtnMain';
                label.textContent = 'Generate Enhanced LRC';
                const badge = document.createElement('span');
                badge.className = 'alphaTag';
                badge.textContent = 'ALPHA';
                generateFileButton.appendChild(label);
                generateFileButton.appendChild(badge);
                generateFileButton.title = 'Generate Enhanced .lrc with word-by-word timings (Alpha)';
                generateFileButton.setAttribute('aria-label', 'Generate Enhanced LRC (Alpha)');
            } else {
                generateFileButton.textContent = 'Generate File';
                generateFileButton.removeAttribute('title');
                generateFileButton.removeAttribute('aria-label');
            }
        }

        function formatBarTime(current, duration, loading) {
            if (loading) return 'Loading…';
            if (duration > 0) {
                return lrc.formatDisplayTime(current) + ' / ' + lrc.formatDisplayTime(duration);
            }
            return lrc.formatDisplayTime(current);
        }

        function finishScrub() {
            if (!isScrubbing) return;
            isScrubbing = false;
            const dur = audio.getDuration();
            if (dur > 0) {
                audio.seekTo((Number(scrubber.value) / 1000) * dur);
            }
        }

        scrubber.addEventListener('pointerdown', function () {
            isScrubbing = true;
        });

        scrubber.addEventListener('input', function () {
            const dur = audio.getDuration();
            if (dur > 0) {
                const previewSec = (Number(scrubber.value) / 1000) * dur;
                timeDisplay.textContent = formatBarTime(previewSec, dur, false);
                if (!isScrubbing) {
                    audio.seekTo(previewSec);
                }
            }
        });

        scrubber.addEventListener('change', finishScrub);
        global.addEventListener('pointerup', finishScrub);
        global.addEventListener('pointercancel', finishScrub);

        playButton.addEventListener('click', function () {
            commands.execute('audio.togglePlay');
        });
        backwardButton.addEventListener('click', function () {
            commands.execute('audio.seekBack10');
        });
        forwardButton.addEventListener('click', function () {
            commands.execute('audio.seekForward10');
        });
        volumeSlider.addEventListener('input', function () {
            audio.setVolume(Number(volumeSlider.value) / 50);
        });

        // Sync button supports both tap and Hold-to-Sync mode
        syncButton.addEventListener('pointerdown', function (e) {
            if (e.button !== undefined && e.button !== 0) return;
            if (store.getState().options.holdToSync) {
                isHoldingButton = true;
                commands.execute('sync.holdStart');
            }
        });

        function finishButtonHold() {
            if (!isHoldingButton) return;
            isHoldingButton = false;
            commands.execute('sync.holdEnd');
        }
        global.addEventListener('pointerup', finishButtonHold);
        global.addEventListener('pointercancel', finishButtonHold);

        syncButton.addEventListener('click', function () {
            if (!store.getState().options.holdToSync) {
                commands.execute('sync.line');
            }
        });

        hintsButton.addEventListener('click', function () {
            commands.execute('ui.showHelp');
        });
        generateFileButton.addEventListener('click', function () {
            commands.execute('file.exportLrc');
        });
        if (autoSyncButton) {
            autoSyncButton.addEventListener('click', function () {
                commands.execute('ui.openAutoSync');
            });
        }
        if (moreExportButton) {
            moreExportButton.addEventListener('click', function () {
                commands.execute('ui.showMoreMenu');
            });
        }

        const unsubTick = audio.on('tick', function (snap) {
            if (!isScrubbing) {
                const pct = snap.duration > 0 ? Math.round((snap.currentTime / snap.duration) * 1000) : 0;
                scrubber.value = String(pct);
                timeDisplay.textContent = formatBarTime(snap.currentTime, snap.duration, snap.loading);
            }
        });

        const unsubPlay = audio.on('playstate', function (evt) {
            playButton.textContent = evt.playing ? 'Pause' : 'Play';
            playButton.setAttribute('aria-pressed', evt.playing ? 'true' : 'false');
        });

        const unsubVol = audio.on('volume', function (evt) {
            volumeSlider.value = String(Math.round((evt.muted ? 0 : evt.volume) * 50));
        });

        const unsubStore = store.subscribe(function (state, changeType) {
            if (changeType === 'options' || changeType === 'lines') {
                updateSyncButtonLabel(state);
                updateGenerateButton(state);
            }
        });

        updateSyncButtonLabel(store.getState());
        updateGenerateButton(store.getState());

        return {
            destroy: function () {
                unsubTick();
                unsubPlay();
                unsubVol();
                unsubStore();
                global.removeEventListener('pointerup', finishScrub);
                global.removeEventListener('pointercancel', finishScrub);
                global.removeEventListener('pointerup', finishButtonHold);
                global.removeEventListener('pointercancel', finishButtonHold);
            },
        };
    }

    Lyricsync.UI.createPlayerBarView = createPlayerBarView;
})(window);
