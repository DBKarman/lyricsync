(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;
    const createSpy = TF.utils.createSpy;

    const Core = global.Lyricsync.Core;
    const LRC = global.Lyricsync.Domain.LRC;
    const SyncStrategies = global.Lyricsync.Domain.SyncStrategies;

    describe('Core › EventBus', function () {
        it('emits payloads to subscribers and supports unsubscribe', function () {
            const bus = Core.createEventBus();
            const spy1 = createSpy();
            const spy2 = createSpy();
            const unsub1 = bus.on('evt', spy1);
            bus.on('evt', spy2);

            bus.emit('evt', { a: 1 });
            unsub1();
            bus.emit('evt', { a: 2 });

            assert.equal(spy1.callCount, 1);
            assert.equal(spy2.callCount, 2);
            assert.deepEqual(spy2.lastArgs[0], { a: 2 });
        });

        it('fires once() listeners only once even across multiple emits', function () {
            const bus = Core.createEventBus();
            const spy = createSpy();
            bus.once('ready', spy);
            bus.emit('ready', 'first');
            bus.emit('ready', 'second');
            assert.equal(spy.callCount, 1);
            assert.equal(spy.lastArgs[0], 'first');
        });

        it('handles unsubscribe during emit, re-entrant emit, unknown off(), and clear() safely', function () {
            const bus = Core.createEventBus();
            const order = [];
            let unsub1;
            unsub1 = bus.on('tick', function (n) {
                order.push('a:' + n);
                unsub1();
                if (n === 1) bus.emit('tick', 2);
            });
            bus.on('tick', function (n) {
                order.push('b:' + n);
            });

            bus.off('nonexistent', function () {});
            bus.emit('nonexistent', {});
            bus.emit('tick', 1);
            assert.deepEqual(order, ['a:1', 'b:2', 'b:1']);

            bus.clear();
            bus.emit('tick', 3);
            assert.equal(order.length, 3);
        });
    });

    describe('Core › CommandRegistry', function () {
        it('blocks shortcuts when focus is inside INPUT, TEXTAREA, SELECT, or contentEditable', function () {
            const spy = createSpy();
            const commands = Core.createCommandRegistry(function () {
                return { step: 4 };
            });
            commands.register({
                id: 'sync',
                matches: function (e) { return e.key === 'p'; },
                when: function (c) { return c.step === 4; },
                run: spy,
            });

            assert.equal(commands.isEditableElement(null), false);
            ['INPUT', 'TEXTAREA', 'SELECT'].forEach(function (tag) {
                commands.handleKeydown({ key: 'p', repeat: false, target: { tagName: tag }, preventDefault: function () {} });
            });
            commands.handleKeydown({ key: 'p', repeat: false, target: { tagName: 'DIV', isContentEditable: true }, preventDefault: function () {} });
            assert.equal(spy.callCount, 0);

            commands.handleKeydown({ key: 'p', repeat: false, target: { tagName: 'BODY' }, preventDefault: function () {} });
            assert.equal(spy.callCount, 1);
        });

        it('respects allowRepeat, allowInInput, preventDefault:false, onExecute, attach/detach, and unknown execute()', function () {
            const noRepeat = createSpy();
            const withRepeat = createSpy();
            const inInput = createSpy();
            const noPreventSpy = createSpy();
            const execHook = createSpy();

            const commands = Core.createCommandRegistry(function () { return { ok: true }; }, { onExecute: execHook });
            commands.register({ id: 'a', matches: function (e) { return e.key === 'a'; }, run: noRepeat });
            commands.register({ id: 'b', allowRepeat: true, matches: function (e) { return e.key === 'b'; }, run: withRepeat });
            commands.register({ id: 'esc', allowInInput: true, matches: function (e) { return e.key === 'Escape'; }, run: inInput });
            commands.register({
                id: 'noprev',
                preventDefault: false,
                matches: function (e) { return e.key === 'z'; },
                run: noPreventSpy,
            });
            commands.register({
                id: 'guarded',
                when: function () { return false; },
                run: createSpy(),
            });

            const preventSpy = createSpy();
            commands.handleKeydown({ key: 'a', repeat: true, target: { tagName: 'BODY' }, preventDefault: preventSpy });
            commands.handleKeydown({ key: 'b', repeat: true, target: { tagName: 'BODY' }, preventDefault: preventSpy });
            commands.handleKeydown({ key: 'Escape', repeat: false, target: { tagName: 'INPUT' }, preventDefault: preventSpy });
            commands.handleKeydown({ key: 'z', repeat: false, target: { tagName: 'BODY' }, preventDefault: preventSpy });

            assert.equal(noRepeat.callCount, 0);
            assert.equal(withRepeat.callCount, 1);
            assert.equal(inInput.callCount, 1);
            assert.equal(noPreventSpy.callCount, 1);
            assert.equal(preventSpy.callCount, 2, 'preventDefault skipped when preventDefault:false');
            assert.equal(commands.execute('missing'), false);
            assert.equal(commands.execute('guarded'), false);
            assert.equal(execHook.callCount, 3);

            // attach + detach lifecycle on a synthetic EventTarget
            const fakeDoc = document.createElement('div');
            const detach = commands.attach(fakeDoc);
            fakeDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
            assert.equal(noRepeat.callCount, 1);
            detach();
            fakeDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
            assert.equal(noRepeat.callCount, 1, 'Detached listener should not fire');
        });

        it('replaces duplicate command IDs and generates help entries cleanly', function () {
            const spy1 = createSpy();
            const spy2 = createSpy();
            const commands = Core.createCommandRegistry(function () { return {}; });

            commands.register({ id: 'dup', shortcutDisplay: 'X', description: 'Old', run: spy1 });
            commands.register({ id: 'dup', shortcutDisplay: 'Y', description: 'New', run: spy2 });
            commands.execute('dup');

            assert.equal(spy1.callCount, 0);
            assert.equal(spy2.callCount, 1);
            assert.deepEqual(commands.listHelpEntries(), [{ id: 'dup', shortcut: 'Y', description: 'New' }]);
        });

        it('throws if command lacks id or run()', function () {
            const commands = Core.createCommandRegistry();
            assert.throws(function () { commands.register({ id: 'bad' }); });
            assert.throws(function () { commands.register({ run: function () {} }); });
        });
    });

    describe('Core › DebugTracer', function () {
        it('records nothing when disabled, traces store & audio when enabled, and enforces maxEntries cap', function () {
            const debugSpy = createSpy();
            const tracer = Core.createDebugTracer({
                enabled: false,
                logger: { debug: debugSpy },
                maxEntries: 3,
            });
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            const audioBus = Core.createEventBus();
            const detach = tracer.attach({ store: store, audio: audioBus });

            assert.equal(tracer.isEnabled(), false);
            store.setRawLyrics('Ignored while off');
            audioBus.emit('playstate', { playing: true });
            assert.equal(tracer.getHistory().length, 0);
            assert.equal(debugSpy.callCount, 0);

            assert.equal(tracer.setEnabled(true), true);
            assert.equal(tracer.isEnabled(), true);

            store.setRawLyrics('Line A');
            store.reconcileFromRawLyrics();
            audioBus.emit('metadata', { duration: 42 });
            audioBus.emit('error', { message: 'boom' });

            const hist = tracer.getHistory();
            assert.equal(hist.length, 3, 'Capped at maxEntries=3');
            assert.equal(hist[0].channel, 'store');
            assert.equal(hist[1].channel, 'audio');
            assert.equal(hist[1].event, 'metadata');
            assert.equal(hist[2].event, 'error');
            assert.equal(debugSpy.callCount, 4);

            tracer.clearHistory();
            assert.equal(tracer.getHistory().length, 0);
            detach();
            store.setRawLyrics('After detach');
            assert.equal(tracer.getHistory().length, 0);
        });
    });

    describe('Core › Store', function () {
        it('exposes selectors hasLyrics, hasAudio, hasRequiredSongInfo, canUndo, canRedo cleanly', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            assert.equal(store.hasLyrics(), false);
            assert.equal(store.hasAudio(), false);
            assert.equal(store.hasRequiredSongInfo(), false);
            assert.equal(store.canUndo(), false);
            assert.equal(store.canRedo(), false);

            store.setRawLyrics('Verse 1');
            assert.equal(store.hasLyrics(), true);
            store.setAudioFile(new File(['a'], 'a.wav', { type: 'audio/wav' }));
            assert.equal(store.hasAudio(), true);
            store.setMeta({ title: 'Song' });
            assert.equal(store.hasRequiredSongInfo(), false);
            store.setMeta({ artist: 'Artist' });
            assert.equal(store.hasRequiredSongInfo(), true);

            store.reconcileFromRawLyrics();
            store.syncLine(0, 2.15, 30);
            assert.equal(store.canUndo(), true);
            assert.equal(store.undo(), true);
            assert.equal(store.canRedo(), true);
            assert.equal(store.redo(), true);
            assert.equal(store.canRedo(), false);
        });

        it('reconciles lyrics, enforces monotonic sync when auto-clear is ON, and clamps selection at end', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Line 1\nLine 2');
            store.reconcileFromRawLyrics();

            const r0 = store.syncLine(0, 2.15, 30);
            assert.equal(r0.ok, true);
            assert.equal(store.getState().lines[0].time, 2);
            assert.equal(store.getState().selectedIndex, 1);

            const rBad = store.syncLine(1, 1.0, 30);
            assert.equal(rBad.ok, false);
            assert.equal(rBad.reason, 'before_previous');

            const r1 = store.syncLine(1, 5.15, 30);
            assert.equal(r1.ok, true);
            assert.equal(store.getState().selectedIndex, 1, 'Clamped to last row');
        });

        it('auto-clears later conflicting timestamps when autoClearLaterOnResync is ON, preserves when OFF', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('A\nB\nC');
            store.reconcileFromRawLyrics();
            store.syncLine(0, 2.15, 60);
            store.syncLine(1, 5.15, 60);
            store.syncLine(2, 8.15, 60);

            store.syncLine(0, 7.15, 60);
            assert.equal(store.getState().lines[1].time, null);
            assert.equal(store.getState().lines[2].time, 8);

            store.setOption('autoClearLaterOnResync', false);
            store.syncLine(1, 9.65, 60);
            assert.equal(store.getState().lines[1].time, 9.5);
            assert.equal(store.getState().lines[2].time, 8);
            assert.deepEqual(store.getValidation().outOfOrderIndices, [2]);
        });

        it('enforces mutual exclusion between wordByWord and holdToSync and ignores unknown option keys', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Hello world');
            store.reconcileFromRawLyrics();

            assert.equal(store.setOption('unknownOption', true), false);
            assert.equal(store.setOption('wordByWord', true), true);
            assert.equal(store.setOption('wordByWord', true), false, 'Idempotent no-op returns false');
            assert.equal(store.getState().lines[0].words.length, 2);

            store.setOption('holdToSync', true);
            assert.equal(store.getState().options.holdToSync, true);
            assert.equal(store.getState().options.wordByWord, false);
        });

        it('supports Word-by-Word syncing across words, blank lines, selectWord, and roll-over', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('One two\n\nThree');
            store.reconcileFromRawLyrics();
            store.setOption('wordByWord', true);

            store.syncWord(1.15, 60);
            assert.equal(store.getState().lines[0].words[0].time, 1);
            assert.equal(store.getState().selectedWordIndex, 1);

            store.selectWord(0, 0);
            assert.equal(store.getState().selectedWordIndex, 0);
            store.selectWord(0, 1);
            assert.equal(store.getState().selectedWordIndex, 1);

            store.syncWord(2.15, 60);
            assert.equal(store.getState().lines[0].words[1].time, 2);
            assert.equal(store.getState().selectedIndex, 1);

            store.syncWord(4.15, 60);
            assert.equal(store.getState().lines[1].time, 4);
            assert.equal(store.getState().selectedIndex, 2);

            // Turning Word-by-Word OFF reverts all lines to their first word's timestamp & clears words (Undoable)
            store.getState().lines[0].time = 0.5;
            store.getState().lines[0].words[0].time = 1.25;
            store.setOption('wordByWord', false);
            assert.equal(store.getState().lines[0].time, 1.25, 'Line 0 reverted to first word timestamp');
            assert.equal(store.getState().lines[0].words, null, 'Per-word timings cleared');
            assert.equal(LRC.hasWordTimings(store.getState().lines), false);
            assert.equal(store.undo(), true, 'Revert on disabling wordByWord is undoable');
            assert.equal(store.getState().options.wordByWord, true, 'Undo restores wordByWord option state');
            assert.equal(store.getState().lines[0].words[1].time, 2);

            // Importing Enhanced LRC while holdToSync is ON enforces mutual exclusion cleanly
            store.setOption('holdToSync', true);
            assert.equal(store.getState().options.holdToSync, true);
            store.importParsedLrc(LRC.parseLrc('[00:01.00]<00:01.00>Hi <00:02.00>there\n'));
            assert.equal(store.getState().options.wordByWord, true);
            assert.equal(store.getState().options.holdToSync, false);
        });

        it('supports Dual-Language paired syncing on even rows and single touch-up on odd rows', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('JP 1\nEN 1\nJP 2\nEN 2');
            store.reconcileFromRawLyrics();
            store.setOption('dualLanguage', true);

            const r = store.syncLine(0, 3.15, 60);
            assert.equal(r.dualPaired, true);
            assert.equal(store.getState().lines[0].time, 3);
            assert.equal(store.getState().lines[1].time, 3);
            assert.equal(store.getState().selectedIndex, 2);

            const rOdd = store.syncLine(1, 3.65, 60);
            assert.equal(rOdd.dualPaired, false);
            assert.equal(store.getState().lines[0].time, 3);
            assert.equal(store.getState().lines[1].time, 3.5);
        });

        it('supports Hold-to-Sync start & end timestamps and ignores ultra-short taps (<0.15s) as endTime', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('First\nSecond');
            store.reconcileFromRawLyrics();
            store.setOption('holdToSync', true);

            store.beginHoldSync(0, 2.15, 60);
            store.endHoldSync(4.65, 60);
            assert.equal(store.getState().lines[0].time, 2);
            assert.equal(store.getState().lines[0].endTime, 4.5);
            assert.equal(store.getState().selectedIndex, 1);

            store.beginHoldSync(1, 5.15, 60);
            store.endHoldSync(5.20, 60);
            assert.equal(store.getState().lines[1].time, 5);
            assert.equal(store.getState().lines[1].endTime, null);
        });

        it('handles inline text & timestamp edit lifecycles (commit, cancel, invalid, clear)', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('A\nB');
            store.reconcileFromRawLyrics();
            store.syncLine(0, 5.15, 60);

            assert.equal(store.startEditing(99), false);
            assert.equal(store.startEditing(0), true);
            assert.equal(store.cancelEdit(), true);
            assert.equal(store.cancelEdit(), false);

            store.startEditing(0);
            assert.equal(store.commitEdit('A'), false, 'Unchanged text does not mutate');
            store.startEditing(0);
            assert.equal(store.commitEdit('Updated A'), true);
            assert.equal(store.getState().lines[0].text, 'Updated A');

            const historyBefore = store.getState().history.length;
            assert.equal(store.startEditingTime(99), false);
            store.startEditingTime(0);
            assert.equal(store.cancelEditTime(), true);

            store.startEditingTime(0);
            store.commitEditTime('00:05.00', 60);
            assert.equal(store.getState().history.length, historyBefore);

            store.startEditingTime(0);
            const bad = store.commitEditTime('not-a-time', 60);
            assert.equal(bad.ok, false);
            assert.equal(bad.reason, 'invalid_format');

            store.startEditingTime(0);
            const cleared = store.commitEditTime('', 60);
            assert.equal(cleared.ok, true);
            assert.equal(cleared.cleared, true);
            assert.equal(store.getState().lines[0].time, null);
        });

        it('supports clearAllTimestamps, nudgeLine, insertInstrumentalBreak, applyAutoSyncResult, and row limits', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('L1\nL2');
            store.reconcileFromRawLyrics();

            assert.equal(store.clearAllTimestamps(), false, 'No synced lines yet');
            assert.equal(store.nudgeLine(0, 0.1, 60), false, 'Cannot nudge unsynced line');

            store.setLineTime(0, 2.0, 60);
            store.setLineTime(1, 5.0, 60);
            assert.equal(store.nudgeLine(0, 0.25, 60), true);
            assert.equal(store.getState().lines[0].time, 2.25);

            const ins = store.insertInstrumentalBreak(3.15, 60);
            assert.equal(ins.ok, true);
            assert.equal(store.getState().lines.length, 3);

            assert.equal(store.clearAllTimestamps(), true);
            assert.equal(store.getState().lines[0].time, null);
            assert.equal(store.getState().lines[1].time, null);

            // applyAutoSyncResult edge cases & undo
            assert.equal(store.applyAutoSyncResult(null), false);
            assert.equal(store.applyAutoSyncResult({ lines: [] }), false);
            const applied = store.applyAutoSyncResult(
                {
                    lines: [
                        { text: 'L1', time: 1.0, endTime: 2.0, words: [{ text: 'L1', time: 1.0 }] },
                        { text: 'L2', time: 4.0, endTime: 5.0, words: [{ text: 'L2', time: 4.0 }] },
                    ],
                    estimatedLineIndices: [1],
                },
                { flagEstimated: true, includeWords: true }
            );
            assert.equal(applied, true);
            assert.equal(store.getState().options.wordByWord, true);
            assert.deepEqual(store.getState().flaggedIndices, [1]);

            // Second Auto Generate completely overwrites previous run's timestamps, endTimes, words & flags
            const overwritten = store.applyAutoSyncResult(
                {
                    lines: [
                        { text: 'L1', time: 5.5, endTime: 6.5, words: null },
                        { text: 'L2', time: 9.25, endTime: 10.0, words: null },
                    ],
                    estimatedLineIndices: [0],
                },
                { flagEstimated: true, includeWords: false }
            );
            assert.equal(overwritten, true);
            assert.equal(store.getState().lines[0].time, 5.5);
            assert.equal(store.getState().lines[0].endTime, 6.5);
            assert.equal(store.getState().lines[1].time, 9.25);
            assert.equal(store.getState().options.wordByWord, false, 'includeWords:false turns wordByWord OFF cleanly');
            assert.deepEqual(store.getState().flaggedIndices, [0]);
            // Undo restores previous run including its flags and wordByWord option
            assert.equal(store.undo(), true);
            assert.equal(store.getState().lines[0].time, 1.0);
            assert.equal(store.getState().options.wordByWord, true);
            assert.deepEqual(store.getState().flaggedIndices, [1]);

            // Out-of-bounds and last-line removal guard
            assert.equal(store.removeLineAt(99).reason, 'out_of_bounds');
            assert.equal(store.removeLineAt(1).ok, true);
            assert.equal(store.removeLineAt(0).reason, 'last_line');
        });

        it('caps undo history at maxHistory and re-indexes flagged lines on row removal', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies, maxHistory: 3 });
            store.setRawLyrics('L0\nL1\nL2\nL3');
            store.reconcileFromRawLyrics();

            for (let i = 0; i < 6; i++) {
                store.setLineTime(0, i + 1, 60);
            }
            assert.equal(store.getState().history.length, 3);

            store.toggleFlagLine(2);
            assert.deepEqual(store.getState().flaggedIndices, [2]);
            store.removeLineAt(0);
            assert.deepEqual(store.getState().flaggedIndices, [1], 'Flag index shifted down');
            store.removeLineAt(1);
            assert.deepEqual(store.getState().flaggedIndices, [], 'Flag removed when its line deleted');
        });

        it('clamps batch shift to [0, duration] and preserves undoability', function () {
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Start\nEnd');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 0.5, 10);
            store.setLineTime(1, 9.5, 10);

            store.shiftAllTimestamps(-2.0, 10);
            assert.equal(store.getState().lines[0].time, 0);
            assert.equal(store.getState().lines[1].time, 7.5);

            store.shiftAllTimestamps(5.0, 10);
            assert.equal(store.getState().lines[1].time, 10);

            store.undo();
            assert.equal(store.getState().lines[1].time, 7.5);
        });

        it('exports and restores full draft snapshots cleanly and rejects malformed snapshots', function () {
            const s1 = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            s1.setRawLyrics('Hello\nWorld');
            s1.reconcileFromRawLyrics();
            s1.setMeta({ title: 'Title', artist: 'Artist', album: 'Album' });
            s1.setOption('dualLanguage', true);
            s1.setTimeOffset(0.25);
            s1.syncLine(0, 3.25, 120);

            const snap = s1.exportSnapshot();
            const s2 = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            assert.equal(s2.restoreSnapshot(null), false);
            assert.equal(s2.restoreSnapshot('bad'), false);
            assert.equal(s2.restoreSnapshot(snap), true);
            assert.equal(s2.getState().meta.title, 'Title');
            assert.equal(s2.getState().options.dualLanguage, true);
            assert.equal(s2.getState().timeOffset, 0.25);
            assert.equal(s2.getState().lines[0].time, 3);
            assert.equal(s2.getState().lines[1].time, 3);

            s2.markSaved();
            assert.equal(s2.getState().hasUnsavedChanges, false);

            // Snapshot with conflicting options enforces mutual exclusion & populates words cleanly
            s2.setLineTime(0, 4.0, 120);
            s2.toggleFlagLine(0);
            const conflicted = {
                rawLyricsText: 'One two',
                lines: [{ text: 'One two', time: 1.0, endTime: null, words: null }],
                options: { wordByWord: true, holdToSync: true },
                timeOffset: -5, // invalid negative ignored
            };
            assert.equal(s2.restoreSnapshot(conflicted), true);
            assert.equal(s2.getState().options.wordByWord, true);
            assert.equal(s2.getState().options.holdToSync, false, 'Mutual exclusion enforced on restore');
            assert.equal(s2.getState().lines[0].words.length, 2, 'Word tokens hydrated on restore');
            assert.deepEqual(s2.getState().flaggedIndices, [], 'Flags reset on restore');
            assert.equal(s2.canUndo(), false, 'History cleared on restore');
        });
    });
})(window);
