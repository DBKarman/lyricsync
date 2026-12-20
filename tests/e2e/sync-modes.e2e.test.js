(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describeE2E('E2E › Sync Modes, Inline Editing, Shortcuts & Stress', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        async function setupReadySyncSession(options) {
            env = await U.mountReadySession(options);
            return env;
        }

        it('Standard Sync: button/P/Shift, inline edits, click-to-seek, shortcuts, undo/redo, and LCS preservation', async function () {
            await setupReadySyncSession();
            assert.notOk(env.win.__xss, 'XSS payload rendered safely as text');
            assert.includes(env.byId('tableLyricsColumn3').textContent, '<img src=x');

            env.setAudioTime(2.5);
            env.byId('syncButton').click();
            env.setAudioTime(6.2);
            env.pressKey('p');
            env.setAudioTime(11.8);
            env.pressKey('Shift');

            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.35');
            assert.equal(env.byId('tableTimeColumn1').textContent, '00:06.05');
            assert.equal(env.byId('tableTimeColumn2').textContent, '00:11.65');
            assert.includes(env.doc.title, '(3/4)');

            // Click timestamp seeks audio
            env.byId('tableTimeColumn1').click();
            assert.approx(env.byId('audioPlayback').currentTime, 6.05, 0.05);

            // Double-click timestamp edits exact value
            env.byId('tableTimeColumn0').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            const timeInp = env.doc.querySelector('.tableTimeInput');
            assert.ok(timeInp, 'Timestamp inline input opened');
            timeInp.value = '00:02.50';
            timeInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.50');

            // Double-click lyric text edits inline
            env.byId('tableLyricsColumn0').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            const lyricInp = env.doc.querySelector('.tableLyricsColumnInput');
            assert.ok(lyricInp, 'Lyric inline input opened');
            lyricInp.value = 'Edited line one';
            lyricInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(env.byId('tableLyricsColumn0').textContent, 'Edited line one');

            // Shortcuts: nudge ], [, Undo Ctrl+Z, Redo Ctrl+Shift+Z, speed ,/., mute M, Backspace clear
            env.pressKey(']');
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.60');
            env.pressKey('[');
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.50');
            env.pressKey('z', { ctrlKey: true });
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.60');
            env.pressKey('z', { ctrlKey: true, shiftKey: true });
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.50');

            env.pressKey(',');
            assert.equal(env.byId('audioPlayback').playbackRate, 0.75);
            env.pressKey('.');
            assert.equal(env.byId('audioPlayback').playbackRate, 1.0);
            env.pressKey('m');
            assert.equal(env.byId('audioPlayback').muted, true);
            env.pressKey('m');
            assert.equal(env.byId('audioPlayback').muted, false);

            // Instrumental break (I)
            env.setAudioTime(14.0);
            env.pressKey('j');
            env.pressKey('j');
            env.pressKey('j');
            env.pressKey('i');
            assert.equal(env.app.store.getState().lines.length, 5);
            assert.ok(env.doc.querySelector('.instrumentalPlaceholder'), 'Instrumental row rendered');

            // Back to Screen 1: edit line 3 text, return to Screen 4 -> line 0..2 timestamps preserved via LCS
            env.byId('topBarEntryLyricsButton').click();
            const updated = env.byId('lyricsTextArea').value.replace('having fun', 'having so much fun');
            env.enterLyrics(updated);
            env.byId('topBarSyncLinesButton').click();
            assert.equal(env.byId('tableTimeColumn0').textContent, '00:02.50');
            assert.equal(env.byId('tableTimeColumn1').textContent, '00:06.05');
        });

        it('Row Add/Remove, Last-Line Guard, Escape Cancel Edit & Invalid Timestamp Guard', async function () {
            await setupReadySyncSession({ lyrics: 'Only A\nOnly B' });

            env.doc.querySelectorAll('button[title="Add line below"]')[0].click();
            const inp = env.doc.querySelector('.tableLyricsColumnInput');
            assert.ok(inp, 'Inline edit opened on newly added row');
            inp.value = 'Inserted Middle';
            inp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(env.app.store.getState().lines.length, 3);
            assert.equal(env.byId('lyricsTextArea').value, 'Only A\nInserted Middle\nOnly B');

            const histBefore = env.app.store.getState().history.length;
            env.byId('tableLyricsColumn0').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            const editInp = env.doc.querySelector('.tableLyricsColumnInput');
            editInp.value = 'Should Not Save';
            editInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            assert.equal(env.byId('tableLyricsColumn0').textContent, 'Only A');
            assert.equal(env.app.store.getState().history.length, histBefore);

            env.byId('tableTimeColumn0').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            const tInp = env.doc.querySelector('.tableTimeInput');
            tInp.value = '99:99.99';
            tInp.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(env.app.store.getState().lines[0].time, null);

            env.doc.querySelectorAll('button[title="Remove line"]')[2].click();
            env.doc.querySelectorAll('button[title="Remove line"]')[1].click();
            assert.equal(env.app.store.getState().lines.length, 1);
            env.doc.querySelectorAll('button[title="Remove line"]')[0].click();
            assert.equal(env.app.store.getState().lines.length, 1, 'Last line preserved');
        });

        it('Opt-in Modes: Word-by-Word (with dblclick regression), Dual-Language, Hold-to-Sync (keyup & blur) & Safe Re-Sync', async function () {
            await setupReadySyncSession({ lyrics: 'Hello world\nGood night\nPair A\nPair B' });

            // 1. Word-by-Word mode (located under Alpha Features at bottom of Options with visible ALPHA badges)
            env.byId('topBarOptionsButton').click();
            const optGroups = Array.from(env.doc.querySelectorAll('#optionsScreen .optionsGroup'));
            const lastOptGroup = optGroups[optGroups.length - 1];
            assert.equal(lastOptGroup.id, 'optionsAlphaGroup', 'Alpha Features group placed at bottom of Options tab');
            assert.includes(lastOptGroup.textContent, 'Alpha Features');
            assert.ok(lastOptGroup.querySelector('#optWordByWord'), 'Word-by-Word inside Alpha Features');
            assert.ok(lastOptGroup.querySelector('#optDualLanguage'), 'Dual-Language inside Alpha Features');
            assert.ok(lastOptGroup.querySelectorAll('.alphaTag').length >= 3, 'Visible ALPHA badges on heading & both options');

            env.byId('optWordByWord').click();
            env.byId('optionsBackButton').click();

            assert.equal(env.byId('syncButton').textContent, 'Sync Word');
            const genBtn = env.byId('GenerateFileButton');
            assert.equal(genBtn.textContent.trim(), 'Generate File', 'Remains Generate File until word-by-word sync is used');
            assert.equal(genBtn.classList.contains('is-enhanced-lrc'), false);
            assert.equal(env.win.getComputedStyle(genBtn).backgroundColor, 'rgb(73, 252, 124)');
            const initialChips = env.doc.querySelectorAll('.wordChip');
            assert.equal(initialChips.length, 2, 'Word chips shown on selected line');
            assert.equal(
                initialChips[0].querySelector('.wordChipTime').textContent,
                '--:--.--',
                'Unsynced word chip displays placeholder timestamp'
            );

            env.setAudioTime(1.15);
            env.byId('syncButton').click();
            assert.equal(genBtn.classList.contains('is-enhanced-lrc'), true, 'Generate button switches to Enhanced LRC once word sync is used');
            assert.equal(env.win.getComputedStyle(genBtn).backgroundColor, 'rgb(124, 58, 237)', 'Enhanced LRC button turns purple (#7c3aed)');
            assert.includes(genBtn.textContent, 'Generate Enhanced LRC');
            assert.equal(genBtn.querySelector('.alphaTag').textContent, 'ALPHA', 'Enhanced LRC button shows ALPHA badge');
            const afterWord0Chips = env.doc.querySelectorAll('.wordChip');
            assert.equal(
                afterWord0Chips[0].querySelector('.wordChipTime').textContent,
                '00:01.00',
                'Synced word chip visibly displays its timestamp when line is selected'
            );
            env.setAudioTime(2.15);
            env.byId('syncButton').click();
            assert.equal(env.app.store.getState().selectedIndex, 1);
            assert.equal(env.app.store.getState().lines[0].words[1].time, 2.0);

            // Sync line 1 words too, then select line 0 and play through line 1 -> non-selected line 1 STILL previews word-by-word!
            env.setAudioTime(5.15);
            env.byId('syncButton').click();
            env.setAudioTime(6.15);
            env.byId('syncButton').click();
            env.app.store.selectLine(0);
            env.setAudioTime(6.2);
            const row1PlayingSpans = env.doc.querySelectorAll('tr[data-index="1"] .tableWordSpan');
            assert.equal(row1PlayingSpans.length, 2, 'Non-selected playing row previews word-by-word in sync table');
            assert.ok(row1PlayingSpans[0].classList.contains('is-word-sung'));
            assert.ok(row1PlayingSpans[1].classList.contains('is-word-playing'));

            // Re-selecting line 0 shows BOTH words' timestamps visibly on the selected line
            const line0Chips = env.doc.querySelectorAll('.wordChip');
            assert.equal(line0Chips[0].querySelector('.wordChipTime').textContent, '00:01.00');
            assert.equal(line0Chips[1].querySelector('.wordChipTime').textContent, '00:02.00');

            // Karaoke Preview displays word-by-word spans across lines (even on non-selected line 1!)
            env.setAudioTime(6.2);
            env.pressKey('v');
            const karaokeWords = env.byId('karaokeCurrentLine').querySelectorAll('.karaokeWord');
            assert.equal(karaokeWords.length, 2, 'Karaoke preview displays word-by-word spans');
            assert.ok(karaokeWords[0].classList.contains('is-sung'));
            assert.ok(karaokeWords[1].classList.contains('is-active'));
            env.pressKey('Escape');

            // Clicking purple Generate Enhanced LRC button defaults to Enhanced LRC (<mm:ss.xx> word timings)
            env.app.store.setLineTime(2, 8.0, 20);
            env.app.store.setLineTime(3, 10.0, 20);
            const origDl = env.win.Lyricsync.Services.Download.downloadTextFile;
            const downloads = [];
            env.win.Lyricsync.Services.Download.downloadTextFile = function (fn, content) {
                downloads.push({ filename: fn, content: content });
            };
            try {
                genBtn.click();
                assert.equal(downloads.length, 1);
                assert.includes(downloads[0].content, '<00:01.00>Hello <00:02.00>world', 'Default Generate button exports Enhanced LRC when word sync was used');
            } finally {
                env.win.Lyricsync.Services.Download.downloadTextFile = origDl;
            }

            // Turning Word-by-Word OFF reverts every line timestamp to its first word, clears per-word timings,
            // reverts Generate Enhanced LRC back to green Generate File, and switches Sync Table & Karaoke back to line-by-line!
            env.app.store.getState().lines[0].time = 0.5;
            env.app.store.getState().lines[0].words[0].time = 1.25;
            env.byId('topBarOptionsButton').click();
            env.byId('optWordByWord').click();
            env.byId('optionsBackButton').click();
            assert.equal(genBtn.classList.contains('is-enhanced-lrc'), false, 'Generate button reverts when word timings are cleared');
            assert.equal(genBtn.textContent.trim(), 'Generate File');
            assert.equal(env.win.getComputedStyle(genBtn).backgroundColor, 'rgb(73, 252, 124)', 'Generate button reverts to classic green');
            assert.equal(env.app.store.getState().lines[0].time, 1.25, 'Line 0 reverted to first word timestamp');
            assert.equal(env.app.store.getState().lines[0].words, null, 'Per-word timestamps cleared on disable');
            assert.equal(env.app.store.getState().lines[1].time, 5.0, 'Line 1 reverted to first word timestamp');
            env.setAudioTime(5.5);
            assert.ok(env.byId('tableLineIndex1').classList.contains('is-playing'), 'Line-by-line playback highlight active');
            assert.equal(env.doc.querySelectorAll('tr[data-index="1"] .tableWordSpan').length, 0);
            env.pressKey('v');
            assert.equal(env.byId('karaokeCurrentLine').querySelectorAll('.karaokeWord').length, 0, 'Karaoke reverted to line-by-line');
            assert.equal(env.byId('karaokeCurrentLine').textContent, 'Good night');
            env.pressKey('Escape');

            // Re-enable Word-by-Word briefly to test dblclick regression & Hold-to-Sync mutual exclusion
            env.app.store.setOption('wordByWord', true);
            env.app.store.selectLine(1);

            // Regression: double-clicking timestamp on selected row in Word-by-Word mode works
            env.byId('tableTimeColumn1').dispatchEvent(new env.win.MouseEvent('dblclick', { bubbles: true }));
            assert.ok(env.doc.querySelector('.tableTimeInput'), 'Timestamp inline edit works in Word-by-Word mode');
            env.doc.querySelector('.tableTimeInput').dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

            // 2. Dual-Language + Hold-to-Sync + Safe Re-Sync
            env.byId('topBarOptionsButton').click();
            env.byId('optDualLanguage').click();
            env.byId('optHoldToSync').click();
            assert.equal(env.byId('optWordByWord').checked, false);
            env.byId('optionsBackButton').click();

            assert.equal(env.byId('syncButton').textContent, 'Hold Sync');
            env.app.store.selectLine(2);
            env.setAudioTime(5.15);
            env.pressKey('Shift');
            assert.equal(env.app.store.getState().holdingLineIndex, 2);
            env.setAudioTime(8.65);
            env.releaseKey('Shift');
            assert.equal(env.app.store.getState().holdingLineIndex, -1);
            assert.equal(env.app.store.getState().lines[2].time, 5.0);
            assert.equal(env.app.store.getState().lines[2].endTime, 8.5);
            assert.equal(env.app.store.getState().lines[3].time, 5.0);
            assert.equal(env.app.store.getState().lines[3].endTime, 8.5);
            assert.ok(env.byId('tableTimeColumn2').querySelector('.endTimeSub'), 'End time sub-label rendered');

            // Both paired rows highlight during playback
            env.setAudioTime(6.0);
            const rows = env.doc.querySelectorAll('#lyricsTableBody tr');
            assert.ok(rows[2].classList.contains('is-playing') && rows[3].classList.contains('is-playing'));

            // Window blur ends active hold cleanly
            env.app.store.selectLine(0);
            env.setAudioTime(1.15);
            env.pressKey('p');
            assert.equal(env.app.store.getState().holdingLineIndex, 0);
            env.setAudioTime(2.65);
            env.win.dispatchEvent(new env.win.Event('blur'));
            assert.equal(env.app.store.getState().holdingLineIndex, -1);
        });

        it('Waveform Click-to-Seek, Seek Shortcuts, Context Replay (R), Batch Shift & 250-Line Stress Test', async function () {
            await setupReadySyncSession({ lyrics: 'First\nSecond' });
            await U.waitFor(function () {
                return !env.byId('waveformContainer').classList.contains('hidden');
            }, 4000);

            const canvas = env.byId('waveformCanvas');
            const rect = canvas.getBoundingClientRect();
            canvas.dispatchEvent(
                new env.win.PointerEvent('pointerdown', {
                    clientX: rect.left + rect.width * 0.5,
                    clientY: rect.top + rect.height * 0.5,
                    bubbles: true,
                })
            );
            env.win.dispatchEvent(new env.win.PointerEvent('pointerup', { bubbles: true }));
            assert.approx(env.byId('audioPlayback').currentTime, 12.0, 0.4);

            // Toggle waveform OFF/ON
            env.byId('topBarOptionsButton').click();
            env.byId('optShowWaveform').click();
            env.byId('optionsBackButton').click();
            assert.ok(env.byId('waveformContainer').classList.contains('hidden'));
            env.byId('topBarOptionsButton').click();
            env.byId('optShowWaveform').click();
            env.byId('optionsBackButton').click();
            assert.ok(!env.byId('waveformContainer').classList.contains('hidden'));

            // Seek shortcuts & Context Replay (R)
            env.setAudioTime(10.0);
            env.pressKey('h');
            assert.approx(env.byId('audioPlayback').currentTime, 8.0, 0.1);
            env.pressKey('l');
            assert.approx(env.byId('audioPlayback').currentTime, 10.0, 0.1);
            env.pressKey('ArrowLeft');
            assert.approx(env.byId('audioPlayback').currentTime, 5.0, 0.1);
            env.pressKey('ArrowRight');
            assert.approx(env.byId('audioPlayback').currentTime, 10.0, 0.1);
            env.pressKey('0');
            assert.approx(env.byId('audioPlayback').currentTime, 0.0, 0.05);

            env.app.store.setLineTime(0, 6.0, 24);
            env.app.store.setLineTime(1, 10.0, 24);
            env.app.store.selectLine(0);
            env.pressKey('r');
            assert.approx(env.byId('audioPlayback').currentTime, 4.5, 0.15);
            env.byId('audioPlayback').pause();

            // Batch shift +0.50s via Options UI
            env.byId('topBarOptionsButton').click();
            env.byId('batchShiftInput').value = '0.50';
            env.byId('batchShiftApplyBtn').click();
            assert.equal(env.app.store.getState().lines[0].time, 6.5);
            assert.equal(env.app.store.getState().lines[1].time, 10.5);

            // 250-line stress test
            const bigLines = [];
            for (let i = 1; i <= 250; i++) bigLines.push('Stress lyric line number ' + i);
            const t0 = performance.now();
            env.enterLyrics(bigLines.join('\n'));
            env.byId('topBarSyncLinesButton').click();
            const renderMs = performance.now() - t0;
            assert.equal(env.doc.querySelectorAll('#lyricsTableBody tr').length, 250);
            assert.ok(renderMs < 1500, '250-line render fast (' + Math.round(renderMs) + 'ms)');
        });
    });
})(window);
