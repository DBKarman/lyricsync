(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;
    const createSpy = U.createSpy;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const Services = global.Lyricsync.Services;
    const UI = global.Lyricsync.UI;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    describe('QoL & Bug-Fix Unit Suite (All 25 Enhancements)', function () {
        it('Domain & Store fixes: [offset:ms] import shift, word-level LCS edit preservation, monotonic word sync, word nudge/clear & flagged draft persistence', function () {
            // 1. formatDisplayTimeTenths & collapseSpaces
            assert.equal(LRC.formatDisplayTimeTenths(-1), '0:00.0');
            assert.equal(LRC.formatDisplayTimeTenths(83.44), '1:23.4');
            assert.equal(LRC.formatDisplayTimeTenths(59.96), '1:00.0');
            assert.equal(LRC.cleanLyricsText('  hello   world\t\tnow  ', { collapseSpaces: true }), 'hello world now');

            // 2. reconcileWords preserves unchanged word timestamps when fixing a typo
            const origWords = [
                { text: 'Hello', time: 1.0 },
                { text: 'wrld', time: 1.5 },
                { text: 'tonight', time: 2.2 },
            ];
            const rec = LRC.reconcileWords(origWords, 'Hello world tonight');
            assert.equal(rec.length, 3);
            assert.equal(rec[0].time, 1.0, 'First word preserved');
            assert.equal(rec[1].time, null, 'Edited word reset cleanly');
            assert.equal(rec[2].time, 2.2, 'Trailing word preserved');
            assert.equal(LRC.reconcileWords(null, 'a b').length, 2);

            // 3. [offset:+500] shifts imported timestamps earlier by 0.5s
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const parsed = LRC.parseLrc('[offset:500]\n[by:DBK]\n[00:02.00]First\n[00:05.00]Second');
            store.importParsedLrc(parsed);
            assert.approx(store.getState().lines[0].time, 1.5, 0.01, '[offset:500] shifted line 0 earlier by 0.5s');
            assert.approx(store.getState().lines[1].time, 4.5, 0.01);
            assert.equal(store.getState().meta.by, 'DBK');

            // 4. Monotonic word-by-word guard prevents out-of-order words inside a line
            store.setRawLyrics('One two three');
            store.reconcileFromRawLyrics();
            store.setOption('wordByWord', true);
            assert.equal(store.syncWord(3.15, 30).ok, true); // word 0 -> 3.00
            const backwardRes = store.syncWord(2.0, 30); // word 1 at 1.85 < 3.00 -> rejected!
            assert.equal(backwardRes.ok, false);
            assert.equal(backwardRes.reason, 'before_previous');
            assert.equal(store.syncWord(4.15, 30).ok, true); // word 1 -> 4.00
            assert.equal(store.syncWord(5.15, 30).ok, true); // word 2 -> 5.00

            // 5. Inline edit on word-by-word line preserves unchanged words
            store.startEditing(0);
            store.commitEdit('One too three');
            assert.equal(store.getState().lines[0].words[0].time, 3.0);
            assert.equal(store.getState().lines[0].words[1].time, null);
            assert.equal(store.getState().lines[0].words[2].time, 5.0);

            // 6. setWordTime, nudgeWord, clearWordTime & clearAllFlags
            assert.equal(store.setWordTime(0, 1, 4.1, 30), true);
            assert.equal(store.setWordTime(0, 1, 4.1, 30), false, 'No-op when unchanged');
            assert.equal(store.nudgeWord(0, 1, 0.1, 30), true);
            assert.approx(store.getState().lines[0].words[1].time, 4.2, 0.01);
            assert.equal(store.clearWordTime(0, 1), true);
            assert.equal(store.getState().lines[0].words[1].time, null);
            assert.equal(store.clearWordTime(0, 1), false);
            // Clearing word 0 promotes next timed word to line.time; clearing last timed word clears line.time
            assert.equal(store.clearWordTime(0, 0), true);
            assert.approx(store.getState().lines[0].time, 5.0, 0.01);
            assert.equal(store.clearWordTime(0, 2), true);
            assert.equal(store.getState().lines[0].time, null);

            // 7. Positive & negative timeOffset (Bluetooth delay) + flaggedIndices persisted in snapshot
            store.setTimeOffset(-0.15);
            assert.equal(store.getState().timeOffset, -0.15);
            store.toggleFlagLine(0);
            const snap = store.exportSnapshot();
            assert.deepEqual(snap.flaggedIndices, [0]);

            const store2 = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store2.restoreSnapshot(snap);
            assert.equal(store2.getState().timeOffset, -0.15);
            assert.deepEqual(store2.getState().flaggedIndices, [0]);
            assert.equal(store2.clearAllFlags(), true);
            assert.equal(store2.clearAllFlags(), false);
        });

        it('DraftStorage preferences persistence & Download execCommand clipboard fallback', async function () {
            const mem = {};
            const mockStore = {
                getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
                setItem: function (k, v) { mem[k] = String(v); },
                removeItem: function (k) { delete mem[k]; },
            };
            const ds = Services.createDraftStorageService({ storage: mockStore, prefsStorage: mockStore });
            assert.equal(ds.loadPreferences(), null);
            assert.equal(ds.savePreferences({ timeOffset: -0.05, autoFollowPlayback: true }), true);
            assert.deepEqual(ds.loadPreferences(), { timeOffset: -0.05, autoFollowPlayback: true });
            ds.clearPreferences();
            assert.equal(ds.loadPreferences(), null);

            // Clipboard fallback via document.execCommand('copy') when navigator.clipboard rejects
            const origClip = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
            const origExec = document.execCommand;
            try {
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true,
                    value: { writeText: function () { return Promise.reject(new Error('HTTP blocked')); } },
                });
                document.execCommand = function () { return true; };
                await Services.Download.copyToClipboard('fallback text');
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
                await Services.Download.copyToClipboard('no clipboard api');
            } finally {
                document.execCommand = origExec;
                if (origClip) Object.defineProperty(navigator, 'clipboard', origClip);
            }
        });

        it('Notifications tap-to-dismiss, WaveformView loading/markers/dblclick & KaraokeView seekbar/clickable lines', function () {
            const sandbox = TF.sandbox.get();

            // 1. Notifications tap-to-dismiss with FakeClock
            const clock = TF.clock.install();
            const box = document.createElement('div');
            sandbox.appendChild(box);
            const notif = UI.createNotificationService(box);
            notif.dismiss(); // no-op when inactive
            notif.info('Tap me away', 5000);
            assert.equal(box.style.display, 'block');
            box.click();
            clock.tick(200);
            assert.equal(box.style.display, 'none', 'Click dismissed toast early');
            notif.destroy();
            clock.restore();

            // 2. WaveformView loading state, rich markers (selected/flagged/out-of-order) & dblclick togglePlay
            const wfWrap = document.createElement('div');
            wfWrap.style.width = '400px';
            wfWrap.style.height = '56px';
            const wfLoading = document.createElement('div');
            wfLoading.className = 'hidden';
            const wfCanvas = document.createElement('canvas');
            wfWrap.appendChild(wfLoading);
            wfWrap.appendChild(wfCanvas);
            sandbox.appendChild(wfWrap);

            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('L0\nL1\nL2\nL3');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 2.0, 20);
            store.setLineTime(1, 8.0, 20);
            store.setLineTime(2, 5.0, 20); // out-of-order
            store.setLineTime(3, 12.0, 20);
            store.toggleFlagLine(1);
            store.setStep(4);

            const bus = Core.createEventBus();
            const togglePlaySpy = createSpy();
            const seekSpy = createSpy();
            const wfView = UI.createWaveformView({
                container: wfWrap,
                canvas: wfCanvas,
                loadingEl: wfLoading,
                store: store,
                audio: { on: bus.on, seekTo: seekSpy, togglePlay: togglePlaySpy },
                lrc: LRC,
            });
            wfView.setLoading(true);
            assert.equal(wfWrap.classList.contains('hidden'), false, 'Container visible during decode placeholder');
            assert.equal(wfLoading.classList.contains('hidden'), false);
            wfView.setPeaks(new Float32Array(32).fill(0.5));
            assert.equal(wfLoading.classList.contains('hidden'), true);
            bus.emit('tick', { currentTime: 4, duration: 20 });
            wfCanvas.dispatchEvent(new MouseEvent('dblclick', { clientX: 100, bubbles: true }));
            assert.equal(togglePlaySpy.callCount, 1);
            wfView.destroy();

            // 3. KaraokeView seekbar & clickable prev/next lines & flagged visual state
            const kOverlay = document.createElement('div');
            kOverlay.className = 'hidden';
            const kTitle = document.createElement('div');
            const kPrev = document.createElement('div');
            const kCur = document.createElement('div');
            const kNext = document.createElement('div');
            const kFlag = document.createElement('button');
            const kClose = document.createElement('button');
            const kBack = document.createElement('button');
            const kPlay = document.createElement('button');
            const kFwd = document.createElement('button');
            const kSeek = document.createElement('input');
            kSeek.type = 'range';
            kSeek.min = '0';
            kSeek.max = '1000';
            const kTime = document.createElement('span');
            [kTitle, kPrev, kCur, kNext, kFlag, kClose, kBack, kPlay, kFwd, kSeek, kTime].forEach(function (el) {
                kOverlay.appendChild(el);
            });
            sandbox.appendChild(kOverlay);

            const kv = UI.createKaraokeView({
                overlay: kOverlay,
                trackTitleEl: kTitle,
                prevLineEl: kPrev,
                currentLineEl: kCur,
                nextLineEl: kNext,
                flagBtn: kFlag,
                closeBtn: kClose,
                backBtn: kBack,
                playBtn: kPlay,
                fwdBtn: kFwd,
                seekBar: kSeek,
                timeEl: kTime,
                store: store,
                audio: {
                    on: bus.on,
                    getCurrentTime: function () { return 8.5; },
                    getDuration: function () { return 20; },
                    isPlaying: function () { return false; },
                    seekTo: seekSpy,
                    seekBy: createSpy(),
                    togglePlay: togglePlaySpy,
                },
                lrc: LRC,
                notifications: { info: createSpy(), warn: createSpy() },
            });
            kv.open();
            assert.equal(kFlag.getAttribute('aria-pressed'), 'true', 'Active line 1 is flagged');
            assert.includes(kFlag.textContent, 'Flagged');
            kPrev.click();
            assert.equal(seekSpy.lastArgs[0], 2.0, 'Clicking prev line seeks to line 0');
            kNext.click();
            assert.equal(seekSpy.lastArgs[0], 5.0, 'Clicking next line seeks to line 2');
            kSeek.dispatchEvent(new PointerEvent('pointerdown'));
            kSeek.value = '500';
            kSeek.dispatchEvent(new Event('input'));
            kSeek.dispatchEvent(new Event('change'));
            assert.approx(seekSpy.lastArgs[0], 10.0, 0.1, 'Karaoke seekbar seeks audio');
            kv.close();
            kv.destroy();
        });
    });

    describeE2E('E2E › QoL Flows: Status Strip, Word Precision, Ctrl+S, Screen 1-3 Flow & Prefs', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        it('exercises Screen 1 stats/trim/clear/safe-paste/Next, Screen 2-3 Next & Synced By, Screen 4 status strip/Undo/Redo/Follow/word edit/Ctrl+S, More menu Clear/Flags, and Reset Prefs', async function () {
            env = await U.mountApp();

            // Footer attribution + aria-current
            assert.includes(env.doc.querySelector('#enterLyricsScreen .licence').textContent, 'Made with');
            assert.equal(env.byId('topBarEntryLyricsButton').getAttribute('aria-current'), 'step');

            // Screen 1: Trim Spaces, stats, single-line paste guard, Clear, Next ->
            env.enterLyrics('Hello   world\nSecond   line');
            assert.includes(env.byId('lyricsStats').textContent, '2 lines');
            env.byId('trimSpacesBtn').click();
            assert.equal(env.byId('lyricsTextArea').value, 'Hello world\nSecond line');

            // Pasting a single timestamped snippet into non-empty text does NOT wipe existing lyrics
            const ta = env.byId('lyricsTextArea');
            ta.selectionStart = ta.selectionEnd = ta.value.length;
            const singlePaste = new env.win.Event('paste', { bubbles: true, cancelable: true });
            singlePaste.clipboardData = { getData: function () { return '[00:09.00]Single snippet'; } };
            ta.dispatchEvent(singlePaste);
            assert.equal(singlePaste.defaultPrevented, false, 'Single snippet paste did not wipe lyrics');

            // Clear button empties lyrics cleanly, then re-enter & use Next ->
            env.byId('clearLyricsBtn').click();
            assert.equal(ta.value, '');
            env.enterLyrics('Alpha beta\nGamma delta');
            env.byId('lyricsNextBtn').click();
            assert.ok(!env.byId('uploadFileScreen').classList.contains('hidden'), 'Screen 1 Next advanced to Step 2');

            // Screen 2: Upload audio -> displays duration/size -> Next: Song Info ->
            env.uploadAudio(U.makeToneWavFile(12, '01 - Artist - Track.wav'));
            await U.waitFor(function () { return env.app.audio.getDuration() >= 11.5; }, 3000);
            assert.includes(env.byId('loadedFileStatus').textContent, '0:12');
            assert.equal(env.byId('fileSelectorBtn').textContent.trim(), 'Change Audio File');
            env.byId('uploadNextBtn').click();
            assert.ok(!env.byId('songInfoScreen').classList.contains('hidden'), 'Screen 2 Next advanced to Step 3');

            // Screen 3: Synced By + positive/negative offset + Continue to Sync ->
            env.byId('SyncedByInput').value = 'DBK';
            env.byId('SyncedByInput').dispatchEvent(new env.win.Event('input', { bubbles: true }));
            assert.equal(env.app.store.getState().meta.by, 'DBK');
            env.byId('songInfoNextBtn').click();
            assert.ok(!env.byId('syncLyricsScreen').classList.contains('hidden'), 'Screen 3 Continue advanced to Step 4');

            // Screen 4: Status bar progress, Next Unsynced, Undo/Redo, Follow, Edit Time quick button
            assert.equal(env.byId('syncProgressText').textContent, 'Synced: 0 / 2');
            assert.equal(env.byId('studioUndoBtn').disabled, true);
            env.byId('studioAutoFollowBtn').click();
            assert.equal(env.byId('studioAutoFollowBtn').getAttribute('aria-pressed'), 'true');

            // Inline edit shows mobile-friendly Edit Time button
            env.doc.querySelector('button[data-action="edit"]').click();
            const quickTimeBtn = env.doc.querySelector('.editTimeQuickBtn');
            assert.ok(quickTimeBtn, 'Edit Time quick button rendered during inline edit');
            quickTimeBtn.click();
            assert.ok(env.doc.querySelector('.tableTimeInput'), 'Edit Time switched straight to timestamp input');
            env.doc.querySelector('.tableTimeInput').value = '00:02.00';
            env.doc.querySelector('.tableTimeInput').dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(env.byId('syncProgressText').textContent, 'Synced: 1 / 2');
            assert.equal(env.byId('studioUndoBtn').disabled, false);

            // Next Unsynced pill jumps to line 1
            env.byId('jumpUnsyncedBtn').click();
            assert.equal(env.app.store.getState().selectedIndex, 1);

            // Studio Undo & Redo buttons
            env.byId('studioUndoBtn').click();
            assert.equal(env.byId('syncProgressText').textContent, 'Synced: 0 / 2');
            env.byId('studioRedoBtn').click();
            assert.equal(env.byId('syncProgressText').textContent, 'Synced: 1 / 2');

            // Out-of-order pill & Flagged pill
            env.app.store.setLineTime(1, 1.0, 12); // earlier than line 0 (2.0) -> out of order
            assert.ok(!env.byId('jumpOutOfOrderBtn').classList.contains('hidden'));
            env.byId('jumpOutOfOrderBtn').click();
            assert.equal(env.app.store.getState().selectedIndex, 1);
            env.app.store.setLineTime(1, 6.0, 12);

            env.app.store.toggleFlagLine(0);
            assert.ok(!env.byId('jumpFlaggedBtn').classList.contains('hidden'));
            env.byId('jumpFlaggedBtn').click();
            assert.equal(env.app.store.getState().selectedIndex, 0);

            // Word-by-Word precision: Shift+Arrow, [ / ] word nudge, Shift+] line nudge, dblclick word chip edit, Backspace word clear
            env.app.store.setOption('wordByWord', true);
            env.app.store.selectLine(0);
            env.setAudioTime(2.15);
            env.byId('syncButton').click(); // word 0 -> 2.0
            env.setAudioTime(3.15);
            env.byId('syncButton').click(); // word 1 -> 3.0 (advances to line 1)
            env.app.store.selectLine(0);
            env.pressKey('ArrowRight', { shiftKey: true });
            assert.equal(env.app.store.getState().selectedWordIndex, 1);
            env.pressKey(']'); // nudges word 1 from 3.0 -> 3.1
            assert.approx(env.app.store.getState().lines[0].words[1].time, 3.1, 0.01);
            env.pressKey('['); // nudges word 1 back 3.1 -> 3.0
            assert.approx(env.app.store.getState().lines[0].words[1].time, 3.0, 0.01);
            env.pressKey('}', { shiftKey: true }); // Shift+] nudges whole line (+0.1)
            assert.approx(env.app.store.getState().lines[0].time, 2.1, 0.01);

            // Double-click word chip -> inline wordTimeInput edit (invalid format, Escape cancel, empty clear, valid save)
            const chip1 = env.doc.querySelector('.wordChip[data-word-index="1"]');
            chip1.dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            let wInp = env.doc.querySelector('.wordTimeInput');
            assert.ok(wInp, 'Inline word timestamp input opened on dblclick');
            wInp.value = 'not-a-time';
            wInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            env.doc.querySelector('.wordChip[data-word-index="1"]').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            wInp = env.doc.querySelector('.wordTimeInput');
            wInp.value = '00:03.50';
            wInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            assert.approx(env.app.store.getState().lines[0].words[1].time, 3.1, 0.01, 'Escape cancelled word time edit');
            env.doc.querySelector('.wordChip[data-word-index="1"]').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            wInp = env.doc.querySelector('.wordTimeInput');
            wInp.value = '00:03.50';
            wInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.approx(env.app.store.getState().lines[0].words[1].time, 3.5, 0.01);

            // Auto-follow playback scrolls active line during playback
            env.setAudioTime(6.2);

            // Auto Generate modal displays overwrite warning when synced lines exist
            env.byId('autoSyncButton').click();
            assert.ok(env.doc.querySelector('.autoSyncOverwriteNote'), 'Overwrite notice shown when synced lines exist');
            env.pressKey('Escape');

            // Backspace clears just word 1 (selectedWordIndex=1) without wiping word 0
            env.pressKey('Backspace');
            assert.equal(env.app.store.getState().lines[0].words[1].time, null);
            assert.approx(env.app.store.getState().lines[0].words[0].time, 2.1, 0.01);
            env.pressKey('ArrowLeft', { shiftKey: true });
            assert.equal(env.app.store.getState().selectedWordIndex, 0);

            // Ctrl+S triggers primary export (Enhanced LRC with [by:DBK]!)
            const origDl = env.win.Lyricsync.Services.Download.downloadTextFile;
            const downloads = [];
            env.win.Lyricsync.Services.Download.downloadTextFile = function (fn, content) {
                downloads.push({ filename: fn, content: content });
            };
            try {
                env.pressKey('s', { ctrlKey: true });
                assert.equal(downloads.length, 1);
                assert.includes(downloads[0].content, '[by:DBK]');
                assert.includes(downloads[0].content, '<00:02.10>Alpha');
            } finally {
                env.win.Lyricsync.Services.Download.downloadTextFile = origDl;
            }

            // More ▾ menu: Jump to Next Flagged, Undo, Redo, Clear All Flags, Clear All Timestamps
            env.byId('moreExportButton').click();
            let menuBtns = Array.from(env.doc.querySelectorAll('#modalBody button'));
            menuBtns.find(function (b) { return b.textContent.indexOf('Jump to Next Flagged') !== -1; }).click();
            env.byId('moreExportButton').click();
            menuBtns = Array.from(env.doc.querySelectorAll('#modalBody button'));
            menuBtns.find(function (b) { return b.textContent.indexOf('Undo (Ctrl+Z)') !== -1; }).click();
            menuBtns.find(function (b) { return b.textContent.indexOf('Redo (Ctrl+Y)') !== -1; }).click();
            menuBtns.find(function (b) { return b.textContent.indexOf('Clear All Flags') !== -1; }).click();
            assert.equal(env.app.store.getState().flaggedIndices.length, 0);
            const menuBtns2 = Array.from(env.doc.querySelectorAll('#modalBody button'));
            menuBtns2.find(function (b) { return b.textContent.indexOf('Clear All Timestamps') !== -1; }).click();
            assert.equal(env.byId('syncProgressText').textContent, 'Synced: 0 / 2');

            // Options: Reset Saved Preferences restores defaults cleanly
            env.byId('topBarOptionsButton').click();
            env.byId('resetPrefsButton').click();
            assert.equal(env.app.store.getState().timeOffset, 0.15);
            assert.equal(env.app.store.getState().options.autoFollowPlayback, false);
        });
    });
})(window);
