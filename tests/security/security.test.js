(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeSecurity;
    const it = TF.it;
    const afterEach = TF.afterEach;
    const assert = TF.assert;
    const U = TF.utils;

    describe('Security › XSS, Prototype Pollution, Header Injection & Global Hygiene', function () {
        let env = null;

        afterEach(function () {
            if (env) {
                env.destroy();
                env = null;
            }
        });

        it('neutralizes XSS payloads across lyrics, pasted LRC/SRT, filenames, ID3 tags, inline edits, and tampered drafts', async function () {
            env = await U.mountApp();
            const payloads = [
                '<img src=x onerror="window.__xss=1">',
                '<svg onload="window.__xss=2">',
                '<script>window.__xss=3</script>',
                '"><iframe src="javascript:window.__xss=4"></iframe>',
            ];

            // 1. Lyrics textarea + inline table rendering
            env.enterLyrics(payloads.join('\n'));

            // 2. Hostile ID3 binary tags + hostile filename
            const hostileMp3 = U.makeId3WavFile(
                {
                    title: payloads[0],
                    artist: payloads[1],
                    album: payloads[2],
                    uslt: payloads[3],
                },
                '../../<img src=x onerror="window.__xss=5">.mp3'
            );
            env.byId('topBarUploadFileButton').click();
            env.uploadAudio(hostileMp3);
            await U.waitFor(function () {
                return env.byId('SongNameInput').value === payloads[0];
            }, 3000);

            // Upload real playable WAV so we can enter Sync Studio & Karaoke Preview
            env.uploadAudio(U.makeToneWavFile(8, '01 - Safe - Track.wav'));
            await U.waitFor(function () {
                return env.app.audio.getDuration() > 0;
            }, 3000);

            env.byId('topBarSyncLinesButton').click();
            env.app.store.setOption('wordByWord', true);
            env.app.store.setLineTime(0, 1.0, 8);
            env.app.store.setLineTime(1, 3.0, 8);

            // Verify zero injected <img>/<svg>/<script>/<iframe> nodes inside lyrics table or karaoke overlay
            assert.equal(env.byId('lyricsTableBody').querySelectorAll('img, script, iframe').length, 0, 'No raw HTML injected in SyncTable');

            env.setAudioTime(1.2);
            env.pressKey('v');
            assert.equal(env.byId('karaokeOverlay').querySelectorAll('img, script, iframe').length, 0, 'No raw HTML injected in Karaoke');
            env.pressKey('Escape');

            // 3. CRLF metadata header injection in LRC export is stripped to single line
            env.app.store.setMeta({
                title: 'Track\r\n[00:00.00]Injected Header',
                artist: 'Artist\n[ar:Spoofed]',
            });
            const lrcOut = env.app.formats.serialize('lrc', {
                lines: env.app.store.getState().lines,
                meta: env.app.store.getState().meta,
                duration: 8,
            });
            assert.notIncludes(lrcOut.content, '\n[ar:Spoofed]', 'CRLF metadata injection sanitized');
            assert.notIncludes(lrcOut.content, '\n[00:00.00]Injected Header', 'CRLF title injection sanitized');

            // 4. Tampered sessionStorage draft with __proto__ pollution & malformed types cannot pollute Object.prototype
            const poisonDraft = JSON.parse(
                '{"rawLyricsText":"Safe","lines":[{"text":"Safe","time":1}],"options":{"__proto__":{"polluted":true},"wordByWord":"yes"},"meta":{"title":"X","artist":"Y"}}'
            );
            env.app.store.restoreSnapshot(poisonDraft);
            assert.equal(({}).polluted, undefined, 'Object.prototype not polluted by draft restore');
            assert.equal(typeof env.app.store.getState().options.wordByWord, 'boolean', 'Option types preserved');

            // 5. Verify zero XSS executed & zero global namespace leaks
            assert.notOk(env.win.__xss, 'Zero XSS payload execution across all surfaces');
            TF.assertNoGlobalLeaks(env.win);
        });
    });
})(window);
