(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describeE2E = TF.describeE2E;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describeE2E('E2E › Core Workflow, Track Switching, Lifecycle & Security', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        it('enforces navigation guards, allows Options anytime, and leaks zero unintended window globals', async function () {
            env = await U.mountApp();

            // Global namespace hygiene check
            TF.assertNoGlobalLeaks(env.win);

            // Blocked without lyrics
            env.byId('topBarUploadFileButton').click();
            assert.ok(!env.byId('enterLyricsScreen').classList.contains('hidden'), 'Stays on Screen 1 without lyrics');

            // Options accessible anytime
            env.byId('topBarOptionsButton').click();
            assert.ok(!env.byId('optionsScreen').classList.contains('hidden'), 'Options screen opened');
            env.byId('optionsBackButton').click();
            assert.ok(!env.byId('enterLyricsScreen').classList.contains('hidden'), 'Back returned to Screen 1');

            // Enter lyrics -> Step 2 allowed, Step 3 blocked without audio
            env.enterLyrics('Hello world');
            env.byId('topBarSongInfoButton').click();
            assert.ok(!env.byId('uploadFileScreen').classList.contains('hidden'), 'Redirected to Step 2 when audio missing');

            // Upload audio -> clear Song Name -> Step 4 blocked
            env.uploadAudio(U.makeToneWavFile(10, 'track.wav'));
            await U.waitFor(function () {
                return env.app.store.hasAudio();
            }, 3000);
            env.byId('topBarSongInfoButton').click();
            env.byId('SongNameInput').value = '';
            env.byId('SongNameInput').dispatchEvent(new env.win.Event('input', { bubbles: true }));
            env.byId('topBarSyncLinesButton').click();
            assert.ok(!env.byId('songInfoScreen').classList.contains('hidden'), 'Stays on Step 3 when Song Name missing');
        });

        it('Screen 1: cleans lyrics, auto-imports pasted .lrc and dropped .srt, blocks XSS, and scopes shortcuts', async function () {
            env = await U.mountApp();
            const ta = env.byId('lyricsTextArea');

            // Cleanup buttons
            env.enterLyrics('[Verse 1]\nLine 1\n\n[Chorus]\nLine 2\n');
            env.byId('stripSectionTagsBtn').click();
            env.byId('cleanBlankLinesBtn').click();
            assert.equal(ta.value, 'Line 1\nLine 2');

            // Studio shortcuts must NOT fire inside textarea
            ta.focus();
            env.pressKey('p', { target: ta });
            env.pressKey(' ', { target: ta });
            env.pressKey('Shift', { target: ta });
            assert.equal(env.app.store.getState().step, 1);

            // Auto-import pasted .lrc with XSS payload
            const lrcSample = '[ti:Pasted Song]\n[ar:Pasted Artist]\n[00:01.25]First <script>window.__xss=1</script>\n[00:04.50]Second line';
            const pasteEvt = new env.win.Event('paste', { bubbles: true, cancelable: true });
            pasteEvt.clipboardData = { getData: function () { return lrcSample; } };
            ta.dispatchEvent(pasteEvt);

            assert.equal(env.byId('SongNameInput').value, 'Pasted Song');
            assert.equal(env.byId('ArtistNameInput').value, 'Pasted Artist');
            assert.equal(env.app.store.getState().lines.length, 2);
            assert.equal(env.app.store.getState().lines[0].time, 1.25);
            assert.notOk(env.win.__xss, 'No XSS executed');

            // Drag & drop .srt file onto Screen 1 textarea
            const srtContent = '1\n00:00:01,500 --> 00:00:04,000\nDropped SRT Line 1\n\n2\n00:00:06,000 --> 00:00:09,000\nDropped SRT Line 2\n';
            const srtFile = new env.win.File([srtContent], 'subs.srt', { type: 'text/plain' });
            const dropEvt = new env.win.Event('drop', { bubbles: true, cancelable: true });
            dropEvt.dataTransfer = { files: [srtFile] };
            ta.dispatchEvent(dropEvt);

            await U.waitFor(function () {
                return env.app.store.getState().lines[0] && env.app.store.getState().lines[0].text === 'Dropped SRT Line 1';
            }, 2500);
            assert.equal(env.app.store.getState().lines[0].time, 1.5);
            assert.equal(env.app.store.getState().lines[0].endTime, 4.0);
        });

        it('Screen 2: parses ID3v2+SYLT embedded lyrics, decodes WAV waveform, and supports mid-session track switching', async function () {
            env = await U.mountApp();
            env.enterLyrics('Placeholder');
            env.byId('topBarUploadFileButton').click();

            // 1. Upload ID3v2.3 binary file with metadata & SYLT
            const taggedFile = U.makeId3WavFile(
                {
                    title: 'Binary Hit',
                    artist: 'Tag Band',
                    album: 'Unit LP',
                    sylt: [
                        { text: 'Embedded line 1', time: 1.5 },
                        { text: 'Embedded line 2', time: 5.0 },
                    ],
                },
                'raw.mp3'
            );
            env.uploadAudio(taggedFile);

            await U.waitFor(function () {
                return !env.byId('embeddedLyricsPrompt').classList.contains('hidden');
            }, 3000);

            assert.equal(env.byId('SongNameInput').value, 'Binary Hit');
            assert.equal(env.byId('ArtistNameInput').value, 'Tag Band');
            assert.equal(env.byId('AlbumNameInput').value, 'Unit LP');

            env.byId('importEmbeddedLyricsBtn').click();
            assert.equal(env.app.store.getState().lines.length, 2);
            assert.equal(env.app.store.getState().lines[0].time, 1.5);

            // 2. Upload 12s WAV -> verify waveform & duration
            env.uploadAudio(U.makeToneWavFile(12, '02 - Wave - Test.wav'));
            await U.waitFor(function () {
                return env.app.audio.getDuration() >= 11.5;
            }, 3000);
            env.byId('topBarSyncLinesButton').click();

            await U.waitFor(function () {
                return !env.byId('waveformContainer').classList.contains('hidden');
            }, 4000);
            assert.ok(env.byId('waveformCanvas').width > 0, 'Waveform rendered');

            // 3. Switch audio track mid-session to a 20s WAV -> duration updates, synced lines preserved!
            env.byId('topBarUploadFileButton').click();
            env.uploadAudio(U.makeToneWavFile(20, '03 - NewTrack - Extended.wav'));
            await U.waitFor(function () {
                return env.app.audio.getDuration() >= 19.5;
            }, 3000);
            env.byId('topBarSyncLinesButton').click();
            assert.equal(env.app.store.getState().lines[0].time, 1.5, 'Existing timestamps kept across track switch');
        });

        it('activates DebugTracer via ?debug=1 and manages beforeunload dirty flag & focus restoration', async function () {
            env = await U.mountApp({ query: '?debug=1' });
            assert.equal(env.app.debug.isEnabled(), true, '?debug=1 enabled DebugTracer');

            env.enterLyrics('Alpha\nBeta');
            env.byId('topBarUploadFileButton').click();
            env.uploadAudio(U.makeToneWavFile(12, '01 - Artist - Track.wav'));
            await U.waitFor(function () {
                return env.app.audio.getDuration() > 0;
            }, 3000);
            env.byId('topBarSyncLinesButton').click();

            // Sync lines -> marks unsaved -> beforeunload calls preventDefault()
            env.setAudioTime(1.5);
            env.byId('syncButton').click();
            env.setAudioTime(3.5);
            env.byId('syncButton').click();
            assert.equal(env.app.store.getState().hasUnsavedChanges, true);

            const beforeUnloadEvt = new env.win.Event('beforeunload', { cancelable: true });
            env.win.dispatchEvent(beforeUnloadEvt);
            assert.equal(beforeUnloadEvt.defaultPrevented, true, 'beforeunload guards unsaved changes');

            // Debug tracer captured store mutations
            assert.ok(env.app.debug.getHistory().length > 0, 'Debug history populated');

            // Modal focus restoration (open Help from hintsButton -> close -> focus returns to hintsButton)
            const hintsBtn = env.byId('hintsButton');
            hintsBtn.focus();
            hintsBtn.click();
            assert.equal(env.doc.activeElement, env.byId('modalCloseButton'), 'Focus moved to modal close button');
            env.pressKey('Escape');
            assert.equal(env.doc.activeElement, hintsBtn, 'Focus restored to trigger button');
        });

        it('Real Audio Playback: play/pause button, rAF tick loop, live row highlight, scrubber & volume slider work cross-browser', async function () {
            env = await U.mountApp();
            env.enterLyrics('Opening line\nSecond line');
            env.byId('topBarUploadFileButton').click();
            env.uploadAudio(U.makeToneWavFile(10, '01 - Test Band - Live Tone.wav'));
            await U.waitFor(function () {
                return env.app.audio.getDuration() >= 9.5;
            }, 4000);

            env.byId('topBarSyncLinesButton').click();
            env.app.store.setLineTime(0, 0.0, 10);
            env.app.store.setLineTime(1, 5.0, 10);

            // Click Play -> audio plays, button switches to Pause, currentTime advances > 0.05s via real playback
            // Safari WebDriver requires muted audio for programmatic autoplay without a physical user gesture
            if (/^((?!chrome|android).)*safari/i.test(global.navigator.userAgent)) {
                env.byId('audioPlayback').muted = true;
            }
            env.byId('playButton').click();
            await U.waitFor(function () {
                return env.byId('playButton').textContent === 'Pause' && env.byId('audioPlayback').currentTime > 0.05;
            }, 3000);

            const rows = env.doc.querySelectorAll('#lyricsTableBody tr');
            assert.ok(rows[0].classList.contains('is-playing'), 'Active row highlighted live during real playback');

            // Volume slider updates audio.volume
            const vol = env.byId('volumeSlider');
            vol.value = '25';
            vol.dispatchEvent(new env.win.Event('input', { bubbles: true }));
            assert.approx(env.byId('audioPlayback').volume, 0.5, 0.05);

            // Scrubber jump to 60% (~6.0s) switches live highlight to Row 1
            const scrubber = env.byId('audioPlaybackBar');
            scrubber.value = '600';
            scrubber.dispatchEvent(new env.win.Event('input', { bubbles: true }));
            await U.waitFor(function () {
                return env.byId('audioPlayback').currentTime >= 5.5 && rows[1].classList.contains('is-playing');
            }, 2000);

            // Pause via Space shortcut
            env.pressKey(' ');
            await U.waitFor(function () {
                return env.byId('playButton').textContent === 'Play' && env.byId('audioPlayback').paused;
            }, 2000);

            // Clean full-app teardown via app.destroy() removes listeners without errors
            env.app.destroy();
            env.pressKey('j');
            assert.equal(env.app.store.getState().selectedIndex, 0, 'Detached commands do not mutate state after destroy()');
        });
    });
})(window);
