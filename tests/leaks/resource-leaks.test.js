(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeLeaks;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describe('Leaks › Resource, Event Listener, ObjectURL & AudioContext Sentinel', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        it('releases every ObjectURL, AudioContext & global listener cleanly across repeated track switches, modals & app.destroy()', async function () {
            env = await U.mountApp();
            const tracker = TF.leaks.track(env.win);

            try {
                // Attach our leak-tracked audio & waveform flow through fresh services inside env.win
                const LRC = env.win.Lyricsync.Domain.LRC;
                const Services = env.win.Lyricsync.Services;
                const audioEl = env.doc.createElement('audio');
                const audioSvc = Services.createAudioService(audioEl, { lrc: LRC, tagReader: Services.TagReader });
                const wfSvc = Services.Waveform.createWaveformService();

                // 6 consecutive track switches -> old ObjectURLs must be revoked immediately!
                for (let i = 0; i < 6; i++) {
                    const wav = U.makeToneWavFile(0.5, '0' + (i + 1) + ' - Band - Song ' + i + '.wav');
                    await audioSvc.loadFile(wav);
                    await wfSvc.decodeFile(wav, 32);
                }

                // Dispose both services -> 0 leaked ObjectURLs and 0 leaked AudioContexts
                audioSvc.dispose();
                wfSvc.dispose();
                tracker.assertNoLeaks('AudioService + WaveformService teardown');
            } finally {
                tracker.restore();
            }

            // Full app teardown detaches keyboard commands & Hold-to-Sync listeners cleanly
            env.enterLyrics('Line 1\nLine 2');
            env.byId('topBarUploadFileButton').click();
            env.uploadAudio(U.makeToneWavFile(4, '01 - Artist - Track.wav'));
            await U.waitFor(function () { return env.app.audio.getDuration() > 0; }, 3000);
            env.byId('topBarSyncLinesButton').click();

            // Open & close modals/karaoke repeatedly
            for (let i = 0; i < 8; i++) {
                env.byId('moreExportButton').click();
                env.byId('modalCloseButton').click();
                env.byId('autoSyncButton').click();
                env.byId('modalCloseButton').click();
                env.pressKey('v');
                env.pressKey('Escape');
            }

            env.app.destroy();
            env.pressKey('j');
            env.pressKey('a');
            env.pressKey('v');
            assert.equal(env.app.store.getState().selectedIndex, 0, 'Detached command registry ignores keys after destroy()');
            assert.ok(env.byId('modalBackdrop').classList.contains('hidden'), 'Modal stays closed after destroy()');
            assert.ok(env.byId('karaokeOverlay').classList.contains('hidden'), 'Karaoke stays closed after destroy()');
        });
    });
})(window);
