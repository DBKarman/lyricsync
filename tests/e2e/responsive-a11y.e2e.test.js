(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    const BREAKPOINTS = [
        { name: 'Mobile-376', width: 376, height: 780 },
        { name: 'Compact-580', width: 580, height: 800 },
        { name: 'MobileEdge-659', width: 659, height: 800 },
        { name: 'Tablet-768', width: 768, height: 900 },
        { name: 'Desktop-1280', width: 1280, height: 820 },
        { name: 'Wide-1920', width: 1920, height: 1000 },
    ];

    describeE2E('E2E › Responsive Geometry (6 Breakpoints), Classic Theme Guard & A11y', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        async function mountSyncedAt(width, height) {
            env = await U.mountReadySession({
                width: width,
                height: height,
                duration: 16,
                lyrics: 'Line one lyrics\nLine two lyrics\nLine three lyrics',
                waitForWaveform: true,
            });
            return env;
        }

        BREAKPOINTS.forEach(function (bp) {
            it(bp.name + ' (' + bp.width + 'px): zero overflow, zero overlap, classic palette & zero A11y violations across all 5 screens', async function () {
                await mountSyncedAt(bp.width, bp.height);

                const screenButtons = [
                    { id: 'topBarSyncLinesButton', label: 'Screen 4 (Sync)' },
                    { id: 'topBarOptionsButton', label: 'Screen 5 (Options)' },
                    { id: 'topBarSongInfoButton', label: 'Screen 3 (Song Info)' },
                    { id: 'topBarUploadFileButton', label: 'Screen 2 (Upload)' },
                    { id: 'topBarEntryLyricsButton', label: 'Screen 1 (Lyrics)' },
                ];

                const topBarBtns = Array.from(env.doc.querySelectorAll('#topBar button'));

                for (let i = 0; i < screenButtons.length; i++) {
                    const sb = screenButtons[i];
                    env.byId(sb.id).click();
                    const tag = bp.name + ' ' + sb.label;

                    TF.layout.assertNoHorizontalOverflow(env.doc, bp.width, tag);
                    TF.layout.assertNoSiblingOverlap(topBarBtns, tag + ' #topBar');
                    TF.layout.assertWithinViewport(topBarBtns, bp.width, tag + ' #topBar');
                    TF.layout.assertClassicTheme(env.win, env.doc);
                    TF.a11y.audit(env.doc);
                    TF.a11y.auditContrast(env.win, env.doc);

                    if (bp.width <= 659) {
                        TF.a11y.auditTouchTargets(env.win, env.doc, tag);
                    }

                    if (sb.id === 'topBarSyncLinesButton') {
                        const playerBtns = Array.from(env.doc.querySelectorAll('#audioPlayerBar button'));
                        TF.layout.assertNoSiblingOverlap(playerBtns, tag + ' #audioPlayerBar');
                        TF.layout.assertWithinViewport(playerBtns, bp.width, tag + ' #audioPlayerBar');
                    }
                }
            });
        });

        it('Modals & Overlays (More ▾, AI Auto-Sync, Help, Karaoke) pass A11y, Classic Theme & 376px mobile geometry', async function () {
            await mountSyncedAt(376, 780);

            // 1. More ▾ menu modal + Tab focus trap + WCAG contrast
            env.byId('moreExportButton').click();
            TF.layout.assertNoHorizontalOverflow(env.doc, 376, 'More ▾ modal at 376px');
            TF.a11y.audit(env.doc);
            TF.a11y.auditContrast(env.win, env.doc);
            TF.a11y.assertFocusTrapped(env.win, env.byId('modalBackdrop'), 'More ▾ modal');
            env.byId('modalCloseButton').click();

            // 2. Auto Generate modal + Tab focus trap + WCAG contrast
            env.pressKey('a');
            TF.layout.assertNoHorizontalOverflow(env.doc, 376, 'Auto Generate modal at 376px');
            TF.a11y.audit(env.doc);
            TF.a11y.auditContrast(env.win, env.doc);
            TF.a11y.assertFocusTrapped(env.win, env.byId('modalBackdrop'), 'Auto Generate modal');
            env.byId('modalCloseButton').click();

            // 3. Help modal
            env.byId('hintsButton').click();
            TF.layout.assertNoHorizontalOverflow(env.doc, 376, 'Help modal at 376px');
            TF.a11y.audit(env.doc);
            env.byId('modalCloseButton').click();

            // 4. Live Karaoke overlay + Tab focus trap + focus restoration
            const syncBtn = env.byId('syncButton');
            syncBtn.focus();
            env.pressKey('v');
            TF.layout.assertNoHorizontalOverflow(env.doc, 376, 'Karaoke overlay at 376px');
            TF.a11y.audit(env.doc);
            TF.a11y.assertFocusTrapped(env.win, env.byId('karaokeOverlay'), 'Karaoke overlay');
            env.pressKey('Escape');
            assert.equal(env.doc.activeElement, syncBtn, 'Karaoke close restores previous focus');
        });

        it('Pre-release layout invariants: single-row Generate File at 844px & 660px (incl. Enhanced LRC), permanent ⚙ Options icon, and <1100px credit auto-hide', async function () {
            // 1. 844px & 660px: Generate File + More MUST stay on the exact same row as Sync Line (never double-height!)
            for (const width of [844, 660]) {
                await mountSyncedAt(width, 820);
                const optsBtn = env.byId('topBarOptionsButton');
                assert.equal(optsBtn.textContent.trim(), '⚙', 'Options button is permanently cog icon at ' + width + 'px');
                assert.equal(optsBtn.getAttribute('aria-label'), 'Options');

                // Standard Generate File row alignment
                const syncRect = env.byId('syncButton').getBoundingClientRect();
                const genRect = env.byId('GenerateFileButton').getBoundingClientRect();
                const moreRect = env.byId('moreExportButton').getBoundingClientRect();
                const ctrlRect = env.byId('controlsContainer').getBoundingClientRect();
                assert.ok(
                    Math.abs(genRect.top - syncRect.top) <= 4,
                    'Generate File stays on same single row as Sync Line at ' + width + 'px (syncTop=' + syncRect.top + ', genTop=' + genRect.top + ')'
                );
                assert.ok(Math.abs(moreRect.top - syncRect.top) <= 4, 'More button stays on same single row at ' + width + 'px');
                assert.ok(ctrlRect.height <= 64, 'Bottom controls stay single-row height <= 64px at ' + width + 'px, got ' + ctrlRect.height);

                // Enhanced LRC wider purple button ALSO stays on the exact same single row!
                env.app.store.setOption('wordByWord', true);
                env.app.store.syncWord(1.5, 16);
                const enhGenRect = env.byId('GenerateFileButton').getBoundingClientRect();
                const enhCtrlRect = env.byId('controlsContainer').getBoundingClientRect();
                assert.ok(
                    Math.abs(enhGenRect.top - syncRect.top) <= 4 && enhCtrlRect.height <= 64,
                    'Enhanced LRC purple Generate button stays single-row at ' + width + 'px (height=' + enhCtrlRect.height + ')'
                );
                TF.layout.assertNoHorizontalOverflow(env.doc, width, 'Single-row check ' + width + 'px');
                env.destroy();
                env = null;
            }

            // 2. "Made with ❤️ by DBK" (.licence) hidden at 1099px (< 1100px) and visible at 1100px
            await mountSyncedAt(1099, 820);
            const lic1099 = env.doc.querySelector('#audioPlayerBar .licence');
            assert.equal(env.win.getComputedStyle(lic1099).display, 'none', 'DBK credit hidden at 1099px (<1100px)');
            env.destroy();
            env = null;

            await mountSyncedAt(1100, 820);
            const lic1100 = env.doc.querySelector('#audioPlayerBar .licence');
            assert.notEqual(env.win.getComputedStyle(lic1100).display, 'none', 'DBK credit visible at 1100px');
            assert.equal(env.byId('topBarOptionsButton').textContent.trim(), '⚙', 'Options button is permanently cog icon at 1100px');
        });
    });
})(window);
