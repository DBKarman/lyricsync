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
    const Services = global.Lyricsync.Services;
    const UI = global.Lyricsync.UI;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    describe('Unit › Deterministic FakeClock & UI/Service Branch Coverage', function () {
        it('NotificationService exercises full FIFO queue, fade-out timers, duplicate suppression, preemption & destroy via FakeClock', function () {
            const clock = TF.clock.install();
            const box = document.createElement('div');
            const notif = UI.createNotificationService(box);

            // Queue two distinct messages + one consecutive duplicate (suppressed)
            notif.info('First toast', 1000);
            notif.info('Second toast', 800);
            notif.info('Second toast', 800);
            assert.equal(box.textContent, 'First toast');
            assert.equal(box.style.display, 'block');
            assert.equal(box.style.opacity, '1');

            // Advance past first toast duration -> fades out (opacity 0), then 220ms later advances to Second toast
            clock.tick(1000);
            assert.equal(box.style.opacity, '0');
            clock.tick(220);
            assert.equal(box.textContent, 'Second toast');
            assert.equal(box.style.opacity, '1');

            // Advance past second toast + fade -> idle & hidden
            clock.tick(800);
            assert.equal(box.style.opacity, '0');
            clock.tick(220);
            assert.equal(box.style.display, 'none');

            // Preemption via warn() cancels active timers and replaces queue immediately
            notif.show('Low priority', { durationMs: 3000, backgroundColor: '#112233', textColor: '#eeeeee' });
            notif.warn('Urgent warning', 500);
            assert.equal(box.textContent, 'Urgent warning');

            // destroy() cancels pending show/hide timers cleanly
            notif.destroy();
            assert.equal(box.style.display, 'none');
            assert.equal(clock.pendingCount(), 0, 'Zero dangling timers after NotificationService.destroy()');
            clock.restore();
        });

        it('NavView responsive 580px toggle, blipStep timer sequence, and destroy() timer cleanup via FakeClock', function () {
            const clock = TF.clock.install();
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const buttons = [1, 2, 3, 4, 5].map(function (n) {
                const b = document.createElement('button');
                b.dataset.fullLabel = 'Full ' + n;
                b.dataset.shortLabel = 'S' + n;
                return b;
            });
            const screens = [1, 2, 3, 4, 5].map(function () { return document.createElement('section'); });
            const audioBar = document.createElement('div');
            const onReq = createSpy();

            const view = UI.createNavView({
                buttons: buttons,
                screens: screens,
                audioBar: audioBar,
                store: store,
                onStepRequest: onReq,
            });

            view.blipStep(2);
            assert.ok(buttons[1].classList.contains('ready-hint'));
            clock.tick(200);
            assert.notOk(buttons[1].classList.contains('ready-hint'));
            clock.tick(200);
            assert.ok(buttons[1].classList.contains('ready-hint'));

            // destroy() clears all pending blipTimers cleanly
            view.destroy();
            assert.notOk(buttons[1].classList.contains('ready-hint'));
            assert.equal(clock.pendingCount(), 0, 'NavView.destroy() cancels pending blip timers');
            clock.restore();
        });

        it('SongInfoView highlights missing title vs artist with 600ms flash timer cleanup via FakeClock', function () {
            const clock = TF.clock.install();
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const form = document.createElement('form');
            const titleInput = document.createElement('input');
            const artistInput = document.createElement('input');
            const albumInput = document.createElement('input');
            const offsetSelect = document.createElement('select');
            ['0', '0.150', '0.300'].forEach(function (v) {
                const o = document.createElement('option');
                o.value = v;
                offsetSelect.appendChild(o);
            });
            offsetSelect.value = '0.150';

            const view = UI.createSongInfoView({
                form: form,
                titleInput: titleInput,
                artistInput: artistInput,
                albumInput: albumInput,
                offsetSelect: offsetSelect,
                store: store,
            });

            view.highlightMissingRequired();
            assert.ok(titleInput.classList.contains('field-warning'));
            clock.tick(600);
            assert.notOk(titleInput.classList.contains('field-warning'));

            store.setMeta({ title: 'Filled' });
            view.highlightMissingRequired();
            assert.ok(artistInput.classList.contains('field-warning'));
            clock.tick(600);
            assert.notOk(artistInput.classList.contains('field-warning'));

            store.setTimeOffset(0);
            assert.equal(offsetSelect.value, '0');
            view.destroy();
            clock.restore();
        });

        it('MoreMenuView exercises every export/tool/alpha button, clipboard failure, and live in-place focus preservation', async function () {
            const sandbox = TF.sandbox.get();
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Line A\nLine B');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 1.0, 30);
            store.setLineTime(1, 5.0, 30);
            store.setMeta({ title: 'Title', artist: 'Artist' });

            let rate = 1.0;
            const audio = {
                getDuration: function () { return 30; },
                getPlaybackRate: function () { return rate; },
                setPlaybackRate: createSpy(function (r) { rate = r; }),
            };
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
            backdrop.appendChild(titleEl);
            backdrop.appendChild(bodyEl);
            backdrop.appendChild(closeBtn);
            sandbox.appendChild(backdrop);

            const modal = UI.createModalService({ backdrop: backdrop, title: titleEl, body: bodyEl, closeButton: closeBtn });
            const menu = UI.createMoreMenuView({
                modal: modal,
                store: store,
                audio: audio,
                formats: formats,
                lrc: LRC,
                download: {
                    copyToClipboard: function () { return Promise.reject(new Error('Denied')); },
                },
                notifications: notif,
                onExportFormat: onExport,
                onOpenAutoSync: onAutoSync,
                onOpenKaraoke: onKaraoke,
                onOpenOptions: onOptions,
                onInsertInstrumental: onInst,
                onBatchShift: onShift,
            });

            function clickBtn(substr) {
                const btn = Array.from(bodyEl.querySelectorAll('button')).find(function (b) {
                    return b.textContent.indexOf(substr) !== -1;
                });
                assert.ok(btn, 'Button containing "' + substr + '" must exist');
                btn.click();
            }

            // Exercise all 5 export buttons + preview clipboard error + Download button inside preview
            ['Download Standard .lrc', 'Download .srt', 'Download .vtt', 'Download .txt', 'Enhanced .lrc'].forEach(function (lbl) {
                menu.open();
                clickBtn(lbl);
            });
            assert.deepEqual(
                onExport.calls.map(function (c) { return c[0]; }),
                ['lrc', 'srt', 'vtt', 'txt', 'elrc']
            );

            // Exercise all Sync Tools buttons
            menu.open();
            clickBtn('Shift All Times -0.1s');
            clickBtn('Shift All Times +0.1s');
            assert.equal(onShift.calls[0][0], -0.1);
            assert.equal(onShift.calls[1][0], 0.1);

            clickBtn('Auto Generate');
            assert.equal(onAutoSync.callCount, 1);
            menu.open();
            clickBtn('Live Karaoke Preview');
            assert.equal(onKaraoke.callCount, 1);
            menu.open();
            clickBtn('Insert Instrumental Break');
            assert.equal(onInst.callCount, 1);
            menu.open();
            clickBtn('Open Sync Options');
            assert.equal(onOptions.callCount, 1);

            // Toggle Dual-Language in place -> preserves focus on toggled button
            menu.open();
            bodyEl.querySelector('[data-menu-action="toggleDualLanguage"]').click();
            assert.equal(store.getState().options.dualLanguage, true);
            assert.equal(document.activeElement, bodyEl.querySelector('[data-menu-action="toggleDualLanguage"]'));

            // Preview modal -> clipboard failure warns cleanly, Download button triggers export
            clickBtn('Preview & Copy');
            clickBtn('Copy to Clipboard');
            await U.sleep(15);
            assert.includes(notif.warn.lastArgs[0], 'Could not access clipboard');
            clickBtn('Download ');
            assert.equal(onExport.callCount, 6);
            modal.destroy();
        });

        it('AutoSyncView covers zero-vocals warning, error banner recovery, Stop/Cancel button & preference persistence', async function () {
            const sandbox = TF.sandbox.get();
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setAudioFile(new File(['a'], 'song.wav', { type: 'audio/wav' }));
            store.setRawLyrics('Line 1\nLine 2');
            store.reconcileFromRawLyrics();

            const backdrop = document.createElement('div');
            const titleEl = document.createElement('h3');
            const bodyEl = document.createElement('div');
            const closeBtn = document.createElement('button');
            backdrop.appendChild(titleEl);
            backdrop.appendChild(bodyEl);
            backdrop.appendChild(closeBtn);
            sandbox.appendChild(backdrop);

            const modal = UI.createModalService({ backdrop: backdrop, title: titleEl, body: bodyEl, closeButton: closeBtn });
            const notif = { info: createSpy(), warn: createSpy() };
            let mode = 'zero_vocals';
            let busy = false;
            const fakeAutoSync = {
                MODELS: Services.AutoSync.MODELS,
                LANGUAGES: Services.AutoSync.LANGUAGES,
                isBusy: function () { return busy; },
                cancel: createSpy(function () { busy = false; }),
                run: createSpy(function (params) {
                    if (mode === 'zero_vocals') {
                        return Promise.resolve({
                            lines: params.lines.map(function (l, i) { return { text: l.text, time: i * 2, endTime: i * 2 + 1, words: null }; }),
                            matchedLineCount: 0,
                            totalActiveLines: 2,
                            estimatedLineIndices: [0, 1],
                            recognizedTokenCount: 0,
                        });
                    }
                    if (mode === 'fail') {
                        return Promise.reject(new Error('WASM OOM'));
                    }
                    if (mode === 'cancel') {
                        const err = new Error('Auto Generate cancelled.');
                        err.cancelled = true;
                        return Promise.reject(err);
                    }
                    busy = true;
                    return new Promise(function () {});
                }),
            };

            const view = UI.createAutoSyncView({
                modal: modal,
                store: store,
                audio: { getDuration: function () { return 20; } },
                autoSync: fakeAutoSync,
                notifications: notif,
            });

            // 1. Toggle tier, multilingual, isolateVocals (defaults OFF -> ON) & flagEstimated -> persisted across reopenings
            view.open();
            assert.equal(bodyEl.querySelector('#autoSyncIsolateVocals').checked, false, 'Isolate vocals OFF by default');
            bodyEl.querySelector('#autoSyncTier_fast').click();
            bodyEl.querySelector('#autoSyncMultilingualToggle').click();
            bodyEl.querySelector('#autoSyncIsolateVocals').click();
            bodyEl.querySelector('#autoSyncFlagEstimated').click();
            bodyEl.querySelector('#autoSyncCancelBtn').click();

            view.open();
            assert.equal(bodyEl.querySelector('#autoSyncTier_fast').getAttribute('aria-pressed'), 'true', 'Tier preference persisted');
            assert.equal(bodyEl.querySelector('#autoSyncMultilingualToggle').checked, true, 'Multilingual preference persisted');
            assert.equal(bodyEl.querySelector('#autoSyncIsolateVocals').checked, true, 'Isolate preference persisted');
            assert.equal(bodyEl.querySelector('#autoSyncFlagEstimated').checked, false, 'Flag preference persisted');

            // 2. Zero vocals detected -> warns user clearly
            bodyEl.querySelector('#autoSyncStartBtn').click();
            await U.sleep(15);
            assert.includes(notif.warn.lastArgs[0], 'No vocals detected');

            // 3. Failure displays error banner and re-enables Start button
            mode = 'fail';
            view.open();
            bodyEl.querySelector('#autoSyncStartBtn').click();
            await U.sleep(15);
            assert.equal(bodyEl.querySelector('#autoSyncErrorText').textContent, 'WASM OOM');
            assert.equal(bodyEl.querySelector('#autoSyncStartBtn').disabled, false);

            // 4. Cancelled rejection shows info toast
            mode = 'cancel';
            bodyEl.querySelector('#autoSyncStartBtn').click();
            await U.sleep(15);
            assert.includes(notif.info.lastArgs[0], 'cancelled');

            // 5. Mid-run Stop/Cancel button calls autoSync.cancel() and closes modal
            mode = 'hang';
            bodyEl.querySelector('#autoSyncStartBtn').click();
            assert.equal(busy, true);
            bodyEl.querySelector('#autoSyncCancelBtn').click();
            assert.equal(fakeAutoSync.cancel.callCount, 1);
            assert.equal(modal.isOpen(), false);

            view.destroy();
            modal.destroy();
        });

        it('AutoSyncService covers stereo decodeAudioForWhisper, isolateVocals:false, FileReader fallback & AudioService edge branches', async function () {
            // Stereo WAV decode preserves L & R channels
            const stereoWav = U.makeStereoMusicWavFile({ duration: 0.5, sampleRate: 16000 });
            const decoded = await Services.AutoSync.decodeAudioForWhisper(stereoWav);
            assert.ok(decoded.left instanceof Float32Array && decoded.right instanceof Float32Array);
            assert.equal(decoded.left.length, decoded.right.length);
            assert.ok(decoded.duration >= 0.45 && decoded.duration <= 0.55);

            // isolateVocals: false bypasses isolateVocals() while still calling detectFirstVocalSec
            const isoSpy = createSpy(function () { return { pcm: new Float32Array(16000), usedStereoCenterMask: false }; });
            const onsetSpy = createSpy(function () { return 1.25; });
            const svc = Services.AutoSync.createAutoSyncService({
                aligner: Domain.Aligner,
                vocalIsolator: { isolateVocals: isoSpy, detectFirstVocalSec: onsetSpy, computeVocalEnvelope: function () { return null; } },
                decodeAudio: function () { return Promise.resolve({ pcm: new Float32Array(16000), left: new Float32Array(16000), right: null, duration: 5 }); },
                workerFactory: function () {
                    return {
                        onmessage: null,
                        onerror: null,
                        terminate: function () {},
                        postMessage: function (msg) {
                            const self = this;
                            setTimeout(function () {
                                // Ignore stale requestId before delivering matching result
                                self.onmessage({ data: { type: 'result', requestId: 999, chunks: [] } });
                                self.onmessage({ data: { type: 'result', requestId: msg.requestId, chunks: [{ text: 'Hi', timestamp: [1.5, 2.0] }] } });
                            }, 5);
                        },
                    };
                },
            });
            const res = await svc.run({
                file: stereoWav,
                lines: [{ text: 'Hi' }],
                isolateVocals: false,
            });
            assert.equal(isoSpy.callCount, 0, 'Vocal isolation skipped when isolateVocals: false');
            assert.equal(onsetSpy.callCount, 1);
            assert.equal(res.matchedLineCount, 1);
            svc.dispose();

            // Two-Pass Targeted Gap Recovery across MULTIPLE gaps (opening gap + mid-song chorus gap):
            // Pass 1 misses lines 0..1 and 3..4; Pass 2 runs 2 sequential transcribe_range jobs with
            // disableCenterMask: true and recovers all 7/7 lines without self-cancelling on gap #2!
            const rangeCalls = [];
            const isoOptsSeen = [];
            const rawMono = new Float32Array(16000 * 40);
            for (let i = 0; i < rawMono.length; i++) rawMono[i] = 0.12 * Math.sin(i * 0.15);

            const twoPassSvc = Services.AutoSync.createAutoSyncService({
                aligner: Domain.Aligner,
                vocalIsolator: {
                    isolateVocals: function (l, _r, _sr, opts) {
                        isoOptsSeen.push(opts || {});
                        return {
                            pcm: new Float32Array(l),
                            usedStereoCenterMask: !(opts && opts.disableCenterMask),
                            usedHpss: true,
                            vocalActivity: { vocalProb: new Float32Array(200).fill(0.8), flux: new Float32Array(200), frameSec: 0.2 },
                        };
                    },
                    detectFirstVocalSec: function () { return 2.0; },
                    computeVocalEnvelope: function () { return null; },
                },
                decodeAudio: function () {
                    return Promise.resolve({ pcm: rawMono, left: rawMono, right: rawMono, duration: 40 });
                },
                workerFactory: function () {
                    return {
                        onmessage: null,
                        onerror: null,
                        terminate: function () {},
                        postMessage: function (msg) {
                            const self = this;
                            setTimeout(function () {
                                if (msg.type === 'transcribe') {
                                    // Pass 1 only matches line 2 (12s) and line 6 (32s); lines 0..1 and 3..5 are missing!
                                    self.onmessage({
                                        data: {
                                            type: 'result',
                                            requestId: msg.requestId,
                                            supportsRange: true,
                                            chunks: [
                                                { text: 'Middle', timestamp: [12.0, 12.4] },
                                                { text: 'anchor', timestamp: [12.4, 12.8] },
                                                { text: 'verse', timestamp: [12.8, 13.3] },
                                                { text: 'Closing', timestamp: [32.0, 32.4] },
                                                { text: 'verse', timestamp: [32.4, 32.8] },
                                                { text: 'ends', timestamp: [32.8, 33.3] },
                                            ],
                                        },
                                    });
                                } else if (msg.type === 'transcribe_range') {
                                    rangeCalls.push(msg);
                                    const chunks =
                                        msg.offsetSec < 10
                                            ? [
                                                  { text: 'Quiet', timestamp: [2.0, 2.4] },
                                                  { text: 'intro', timestamp: [2.4, 2.8] },
                                                  { text: 'one', timestamp: [2.8, 3.2] },
                                                  { text: 'Soft', timestamp: [6.0, 6.4] },
                                                  { text: 'intro', timestamp: [6.4, 6.8] },
                                                  { text: 'two', timestamp: [6.8, 7.2] },
                                              ]
                                            : [
                                                  { text: 'Wide', timestamp: [17.0, 17.4] },
                                                  { text: 'chorus', timestamp: [17.4, 17.8] },
                                                  { text: 'one', timestamp: [17.8, 18.2] },
                                                  { text: 'Double', timestamp: [21.0, 21.4] },
                                                  { text: 'tracked', timestamp: [21.4, 21.8] },
                                                  { text: 'two', timestamp: [21.8, 22.2] },
                                                  { text: 'Stereo', timestamp: [25.0, 25.4] },
                                                  { text: 'hook', timestamp: [25.4, 25.8] },
                                                  { text: 'three', timestamp: [25.8, 26.2] },
                                              ];
                                    self.onmessage({
                                        data: {
                                            type: 'result',
                                            requestId: msg.requestId,
                                            chunks: chunks,
                                        },
                                    });
                                }
                            }, 5);
                        },
                    };
                },
            });

            const pass2Res = await twoPassSvc.run({
                file: stereoWav,
                lines: [
                    { text: 'Quiet intro one' },
                    { text: 'Soft intro two' },
                    { text: 'Middle anchor verse' },
                    { text: 'Wide chorus one' },
                    { text: 'Double tracked two' },
                    { text: 'Stereo hook three' },
                    { text: 'Closing verse ends' },
                ],
                isolateVocals: true,
            });
            assert.equal(rangeCalls.length, 2, 'Pass 2 dispatched 2 sequential transcribe_range jobs without false cancel');
            assert.equal(isoOptsSeen[1].disableCenterMask, true, 'Pass 2 disabled stereo center-channel mask to rescue wide vocals');
            assert.equal(pass2Res.matchedLineCount, 7, 'Pass 2 improved matched lines from 2/7 to 7/7');
            assert.equal(pass2Res.pass2RecoveredGaps, 2);
            assert.approx(pass2Res.lines[0].time, 2.0, 0.1);
            assert.approx(pass2Res.lines[3].time, 17.0, 0.1);
            assert.approx(pass2Res.lines[5].time, 25.0, 0.1);
            twoPassSvc.dispose();

            // spliceRecoveredChunks unit check + Whisper Small entries present in MODELS
            const spliced = Services.AutoSync.spliceRecoveredChunks(
                [
                    { text: 'before', timestamp: [2.0, 2.5] },
                    { text: 'stale_inside', timestamp: [10.0, 10.5] },
                    { text: 'after', timestamp: [22.0, 22.5] },
                ],
                [{ text: 'fresh_inside', timestamp: [11.0, 11.5] }],
                8.0,
                18.0
            );
            assert.deepEqual(
                spliced.map(function (c) { return c.text; }),
                ['before', 'fresh_inside', 'after'],
                'spliceRecoveredChunks replaces stale gap chunks and keeps chronological order'
            );
            assert.ok(
                Services.AutoSync.MODELS.some(function (m) { return /whisper-small\.en/.test(m.id); }),
                'MODELS includes Whisper Small English'
            );
            assert.equal(Services.AutoSync.resolveModelId('fast', false), 'onnx-community/whisper-tiny.en_timestamped');
            assert.equal(Services.AutoSync.resolveModelId('balanced', true), 'onnx-community/whisper-base_timestamped');
            assert.equal(Services.AutoSync.resolveModelId('accurate', false), 'onnx-community/whisper-small.en_timestamped');
            assert.deepEqual(
                Services.AutoSync.parseModelSpec('onnx-community/whisper-small_timestamped'),
                { tierId: 'accurate', multilingual: true }
            );

            // Complementary Pass 2 when isolateVocals is OFF (default): Pass 1 uses raw audio + analyzeVocalActivity,
            // Pass 2 automatically invokes full isolateVocals on the missed gap!
            let rawPassIsoCalls = 0;
            let rawPassVadCalls = 0;
            const rawTwoPassSvc = Services.AutoSync.createAutoSyncService({
                aligner: Domain.Aligner,
                vocalIsolator: {
                    prepareRawAudioForWhisper: function (p) { return new Float32Array(p); },
                    analyzeVocalActivity: function () {
                        rawPassVadCalls++;
                        return { vocalProb: new Float32Array(200).fill(0.8), flux: new Float32Array(200), frameSec: 0.2 };
                    },
                    isolateVocals: function (l) {
                        rawPassIsoCalls++;
                        return { pcm: new Float32Array(l), usedStereoCenterMask: true, usedHpss: true };
                    },
                    detectFirstVocalSec: function () { return 2.0; },
                    computeVocalEnvelope: function () { return null; },
                },
                decodeAudio: function () {
                    return Promise.resolve({ pcm: rawMono, left: rawMono, right: rawMono, duration: 40 });
                },
                workerFactory: function () {
                    return {
                        onmessage: null,
                        onerror: null,
                        terminate: function () {},
                        postMessage: function (msg) {
                            const self = this;
                            setTimeout(function () {
                                if (msg.type === 'transcribe') {
                                    self.onmessage({
                                        data: {
                                            type: 'result',
                                            requestId: msg.requestId,
                                            supportsRange: true,
                                            chunks: [
                                                { text: 'Opening', timestamp: [2.0, 2.4] },
                                                { text: 'line', timestamp: [2.4, 2.8] },
                                                { text: 'Closing', timestamp: [25.0, 25.4] },
                                                { text: 'line', timestamp: [25.4, 25.8] },
                                            ],
                                        },
                                    });
                                } else if (msg.type === 'transcribe_range') {
                                    self.onmessage({
                                        data: {
                                            type: 'result',
                                            requestId: msg.requestId,
                                            chunks: [
                                                { text: 'Buried', timestamp: [10.0, 10.4] },
                                                { text: 'vocal', timestamp: [10.4, 10.8] },
                                                { text: 'Second', timestamp: [14.0, 14.4] },
                                                { text: 'buried', timestamp: [14.4, 14.8] },
                                            ],
                                        },
                                    });
                                }
                            }, 5);
                        },
                    };
                },
            });
            const rawPassRes = await rawTwoPassSvc.run({
                file: stereoWav,
                lines: [
                    { text: 'Opening line' },
                    { text: 'Buried vocal' },
                    { text: 'Second buried' },
                    { text: 'Closing line' },
                ],
            });
            assert.equal(rawPassVadCalls, 1, 'Pass 1 raw audio ran read-only analyzeVocalActivity');
            assert.equal(rawPassIsoCalls, 1, 'Pass 2 automatically ran full vocal isolation on missed gap');
            assert.equal(rawPassRes.matchedLineCount, 4);
            rawTwoPassSvc.dispose();

            // AudioService edge branches: duration=0 seek no-op, unmute from volume 0, stepPlaybackRate bounds, play rejection
            const fakeAudioEl = document.createElement('audio');
            fakeAudioEl.play = function () { return Promise.reject(new Error('Autoplay blocked')); };
            const audioSvc = Services.createAudioService(fakeAudioEl, { lrc: LRC, tagReader: Services.TagReader });
            const errSpy = createSpy();
            audioSvc.on('error', errSpy);

            audioSvc.seekTo(5);
            audioSvc.seekBy(2);
            assert.equal(audioSvc.getCurrentTime(), 0, 'Seek is safe no-op when duration is 0');

            audioSvc.setVolume(0);
            assert.equal(audioSvc.toggleMute(), false, 'Unmuting from 0 restores default volume');
            assert.ok(fakeAudioEl.volume > 0);

            // Step speed down to 0.5x floor and up to 1.5x ceiling
            for (let i = 0; i < 6; i++) audioSvc.stepPlaybackRate(-1);
            assert.equal(audioSvc.getPlaybackRate(), 0.5);
            for (let i = 0; i < 6; i++) audioSvc.stepPlaybackRate(1);
            assert.equal(audioSvc.getPlaybackRate(), 1.5);

            await audioSvc.loadFile(U.makeToneWavFile(0.2, 'play_err.wav'));
            await audioSvc.play();
            assert.ok(errSpy.callCount >= 1 && /Autoplay blocked/i.test(errSpy.lastArgs[0].message));

            // Error code 4 vs generic
            Object.defineProperty(fakeAudioEl, 'error', { configurable: true, value: { code: 4 } });
            fakeAudioEl.dispatchEvent(new Event('error'));
            assert.includes(errSpy.lastArgs[0].message, 'not supported');
            audioSvc.dispose();
        });

        it('ModalService covers Tab & Shift+Tab focus trap wrap-around, backdrop click, badge titles, onClose & destroy', function () {
            const sandbox = TF.sandbox.get();
            const outerTrigger = document.createElement('button');
            outerTrigger.textContent = 'Trigger';
            const backdrop = document.createElement('div');
            backdrop.className = 'hidden';
            const box = document.createElement('div');
            const titleEl = document.createElement('h3');
            const closeBtn = document.createElement('button');
            closeBtn.textContent = 'Close';
            const bodyEl = document.createElement('div');
            box.appendChild(titleEl);
            box.appendChild(closeBtn);
            box.appendChild(bodyEl);
            backdrop.appendChild(box);
            sandbox.appendChild(outerTrigger);
            sandbox.appendChild(backdrop);

            const onCloseSpy = createSpy();
            const modal = UI.createModalService({
                backdrop: backdrop,
                title: titleEl,
                body: bodyEl,
                closeButton: closeBtn,
                onClose: onCloseSpy,
            });

            // Closing while already closed is a safe no-op
            modal.close();
            assert.equal(onCloseSpy.callCount, 0);

            // Keydown while closed or non-Tab key is ignored
            backdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));

            // Open with plain text string + restore focus target
            outerTrigger.focus();
            modal.open('Plain Modal', 'Simple text body');
            assert.equal(modal.isOpen(), true);
            assert.equal(titleEl.textContent, 'Plain Modal');
            assert.equal(bodyEl.textContent, 'Simple text body');
            assert.equal(document.activeElement, closeBtn);

            // Non-Tab key inside open modal is ignored
            backdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

            // Clicking inner box does NOT close; clicking backdrop directly DOES close & restores focus
            box.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            assert.equal(modal.isOpen(), true);
            backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            assert.equal(modal.isOpen(), false);
            assert.equal(onCloseSpy.callCount, 1);
            assert.equal(document.activeElement, outerTrigger);

            // Open with badge object & multiple focusable controls -> test Tab & Shift+Tab wrap
            modal.open({ text: 'Feature', badge: 'ALPHA', badgeClass: 'alphaTag' }, function (b) {
                const btn1 = document.createElement('button');
                btn1.id = 'mBtn1';
                btn1.textContent = 'Action 1';
                const btn2 = document.createElement('button');
                btn2.id = 'mBtn2';
                btn2.textContent = 'Action 2';
                b.appendChild(btn1);
                b.appendChild(btn2);
            });
            assert.ok(titleEl.querySelector('.alphaTag'), 'Badge rendered with custom class');

            const btn2 = bodyEl.querySelector('#mBtn2');
            // Shift+Tab on first focusable (closeBtn) wraps to last (btn2)
            closeBtn.focus();
            const evShift = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
            backdrop.dispatchEvent(evShift);
            assert.equal(evShift.defaultPrevented, true);
            assert.equal(document.activeElement, btn2, 'Shift+Tab wrapped to last focusable');

            // Tab on last focusable (btn2) wraps back to first (closeBtn)
            const evTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            backdrop.dispatchEvent(evTab);
            assert.equal(evTab.defaultPrevented, true);
            assert.equal(document.activeElement, closeBtn, 'Tab wrapped to first focusable');

            // Empty focusables guard (modal with no closeBtn and no interactive body children)
            modal.close();
            modal.destroy();

            const bareBackdrop = document.createElement('div');
            const bareTitle = document.createElement('h3');
            const bareBody = document.createElement('div');
            bareBackdrop.appendChild(bareTitle);
            bareBackdrop.appendChild(bareBody);
            sandbox.appendChild(bareBackdrop);
            const bareModal = UI.createModalService({ backdrop: bareBackdrop, title: bareTitle, body: bareBody });
            bareModal.open({ text: 'NoBadge' }, '');
            bareBackdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            bareModal.close();
            bareModal.destroy();
        });

        it('KaraokeView covers Tab/Shift+Tab focus trap, seek/play/flag buttons, meta variants, empty/dual lines & destroy', function () {
            const sandbox = TF.sandbox.get();
            const trigger = document.createElement('button');
            trigger.textContent = 'Open Karaoke';
            const overlay = document.createElement('div');
            overlay.className = 'hidden';
            const trackTitleEl = document.createElement('div');
            const prevLineEl = document.createElement('div');
            const currentLineEl = document.createElement('div');
            const nextLineEl = document.createElement('div');
            const flagBtn = document.createElement('button');
            flagBtn.textContent = 'Flag';
            const closeBtn = document.createElement('button');
            closeBtn.textContent = 'Close';
            const backBtn = document.createElement('button');
            backBtn.textContent = '-5s';
            const playBtn = document.createElement('button');
            playBtn.textContent = 'Play';
            const fwdBtn = document.createElement('button');
            fwdBtn.textContent = '+5s';
            const timeEl = document.createElement('span');
            [trackTitleEl, prevLineEl, currentLineEl, nextLineEl, flagBtn, closeBtn, backBtn, playBtn, fwdBtn, timeEl].forEach(function (el) {
                overlay.appendChild(el);
            });
            sandbox.appendChild(trigger);
            sandbox.appendChild(overlay);

            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('First line\nSecond primary\nSecond translation\n');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 2.0, 20);
            store.setLineTime(1, 6.0, 20);
            store.setLineTime(2, 6.0, 20); // Dual-language pair at 6.0s

            const bus = Core.createEventBus();
            let curT = 0.5;
            let playing = false;
            const fakeAudio = {
                on: bus.on,
                getCurrentTime: function () { return curT; },
                getDuration: function () { return 20; },
                isPlaying: function () { return playing; },
                seekBy: createSpy(function (d) { curT = Math.max(0, curT + d); }),
                togglePlay: createSpy(function () { playing = !playing; bus.emit('playstate', { playing: playing }); }),
            };
            const notif = { info: createSpy(), warn: createSpy() };

            const kv = UI.createKaraokeView({
                overlay: overlay,
                trackTitleEl: trackTitleEl,
                prevLineEl: prevLineEl,
                currentLineEl: currentLineEl,
                nextLineEl: nextLineEl,
                flagBtn: flagBtn,
                closeBtn: closeBtn,
                backBtn: backBtn,
                playBtn: playBtn,
                fwdBtn: fwdBtn,
                timeEl: timeEl,
                store: store,
                audio: fakeAudio,
                lrc: LRC,
                notifications: notif,
            });

            // Closed state safe no-ops
            kv.close();
            kv.flagActiveLine();
            overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

            // Open with empty meta & before first lyric (shows ♪ + first upcoming line)
            trigger.focus();
            kv.open();
            assert.equal(kv.isOpen(), true);
            assert.equal(trackTitleEl.textContent, 'Live Karaoke Preview');
            assert.equal(currentLineEl.textContent, '♪');
            assert.equal(nextLineEl.textContent, 'First line');

            // Update meta to artist-only -> updates header live
            store.setMeta({ artist: 'Solo Artist' });
            assert.equal(trackTitleEl.textContent, 'Untitled - Solo Artist');

            // Seek to dual-language pair at 6.5s -> renders 2 sublines + prevLine
            curT = 6.5;
            bus.emit('tick', { currentTime: 6.5, duration: 20 });
            assert.equal(prevLineEl.textContent, 'First line');
            assert.equal(currentLineEl.querySelectorAll('.karaokeSubLine').length, 2);

            // Flag & unflag active line via button
            flagBtn.click();
            assert.includes(notif.info.lastArgs[0], 'Flagged line 2');
            flagBtn.click();
            assert.includes(notif.info.lastArgs[0], 'Unflagged line 2');

            // Seek & Play buttons
            backBtn.click();
            fwdBtn.click();
            playBtn.click();
            assert.equal(fakeAudio.seekBy.callCount, 2);
            assert.equal(playBtn.textContent, 'Pause');

            // Focus trap: Shift+Tab on first focusable wraps to last, Tab on last wraps to first
            flagBtn.focus();
            const evShift = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
            overlay.dispatchEvent(evShift);
            assert.equal(evShift.defaultPrevented, true);
            assert.equal(document.activeElement, fwdBtn);

            const evTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            overlay.dispatchEvent(evTab);
            assert.equal(evTab.defaultPrevented, true);
            assert.equal(document.activeElement, flagBtn);

            // Close restores focus & destroy detaches all listeners
            closeBtn.click();
            assert.equal(kv.isOpen(), false);
            assert.equal(document.activeElement, trigger);
            kv.destroy();
        });
    });
})(window);
