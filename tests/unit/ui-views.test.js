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
    const UI = global.Lyricsync.UI;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    function makeMockAudio() {
        const bus = Core.createEventBus();
        let rate = 1.0;
        let playing = false;
        let curTime = 0;
        let dur = 60;
        return {
            on: bus.on,
            emit: bus.emit,
            getCurrentTime: function () { return curTime; },
            getDuration: function () { return dur; },
            setTimes: function (t, d) { curTime = t; dur = d; },
            seekTo: createSpy(function (t) { curTime = t; }),
            seekBy: createSpy(function (dt) { curTime = Math.max(0, curTime + dt); }),
            setVolume: createSpy(),
            togglePlay: createSpy(function () { playing = !playing; }),
            isPlaying: function () { return playing; },
            getPlaybackRate: function () { return rate; },
            setPlaybackRate: createSpy(function (r) { rate = r; }),
        };
    }

    describe('UI › Notifications & Modal (Isolated)', function () {
        it('NotificationService queues non-duplicate messages and supports immediate warnings', function () {
            const box = document.createElement('div');
            const svc = UI.createNotificationService(box);

            svc.info('First message', 5000);
            svc.info('Queued', 5000);
            svc.info('Queued', 5000); // deduped consecutive queue entry
            assert.equal(box.textContent, 'First message');
            assert.equal(box.style.display, 'block');

            svc.warn('Urgent warning', 5000);
            assert.equal(box.textContent, 'Urgent warning');
            assert.equal(box.style.backgroundColor, 'rgb(131, 13, 13)');
            svc.destroy();
            assert.equal(box.style.display, 'none');
        });

        it('ModalService opens with text or builder, calls onClose, closes on backdrop/button click, and restores focus', function () {
            const backdrop = document.createElement('div');
            backdrop.className = 'hidden';
            const title = document.createElement('h3');
            const body = document.createElement('div');
            const closeBtn = document.createElement('button');
            const onCloseSpy = createSpy();

            const modal = UI.createModalService({
                backdrop: backdrop,
                title: title,
                body: body,
                closeButton: closeBtn,
                onClose: onCloseSpy,
            });

            assert.equal(modal.isOpen(), false);
            modal.close(); // idempotent when closed
            assert.equal(onCloseSpy.callCount, 0);

            modal.open('Test Title', 'Hello modal');
            assert.equal(modal.isOpen(), true);
            assert.equal(title.textContent, 'Test Title');
            assert.equal(body.textContent, 'Hello modal');

            backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            assert.equal(modal.isOpen(), false);
            assert.equal(onCloseSpy.callCount, 1);

            modal.open('Builder', function (b) {
                const p = document.createElement('p');
                p.textContent = 'Custom';
                b.appendChild(p);
            });
            assert.equal(body.querySelector('p').textContent, 'Custom');
            closeBtn.click();
            assert.equal(modal.isOpen(), false);
            assert.equal(onCloseSpy.callCount, 2);
            modal.destroy();
        });
    });

    describe('UI › NavView, LyricsView, UploadView, SongInfoView & OptionsView', function () {
        it('NavView switches active buttons/screens, toggles audioBar on step 4, and blips ready-hint', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const reqSpy = createSpy(function (step) { store.setStep(step); });
            const buttons = [1, 2, 3, 4, 5].map(function (n) {
                const b = document.createElement('button');
                b.dataset.fullLabel = 'Full ' + n;
                b.dataset.shortLabel = 'S' + n;
                return b;
            });
            const screens = [1, 2, 3, 4, 5].map(function () { return document.createElement('section'); });
            const audioBar = document.createElement('div');

            const nav = UI.createNavView({
                buttons: buttons,
                screens: screens,
                audioBar: audioBar,
                store: store,
                onStepRequest: reqSpy,
            });

            assert.ok(buttons[0].classList.contains('active'));
            assert.ok(audioBar.classList.contains('hidden'));

            nav.blipStep(2);
            assert.ok(buttons[1].classList.contains('ready-hint'));
            buttons[3].click();
            assert.equal(reqSpy.lastArgs[0], 4);
            assert.equal(audioBar.classList.contains('hidden'), false);
            assert.equal(buttons[1].classList.contains('ready-hint'), false, 'Step change clears blips');

            nav.destroy();
        });

        it('LyricsView handles typing, cleanup buttons, paste LRC auto-import, and file drop', async function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const notif = { info: createSpy(), warn: createSpy() };
            const firstSpy = createSpy();

            const textarea = document.createElement('textarea');
            const importInput = document.createElement('input');
            importInput.type = 'file';
            const importBtn = document.createElement('button');
            const cleanBlankBtn = document.createElement('button');
            const stripSectionsBtn = document.createElement('button');

            const view = UI.createLyricsView({
                textarea: textarea,
                importInput: importInput,
                importBtn: importBtn,
                cleanBlankBtn: cleanBlankBtn,
                stripSectionsBtn: stripSectionsBtn,
                store: store,
                lrc: LRC,
                formats: formats,
                download: global.Lyricsync.Services.Download,
                notifications: notif,
                onFirstInput: firstSpy,
            });

            textarea.value = '[Chorus]\nLine A\n\nLine B';
            textarea.dispatchEvent(new Event('input'));
            assert.equal(firstSpy.callCount, 1);
            assert.equal(store.getState().rawLyricsText, '[Chorus]\nLine A\n\nLine B');

            stripSectionsBtn.click();
            assert.notIncludes(textarea.value, '[Chorus]');
            cleanBlankBtn.click();
            assert.equal(textarea.value, 'Line A\nLine B');

            // Paste LRC triggers auto-import
            const pasteEvt = new Event('paste', { cancelable: true });
            pasteEvt.clipboardData = { getData: function () { return '[00:01.00]Pasted 1\n[00:03.00]Pasted 2'; } };
            textarea.dispatchEvent(pasteEvt);
            assert.equal(store.getState().lines.length, 2);
            assert.equal(store.getState().lines[0].time, 1);

            // Drag-over visual state + drop file
            textarea.dispatchEvent(new Event('dragover', { cancelable: true }));
            assert.ok(textarea.classList.contains('drag-over'));
            const dropEvt = new Event('drop', { cancelable: true });
            dropEvt.dataTransfer = { files: [new File(['Plain dropped'], 'lyrics.txt', { type: 'text/plain' })] };
            textarea.dispatchEvent(dropEvt);
            await U.sleep(30);
            assert.equal(textarea.classList.contains('drag-over'), false);
            assert.equal(store.getState().rawLyricsText, 'Plain dropped');

            view.destroy();
        });

        it('UploadView shows loaded filename, embedded lyrics prompt, and drag/drop handling', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const onFile = createSpy();
            const onImport = createSpy();
            const onFormats = createSpy();

            const container = document.createElement('div');
            const fileSelector = document.createElement('input');
            fileSelector.type = 'file';
            const loadedStatusEl = document.createElement('div');
            loadedStatusEl.className = 'hidden';
            const embeddedPromptEl = document.createElement('div');
            embeddedPromptEl.className = 'hidden';
            const importEmbeddedBtn = document.createElement('button');
            const formatsHelpBtn = document.createElement('button');

            const view = UI.createUploadView({
                container: container,
                fileSelector: fileSelector,
                loadedStatusEl: loadedStatusEl,
                embeddedPromptEl: embeddedPromptEl,
                importEmbeddedBtn: importEmbeddedBtn,
                formatsHelpBtn: formatsHelpBtn,
                store: store,
                onFileSelected: onFile,
                onShowSupportedFormats: onFormats,
                onImportEmbeddedLyrics: onImport,
            });

            formatsHelpBtn.click();
            assert.equal(onFormats.callCount, 1);

            const f = new File(['x'], 'demo.mp3', { type: 'audio/mpeg' });
            store.setAudioFile(f);
            assert.ok(fileSelector.classList.contains('has-file'));
            assert.includes(loadedStatusEl.textContent, 'demo.mp3');

            view.offerEmbeddedLyrics({ type: 'plain', text: 'Embedded!' });
            assert.equal(embeddedPromptEl.classList.contains('hidden'), false);
            importEmbeddedBtn.click();
            assert.equal(onImport.callCount, 1);
            assert.equal(embeddedPromptEl.classList.contains('hidden'), true);

            const dropEvt = new Event('drop', { cancelable: true });
            dropEvt.dataTransfer = { files: [f] };
            container.dispatchEvent(dropEvt);
            assert.equal(onFile.callCount, 1);

            store.setAudioFile(null);
            assert.ok(loadedStatusEl.classList.contains('hidden'));
            view.destroy();
        });

        it('SongInfoView syncs inputs bidirectionally, highlights missing fields, and submits cleanly', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const onSubmit = createSpy();
            const onOptions = createSpy();

            const form = document.createElement('form');
            const titleInput = document.createElement('input');
            const artistInput = document.createElement('input');
            const albumInput = document.createElement('input');
            const offsetSelect = document.createElement('select');
            ['0', '0.150', '0.250'].forEach(function (v) {
                const opt = document.createElement('option');
                opt.value = v;
                offsetSelect.appendChild(opt);
            });
            offsetSelect.value = '0.150';
            const openOptionsBtn = document.createElement('button');

            const view = UI.createSongInfoView({
                form: form,
                titleInput: titleInput,
                artistInput: artistInput,
                albumInput: albumInput,
                offsetSelect: offsetSelect,
                openOptionsBtn: openOptionsBtn,
                store: store,
                onSubmit: onSubmit,
                onOpenOptions: onOptions,
            });

            view.highlightMissingRequired();
            assert.ok(titleInput.classList.contains('field-warning'));

            titleInput.value = 'Song A';
            titleInput.dispatchEvent(new Event('input'));
            view.highlightMissingRequired();
            assert.ok(artistInput.classList.contains('field-warning'));

            store.setMeta({ artist: 'Autofilled Artist', album: 'Alb' });
            assert.equal(artistInput.value, 'Autofilled Artist');
            assert.equal(albumInput.value, 'Alb');

            offsetSelect.value = '0.250';
            offsetSelect.dispatchEvent(new Event('change'));
            assert.equal(store.getState().timeOffset, 0.25);

            form.dispatchEvent(new Event('submit', { cancelable: true }));
            openOptionsBtn.click();
            assert.equal(onSubmit.callCount, 1);
            assert.equal(onOptions.callCount, 1);
            view.destroy();
        });

        it('OptionsView toggles all 6 options, reflects mutual exclusion, and fires batch shift callbacks', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const onBack = createSpy();
            const onClearDraft = createSpy();
            const onBatchShift = createSpy();

            function cb() {
                const el = document.createElement('input');
                el.type = 'checkbox';
                return el;
            }
            const optWordByWord = cb();
            const optDualLanguage = cb();
            const optHoldToSync = cb();
            const optAutoClearLater = cb();
            const optShowWaveform = cb();
            const optDraftAutoSave = cb();
            const offsetSelect = document.createElement('select');
            ['0', '0.150', '0.300'].forEach(function (v) {
                const o = document.createElement('option');
                o.value = v;
                offsetSelect.appendChild(o);
            });
            const backBtn = document.createElement('button');
            const clearDraftBtn = document.createElement('button');
            const batchShiftInput = document.createElement('input');
            batchShiftInput.value = '0.4';
            const batchShiftApplyBtn = document.createElement('button');
            const batchShiftMinusBtn = document.createElement('button');
            const batchShiftPlusBtn = document.createElement('button');

            const view = UI.createOptionsView({
                backBtn: backBtn,
                optWordByWord: optWordByWord,
                optDualLanguage: optDualLanguage,
                optHoldToSync: optHoldToSync,
                optAutoClearLater: optAutoClearLater,
                optShowWaveform: optShowWaveform,
                optDraftAutoSave: optDraftAutoSave,
                offsetSelect: offsetSelect,
                clearDraftBtn: clearDraftBtn,
                batchShiftInput: batchShiftInput,
                batchShiftApplyBtn: batchShiftApplyBtn,
                batchShiftMinusBtn: batchShiftMinusBtn,
                batchShiftPlusBtn: batchShiftPlusBtn,
                store: store,
                onBack: onBack,
                onClearDraft: onClearDraft,
                onBatchShift: onBatchShift,
            });

            optWordByWord.checked = true;
            optWordByWord.dispatchEvent(new Event('change'));
            assert.equal(store.getState().options.wordByWord, true);

            optHoldToSync.checked = true;
            optHoldToSync.dispatchEvent(new Event('change'));
            assert.equal(optWordByWord.checked, false, 'Mutual exclusion reflected back to checkbox');

            optDualLanguage.checked = true;
            optDualLanguage.dispatchEvent(new Event('change'));
            optAutoClearLater.checked = false;
            optAutoClearLater.dispatchEvent(new Event('change'));
            optShowWaveform.checked = false;
            optShowWaveform.dispatchEvent(new Event('change'));
            optDraftAutoSave.checked = false;
            optDraftAutoSave.dispatchEvent(new Event('change'));

            batchShiftApplyBtn.click();
            assert.equal(onBatchShift.lastArgs[0], 0.4);
            batchShiftMinusBtn.click();
            assert.equal(onBatchShift.lastArgs[0], -0.1);
            batchShiftPlusBtn.click();
            assert.equal(onBatchShift.lastArgs[0], 0.1);
            clearDraftBtn.click();
            backBtn.click();
            assert.equal(onClearDraft.callCount, 1);
            assert.equal(onBack.callCount, 1);
            view.destroy();
        });
    });

    describe('UI › SyncTableView, WaveformView, PlayerBarView, MoreMenuView, KaraokeView & AutoSyncView', function () {
        it('SyncTableView patches only affected <tr> nodes and handles active modes banner', function () {
            const table = document.createElement('table');
            const tbody = document.createElement('tbody');
            table.appendChild(tbody);
            const banner = document.createElement('div');
            banner.className = 'hidden';

            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const audio = makeMockAudio();

            store.setRawLyrics('Row 0\nRow 1\nRow 2\nRow 3');
            store.reconcileFromRawLyrics();
            store.setStep(4);

            const view = UI.createSyncTableView({
                tbody: tbody,
                modesBanner: banner,
                store: store,
                audio: audio,
                lrc: LRC,
            });
            view.renderFull();

            const origRow0 = tbody.children[0];
            const origRow2 = tbody.children[2];
            const origRow3 = tbody.children[3];

            store.setLineTime(1, 5.25, 60);
            assert.equal(tbody.children[0], origRow0, 'Untouched Row 0 DOM node preserved');
            assert.equal(tbody.children[3], origRow3, 'Untouched Row 3 DOM node preserved');
            assert.equal(tbody.children[1].querySelector('.tableTimeColumns').textContent, '00:05.25');

            store.toggleFlagLine(2);
            assert.equal(tbody.children[0], origRow0);
            assert.notEqual(tbody.children[2], origRow2);
            assert.ok(tbody.children[2].querySelector('.flagBadge'));

            store.setOption('dualLanguage', true);
            assert.equal(banner.classList.contains('hidden'), false);
            assert.includes(banner.textContent, 'Dual-Language');

            // Delegated Word-by-Word <button class="wordChip"> renders visible word timestamps & live word highlight
            store.setOption('wordByWord', true);
            assert.ok(banner.querySelectorAll('.alphaTag').length >= 2, 'Active modes banner shows ALPHA badges');
            const chips = tbody.querySelectorAll('button.wordChip');
            assert.equal(chips.length, 2, 'Accessible button word chips rendered');
            assert.ok(chips[0].querySelector('.wordChipTime'), 'Word timestamp element rendered on selected line');
            chips[1].click();
            assert.equal(store.getState().selectedWordIndex, 1);

            store.syncWord(3.15, 60);
            store.selectLine(0);
            audio.emit('tick', { currentTime: 3.1, duration: 60 });
            const playingChip = tbody.querySelector('.wordChip.is-word-playing');
            assert.ok(playingChip, 'Playing word chip highlighted during Word-by-Word playback');

            // Non-selected playing row ALSO previews word-by-word as playback moves to row 1!
            store.selectLine(1);
            store.syncWord(8.15, 60);
            store.syncWord(9.15, 60);
            store.selectLine(0); // Row 0 is selected; Row 1 is NOT selected
            audio.emit('tick', { currentTime: 9.2, duration: 60 });
            const row1WordSpans = tbody.querySelectorAll('tr[data-index="1"] .tableWordSpan');
            assert.equal(row1WordSpans.length, 2, 'Non-selected playing row renders inline word-by-word spans');
            assert.ok(row1WordSpans[0].classList.contains('is-word-sung'), 'Row 1 word 0 marked sung');
            assert.ok(row1WordSpans[1].classList.contains('is-word-playing'), 'Row 1 word 1 marked playing');

            // Moving playback back to row 0 restores plain text on row 1
            audio.emit('tick', { currentTime: 3.1, duration: 60 });
            assert.equal(tbody.querySelectorAll('tr[data-index="1"] .tableWordSpan').length, 0);
            view.destroy();
        });

        it('WaveformView toggles visibility, draws peaks + markers on canvas, and seeks on pointerdown', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('L1');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 10, 60);
            store.setStep(4);

            const audio = makeMockAudio();
            const container = document.createElement('div');
            container.style.width = '600px';
            container.style.height = '54px';
            container.className = 'hidden';
            const canvas = document.createElement('canvas');
            container.appendChild(canvas);
            document.body.appendChild(container);

            try {
                const view = UI.createWaveformView({
                    container: container,
                    canvas: canvas,
                    store: store,
                    audio: audio,
                    lrc: LRC,
                });
                assert.ok(container.classList.contains('hidden'), 'Hidden until peaks arrive');

                // Plain Float32Array fallback renders cleanly
                view.setPeaks(new Float32Array([0.1, 0.5, 0.9, 0.4]));
                assert.equal(container.classList.contains('hidden'), false);

                // Multi-band Spotify Mix / Rekordbox 3-band unipolar polygon + exact flat overlap colors
                const multiPeaks = new Float32Array(40).fill(0.95);
                multiPeaks.bands = {
                    low: new Float32Array(40).fill(0.95),  // Cobalt blue (#1D44B8) at top
                    mid: new Float32Array(40).fill(0.65),  // Dark burnt brown (#784118) overlap with low
                    high: new Float32Array(40).fill(0.35), // Warm cream (#EFE4D1) base overlap of all 3
                };
                view.setPeaks(multiPeaks);
                audio.emit('tick', { currentTime: 0, duration: 60 });

                // Sample exact flat colors vertically at canvas midpoint (unplayed veil is OFF at t=0)
                const ctx = canvas.getContext('2d');
                const dpr = canvas.width / 600;
                const midX = Math.floor(300 * dpr);
                function sampleHex(yCss) {
                    const p = ctx.getImageData(midX, Math.floor(yCss * dpr), 1, 1).data;
                    return (
                        '#' +
                        [p[0], p[1], p[2]]
                            .map(function (c) { return c.toString(16).padStart(2, '0'); })
                            .join('')
                            .toUpperCase()
                    );
                }
                // height = 54, baseline = 54, maxH = 51:
                // y=1 (above 0.95*51=48.45 -> top=5.55): #121212 background
                // y=10 (between low top 5.55 and mid top 20.85): #1D44B8 cobalt blue
                // y=28 (between mid top 20.85 and high top 36.15): #784118 burnt brown
                // y=46 (between high top 36.15 and baseline 54): #EFE4D1 warm cream
                assert.equal(sampleHex(1), '#121212', 'Flat #121212 dark background');
                assert.equal(sampleHex(10), '#1D44B8', 'Top-most low peak renders cobalt blue');
                assert.equal(sampleHex(28), '#784118', 'Lows + mids overlap renders dark burnt brown');
                assert.equal(sampleHex(46), '#EFE4D1', 'All-3-bands base overlap renders warm cream');

                // Verify top-most mid (#CE7E2C) and top-most high (#E8F4FA) spikes too
                view.setPeaks({
                    peaks: new Float32Array(20).fill(0.95),
                    low: new Float32Array(20).fill(0.25),
                    mid: new Float32Array(20).fill(0.95),
                    high: new Float32Array(20).fill(0.25),
                });
                assert.equal(sampleHex(10), '#CE7E2C', 'Top-most mid peak renders warm amber-orange');

                view.setPeaks({
                    peaks: new Float32Array(20).fill(0.95),
                    low: new Float32Array(20).fill(0.25),
                    mid: new Float32Array(20).fill(0.25),
                    high: new Float32Array(20).fill(0.95),
                });
                assert.equal(sampleHex(10), '#E8F4FA', 'Top-most high spike renders crisp ice-white');

                audio.emit('tick', { currentTime: 15, duration: 60 });
                const rect = canvas.getBoundingClientRect();
                canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + rect.width * 0.75, bubbles: true }));
                canvas.dispatchEvent(new PointerEvent('pointerleave'));
                canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: rect.left + rect.width / 2 }));
                assert.equal(audio.seekTo.callCount, 1);

                store.setOption('showWaveform', false);
                assert.ok(container.classList.contains('hidden'));
                view.destroy();
            } finally {
                document.body.removeChild(container);
            }
        });

        it('PlayerBarView updates sync label across modes, handles scrubber pointercancel & Hold-to-Sync pointer events', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('One two');
            store.reconcileFromRawLyrics();
            const audio = makeMockAudio();
            const executed = [];
            const commands = { execute: function (id) { executed.push(id); } };

            const scrubber = document.createElement('input');
            scrubber.type = 'range';
            scrubber.max = '1000';
            const timeDisplay = document.createElement('span');
            const syncButton = document.createElement('button');
            const autoSyncButton = document.createElement('button');
            const backwardButton = document.createElement('button');
            const playButton = document.createElement('button');
            const forwardButton = document.createElement('button');
            const hintsButton = document.createElement('button');
            const volumeSlider = document.createElement('input');
            volumeSlider.type = 'range';
            const generateFileButton = document.createElement('button');
            const moreExportButton = document.createElement('button');

            const view = UI.createPlayerBarView({
                scrubber: scrubber,
                timeDisplay: timeDisplay,
                syncButton: syncButton,
                autoSyncButton: autoSyncButton,
                backwardButton: backwardButton,
                playButton: playButton,
                forwardButton: forwardButton,
                hintsButton: hintsButton,
                volumeSlider: volumeSlider,
                generateFileButton: generateFileButton,
                moreExportButton: moreExportButton,
                store: store,
                audio: audio,
                lrc: LRC,
                commands: commands,
            });

            assert.equal(syncButton.textContent, 'Sync Line');
            assert.equal(generateFileButton.textContent, 'Generate File');
            assert.equal(generateFileButton.classList.contains('is-enhanced-lrc'), false);

            store.setOption('wordByWord', true);
            assert.equal(syncButton.textContent, 'Sync Word');
            assert.equal(generateFileButton.classList.contains('is-enhanced-lrc'), false, 'Remains standard until word timing is used');

            store.syncWord(1.5, 60);
            assert.equal(generateFileButton.classList.contains('is-enhanced-lrc'), true, 'Turns into Enhanced LRC button once word sync is used');
            assert.includes(generateFileButton.textContent, 'Generate Enhanced LRC');
            assert.ok(generateFileButton.querySelector('.alphaTag'), 'Displays ALPHA badge on Enhanced LRC button');

            store.setOption('wordByWord', false);
            assert.equal(generateFileButton.classList.contains('is-enhanced-lrc'), false, 'Reverts to Generate File when word timings are cleared');
            assert.equal(generateFileButton.textContent, 'Generate File');

            store.setOption('holdToSync', true);
            assert.equal(syncButton.textContent, 'Hold Sync');

            syncButton.dispatchEvent(new PointerEvent('pointerdown', { button: 0 }));
            global.dispatchEvent(new PointerEvent('pointercancel'));
            assert.includes(executed, 'sync.holdStart');
            assert.includes(executed, 'sync.holdEnd');

            audio.emit('tick', { currentTime: 30, duration: 60, loading: false });
            assert.equal(scrubber.value, '500');
            assert.equal(timeDisplay.textContent, '0:30 / 1:00');
            audio.emit('playstate', { playing: true });
            assert.equal(playButton.textContent, 'Pause');

            // Scrubber pointerdown -> input -> pointercancel seeks properly
            scrubber.dispatchEvent(new PointerEvent('pointerdown'));
            scrubber.value = '250';
            scrubber.dispatchEvent(new Event('input'));
            global.dispatchEvent(new PointerEvent('pointercancel'));
            assert.approx(audio.seekTo.lastArgs[0], 15);

            playButton.click();
            backwardButton.click();
            forwardButton.click();
            hintsButton.click();
            generateFileButton.click();
            moreExportButton.click();
            autoSyncButton.click();
            assert.includes(executed, 'ui.showMoreMenu');
            assert.includes(executed, 'ui.openAutoSync');
            view.destroy();
        });

        it('MoreMenuView renders formats (zero embed lyrics), opens preview/copy, and changes speed', async function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Hello');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 1.5, 60);
            store.setMeta({ title: 'Song', artist: 'Band' });

            const audio = makeMockAudio();
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const notif = { info: createSpy(), warn: createSpy() };
            const onExport = createSpy();
            const onAutoSync = createSpy();
            const onKaraoke = createSpy();
            const onOptions = createSpy();
            const onInst = createSpy();
            const onShift = createSpy();

            const backdrop = document.createElement('div');
            const titleEl = document.createElement('h3');
            const bodyEl = document.createElement('div');
            const closeBtn = document.createElement('button');
            const modal = UI.createModalService({ backdrop: backdrop, title: titleEl, body: bodyEl, closeButton: closeBtn });

            const menu = UI.createMoreMenuView({
                modal: modal,
                store: store,
                audio: audio,
                formats: formats,
                lrc: LRC,
                download: { copyToClipboard: function () { return Promise.resolve(); } },
                notifications: notif,
                onExportFormat: onExport,
                onOpenAutoSync: onAutoSync,
                onOpenKaraoke: onKaraoke,
                onOpenOptions: onOptions,
                onInsertInstrumental: onInst,
                onBatchShift: onShift,
            });

            menu.open();
            assert.notIncludes(bodyEl.textContent.toLowerCase(), 'embed', 'Strictly NO embed lyrics option');
            assert.includes(bodyEl.textContent, 'Other Formats BETA');
            assert.includes(bodyEl.textContent, 'Auto Generate BETA');
            assert.includes(bodyEl.textContent, 'Alpha Features ALPHA');
            const sections = Array.from(bodyEl.querySelectorAll('.moreMenuSection'));
            assert.includes(
                sections[sections.length - 1].textContent,
                'Alpha Features',
                'Alpha Features placed at bottom of More menu'
            );

            // Click speed 1.25x
            const buttons = Array.from(bodyEl.querySelectorAll('button'));
            buttons.find(function (b) { return b.textContent === '1.25x'; }).click();
            assert.equal(audio.setPlaybackRate.lastArgs[0], 1.25);

            // Toggle Word-by-Word from Alpha Features section -> updates store & switches Preview to Enhanced
            buttons.find(function (b) { return b.textContent.indexOf('Word-by-Word Sync') !== -1; }).click();
            assert.equal(store.getState().options.wordByWord, true);
            store.syncWord(1.65, 60);
            const refreshedButtons = Array.from(bodyEl.querySelectorAll('button'));
            refreshedButtons.find(function (b) { return b.textContent.indexOf('Preview') !== -1; }).click();
            assert.includes(titleEl.textContent, 'Enhanced .lrc');
            assert.includes(bodyEl.querySelector('pre').textContent, '<00:01.50>Hello');

            // Turn Word-by-Word OFF -> reverts to Standard .lrc preview
            store.setOption('wordByWord', false);
            menu.open();
            const stdButtons = Array.from(bodyEl.querySelectorAll('button'));
            stdButtons.find(function (b) { return b.textContent.indexOf('Preview') !== -1; }).click();
            assert.includes(bodyEl.querySelector('pre').textContent, '[00:01.50]Hello');
            assert.notIncludes(bodyEl.querySelector('pre').textContent, '<00:01.50>');
            Array.from(bodyEl.querySelectorAll('button')).find(function (b) { return b.textContent === 'Copy to Clipboard'; }).click();
            await U.sleep(15);
            assert.includes(notif.info.lastArgs[0], 'Copied');
        });

        it('KaraokeView renders single, word-by-word, dual-language lines and flags active line', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.importParsedLrc(
                LRC.parseLrc(
                    '[ti:Hit]\n[ar:Star]\n[00:01.00]<00:01.00>Hello <00:02.00>world\n[00:01.00]Translation line\n[00:05.00]Next\n'
                )
            );

            const audio = makeMockAudio();
            audio.setTimes(2.2, 30);
            const notif = { info: createSpy(), warn: createSpy() };

            const overlay = document.createElement('div');
            overlay.className = 'hidden';
            const currentLineEl = document.createElement('div');
            const trackTitleEl = document.createElement('span');
            const view = UI.createKaraokeView({
                overlay: overlay,
                trackTitleEl: trackTitleEl,
                prevLineEl: document.createElement('div'),
                currentLineEl: currentLineEl,
                nextLineEl: document.createElement('div'),
                flagBtn: document.createElement('button'),
                closeBtn: document.createElement('button'),
                backBtn: document.createElement('button'),
                playBtn: document.createElement('button'),
                fwdBtn: document.createElement('button'),
                timeEl: document.createElement('span'),
                store: store,
                audio: audio,
                lrc: LRC,
                notifications: notif,
            });

            view.open();
            assert.equal(view.isOpen(), true);
            assert.includes(trackTitleEl.textContent, 'WORD-BY-WORD');
            // Even with Dual-Language paired lines at 00:01.00, primary line still renders word-by-word spans!
            const wordSpans = currentLineEl.querySelectorAll('.karaokeWord');
            assert.equal(wordSpans.length, 2, 'Word-by-word spans rendered in Karaoke Preview');
            assert.ok(wordSpans[0].classList.contains('is-sung'), 'First word marked sung at 2.2s');
            assert.ok(wordSpans[1].classList.contains('is-active'), 'Second word marked active at 2.2s');

            view.flagActiveLine();
            assert.deepEqual(store.getState().flaggedIndices, [0]);
            view.close();
            assert.equal(view.isOpen(), false);
            view.destroy();
        });

        it('AutoSyncView guards missing audio/lyrics, toggles language dropdown, and runs mocked alignment', async function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const audio = makeMockAudio();
            const notif = { info: createSpy(), warn: createSpy() };

            const backdrop = document.createElement('div');
            const titleEl = document.createElement('h3');
            const bodyEl = document.createElement('div');
            const closeBtn = document.createElement('button');
            const modal = UI.createModalService({ backdrop: backdrop, title: titleEl, body: bodyEl, closeButton: closeBtn });

            let busy = false;
            const fakeAutoSync = {
                MODELS: global.Lyricsync.Services.AutoSync.MODELS,
                LANGUAGES: global.Lyricsync.Services.AutoSync.LANGUAGES,
                isBusy: function () { return busy; },
                cancel: createSpy(function () { busy = false; }),
                run: createSpy(function (params) {
                    params.onProgress({ percent: 50, message: 'Halfway' });
                    return Promise.resolve({
                        lines: [{ text: 'Line 1', time: 2.0, endTime: 3.0, words: null }],
                        matchedLineCount: 1,
                        totalActiveLines: 1,
                        estimatedLineIndices: [],
                        recognizedTokenCount: 2,
                    });
                }),
            };

            const view = UI.createAutoSyncView({
                modal: modal,
                store: store,
                audio: audio,
                autoSync: fakeAutoSync,
                notifications: notif,
            });

            // Guard: no audio
            view.open();
            assert.includes(notif.warn.lastArgs[0], 'upload an audio file');

            // Guard: no lyrics
            store.setAudioFile(new File(['a'], 'a.wav', { type: 'audio/wav' }));
            view.open();
            assert.includes(notif.warn.lastArgs[0], 'enter lyrics');

            // Open modal, verify 3 tiers (Fast/Balanced/Accurate) with sizes, toggle Multilanguage, run
            store.setRawLyrics('Line 1');
            store.reconcileFromRawLyrics();
            view.open();

            const fastBtn = bodyEl.querySelector('#autoSyncTier_fast');
            const balBtn = bodyEl.querySelector('#autoSyncTier_balanced');
            const accBtn = bodyEl.querySelector('#autoSyncTier_accurate');
            assert.ok(fastBtn && balBtn && accBtn, 'All 3 tier buttons rendered');
            assert.includes(fastBtn.textContent, 'Fast');
            assert.includes(fastBtn.textContent, '~39 MB');
            assert.includes(balBtn.textContent, 'Balanced');
            assert.includes(balBtn.textContent, '~73 MB');
            assert.includes(accBtn.textContent, 'Accurate');
            assert.includes(accBtn.textContent, '~150 MB');
            assert.equal(balBtn.getAttribute('aria-pressed'), 'true', 'Balanced selected by default');
            assert.equal(bodyEl.querySelector('#autoSyncIsolateVocals').checked, false, 'Isolate vocals OFF by default');
            assert.includes(bodyEl.textContent, 'not recommended');
            assert.includes(bodyEl.textContent, 'Decreases accuracy for English');

            const multiCb = bodyEl.querySelector('#autoSyncMultilingualToggle');
            const langSel = bodyEl.querySelector('#autoSyncLangSelect');
            assert.equal(multiCb.checked, false);
            assert.ok(langSel.parentElement.classList.contains('hidden'), 'Language hidden when Multilanguage is OFF');

            accBtn.click();
            assert.equal(accBtn.getAttribute('aria-pressed'), 'true');
            multiCb.checked = true;
            multiCb.dispatchEvent(new Event('change'));
            assert.equal(langSel.parentElement.classList.contains('hidden'), false, 'Language visible when Multilanguage is ON');

            bodyEl.querySelector('#autoSyncStartBtn').click();
            await U.sleep(20);
            assert.equal(fakeAutoSync.run.lastArgs[0].modelId, 'onnx-community/whisper-small_timestamped');
            assert.equal(store.getState().lines[0].time, 2.0);
            assert.equal(modal.isOpen(), false);
        });
    });
})(window);
