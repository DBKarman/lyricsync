(function (global) {
    'use strict';

    const TF = (global._TFInternal = global._TFInternal || {});

    function createSpy(impl) {
        const spy = function () {
            const args = Array.prototype.slice.call(arguments);
            spy.calls.push(args);
            spy.callCount = spy.calls.length;
            spy.lastArgs = args;
            return typeof impl === 'function' ? impl.apply(this, args) : undefined;
        };
        spy.calls = [];
        spy.callCount = 0;
        spy.lastArgs = null;
        spy.reset = function () {
            spy.calls = [];
            spy.callCount = 0;
            spy.lastArgs = null;
        };
        return spy;
    }

    function sleep(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    }

    function waitFor(predicate, timeoutMs, intervalMs) {
        const timeout = typeof timeoutMs === 'number' ? timeoutMs : 3000;
        const interval = typeof intervalMs === 'number' ? intervalMs : 25;
        const start = Date.now();

        return new Promise(function (resolve, reject) {
            function check() {
                try {
                    const result = predicate();
                    if (result) {
                        resolve(result);
                        return;
                    }
                } catch (err) {
                    reject(err);
                    return;
                }
                if (Date.now() - start >= timeout) {
                    reject(new Error('waitFor timed out after ' + timeout + 'ms'));
                    return;
                }
                setTimeout(check, interval);
            }
            check();
        });
    }

    function encodeUtf8(str) {
        return new TextEncoder().encode(str);
    }

    function concatBytes(chunks) {
        let total = 0;
        for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
        const out = new Uint8Array(total);
        let off = 0;
        for (let i = 0; i < chunks.length; i++) {
            out.set(chunks[i], off);
            off += chunks[i].length;
        }
        return out;
    }

    function u32be(n) {
        return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
    }

    function u32le(n) {
        return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
    }

    function synchsafe32(n) {
        return new Uint8Array([(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]);
    }

    function makeToneWavFile(durationSec, filename) {
        const sampleRate = 8000;
        const numSamples = Math.max(1000, Math.floor(sampleRate * (durationSec || 20)));
        const buffer = new ArrayBuffer(44 + numSamples);
        const view = new DataView(buffer);
        function writeStr(off, s) {
            for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
        }
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + numSamples, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate, true);
        view.setUint16(32, 1, true);
        view.setUint16(34, 8, true);
        writeStr(36, 'data');
        view.setUint32(40, numSamples, true);
        for (let i = 0; i < numSamples; i++) {
            const env = Math.abs(Math.sin(i / 4000)) * (0.35 + 0.65 * Math.abs(Math.cos(i / 800)));
            const sample = Math.sin(i * 0.25) * env;
            view.setUint8(44 + i, Math.max(0, Math.min(255, Math.round(128 + sample * 105))));
        }
        return new File([buffer], filename || '01 - Daft Punk - Digital Love.wav', { type: 'audio/wav' });
    }

    /**
     * Synthesize a 16-bit stereo multi-band WAV file (Bass 75Hz + Center Vocals 1kHz + Wide Stereo Guitars + Highs 6kHz).
     */
    function makeStereoMusicWavFile(options) {
        const opts = options || {};
        const sr = opts.sampleRate || 16000;
        const dur = opts.duration || 4;
        const n = Math.max(1024, Math.floor(sr * dur));
        const introSamples = Math.floor((opts.introSec || 0) * sr);
        const buf = new ArrayBuffer(44 + n * 4);
        const dv = new DataView(buf);
        function ws(o, s) {
            for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i));
        }
        ws(0, 'RIFF');
        dv.setUint32(4, 36 + n * 4, true);
        ws(8, 'WAVE');
        ws(12, 'fmt ');
        dv.setUint32(16, 16, true);
        dv.setUint16(20, 1, true);
        dv.setUint16(22, 2, true);
        dv.setUint32(24, sr, true);
        dv.setUint32(28, sr * 4, true);
        dv.setUint16(32, 4, true);
        dv.setUint16(34, 16, true);
        ws(36, 'data');
        dv.setUint32(40, n * 4, true);

        let off = 44;
        for (let i = 0; i < n; i++) {
            const t = i / sr;
            const bass = 0.35 * Math.sin(2 * Math.PI * 75 * t);
            const vocal = i >= introSamples ? 0.35 * Math.sin(2 * Math.PI * 1100 * t) : 0;
            const wide = 0.25 * Math.sin(2 * Math.PI * 440 * t);
            const hi = 0.18 * Math.sin(2 * Math.PI * 6000 * t);
            const l = Math.max(-1, Math.min(1, bass + vocal + wide + hi));
            const r = Math.max(-1, Math.min(1, bass + vocal - wide - hi));
            dv.setInt16(off, Math.round(l * 32767), true);
            off += 2;
            dv.setInt16(off, Math.round(r * 32767), true);
            off += 2;
        }
        return new File([buf], opts.filename || '01 - Stereo Band - Mix Track.wav', { type: 'audio/wav' });
    }

    function makeId3v23Buffer(opts) {
        const o = opts || {};
        function id3Frame(id, body) {
            return concatBytes([encodeUtf8(id), u32be(body.length), new Uint8Array([0, 0]), body]);
        }
        const frames = [];
        if (o.title) frames.push(id3Frame('TIT2', concatBytes([new Uint8Array([3]), encodeUtf8(o.title)])));
        if (o.artist) frames.push(id3Frame('TPE1', concatBytes([new Uint8Array([3]), encodeUtf8(o.artist)])));
        if (o.album) frames.push(id3Frame('TALB', concatBytes([new Uint8Array([3]), encodeUtf8(o.album)])));
        if (o.uslt) {
            frames.push(
                id3Frame(
                    'USLT',
                    concatBytes([new Uint8Array([3]), encodeUtf8('eng'), new Uint8Array([0]), encodeUtf8(o.uslt)])
                )
            );
        }
        if (Array.isArray(o.sylt)) {
            const syltParts = [new Uint8Array([3]), encodeUtf8('eng'), new Uint8Array([2, 1, 0])];
            o.sylt.forEach(function (entry) {
                syltParts.push(encodeUtf8(entry.text), new Uint8Array([0]), u32be(Math.round(entry.time * 1000)));
            });
            frames.push(id3Frame('SYLT', concatBytes(syltParts)));
        }
        const body = concatBytes(frames);
        const header = concatBytes([encodeUtf8('ID3'), new Uint8Array([3, 0, 0]), synchsafe32(body.length)]);
        return concatBytes([header, body]);
    }

    function makeId3WavFile(opts, filename) {
        const id3 = makeId3v23Buffer(opts);
        return new File([id3], filename || 'tagged_track.mp3', { type: 'audio/mpeg' });
    }

    const activeMounts = new Set();

    function mountApp(options) {
        const opts = options || {};
        if (!opts.keepPrefs) {
            try {
                global.localStorage.removeItem('lyricsync_prefs_v1');
            } catch (_e) {}
        }
        const host = document.getElementById('e2e-stage') || document.body;
        const iframe = document.createElement('iframe');
        iframe.style.width = (opts.width || 1024) + 'px';
        iframe.style.height = (opts.height || 760) + 'px';
        iframe.style.border = '0';
        iframe.style.background = '#131417';
        iframe.src = '../index.html' + (opts.query || '');

        return new Promise(function (resolve, reject) {
            const timer = setTimeout(function () {
                if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
                reject(new Error('Timed out waiting for app iframe to load'));
            }, 6000);

            iframe.addEventListener('load', function () {
                let win;
                let doc;
                try {
                    win = iframe.contentWindow;
                    doc = iframe.contentDocument;
                    if (!win || !doc) throw new Error('Cross-origin iframe blocked');
                } catch (_err) {
                    clearTimeout(timer);
                    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
                    reject(new TF.SkipSignal('Iframe access blocked on file://'));
                    return;
                }

                const capturedErrors = [];
                const allowedErrorPatterns = [];

                function recordError(kind, msg) {
                    const text = kind + ': ' + msg;
                    for (let i = 0; i < allowedErrorPatterns.length; i++) {
                        if (allowedErrorPatterns[i].test(text)) return;
                    }
                    capturedErrors.push(text);
                }

                win.addEventListener('error', function (ev) {
                    recordError('window.error', ev.message || (ev.error && ev.error.message) || 'Unknown error');
                });
                win.addEventListener('unhandledrejection', function (ev) {
                    recordError('unhandledrejection', ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason));
                });
                const origConsoleError = win.console.error;
                win.console.error = function () {
                    const args = Array.prototype.slice.call(arguments).map(String).join(' ');
                    recordError('console.error', args);
                    return origConsoleError.apply(win.console, arguments);
                };

                if (opts.clearSession !== false) {
                    try {
                        win.sessionStorage.clear();
                    } catch (_e) {
                        // ignore
                    }
                }

                waitFor(function () {
                    return win.Lyricsync && win.Lyricsync.app;
                }, 4000)
                    .then(function (app) {
                        clearTimeout(timer);
                        let destroyed = false;

                        function assertNoRuntimeErrors() {
                            if (capturedErrors.length > 0) {
                                TF.fail('Unexpected runtime/console errors:\n  - ' + capturedErrors.join('\n  - '));
                            }
                        }

                        function destroy() {
                            if (destroyed) return;
                            destroyed = true;
                            activeMounts.delete(handle);
                            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
                            assertNoRuntimeErrors();
                        }

                        const handle = {
                            iframe: iframe,
                            win: win,
                            doc: doc,
                            app: app,
                            byId: function (id) { return doc.getElementById(id); },
                            allowErrors: function (regex) { allowedErrorPatterns.push(regex); },
                            assertNoRuntimeErrors: assertNoRuntimeErrors,
                            enterLyrics: function (text) {
                                const ta = doc.getElementById('lyricsTextArea');
                                ta.value = text;
                                ta.dispatchEvent(new win.Event('input', { bubbles: true }));
                            },
                            uploadAudio: function (file) {
                                const dt = new win.DataTransfer();
                                dt.items.add(file);
                                const inp = doc.getElementById('fileSelector');
                                inp.files = dt.files;
                                inp.dispatchEvent(new win.Event('change', { bubbles: true }));
                            },
                            pressKey: function (key, extra) {
                                const evtInit = Object.assign({ key: key, bubbles: true, cancelable: true }, extra || {});
                                const target = (extra && extra.target) || doc;
                                target.dispatchEvent(new win.KeyboardEvent('keydown', evtInit));
                            },
                            releaseKey: function (key, extra) {
                                const evtInit = Object.assign({ key: key, bubbles: true, cancelable: true }, extra || {});
                                doc.dispatchEvent(new win.KeyboardEvent('keyup', evtInit));
                            },
                            setAudioTime: function (sec) {
                                const audioEl = doc.getElementById('audioPlayback');
                                audioEl.currentTime = sec;
                                audioEl.dispatchEvent(new win.Event('timeupdate'));
                            },
                            destroy: destroy,
                        };
                        activeMounts.add(handle);
                        resolve(handle);
                    })
                    .catch(function (err) {
                        clearTimeout(timer);
                        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
                        reject(err);
                    });
            });

            host.appendChild(iframe);
        });
    }

    async function mountReadySession(options) {
        const opts = options || {};
        const env = await mountApp(opts);
        const lyrics =
            opts.lyrics ||
            [
                'Last night I had a dream about you',
                "In this dream I'm dancing right beside you",
                'And it looked like everyone was having fun',
                'Rock & Roll <img src=x onerror="window.__xss=true"> "live"',
            ].join('\n');

        env.enterLyrics(lyrics);
        env.byId('topBarUploadFileButton').click();
        env.uploadAudio(makeToneWavFile(opts.duration || 24, opts.filename || '01 - Daft Punk - Digital Love.wav'));

        await waitFor(function () {
            return env.byId('SongNameInput').value.length > 0 && env.app.audio.getDuration() > 0;
        }, 4000);

        env.byId('topBarSyncLinesButton').click();
        await waitFor(function () {
            return !env.byId('syncLyricsScreen').classList.contains('hidden');
        }, 2000);

        if (opts.waitForWaveform) {
            await waitFor(function () {
                return !env.byId('waveformContainer').classList.contains('hidden');
            }, 4000);
        }
        return env;
    }

    TF.activeMounts = activeMounts;
    TF.utils = {
        createSpy: createSpy,
        sleep: sleep,
        waitFor: waitFor,
        encodeUtf8: encodeUtf8,
        concatBytes: concatBytes,
        u32be: u32be,
        u32le: u32le,
        synchsafe32: synchsafe32,
        makeToneWavFile: makeToneWavFile,
        makeStereoMusicWavFile: makeStereoMusicWavFile,
        makeId3v23Buffer: makeId3v23Buffer,
        makeId3WavFile: makeId3WavFile,
        mountApp: mountApp,
        mountReadySession: mountReadySession,
    };
})(window);
