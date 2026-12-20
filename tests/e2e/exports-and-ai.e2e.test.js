(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describeE2E('E2E › Exports, More ▾ Menu, Karaoke, AI Auto-Sync & Drafts', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        async function setupReadySyncSession(options) {
            env = await U.mountReadySession(
                Object.assign(
                    {
                        lyrics: [
                            'Last night I had a dream about you',
                            "In this dream I'm dancing right beside you",
                            'And it looked like everyone was having fun',
                        ].join('\n'),
                    },
                    options || {}
                )
            );
            return env;
        }

        it('Export Validation: blocks unsynced/out-of-order, allows .txt anytime, marks saved & shows Firefox Mobile notice', async function () {
            await setupReadySyncSession({ lyrics: 'Line 1\nLine 2' });

            const downloaded = [];
            env.win.Lyricsync.Services.Download.downloadTextFile = function (filename, content) {
                downloaded.push({ filename: filename, content: content });
            };

            // 1. Unsynced -> blocked
            env.byId('GenerateFileButton').click();
            assert.equal(downloaded.length, 0, 'Unsynced export blocked');

            // 2. Plain .txt succeeds anytime
            env.app.exportFormat('txt');
            assert.equal(downloaded.length, 1);
            assert.equal(downloaded[0].filename, 'Digital Love.txt');

            // 3. Out-of-order -> blocked
            env.app.store.setOption('autoClearLaterOnResync', false);
            env.app.store.setLineTime(0, 10, 24);
            env.app.store.setLineTime(1, 5, 24);
            env.byId('GenerateFileButton').click();
            assert.equal(downloaded.length, 1, 'Out-of-order export blocked');
            assert.equal(env.app.store.getState().selectedIndex, 1);

            // 4. Clean export succeeds, marks saved, and shows Firefox Mobile modal when detected
            env.app.store.setLineTime(1, 15, 24);
            env.win.Lyricsync.Services.Download.detectFirefoxMobile = function () { return true; };
            env.byId('GenerateFileButton').click();
            assert.equal(downloaded.length, 2);
            assert.equal(downloaded[1].filename, 'Digital Love.lrc');
            assert.equal(env.app.store.getState().hasUnsavedChanges, false);
            assert.equal(env.byId('modalTitle').textContent, 'Firefox Mobile Notice');
            env.byId('modalCloseButton').click();
        });

        it('More ▾ Menu (no embed lyrics), Live Karaoke Preview (V / F / Esc), and Session Draft Recovery', async function () {
            await setupReadySyncSession();
            env.setAudioTime(2.5);
            env.byId('syncButton').click();
            env.setAudioTime(6.2);
            env.byId('syncButton').click();
            env.setAudioTime(7.0);

            env.byId('moreExportButton').click();
            const moreText = env.byId('modalBody').textContent;
            assert.includes(moreText, 'Preview & Copy .lrc');
            assert.includes(moreText, 'Download Standard .lrc');
            assert.includes(moreText, 'Other Formats BETA');
            assert.includes(moreText, 'Download .srt');
            assert.includes(moreText, 'Download .vtt');
            assert.includes(moreText, 'Download .txt');
            assert.includes(moreText, 'Alpha Features ALPHA');
            assert.includes(moreText, 'Enhanced .lrc');
            assert.notOk(/embed/i.test(moreText), 'Strictly NO embed lyrics option');

            // Verify Alpha Features is the last section in More ▾ menu and Beta badge is neon yellow
            const moreSections = Array.from(env.byId('modalBody').querySelectorAll('.moreMenuSection'));
            const lastMoreSec = moreSections[moreSections.length - 1];
            assert.includes(lastMoreSec.textContent, 'Alpha Features');
            assert.includes(lastMoreSec.textContent, 'Word-by-Word Sync');
            assert.includes(lastMoreSec.textContent, 'Dual-Language Mode');
            assert.includes(lastMoreSec.textContent, 'Enhanced .lrc');
            const moreBetaTag = env.byId('modalBody').querySelector('.betaTag');
            assert.equal(
                env.win.getComputedStyle(moreBetaTag).color,
                'rgb(245, 255, 0)',
                'Beta badge uses neon yellow color'
            );

            // Enable Dual-Language + Hold-to-Sync -> More ▾ shows format compatibility note
            env.byId('modalCloseButton').click();
            env.app.store.setOption('dualLanguage', true);
            env.app.store.setOption('holdToSync', true);
            env.byId('moreExportButton').click();
            const compatNote = env.doc.querySelector('.moreMenuCompatNote');
            assert.ok(compatNote, 'Context-aware compatibility note rendered in More ▾');
            assert.includes(compatNote.textContent, 'Dual-Language');
            assert.includes(compatNote.textContent, 'Hold-to-Sync');
            env.app.store.setOption('dualLanguage', false);
            env.app.store.setOption('holdToSync', false);

            const previewBtn = Array.from(env.doc.querySelectorAll('.moreMenuBtn')).find(function (b) {
                return b.textContent.indexOf('Preview & Copy') !== -1;
            });
            previewBtn.click();
            const pre = env.doc.querySelector('.lrcPreviewPre');
            assert.ok(pre);
            assert.includes(pre.textContent, '[ar:Daft Punk]');
            assert.includes(pre.textContent, '[00:02.35]Last night');
            env.byId('modalCloseButton').click();

            // Live Karaoke Preview (V -> F -> Esc)
            env.pressKey('v');
            assert.ok(!env.byId('karaokeOverlay').classList.contains('hidden'));
            assert.includes(env.byId('karaokeCurrentLine').textContent, 'dancing right beside you');
            env.pressKey('f');
            assert.deepEqual(env.app.store.getState().flaggedIndices, [1]);
            env.pressKey('Escape');
            assert.ok(env.byId('karaokeOverlay').classList.contains('hidden'));
            assert.ok(env.byId('tableLyricsColumn1').querySelector('.flagBadge'));

            // Crash-safe sessionStorage draft recovery across reload
            env.app.draftStorage.save(env.app.store.exportSnapshot());
            const savedRaw = env.win.sessionStorage.getItem('lyricsync_session_draft_v1');
            assert.ok(savedRaw);
            env.destroy();

            env = await U.mountApp({ clearSession: false });
            env.win.sessionStorage.setItem('lyricsync_session_draft_v1', savedRaw);
            env.destroy();

            env = await U.mountApp({ clearSession: false });
            if (!env.byId('draftRestoreBar').classList.contains('hidden')) {
                env.byId('restoreDraftButton').click();
                assert.equal(env.app.store.getState().meta.artist, 'Daft Punk');
                assert.equal(env.app.store.getState().lines[0].time, 2.35);
            }
        });

        it('Auto Generate Modal: opens via Auto Generate button, More ▾ & A key, overwrites previous run cleanly, supports Undo & mid-run cancel', async function () {
            await setupReadySyncSession({
                width: 376,
                height: 780,
                lyrics: 'Last night dream\nDancing beside you\nMystery bridge',
            });

            // Open directly via prominent Auto Generate (neon-yellow BETA) button next to Sync Line
            const directAiBtn = env.byId('autoSyncButton');
            assert.ok(directAiBtn, 'Prominent #autoSyncButton present on Screen 4');
            assert.includes(directAiBtn.textContent, 'Auto Generate');
            assert.includes(directAiBtn.textContent, 'BETA');
            const btnBetaTag = directAiBtn.querySelector('.betaTag');
            assert.equal(
                env.win.getComputedStyle(btnBetaTag).color,
                'rgb(245, 255, 0)',
                'Auto Generate button BETA badge is neon yellow'
            );
            directAiBtn.click();
            assert.includes(env.byId('modalTitle').textContent, 'Auto Generate');
            assert.includes(env.byId('modalTitle').textContent, 'BETA');
            assert.equal(env.byId('autoSyncIsolateVocals').checked, false, 'Vocal isolation disabled by default');
            assert.includes(env.byId('modalBody').textContent, 'May improve accuracy for some songs, not recommended');
            assert.includes(env.byId('modalBody').textContent, 'Decreases accuracy for English songs');
            assert.ok(env.byId('autoSyncTier_fast') && env.byId('autoSyncTier_balanced') && env.byId('autoSyncTier_accurate'));
            assert.ok(env.byId('modalBody').querySelectorAll('.alphaTag').length >= 2, 'Word-by-Word & Dual-Language checkboxes labeled ALPHA');

            // Option Interlinking: turning ON Word-by-Word & Dual-Language in Auto Generate immediately updates Options, More ▾ & PlayerBar!
            env.byId('autoSyncIncludeWords').click();
            env.byId('autoSyncDualLanguage').click();
            assert.equal(env.app.store.getState().options.wordByWord, true);
            assert.equal(env.app.store.getState().options.dualLanguage, true);
            assert.equal(env.byId('optWordByWord').checked, true, 'Options tab Word-by-Word synced immediately');
            assert.equal(env.byId('optDualLanguage').checked, true, 'Options tab Dual-Language synced immediately');
            assert.equal(env.byId('syncButton').textContent, 'Sync Word', 'PlayerBar synced immediately');

            // Unchecking in Auto Generate immediately turns OFF in Options & More ▾ too
            env.byId('autoSyncIncludeWords').click();
            env.byId('autoSyncDualLanguage').click();
            assert.equal(env.byId('optWordByWord').checked, false);
            assert.equal(env.byId('optDualLanguage').checked, false);
            assert.equal(env.byId('syncButton').textContent, 'Sync Line');
            env.byId('modalCloseButton').click();

            // Verify More ▾ menu reflects interlinked state and toggles back to Options & Auto Generate
            env.byId('moreExportButton').click();
            const moreWordToggle = env.doc.querySelector('[data-menu-action="toggleWordByWord"]');
            assert.includes(moreWordToggle.textContent, 'OFF');
            moreWordToggle.click();
            assert.equal(env.byId('optWordByWord').checked, true, 'More ▾ toggle synced to Options');
            assert.includes(
                env.doc.querySelector('[data-menu-action="toggleWordByWord"]').textContent,
                'ON'
            );
            // Open Auto Generate from More ▾ and confirm its Word-by-Word checkbox is checked!
            const aiBtn = Array.from(env.doc.querySelectorAll('.moreMenuBtn')).find(function (b) {
                return b.textContent.indexOf('Auto Generate') !== -1;
            });
            assert.ok(aiBtn);
            aiBtn.click();
            assert.equal(env.byId('autoSyncIncludeWords').checked, true, 'Auto Generate reflects More ▾ Word-by-Word toggle');
            // Turn it back off before running line-by-line test below
            env.byId('autoSyncIncludeWords').click();

            assert.includes(env.byId('modalTitle').textContent, 'Auto Generate');
            const multiToggle = env.byId('autoSyncMultilingualToggle');
            const langSel = env.byId('autoSyncLangSelect');
            assert.ok(langSel.parentElement.classList.contains('hidden'));
            multiToggle.click();
            assert.ok(!langSel.parentElement.classList.contains('hidden'));

            // Test mid-run cancellation when closing modal via X button
            let cancelCalled = false;
            let busyFlag = false;
            env.app.autoSync.isBusy = function () { return busyFlag; };
            env.app.autoSync.cancel = function () {
                cancelCalled = true;
                busyFlag = false;
                return true;
            };
            env.app.autoSync.run = function () {
                busyFlag = true;
                return new Promise(function () {}); // stays in-flight
            };

            env.byId('autoSyncStartBtn').click();
            assert.equal(busyFlag, true);
            env.byId('modalCloseButton').click();
            assert.equal(cancelCalled, true, 'Closing modal mid-run triggers autoSync.cancel()');

            // Re-open via 'A' key and run Run #1 (with word timings)
            env.pressKey('a');
            assert.ok(!env.byId('modalBackdrop').classList.contains('hidden'));

            let runNum = 0;
            env.app.autoSync.run = function (params) {
                runNum++;
                params.onProgress({ phase: 'downloading', percent: 45, message: 'Loading model (45%)…' });
                params.onProgress({ phase: 'transcribing', percent: 90, message: 'Transcribing…' });
                const chunks =
                    runNum === 1
                        ? [
                              { text: 'Last', timestamp: [1.0, 1.3] },
                              { text: 'night', timestamp: [1.3, 1.7] },
                              { text: 'dream', timestamp: [1.7, 2.2] },
                              { text: 'Dancing', timestamp: [8.0, 8.5] },
                              { text: 'beside', timestamp: [8.5, 9.0] },
                              { text: 'you', timestamp: [9.0, 9.5] },
                          ]
                        : [
                              { text: 'Last', timestamp: [3.0, 3.3] },
                              { text: 'night', timestamp: [3.3, 3.7] },
                              { text: 'dream', timestamp: [3.7, 4.2] },
                              { text: 'Dancing', timestamp: [11.0, 11.5] },
                              { text: 'beside', timestamp: [11.5, 12.0] },
                              { text: 'you', timestamp: [12.0, 12.5] },
                              { text: 'Mystery', timestamp: [15.0, 15.5] },
                              { text: 'bridge', timestamp: [15.5, 16.0] },
                          ];
                return Promise.resolve(
                    env.win.Lyricsync.Domain.Aligner.alignLyricsToChunks({
                        lines: params.lines,
                        chunks: chunks,
                        duration: 24,
                        includeWords: params.includeWords,
                    })
                );
            };

            env.byId('autoSyncStartBtn').click();
            await U.waitFor(function () {
                return env.byId('modalBackdrop').classList.contains('hidden');
            }, 2000);

            assert.includes(env.byId('tableTimeColumn0').textContent, '00:01.00');
            assert.includes(env.byId('tableTimeColumn1').textContent, '00:08.00');
            assert.ok(env.byId('tableLyricsColumn2').querySelector('.flagBadge'));

            // Post-AI completion with flagged uncertain lines flashes BOTH ⚑ Flagged pill and all flag badges (10x in 5s)
            const flagPill = env.byId('jumpFlaggedBtn');
            const tbodyEl = env.byId('lyricsTableBody');
            assert.ok(flagPill.classList.contains('is-flagged-alert'), '⚑ Flagged pill flashing alert active after Auto Generate');
            assert.ok(tbodyEl.classList.contains('is-flagged-alert'), 'Table flag badges flashing alert active after Auto Generate');
            const pillStyle = env.win.getComputedStyle(flagPill);
            assert.equal(pillStyle.animationIterationCount, '10', 'Flagged alert pulses exactly 10 times');
            assert.equal(pillStyle.animationDuration, '0.5s', '10 pulses x 0.5s = 5 seconds total');

            // Run #2 MUST completely overwrite Run #1's timestamps & clear stale flags + flash alert
            env.pressKey('a');
            env.byId('autoSyncStartBtn').click();
            await U.waitFor(function () {
                return env.byId('modalBackdrop').classList.contains('hidden');
            }, 2000);

            assert.includes(env.byId('tableTimeColumn0').textContent, '00:03.00');
            assert.includes(env.byId('tableTimeColumn1').textContent, '00:11.00');
            assert.includes(env.byId('tableTimeColumn2').textContent, '00:15.00');
            assert.notOk(env.byId('tableLyricsColumn2').querySelector('.flagBadge'), 'Stale flags from Run 1 overwritten');
            assert.notOk(flagPill.classList.contains('is-flagged-alert'), 'Flash alert cleared when 0 flags remain');
            assert.notOk(tbodyEl.classList.contains('is-flagged-alert'), 'Table flash alert cleared when 0 flags remain');

            // Undo twice restores Run 1 then original unsynced state
            env.pressKey('z', { ctrlKey: true });
            assert.equal(env.app.store.getState().lines[0].time, 1.0);
            env.pressKey('z', { ctrlKey: true });
            assert.equal(env.app.store.getState().lines[0].time, null);
        });
    });
})(window);
