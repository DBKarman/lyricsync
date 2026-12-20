(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeMatrix;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describe('Matrix › Cross-Surface Option Interlinking Matrix', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        function assertAllSurfacesInSync(expected) {
            const st = env.app.store.getState();
            assert.equal(st.options.wordByWord, expected.wordByWord, 'store.wordByWord');
            assert.equal(st.options.dualLanguage, expected.dualLanguage, 'store.dualLanguage');
            assert.equal(st.options.holdToSync, expected.holdToSync, 'store.holdToSync');
            assert.notOk(st.options.wordByWord && st.options.holdToSync, 'wordByWord and holdToSync mutually exclusive');

            // 1. Options tab checkboxes
            assert.equal(env.byId('optWordByWord').checked, expected.wordByWord, '#optWordByWord');
            assert.equal(env.byId('optDualLanguage').checked, expected.dualLanguage, '#optDualLanguage');
            assert.equal(env.byId('optHoldToSync').checked, expected.holdToSync, '#optHoldToSync');

            // 2. PlayerBar Sync Button label
            const expectedBtn = expected.wordByWord ? 'Sync Word' : expected.holdToSync ? 'Hold Sync' : 'Sync Line';
            assert.equal(env.byId('syncButton').textContent, expectedBtn, '#syncButton label');

            // 3. Active Modes banner
            const banner = env.byId('activeModesBanner');
            if (expected.wordByWord) assert.includes(banner.textContent, 'Word-by-Word');
            else assert.notIncludes(banner.textContent, 'Word-by-Word');
            if (expected.dualLanguage) assert.includes(banner.textContent, 'Dual-Language');
            else assert.notIncludes(banner.textContent, 'Dual-Language');
            if (expected.holdToSync) assert.includes(banner.textContent, 'Hold-to-Sync');
            else assert.notIncludes(banner.textContent, 'Hold-to-Sync');

            // 4. More ▾ menu reflects exact ON/OFF state
            env.byId('moreExportButton').click();
            const moreWord = env.doc.querySelector('[data-menu-action="toggleWordByWord"]').textContent;
            const moreDual = env.doc.querySelector('[data-menu-action="toggleDualLanguage"]').textContent;
            assert.includes(moreWord, expected.wordByWord ? 'ON' : 'OFF', 'More ▾ Word-by-Word state');
            assert.includes(moreDual, expected.dualLanguage ? 'ON' : 'OFF', 'More ▾ Dual-Language state');
            env.byId('modalCloseButton').click();

            // 5. Auto Generate modal reflects exact checkbox state
            env.byId('autoSyncButton').click();
            assert.equal(env.byId('autoSyncIncludeWords').checked, expected.wordByWord, 'Auto Generate wordCb');
            assert.equal(env.byId('autoSyncDualLanguage').checked, expected.dualLanguage, 'Auto Generate dualCb');
            env.byId('modalCloseButton').click();
        }

        it('keeps Options, More ▾, Auto Generate, PlayerBar, Active Banner, Sync Table & Karaoke 100% synchronized from every toggle surface', async function () {
            env = await U.mountReadySession({
                lyrics: 'Hello world\nHola mundo\nGood night\nBuenas noches',
            });

            // Baseline: all alpha/advanced modes OFF
            assertAllSurfacesInSync({ wordByWord: false, dualLanguage: false, holdToSync: false });

            // Surface A: Toggle ON from Auto Generate modal -> propagates everywhere
            env.byId('autoSyncButton').click();
            env.byId('autoSyncIncludeWords').click();
            env.byId('autoSyncDualLanguage').click();
            env.byId('modalCloseButton').click();
            assertAllSurfacesInSync({ wordByWord: true, dualLanguage: true, holdToSync: false });

            // Surface B: Enable Hold-to-Sync from Options tab -> automatically disables Word-by-Word everywhere!
            env.byId('topBarOptionsButton').click();
            env.byId('optHoldToSync').click();
            env.byId('optionsBackButton').click();
            assertAllSurfacesInSync({ wordByWord: false, dualLanguage: true, holdToSync: true });

            // Surface C: Toggle Word-by-Word ON from More ▾ menu -> automatically disables Hold-to-Sync everywhere!
            env.byId('moreExportButton').click();
            env.doc.querySelector('[data-menu-action="toggleWordByWord"]').click();
            env.doc.querySelector('[data-menu-action="toggleDualLanguage"]').click();
            env.byId('modalCloseButton').click();
            assertAllSurfacesInSync({ wordByWord: true, dualLanguage: false, holdToSync: false });

            // Surface D: Sync word timings, then disable Word-by-Word -> reverts lines to word 0, Undo restores Word-by-Word everywhere!
            env.setAudioTime(1.65);
            env.byId('syncButton').click();
            env.setAudioTime(2.65);
            env.byId('syncButton').click();
            env.byId('topBarOptionsButton').click();
            env.byId('optWordByWord').click();
            env.byId('optionsBackButton').click();
            assertAllSurfacesInSync({ wordByWord: false, dualLanguage: false, holdToSync: false });
            assert.equal(env.app.store.getState().lines[0].time, 1.5);
            assert.equal(env.app.store.getState().lines[0].words, null);

            // Ctrl+Z Undo restores Word-by-Word ON across ALL surfaces!
            env.pressKey('z', { ctrlKey: true });
            assertAllSurfacesInSync({ wordByWord: true, dualLanguage: false, holdToSync: false });
            assert.equal(env.app.store.getState().lines[0].words[1].time, 2.5);

            // Surface E: Screen 3 <-> Screen 5 time offset stays bidirectionally locked
            env.byId('topBarSongInfoButton').click();
            const infoSel = env.byId('cogPopupSelectTimeOffset');
            infoSel.value = '0.250';
            infoSel.dispatchEvent(new env.win.Event('change', { bubbles: true }));
            assert.equal(env.byId('optTimeOffsetSelect').value, '0.250');

            env.byId('topBarOptionsButton').click();
            const optSel = env.byId('optTimeOffsetSelect');
            optSel.value = '0.050';
            optSel.dispatchEvent(new env.win.Event('change', { bubbles: true }));
            assert.equal(env.byId('cogPopupSelectTimeOffset').value, '0.050');
        });
    });
})(window);
