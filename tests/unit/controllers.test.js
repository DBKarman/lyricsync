(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;
    const U = TF.utils;
    const createSpy = U.createSpy;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const Controllers = global.Lyricsync.Controllers;
    const CommandsMod = global.Lyricsync.Commands;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    function createMockWorkflowHarness(overrides) {
        const o = overrides || {};
        const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
        const formats = Domain.createFormatRegistry({ lrc: LRC });
        const notifications = {
            info: createSpy(),
            warn: createSpy(),
            show: createSpy(),
        };
        const modal = {
            open: createSpy(),
            close: createSpy(),
            isOpen: function () { return false; },
        };
        const audio = {
            loadFile: createSpy(
                o.loadFile ||
                    function (file) {
                        return Promise.resolve({
                            file: file,
                            metadata: { title: 'Meta Title', artist: 'Meta Artist', album: 'Meta Album', source: 'tags' },
                        });
                    }
            ),
            updateMediaSessionMetadata: createSpy(),
            getDuration: function () { return 60; },
            getCurrentTime: function () { return 5.15; },
            seekTo: createSpy(),
            seekBy: createSpy(),
            play: createSpy(),
            pause: createSpy(),
            togglePlay: createSpy(),
            stepPlaybackRate: createSpy(function (d) { return d > 0 ? 1.25 : 0.75; }),
            toggleMute: createSpy(function () { return true; }),
        };
        const waveformService = {
            clear: createSpy(),
            decodeFile: createSpy(function () { return Promise.resolve(new Float32Array([0.2, 0.8])); }),
        };
        const download = {
            downloadTextFile: createSpy(),
            detectFirefoxMobile: createSpy(function () { return Boolean(o.firefoxMobile); }),
        };
        const views = {
            syncTable: { commitActiveInput: createSpy() },
            lyrics: { focus: createSpy() },
            songInfo: { highlightMissingRequired: createSpy() },
            upload: { offerEmbeddedLyrics: createSpy() },
            waveform: { setPeaks: createSpy() },
            nav: { blipStep: createSpy() },
            karaoke: { isOpen: createSpy(function () { return false; }), open: createSpy(), close: createSpy(), flagActiveLine: createSpy() },
            autoSync: { open: createSpy() },
            moreMenu: { open: createSpy() },
        };
        const workflow = Controllers.createWorkflowController({
            store: store,
            audio: audio,
            formats: formats,
            waveformService: waveformService,
            download: download,
            notifications: notifications,
            modal: modal,
            views: views,
        });
        return { store: store, formats: formats, notifications: notifications, modal: modal, audio: audio, waveformService: waveformService, download: download, views: views, workflow: workflow };
    }

    describe('Controllers › WorkflowController', function () {
        it('enforces every step navigation guard (1–5) cleanly', function () {
            const h = createMockWorkflowHarness();

            // Step 5 (Options) is always reachable
            assert.equal(h.workflow.requestStep(5), true);
            assert.equal(h.store.getState().step, 5);

            // Step 2 without lyrics bounces to Step 1 + focuses lyrics
            assert.equal(h.workflow.requestStep(2), false);
            assert.equal(h.store.getState().step, 1);
            assert.equal(h.views.lyrics.focus.callCount, 1);

            // Enter lyrics -> Step 2 allowed, Step 3 blocked until audio
            h.store.setRawLyrics('Line 1\nLine 2');
            assert.equal(h.workflow.requestStep(2), true);
            assert.equal(h.workflow.requestStep(3), false);
            assert.equal(h.store.getState().step, 2);

            // Attach audio -> Step 3 allowed, Step 4 blocked until title & artist
            h.store.setAudioFile(new File(['a'], 'a.wav', { type: 'audio/wav' }));
            h.store.setMeta({ title: 'Title Only', artist: '' });
            assert.equal(h.workflow.requestStep(3), true);
            assert.equal(h.workflow.requestStep(4), false);
            assert.equal(h.views.songInfo.highlightMissingRequired.callCount, 1);

            // Complete meta -> Step 4 allowed and reconciles lyrics
            h.store.setMeta({ artist: 'Artist' });
            assert.equal(h.workflow.requestStep(4), true);
            assert.equal(h.store.getState().step, 4);
            assert.equal(h.store.getState().lines.length, 2);
        });

        it('orchestrates handleAudioFileUpload for SYLT, plain USLT, no-lyrics, and error paths', async function () {
            // 1. SYLT embedded synced lyrics
            const h1 = createMockWorkflowHarness({
                loadFile: function (f) {
                    return Promise.resolve({
                        file: f,
                        metadata: {
                            title: 'T',
                            artist: 'A',
                            album: '',
                            source: 'tags',
                            syncedLyrics: [{ text: 'Synced', time: 1.5, endTime: null, words: null }],
                        },
                    });
                },
            });
            h1.workflow.handleAudioFileUpload(new File(['x'], 's.mp3', { type: 'audio/mpeg' }));
            await U.sleep(20);
            assert.equal(h1.views.upload.offerEmbeddedLyrics.lastArgs[0].type, 'synced');
            assert.equal(h1.views.waveform.setPeaks.callCount, 2, 'Cleared then populated peaks');
            assert.equal(h1.views.nav.blipStep.lastArgs[0], 3);

            // 2. Plain USLT embedded lyrics + importEmbeddedLyrics (plain, synced, LRC-in-USLT)
            const h2 = createMockWorkflowHarness({
                loadFile: function (f) {
                    return Promise.resolve({
                        file: f,
                        metadata: { title: 'T', artist: 'A', album: '', source: 'tags', lyrics: 'Plain line' },
                    });
                },
            });
            h2.workflow.handleAudioFileUpload(new File(['x'], 'p.mp3', { type: 'audio/mpeg' }));
            await U.sleep(20);
            assert.equal(h2.views.upload.offerEmbeddedLyrics.lastArgs[0].type, 'plain');

            h2.workflow.importEmbeddedLyrics({ type: 'plain', text: 'Plain imported' });
            assert.equal(h2.store.getState().rawLyricsText, 'Plain imported');
            h2.workflow.importEmbeddedLyrics({ type: 'plain', text: '[00:02.00]LRC inside USLT' });
            assert.equal(h2.store.getState().lines[0].time, 2);
            h2.workflow.importEmbeddedLyrics({ type: 'synced', lines: [{ text: 'SYLT', time: 4.0, endTime: null, words: null }] });
            assert.equal(h2.store.getState().lines[0].time, 4);

            // 3. Load error surfaces warning toast
            const h3 = createMockWorkflowHarness({
                loadFile: function () { return Promise.reject(new Error('Decode rejected')); },
            });
            h3.workflow.handleAudioFileUpload(new File(['x'], 'bad.txt'));
            await U.sleep(20);
            assert.includes(h3.notifications.warn.lastArgs[0], 'Decode rejected');
        });

        it('validates applyBatchShift and exportFormat (missing title/artist, unsynced, out-of-order, clean, Firefox Mobile)', function () {
            const h = createMockWorkflowHarness({ firefoxMobile: true });
            h.store.setRawLyrics('L1\nL2');
            h.store.reconcileFromRawLyrics();

            // Batch shift with 0 / NaN / no synced timestamps
            h.workflow.applyBatchShift(0);
            h.workflow.applyBatchShift(NaN);
            h.workflow.applyBatchShift(0.25);
            assert.includes(h.notifications.warn.lastArgs[0], 'No synced timestamps');

            // Export .txt succeeds even before sync or metadata
            h.workflow.exportFormat('txt');
            assert.equal(h.download.downloadTextFile.callCount, 1);

            // Unknown format is safe no-op
            h.workflow.exportFormat('nonexistent');
            assert.equal(h.download.downloadTextFile.callCount, 1);

            // Missing title / missing artist
            h.workflow.exportFormat('lrc');
            assert.includes(h.notifications.warn.lastArgs[0], 'song name');
            h.store.setMeta({ title: 'Track' });
            h.workflow.exportFormat('lrc');
            assert.includes(h.notifications.warn.lastArgs[0], 'artist name');

            // Unsynced lines jump to first unsynced
            h.store.setMeta({ artist: 'Band' });
            h.workflow.exportFormat('lrc');
            assert.includes(h.notifications.warn.lastArgs[0], '2 remaining');

            // Out-of-order lines blocked
            h.store.setLineTime(0, 8.0, 60);
            h.store.setLineTime(1, 3.0, 60);
            h.workflow.exportFormat('lrc');
            assert.includes(h.notifications.warn.lastArgs[0], 'earlier than the previous');

            // Valid batch shift + clean .lrc export triggers download & Firefox Mobile notice modal
            h.store.setLineTime(1, 10.0, 60);
            h.workflow.applyBatchShift(0.5);
            assert.equal(h.store.getState().lines[0].time, 8.5);

            h.workflow.exportFormat('lrc');
            assert.equal(h.download.downloadTextFile.callCount, 2);
            assert.equal(h.store.getState().hasUnsavedChanges, false);
            assert.equal(h.modal.open.callCount, 1);
            assert.includes(h.modal.open.lastArgs[0], 'Firefox Mobile');

            // Exporting Enhanced .lrc without word timings informs user clearly
            h.workflow.exportFormat('elrc');
            assert.includes(h.notifications.info.lastArgs[0], 'no word timings yet');
        });
    });

    describe('Commands › registerDefaultCommands', function () {
        it('wires all sync studio shortcuts, modifier guards, Hold-to-Sync keyup/blur, and Enter-on-BUTTON exclusion', function () {
            const h = createMockWorkflowHarness();
            h.store.setRawLyrics('Line 1\nLine 2\nLine 3');
            h.store.reconcileFromRawLyrics();
            h.store.setAudioFile(new File(['a'], 'a.wav', { type: 'audio/wav' }));
            h.store.setMeta({ title: 'S', artist: 'A' });
            h.store.setStep(4);

            let modalOpen = false;
            let karaokeOpen = false;
            h.modal.isOpen = function () { return modalOpen; };
            h.views.karaoke.isOpen = function () { return karaokeOpen; };

            const commands = Core.createCommandRegistry(function () {
                const st = h.store.getState();
                return {
                    state: st,
                    step: st.step,
                    isEditing: st.editingIndex !== -1 || st.editingTimeIndex !== -1,
                    isModalOpen: modalOpen,
                    isKaraokeOpen: karaokeOpen,
                };
            });

            const detachDefaults = CommandsMod.registerDefaultCommands({
                commands: commands,
                store: h.store,
                audio: h.audio,
                lrc: LRC,
                modal: h.modal,
                notifications: h.notifications,
                workflow: h.workflow,
                views: h.views,
            });

            function sendKey(key, extra) {
                return commands.handleKeydown(
                    Object.assign(
                        { key: key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, target: { tagName: 'BODY' }, preventDefault: function () {} },
                        extra || {}
                    )
                );
            }

            // Standard sync ('p'), nav ('j'/'k'), seek ('h'/'l'/arrows), speed (','/'.'), mute ('m'), jumpStart ('0')
            assert.equal(sendKey('p'), true);
            assert.equal(h.store.getState().lines[0].time, 5);
            assert.equal(sendKey('j'), true);
            assert.equal(h.store.getState().selectedIndex, 2);
            assert.equal(sendKey('k'), true);
            assert.equal(h.store.getState().selectedIndex, 1);

            // Ctrl+P must NOT trigger sync (noMod guard)
            assert.equal(sendKey('p', { ctrlKey: true }), false);

            // Replay ('r'), instrumental ('i'), nudge ('['/']'), clear ('Backspace'), undo/redo
            h.store.selectLine(0);
            sendKey('r');
            assert.approx(h.audio.seekTo.lastArgs[0], 3.5);
            sendKey(']');
            assert.equal(h.store.getState().lines[0].time, 5.1);
            sendKey('[');
            assert.equal(h.store.getState().lines[0].time, 5.0);
            sendKey('i');
            assert.equal(h.store.getState().lines.length, 4);
            sendKey('z', { ctrlKey: true });
            assert.equal(h.store.getState().lines.length, 3);
            sendKey('y', { ctrlKey: true });
            assert.equal(h.store.getState().lines.length, 4);
            sendKey('z', { ctrlKey: true });

            // Audio controls
            sendKey(' ');
            assert.equal(h.audio.togglePlay.callCount, 1);
            sendKey('h');
            assert.equal(h.audio.seekBy.lastArgs[0], -2);
            sendKey('l');
            assert.equal(h.audio.seekBy.lastArgs[0], 2);
            sendKey('ArrowLeft');
            assert.equal(h.audio.seekBy.lastArgs[0], -5);
            sendKey('ArrowRight');
            assert.equal(h.audio.seekBy.lastArgs[0], 5);
            sendKey(',');
            sendKey('.');
            sendKey('m');
            sendKey('0');
            assert.equal(h.audio.seekTo.lastArgs[0], 0);

            // Enter on BUTTON does NOT trigger line edit; Enter on BODY does
            assert.equal(sendKey('Enter', { target: { tagName: 'BUTTON' } }), false);
            assert.equal(sendKey('Enter', { target: { tagName: 'BODY' } }), true);
            assert.equal(h.store.getState().editingIndex, 0);
            h.store.cancelEdit();

            // Open Auto-Sync ('a'), Karaoke ('v'), flag ('f'), Escape closes
            sendKey('a');
            assert.equal(h.views.autoSync.open.callCount, 1);
            sendKey('v');
            assert.equal(h.views.karaoke.open.callCount, 1);
            karaokeOpen = true;
            sendKey('f');
            assert.equal(h.views.karaoke.flagActiveLine.callCount, 1);
            sendKey('Escape');
            assert.equal(h.views.karaoke.close.callCount, 1);
            karaokeOpen = false;
            modalOpen = true;
            sendKey('Escape');
            assert.equal(h.modal.close.callCount, 1);
            modalOpen = false;

            // Hold-to-Sync keydown -> keyup & window blur
            h.store.setOption('holdToSync', true);
            h.store.clearAllTimestamps();
            sendKey('Shift');
            assert.equal(h.store.getState().holdingLineIndex, 0);
            document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
            assert.equal(h.store.getState().holdingLineIndex, -1);

            sendKey('p');
            assert.equal(h.store.getState().holdingLineIndex, 1);
            global.dispatchEvent(new Event('blur'));
            assert.equal(h.store.getState().holdingLineIndex, -1);

            // UI helper commands
            commands.execute('ui.showHelp');
            commands.execute('ui.showSupportedFormats');
            commands.execute('ui.showMoreMenu');
            assert.equal(h.modal.open.callCount, 2);
            assert.equal(h.views.moreMenu.open.callCount, 1);
            assert.ok(commands.listHelpEntries().length >= 12);

            // Detach removes global keyup & blur listeners cleanly
            assert.equal(typeof detachDefaults, 'function');
            detachDefaults();
        });
    });
})(window);
