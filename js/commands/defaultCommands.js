(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Commands = Lyricsync.Commands || {};

    /**
     * Registers all built-in Lyricsync keyboard shortcuts and actions into the CommandRegistry.
     */
    function registerDefaultCommands(deps) {
        const commands = deps.commands;
        const store = deps.store;
        const audio = deps.audio;
        const lrc = deps.lrc;
        const modal = deps.modal;
        const notifications = deps.notifications;
        const workflow = deps.workflow;
        const views = deps.views;

        let activeHoldKey = null;

        function noMod(e) {
            return !e.ctrlKey && !e.metaKey && !e.altKey;
        }

        function inSyncStudio(ctx) {
            return ctx.step === 4 && !ctx.isEditing && !ctx.isModalOpen && !ctx.isKaraokeOpen;
        }

        function inSyncOrKaraoke(ctx) {
            return ctx.step === 4 && !ctx.isEditing && !ctx.isModalOpen;
        }

        commands.register({
            id: 'overlay.close',
            allowInInput: true,
            matches: function (e) { return e.key === 'Escape'; },
            when: function (ctx) { return ctx.isModalOpen || ctx.isKaraokeOpen; },
            run: function (ctx) {
                if (ctx.isKaraokeOpen && views.karaoke) views.karaoke.close();
                else modal.close();
            },
        });

        commands.register({
            id: 'karaoke.flag',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'f'; },
            when: function (ctx) { return ctx.isKaraokeOpen && !ctx.isModalOpen; },
            run: function () {
                if (views.karaoke) views.karaoke.flagActiveLine();
            },
        });

        commands.register({
            id: 'audio.togglePlay',
            shortcutDisplay: 'Space',
            description: 'Play / Pause',
            matches: function (e) { return noMod(e) && e.key === ' '; },
            when: inSyncOrKaraoke,
            run: function () { audio.togglePlay(); },
        });

        commands.register({
            id: 'sync.line',
            shortcutDisplay: 'P / Shift',
            description: 'Sync selected line (or word / hold in active mode)',
            matches: function (e) { return noMod(e) && (e.key === 'Shift' || e.key.toLowerCase() === 'p'); },
            when: inSyncStudio,
            run: function (ctx, event) {
                if (views.syncTable) views.syncTable.commitActiveInput();
                const opts = ctx.state.options;

                if (opts.holdToSync) {
                    if (event && event.key) activeHoldKey = event.key.toLowerCase();
                    commands.execute('sync.holdStart');
                    return;
                }

                const res = opts.wordByWord
                    ? store.syncWord(audio.getCurrentTime(), audio.getDuration())
                    : store.syncLine(ctx.state.selectedIndex, audio.getCurrentTime(), audio.getDuration());

                if (!res.ok && res.reason === 'before_previous') {
                    notifications.warn(
                        'A timestamp preceding the current one is greater than the current time. Seek forward or disable auto-clear in Options.',
                        4200
                    );
                }
            },
        });

        commands.register({
            id: 'sync.holdStart',
            when: inSyncStudio,
            run: function (ctx) {
                if (views.syncTable) views.syncTable.commitActiveInput();
                const res = store.beginHoldSync(ctx.state.selectedIndex, audio.getCurrentTime(), audio.getDuration());
                if (!res.ok && res.reason === 'before_previous') {
                    notifications.warn('Current time is earlier than a preceding timestamp.', 3500);
                }
            },
        });

        commands.register({
            id: 'sync.holdEnd',
            when: function (ctx) { return ctx.step === 4 && ctx.state.holdingLineIndex !== -1; },
            run: function () {
                store.endHoldSync(audio.getCurrentTime(), audio.getDuration());
            },
        });

        const targetDoc = deps.targetDocument || document;
        const targetWin = deps.targetWindow || global;

        function onKeyup(e) {
            if (!activeHoldKey) return;
            if (e.key.toLowerCase() === activeHoldKey) {
                activeHoldKey = null;
                if (store.getState().holdingLineIndex !== -1) commands.execute('sync.holdEnd');
            }
        }
        function onWindowBlur() {
            if (activeHoldKey || store.getState().holdingLineIndex !== -1) {
                activeHoldKey = null;
                commands.execute('sync.holdEnd');
            }
        }
        targetDoc.addEventListener('keyup', onKeyup);
        targetWin.addEventListener('blur', onWindowBlur);

        commands.register({
            id: 'nav.nextLine',
            shortcutDisplay: 'J / Down Arrow',
            description: 'Select next line',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && (e.key.toLowerCase() === 'j' || e.key === 'ArrowDown'); },
            when: inSyncStudio,
            run: function () { store.selectLine(store.getState().selectedIndex + 1, { scroll: true }); },
        });

        commands.register({
            id: 'nav.prevLine',
            shortcutDisplay: 'K / Up Arrow',
            description: 'Select previous line',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && (e.key.toLowerCase() === 'k' || e.key === 'ArrowUp'); },
            when: inSyncStudio,
            run: function () { store.selectLine(store.getState().selectedIndex - 1, { scroll: true }); },
        });

        commands.register({
            id: 'audio.seekBack2',
            shortcutDisplay: 'H / L',
            description: 'Seek -2s / +2s',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'h'; },
            when: inSyncOrKaraoke,
            run: function () { audio.seekBy(-2); },
        });

        commands.register({
            id: 'audio.seekForward2',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'l'; },
            when: inSyncOrKaraoke,
            run: function () { audio.seekBy(2); },
        });

        commands.register({
            id: 'audio.seekBack5',
            shortcutDisplay: 'Left / Right Arrow',
            description: 'Seek -5s / +5s',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && !e.shiftKey && e.key === 'ArrowLeft'; },
            when: inSyncOrKaraoke,
            run: function () { audio.seekBy(-5); },
        });

        commands.register({
            id: 'audio.seekForward5',
            allowRepeat: true,
            matches: function (e) { return noMod(e) && !e.shiftKey && e.key === 'ArrowRight'; },
            when: inSyncOrKaraoke,
            run: function () { audio.seekBy(5); },
        });

        commands.register({ id: 'audio.seekBack10', run: function () { audio.seekBy(-10); } });
        commands.register({ id: 'audio.seekForward10', run: function () { audio.seekBy(10); } });

        commands.register({
            id: 'audio.contextReplay',
            shortcutDisplay: 'R',
            description: 'Replay 1.5s before selected line',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'r'; },
            when: inSyncStudio,
            run: function (ctx) {
                const lines = ctx.state.lines;
                const idx = ctx.state.selectedIndex;
                const line = lines[idx];
                const prev = idx > 0 ? lines[idx - 1] : null;
                let target;
                if (line && typeof line.time === 'number') target = Math.max(0, line.time - 1.5);
                else if (prev && typeof prev.time === 'number') target = Math.max(0, prev.time - 0.5);
                else target = Math.max(0, audio.getCurrentTime() - 2.0);
                audio.seekTo(target);
                audio.play();
            },
        });

        commands.register({
            id: 'sync.instrumental',
            shortcutDisplay: 'I',
            description: 'Insert instrumental break timestamp',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'i'; },
            when: inSyncStudio,
            run: function () {
                if (views.syncTable) views.syncTable.commitActiveInput();
                const res = store.insertInstrumentalBreak(audio.getCurrentTime(), audio.getDuration());
                if (res.ok) notifications.info('Inserted instrumental break at ' + lrc.formatLrcTime(res.time), 2000);
            },
        });

        commands.register({
            id: 'audio.speedDown',
            shortcutDisplay: ', / .',
            description: 'Playback speed slower / faster (0.5x - 1.5x)',
            matches: function (e) { return noMod(e) && (e.key === ',' || e.key === '-'); },
            when: inSyncOrKaraoke,
            run: function () { notifications.info('Speed: ' + audio.stepPlaybackRate(-1) + 'x', 1600); },
        });

        commands.register({
            id: 'audio.speedUp',
            matches: function (e) { return noMod(e) && (e.key === '.' || e.key === '='); },
            when: inSyncOrKaraoke,
            run: function () { notifications.info('Speed: ' + audio.stepPlaybackRate(1) + 'x', 1600); },
        });

        commands.register({
            id: 'audio.mute',
            shortcutDisplay: 'M',
            description: 'Mute / Unmute audio',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'm'; },
            when: inSyncOrKaraoke,
            run: function () { notifications.info(audio.toggleMute() ? 'Muted' : 'Unmuted', 1400); },
        });

        commands.register({
            id: 'audio.jumpStart',
            shortcutDisplay: '0 / Home',
            description: 'Jump to start of audio',
            matches: function (e) { return noMod(e) && (e.key === '0' || e.key === 'Home'); },
            when: inSyncOrKaraoke,
            run: function () { audio.seekTo(0); },
        });

        commands.register({
            id: 'sync.nudgeBack',
            shortcutDisplay: '[ / ] (Shift for whole line)',
            description: 'Nudge selected timestamp (or active word) -0.1s / +0.1s',
            allowRepeat: true,
            matches: function (e) { return !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '[' || e.key === '{'); },
            when: inSyncStudio,
            run: function (ctx, event) {
                const st = ctx.state;
                const line = st.lines[st.selectedIndex];
                const nudgeSingleWord =
                    st.options.wordByWord &&
                    !(event && event.shiftKey) &&
                    line &&
                    Array.isArray(line.words) &&
                    line.words[st.selectedWordIndex] &&
                    typeof line.words[st.selectedWordIndex].time === 'number';
                if (nudgeSingleWord) {
                    store.nudgeWord(st.selectedIndex, st.selectedWordIndex, -0.1, audio.getDuration());
                } else {
                    store.nudgeLine(st.selectedIndex, -0.1, audio.getDuration());
                }
            },
        });

        commands.register({
            id: 'sync.nudgeForward',
            allowRepeat: true,
            matches: function (e) { return !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === ']' || e.key === '}'); },
            when: inSyncStudio,
            run: function (ctx, event) {
                const st = ctx.state;
                const line = st.lines[st.selectedIndex];
                const nudgeSingleWord =
                    st.options.wordByWord &&
                    !(event && event.shiftKey) &&
                    line &&
                    Array.isArray(line.words) &&
                    line.words[st.selectedWordIndex] &&
                    typeof line.words[st.selectedWordIndex].time === 'number';
                if (nudgeSingleWord) {
                    store.nudgeWord(st.selectedIndex, st.selectedWordIndex, 0.1, audio.getDuration());
                } else {
                    store.nudgeLine(st.selectedIndex, 0.1, audio.getDuration());
                }
            },
        });

        commands.register({
            id: 'word.prev',
            shortcutDisplay: 'Shift+Left / Shift+Right',
            description: 'Select previous / next word (Word-by-Word mode)',
            allowRepeat: true,
            matches: function (e) { return e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowLeft'; },
            when: function (ctx) { return inSyncStudio(ctx) && ctx.state.options.wordByWord; },
            run: function (ctx) {
                store.selectWord(ctx.state.selectedIndex, Math.max(0, ctx.state.selectedWordIndex - 1));
            },
        });

        commands.register({
            id: 'word.next',
            allowRepeat: true,
            matches: function (e) { return e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowRight'; },
            when: function (ctx) { return inSyncStudio(ctx) && ctx.state.options.wordByWord; },
            run: function (ctx) {
                store.selectWord(ctx.state.selectedIndex, ctx.state.selectedWordIndex + 1);
            },
        });

        commands.register({
            id: 'sync.clearLine',
            shortcutDisplay: 'Backspace / Delete',
            description: 'Clear selected line (or active word) timestamp',
            matches: function (e) { return noMod(e) && (e.key === 'Backspace' || e.key === 'Delete'); },
            when: inSyncStudio,
            run: function (ctx) {
                const st = ctx.state;
                const line = st.lines[st.selectedIndex];
                if (
                    st.options.wordByWord &&
                    st.selectedWordIndex > 0 &&
                    line &&
                    Array.isArray(line.words) &&
                    line.words[st.selectedWordIndex] &&
                    typeof line.words[st.selectedWordIndex].time === 'number'
                ) {
                    store.clearWordTime(st.selectedIndex, st.selectedWordIndex);
                } else {
                    store.clearLineTime(st.selectedIndex);
                }
            },
        });

        commands.register({
            id: 'line.editSelected',
            shortcutDisplay: 'Enter',
            description: 'Edit selected line (Enter saves, Esc cancels)',
            matches: function (e) {
                if (!noMod(e) || e.key !== 'Enter') return false;
                const tag = e.target && e.target.tagName;
                return tag !== 'BUTTON' && tag !== 'A';
            },
            when: inSyncStudio,
            run: function () { store.startEditing(store.getState().selectedIndex); },
        });

        commands.register({
            id: 'ui.openAutoSync',
            shortcutDisplay: 'A',
            description: 'Auto Generate (Beta) (in-browser Whisper WASM)',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'a'; },
            when: inSyncStudio,
            run: function () {
                if (views.syncTable) views.syncTable.commitActiveInput();
                if (views.autoSync) views.autoSync.open();
            },
        });

        commands.register({
            id: 'ui.toggleKaraoke',
            shortcutDisplay: 'V',
            description: 'Live Karaoke Preview (F flags a line)',
            matches: function (e) { return noMod(e) && e.key.toLowerCase() === 'v'; },
            when: inSyncOrKaraoke,
            run: function () {
                if (!views.karaoke) return;
                if (views.karaoke.isOpen()) views.karaoke.close();
                else views.karaoke.open();
            },
        });

        commands.register({
            id: 'history.undo',
            shortcutDisplay: 'Ctrl+Z / Ctrl+Y',
            description: 'Undo / Redo',
            matches: function (e) {
                return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z';
            },
            when: inSyncStudio,
            run: function () {
                if (views.syncTable) views.syncTable.commitActiveInput();
                if (store.undo()) notifications.info('Undid last action.', 1800);
            },
        });

        commands.register({
            id: 'history.redo',
            matches: function (e) {
                if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
                const k = e.key.toLowerCase();
                return k === 'y' || (k === 'z' && e.shiftKey);
            },
            when: inSyncStudio,
            run: function () {
                if (views.syncTable) views.syncTable.commitActiveInput();
                if (store.redo()) notifications.info('Redid action.', 1800);
            },
        });

        commands.register({
            id: 'ui.showHelp',
            run: function () {
                const header = [
                    '• Single click a line to select it; double-click text to edit it',
                    '• Click a timestamp to seek; double-click a timestamp (or word chip) to type mm:ss.xx',
                    '• Click the waveform above the seek bar to seek; double-click to play/pause',
                    '',
                ];
                const entries = commands.listHelpEntries().map(function (entry) {
                    return entry.shortcut + ': ' + entry.description;
                });
                entries.push('', 'Open source under the MIT License - Made with ❤️ by DBK');
                modal.open('Controls & Shortcuts', header.concat(entries).join('\n'));
            },
        });

        commands.register({
            id: 'ui.showSupportedFormats',
            run: function () {
                modal.open(
                    'Supported Formats & Browsers',
                    [
                        'All audio playback and tag reading happens locally in your browser (nothing is uploaded).',
                        '',
                        '• MP3 (.mp3) - Supported everywhere (ID3v2 / ID3v1 tags)',
                        '• WAV (.wav) & FLAC (.flac) - Chrome, Edge, Firefox, Safari (Vorbis comments)',
                        '• M4A / AAC (.m4a, .aac, .mp4) - Chrome, Edge, Safari, Firefox (MP4 atoms)',
                        '• OGG / Opus (.ogg, .opus) - Chrome, Edge, Firefox (Vorbis/Opus tags)',
                    ].join('\n')
                );
            },
        });

        commands.register({
            id: 'ui.showMoreMenu',
            run: function () {
                if (views.syncTable) views.syncTable.commitActiveInput();
                if (views.moreMenu) views.moreMenu.open();
            },
        });

        commands.register({
            id: 'file.exportLrc',
            shortcutDisplay: 'Ctrl+S',
            description: 'Generate File / Enhanced LRC',
            matches: function (e) {
                return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's';
            },
            when: inSyncStudio,
            run: function () {
                const st = store.getState();
                const useEnhanced = lrc.hasWordTimings(st.lines);
                workflow.exportFormat(useEnhanced ? 'elrc' : 'lrc');
            },
        });

        return function detachDefaultCommands() {
            targetDoc.removeEventListener('keyup', onKeyup);
            targetWin.removeEventListener('blur', onWindowBlur);
        };
    }

    Lyricsync.Commands.registerDefaultCommands = registerDefaultCommands;
})(window);
