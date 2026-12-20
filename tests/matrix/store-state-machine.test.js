(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeMatrix;
    const it = TF.it;
    const assert = TF.assert;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    function assertStoreInvariants(store, stepTag) {
        const st = store.getState();

        // 1. Mutual exclusion between wordByWord and holdToSync
        assert.notOk(st.options.wordByWord && st.options.holdToSync, stepTag + ': mutual exclusion violated');

        // 2. rawLyricsText strictly matches joined lines (when lines exist)
        if (st.lines.length > 0) {
            const joined = st.lines.map(function (l) { return l.text || ''; }).join('\n');
            assert.equal(st.rawLyricsText, joined, stepTag + ': rawLyricsText diverged from lines');
        }

        // 3. Selection bounds
        if (st.lines.length > 0) {
            assert.ok(st.selectedIndex >= 0 && st.selectedIndex < st.lines.length, stepTag + ': selectedIndex out of bounds');
        } else {
            assert.equal(st.selectedIndex, 0);
        }

        // 4. Flagged indices strictly in bounds and unique
        const seenFlags = new Set();
        for (let i = 0; i < st.flaggedIndices.length; i++) {
            const fi = st.flaggedIndices[i];
            assert.ok(fi >= 0 && fi < st.lines.length, stepTag + ': flag index out of bounds');
            assert.notOk(seenFlags.has(fi), stepTag + ': duplicate flag index');
            seenFlags.add(fi);
        }

        // 5. All present timestamps are finite & in [0, 120]
        for (let i = 0; i < st.lines.length; i++) {
            const l = st.lines[i];
            if (l.time !== null) {
                assert.ok(typeof l.time === 'number' && Number.isFinite(l.time) && l.time >= 0 && l.time <= 120.01, stepTag + ': invalid line time');
            }
            if (l.endTime !== null) {
                assert.ok(typeof l.endTime === 'number' && Number.isFinite(l.endTime) && l.endTime >= 0 && l.endTime <= 120.01, stepTag + ': invalid endTime');
            }
            if (Array.isArray(l.words)) {
                for (let w = 0; w < l.words.length; w++) {
                    const wt = l.words[w].time;
                    if (wt !== null) {
                        assert.ok(typeof wt === 'number' && Number.isFinite(wt) && wt >= 0 && wt <= 120.01, stepTag + ': invalid word time');
                    }
                }
            }
        }

        // 6. History cap respected
        assert.ok(st.history.length <= 20, stepTag + ': history exceeded maxHistory');
    }

    describe('Matrix › Stateful Model-Based Store Fuzzing (500-Step State Machine)', function () {
        it('maintains all Store invariants across 500 seeded random transitions + Undo/Redo & Snapshot round-trips', function () {
            const rng = TF.fuzz.createRng(202699);
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies, maxHistory: 20 });
            store.setAudioDuration(120);
            store.setRawLyrics('Alpha one\nBeta two\nGamma three\nDelta four');
            store.reconcileFromRawLyrics();

            const actions = [
                'syncLine',
                'syncWord',
                'holdSync',
                'toggleWord',
                'toggleDual',
                'toggleHold',
                'toggleAutoClear',
                'setLineTime',
                'nudge',
                'shiftAll',
                'clearLine',
                'insertLine',
                'removeLine',
                'instrumental',
                'editLine',
                'flag',
                'autoSync',
                'undo',
                'redo',
            ];

            for (let step = 0; step < 500; step++) {
                const st = store.getState();
                const action = rng.pick(actions);
                const idx = st.lines.length > 0 ? rng.int(0, st.lines.length - 1) : 0;
                const t = Math.round(rng.next() * 115 * 100) / 100;

                switch (action) {
                    case 'syncLine':
                        store.syncLine(idx, t, 120);
                        break;
                    case 'syncWord':
                        if (st.options.wordByWord) store.syncWord(t, 120);
                        else store.syncLine(idx, t, 120);
                        break;
                    case 'holdSync':
                        store.beginHoldSync(idx, t, 120);
                        store.endHoldSync(Math.min(120, t + 1.2), 120);
                        break;
                    case 'toggleWord':
                        store.setOption('wordByWord', !st.options.wordByWord);
                        break;
                    case 'toggleDual':
                        store.setOption('dualLanguage', !st.options.dualLanguage);
                        break;
                    case 'toggleHold':
                        store.setOption('holdToSync', !st.options.holdToSync);
                        break;
                    case 'toggleAutoClear':
                        store.setOption('autoClearLaterOnResync', !st.options.autoClearLaterOnResync);
                        break;
                    case 'setLineTime':
                        store.setLineTime(idx, t, 120);
                        break;
                    case 'nudge':
                        store.nudgeLine(idx, rng.pick([-0.2, 0.2]), 120);
                        break;
                    case 'shiftAll':
                        store.shiftAllTimestamps(rng.pick([-0.5, 0.5]), 120);
                        break;
                    case 'clearLine':
                        store.clearLineTime(idx);
                        break;
                    case 'insertLine':
                        if (st.lines.length < 15) store.insertLineAfter(idx, 'New word ' + step, false);
                        break;
                    case 'removeLine':
                        if (st.lines.length > 2) store.removeLineAt(idx);
                        break;
                    case 'instrumental':
                        if (st.lines.length < 15) store.insertInstrumentalBreak(t, 120);
                        break;
                    case 'editLine':
                        store.startEditing(idx);
                        store.commitEdit('Edited line ' + step + ' text');
                        break;
                    case 'flag':
                        store.toggleFlagLine(idx);
                        break;
                    case 'autoSync':
                        store.applyAutoSyncResult(
                            {
                                lines: st.lines.map(function (l, i) {
                                    const lt = Math.min(119, i * 2.0);
                                    return {
                                        text: l.text,
                                        time: lt,
                                        endTime: Math.min(120, lt + 1.2),
                                        words: l.text.trim() ? [{ text: l.text.trim().split(/\s+/)[0], time: lt }] : null,
                                    };
                                }),
                                estimatedLineIndices: st.lines.length > 1 ? [st.lines.length - 1] : [],
                            },
                            { flagEstimated: true, includeWords: rng.int(0, 1) === 1 }
                        );
                        break;
                    case 'undo':
                        store.undo();
                        break;
                    case 'redo':
                        store.redo();
                        break;
                }

                assertStoreInvariants(store, 'step=' + step + ' (' + action + ')');

                // Periodically assert full snapshot export -> restore exact isomorphism
                if (step % 50 === 0) {
                    const snap = store.exportSnapshot();
                    const clone = Core.createStore({ lrc: LRC, strategies: SyncStrategies, maxHistory: 20 });
                    clone.setAudioDuration(120);
                    assert.equal(clone.restoreSnapshot(snap), true);
                    assertStoreInvariants(clone, 'snapshot-clone@' + step);
                    assert.equal(clone.getState().rawLyricsText, store.getState().rawLyricsText);
                    assert.deepEqual(clone.getState().options, store.getState().options);
                }
            }
        });
    });
})(window);
