(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;
    const U = TF.utils;
    const createSpy = U.createSpy;

    const Services = global.Lyricsync.Services;
    const LRC = global.Lyricsync.Domain.LRC;
    const TagReader = Services.TagReader;
    const Waveform = Services.Waveform;
    const Download = Services.Download;

    describe('Services › Binary TagReader', function () {
        it('parses ID3v2.3 UTF-8 frames (TIT2, TPE1, TALB, USLT, SYLT)', function () {
            const buf = U.makeId3v23Buffer({
                title: 'Starlight',
                artist: 'Muse',
                album: 'Black Holes',
                uslt: 'Far away\nThis ship is taking me',
                sylt: [
                    { text: 'Hold you in my arms', time: 2.5 },
                    { text: 'I just wanted to hold', time: 6.25 },
                ],
            });
            const parsed = TagReader.parseBuffer(buf.buffer, null);
            assert.equal(parsed.source, 'tags');
            assert.equal(parsed.title, 'Starlight');
            assert.equal(parsed.artist, 'Muse');
            assert.equal(parsed.album, 'Black Holes');
            assert.includes(parsed.lyrics, 'Far away');
            assert.equal(parsed.syncedLyrics.length, 2);
            assert.equal(parsed.syncedLyrics[0].time, 2.5);
            assert.equal(parsed.syncedLyrics[1].text, 'I just wanted to hold');
        });

        it('parses ID3v2.3 UTF-16LE, UTF-16BE (enc=2 and BOM FE FF), extended header (0x40), and ignores non-ms SYLT', function () {
            function encodeUtf16LE(str) {
                const bytes = new Uint8Array(2 + str.length * 2);
                bytes[0] = 0xff;
                bytes[1] = 0xfe;
                for (let i = 0; i < str.length; i++) {
                    const code = str.charCodeAt(i);
                    bytes[2 + i * 2] = code & 0xff;
                    bytes[2 + i * 2 + 1] = (code >>> 8) & 0xff;
                }
                return bytes;
            }
            function encodeUtf16BE(str, withBom) {
                const offset = withBom ? 2 : 0;
                const bytes = new Uint8Array(offset + str.length * 2);
                if (withBom) {
                    bytes[0] = 0xfe;
                    bytes[1] = 0xff;
                }
                for (let i = 0; i < str.length; i++) {
                    const code = str.charCodeAt(i);
                    bytes[offset + i * 2] = (code >>> 8) & 0xff;
                    bytes[offset + i * 2 + 1] = code & 0xff;
                }
                return bytes;
            }
            function id3Frame(id, body) {
                return U.concatBytes([U.encodeUtf8(id), U.u32be(body.length), new Uint8Array([0, 0]), body]);
            }

            const fTitle = id3Frame('TIT2', U.concatBytes([new Uint8Array([1]), encodeUtf16LE('Café')]));
            const fArtist = id3Frame('TPE1', U.concatBytes([new Uint8Array([1]), encodeUtf16BE('BeArt', true)]));
            const fAlbum = id3Frame('TALB', U.concatBytes([new Uint8Array([2]), encodeUtf16BE('BeAlb', false)]));
            // SYLT with timestampFormat=1 (MPEG frames, not ms=2) -> must be ignored
            const fBadSylt = id3Frame(
                'SYLT',
                U.concatBytes([new Uint8Array([3]), U.encodeUtf8('eng'), new Uint8Array([1, 1, 0]), U.encodeUtf8('Skip'), new Uint8Array([0]), U.u32be(1000)])
            );

            // Extended header (6 bytes payload, 4-byte size prefix = 6)
            const extHeader = U.concatBytes([U.u32be(6), new Uint8Array(6)]);
            const body = U.concatBytes([extHeader, fTitle, fArtist, fAlbum, fBadSylt]);
            const full = U.concatBytes([U.encodeUtf8('ID3'), new Uint8Array([3, 0, 0x40]), U.synchsafe32(body.length), body]);

            const parsed = TagReader.parseBuffer(full.buffer, null);
            assert.equal(parsed.title, 'Café');
            assert.equal(parsed.artist, 'BeArt');
            assert.equal(parsed.album, 'BeAlb');
            assert.equal(parsed.syncedLyrics, null, 'Non-ms SYLT ignored');
        });

        it('parses ID3v2.4 synchsafe frame sizes and ID3v2.2 3-char frame IDs', function () {
            const tBody = U.concatBytes([new Uint8Array([3]), U.encodeUtf8('V24 Song')]);
            const frame24 = U.concatBytes([U.encodeUtf8('TIT2'), U.synchsafe32(tBody.length), new Uint8Array([0, 0]), tBody]);
            const v24 = U.concatBytes([U.encodeUtf8('ID3'), new Uint8Array([4, 0, 0]), U.synchsafe32(frame24.length), frame24]);
            assert.equal(TagReader.parseBuffer(v24.buffer, null).title, 'V24 Song');

            const tt2Body = U.concatBytes([new Uint8Array([0]), U.encodeUtf8('Old Song')]);
            const tt2 = U.concatBytes([U.encodeUtf8('TT2'), new Uint8Array([0, 0, tt2Body.length]), tt2Body]);
            const v22 = U.concatBytes([U.encodeUtf8('ID3'), new Uint8Array([2, 0, 0]), U.synchsafe32(tt2.length), tt2]);
            assert.equal(TagReader.parseBuffer(v22.buffer, null).title, 'Old Song');
        });

        it('parses ID3v1 128-byte tail tag as fallback', function () {
            const tail = new Uint8Array(128);
            tail.set(U.encodeUtf8('TAG'), 0);
            tail.set(U.encodeUtf8('ID3v1 Title'), 3);
            tail.set(U.encodeUtf8('ID3v1 Artist'), 33);
            tail.set(U.encodeUtf8('ID3v1 Album'), 63);

            const parsed = TagReader.parseBuffer(new Uint8Array(16).buffer, tail.buffer);
            assert.equal(parsed.title, 'ID3v1 Title');
            assert.equal(parsed.artist, 'ID3v1 Artist');
            assert.equal(parsed.album, 'ID3v1 Album');
        });

        it('parses FLAC, OGG Vorbis, OGG Opus, MP4/M4A, and trailing-moov M4A (>512KB)', async function () {
            function vorbisComments(entries) {
                const vendor = U.encodeUtf8('test');
                const parts = [U.u32le(vendor.length), vendor, U.u32le(entries.length)];
                entries.forEach(function (e) {
                    const b = U.encodeUtf8(e);
                    parts.push(U.u32le(b.length), b);
                });
                return U.concatBytes(parts);
            }

            // FLAC
            const fVc = vorbisComments(['TITLE=Flac T', 'ARTIST=Flac A', 'ALBUM=Flac Al', 'LYRICS=Flac L']);
            const fHdr = new Uint8Array([0x84, (fVc.length >>> 16) & 255, (fVc.length >>> 8) & 255, fVc.length & 255]);
            const flac = TagReader.parseBuffer(U.concatBytes([U.encodeUtf8('fLaC'), fHdr, fVc]).buffer, null);
            assert.equal(flac.title, 'Flac T');
            assert.equal(flac.lyrics, 'Flac L');

            // OGG Vorbis
            const vVc = vorbisComments(['TITLE=Vorbis T', 'ARTIST=Vorbis A']);
            const vorbis = TagReader.parseBuffer(
                U.concatBytes([U.encodeUtf8('OggS'), new Uint8Array(16), new Uint8Array([3]), U.encodeUtf8('vorbis'), vVc]).buffer,
                null
            );
            assert.equal(vorbis.title, 'Vorbis T');
            assert.equal(vorbis.artist, 'Vorbis A');

            // OGG Opus
            const oVc = vorbisComments(['TITLE=Opus T', 'ARTIST=Opus A']);
            const opus = TagReader.parseBuffer(
                U.concatBytes([U.encodeUtf8('OggS'), new Uint8Array(20), U.encodeUtf8('OpusTags'), oVc]).buffer,
                null
            );
            assert.equal(opus.title, 'Opus T');

            // MP4 / M4A (head moov)
            function atom(typeBytes, body) {
                return U.concatBytes([U.u32be(8 + body.length), typeBytes, body]);
            }
            function ilstItem(tag4, text) {
                const dataAtom = atom(U.encodeUtf8('data'), U.concatBytes([new Uint8Array(8), U.encodeUtf8(text)]));
                return atom(tag4, dataAtom);
            }
            const ilst = atom(
                U.encodeUtf8('ilst'),
                U.concatBytes([
                    ilstItem(new Uint8Array([0xa9, 0x6e, 0x61, 0x6d]), 'M4A T'),
                    ilstItem(new Uint8Array([0xa9, 0x41, 0x52, 0x54]), 'M4A A'),
                    ilstItem(new Uint8Array([0xa9, 0x61, 0x6c, 0x62]), 'M4A Al'),
                    ilstItem(new Uint8Array([0xa9, 0x6c, 0x79, 0x72]), 'M4A L'),
                ])
            );
            const moov = atom(U.encodeUtf8('moov'), atom(U.encodeUtf8('udta'), atom(U.encodeUtf8('meta'), U.concatBytes([new Uint8Array(4), ilst]))));
            const mp4 = U.concatBytes([atom(U.encodeUtf8('ftyp'), U.encodeUtf8('M4A ')), moov]);
            const parsedMp4 = TagReader.parseBuffer(mp4.buffer, null);
            assert.equal(parsedMp4.title, 'M4A T');
            assert.equal(parsedMp4.artist, 'M4A A');
            assert.equal(parsedMp4.album, 'M4A Al');
            assert.equal(parsedMp4.lyrics, 'M4A L');

            // Trailing-moov M4A (>512KB mdat before moov)
            const bigMdat = new Uint8Array(520 * 1024);
            const trailingM4a = new File(
                [atom(U.encodeUtf8('ftyp'), U.encodeUtf8('M4A ')), bigMdat, moov],
                'trailing.m4a',
                { type: 'audio/mp4' }
            );
            const tailTags = await TagReader.readTags(trailingM4a, LRC);
            assert.equal(tailTags.source, 'tags');
            assert.equal(tailTags.title, 'M4A T');
            assert.equal(tailTags.artist, 'M4A A');
        });

        it('never throws on empty/corrupted buffers and falls back to filename if File.slice fails', async function () {
            const garbageCases = [
                new ArrayBuffer(0),
                new Uint8Array([73, 68, 51, 3]).buffer,
                new Uint8Array([102, 76, 97, 67, 4, 255, 255, 255]).buffer,
                new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112, 0, 0, 0, 0]).buffer,
                new Uint8Array(64).fill(0xff).buffer,
            ];
            garbageCases.forEach(function (buf) {
                const res = TagReader.parseBuffer(buf, buf);
                assert.equal(typeof res.title, 'string');
            });

            const wav = U.makeToneWavFile(1, '03 - Radiohead - Creep.wav');
            const tags = await TagReader.readTags(wav, LRC);
            assert.equal(tags.source, 'filename');
            assert.equal(tags.artist, 'Radiohead');
            assert.equal(tags.title, 'Creep');

            // Simulated File.slice failure falls back gracefully
            const brokenFile = {
                name: '01 - Daft Punk - Around the World.mp3',
                size: 2048,
                slice: function () {
                    return { arrayBuffer: function () { return Promise.reject(new Error('IO failure')); } };
                },
            };
            const recovered = await TagReader.readTags(brokenFile, LRC);
            assert.equal(recovered.source, 'filename');
            assert.equal(recovered.artist, 'Daft Punk');
            assert.equal(recovered.title, 'Around the World');
        });
    });

    describe('Services › Download', function () {
        it('readTextFile reads File contents and rejects missing files', async function () {
            const f = new File(['Line 1\nLine 2'], 'sample.lrc', { type: 'text/plain' });
            const content = await Download.readTextFile(f);
            assert.equal(content, 'Line 1\nLine 2');
            await assert.rejects(Download.readTextFile(null), /No file provided/);
        });

        it('downloadTextFile creates an object URL anchor and clicks it cleanly', function () {
            const origCreate = URL.createObjectURL;
            const origClick = HTMLAnchorElement.prototype.click;
            const clickSpy = createSpy();
            let createdBlob = null;
            URL.createObjectURL = function (blob) {
                createdBlob = blob;
                return 'blob:unit-test-download';
            };
            HTMLAnchorElement.prototype.click = clickSpy;
            try {
                Download.downloadTextFile('song.lrc', '[00:01.00]Hi\n', 'text/plain');
                assert.equal(clickSpy.callCount, 1);
                assert.ok(createdBlob instanceof Blob);
            } finally {
                URL.createObjectURL = origCreate;
                HTMLAnchorElement.prototype.click = origClick;
            }
        });

        it('copyToClipboard calls navigator.clipboard.writeText and rejects cleanly when unavailable', async function () {
            const origClip = navigator.clipboard;
            let copied = '';
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    writeText: function (t) {
                        copied = t;
                        return Promise.resolve();
                    },
                },
            });
            try {
                await Download.copyToClipboard('hello');
                assert.equal(copied, 'hello');

                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
                await assert.rejects(Download.copyToClipboard('hello'), /unavailable/i);
            } finally {
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip });
            }
        });

        it('detectFirefoxMobile returns a boolean matching UA string', function () {
            assert.equal(typeof Download.detectFirefoxMobile(), 'boolean');
        });
    });

    describe('Services › Waveform, DraftStorage & AudioService', function () {
        it('Waveform computes normalized peaks, skips >120MB files, cancels stale generations, and handles decode errors', async function () {
            const empty = Waveform.computePeaksFromSamples(new Float32Array(0), 20);
            assert.equal(empty.length, 20);
            assert.equal(empty[0], 0);

            const samples = new Float32Array(320);
            samples[10] = 0.2;
            samples[160] = -0.8;
            const peaks = Waveform.computePeaksFromSamples(samples, 32);
            assert.approx(peaks[1], 0.25);
            assert.approx(peaks[16], 1.0);

            const wf = Waveform.createWaveformService();
            assert.equal(await wf.decodeFile(null, 64), null);
            assert.equal(await wf.decodeFile({ size: 121 * 1024 * 1024 }, 64), null, '>120MB guard');

            // Valid WAV decode (returns Float32Array with .bands 3-band crossover attached)
            const wav = U.makeToneWavFile(0.3, 'wf.wav');
            const decoded = await wf.decodeFile(wav, 32);
            assert.ok(decoded instanceof Float32Array && decoded.length === 32);
            assert.ok(decoded.bands && decoded.bands.low.length === 32 && decoded.bands.mid.length === 32 && decoded.bands.high.length === 32);
            assert.equal(wf.getPeaks(), decoded);

            // Multi-band 3-way musical crossover computes independent jagged envelopes for Bass (80 Hz), Mids (1 kHz), and Highs (6 kHz)
            const sr = 44100;
            const seg = Math.floor(sr * 0.25); // 0.25s per band segment
            const multi = new Float32Array(seg * 3);
            for (let i = 0; i < seg; i++) {
                const t = i / sr;
                multi[i] = 0.6 * Math.sin(2 * Math.PI * 80 * t);              // Bass (<250 Hz)
                multi[seg + i] = 0.6 * Math.sin(2 * Math.PI * 1000 * t);      // Vocals/Mids (250-3000 Hz)
                multi[seg * 2 + i] = 0.6 * Math.sin(2 * Math.PI * 6000 * t);  // Highs (>3000 Hz)
            }
            const mb = Waveform.computeMultiBandPeaks(multi, sr, 30);
            assert.equal(mb.length, 30);
            // Check middle bucket of each segment (past initial filter transient): dominant band peaks high, absent bands stay low
            assert.ok(mb.bands.low[5] > 0.7 && mb.bands.low[5] > mb.bands.mid[5] * 2, '80 Hz bass dominates low envelope');
            assert.ok(mb.bands.mid[15] > 0.7 && mb.bands.mid[15] > mb.bands.low[15] * 2, '1 kHz mid dominates mid envelope');
            assert.ok(mb.bands.high[25] > 0.7 && mb.bands.high[25] > mb.bands.mid[25] * 2, '6 kHz high dominates high envelope');

            // Stereo right-only signal is captured cleanly when right channel is passed
            const silentL = new Float32Array(seg);
            const activeR = new Float32Array(seg);
            for (let i = 0; i < seg; i++) activeR[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
            const stereoMb = Waveform.computeMultiBandPeaks(silentL, sr, 16, activeR);
            assert.ok(stereoMb[8] > 0.5, 'Stereo right-channel energy preserved');

            // Empty buffer returns zeroed peaks and zeroed bands flush on baseline
            const emptyMb = Waveform.computeMultiBandPeaks(new Float32Array(0), sr, 16);
            assert.equal(emptyMb.length, 16);
            assert.equal(emptyMb[0], 0);
            assert.equal(emptyMb.bands.low[0], 0);
            assert.equal(emptyMb.bands.mid[0], 0);
            assert.equal(emptyMb.bands.high[0], 0);

            // Stale generation cancelled by clear()
            const pending = wf.decodeFile(wav, 32);
            wf.clear();
            assert.equal(await pending, null);
            assert.equal(wf.getPeaks(), null);

            // Corrupted audio returns null instead of throwing
            const badAudio = new File([new Uint8Array([1, 2, 3, 4])], 'corrupt.wav', { type: 'audio/wav' });
            assert.equal(await wf.decodeFile(badAudio, 32), null);
            wf.dispose();
            assert.equal(wf.getPeaks(), null);
        });

        it('DraftStorage handles save/load/clear, debounce coalescing, corrupt JSON, and quota errors', async function () {
            const mem = Object.create(null);
            const setSpy = createSpy(function (k, v) { mem[k] = String(v); });
            const mock = {
                getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
                setItem: setSpy,
                removeItem: function (k) { delete mem[k]; },
            };
            const ds = Services.createDraftStorageService({ storage: mock, key: 'k' });
            assert.equal(ds.save({ rawLyricsText: '   ', lines: [] }), false);
            assert.equal(ds.load(), null);

            // Corrupt JSON resilience
            mem.k = '{bad-json';
            assert.equal(ds.load(), null);

            // Debounce coalescing
            ds.scheduleSave(function () { return { rawLyricsText: 'v1', lines: [] }; }, 25);
            ds.scheduleSave(function () { return { rawLyricsText: 'v2', lines: [{ text: 'v2', time: 1 }] }; }, 25);
            await U.sleep(50);
            assert.equal(setSpy.callCount, 1, 'Coalesced rapid scheduleSave calls');
            assert.equal(ds.load().rawLyricsText, 'v2');

            // clear() cancels pending debounce
            ds.scheduleSave(function () { return { rawLyricsText: 'should-not-save', lines: [] }; }, 30);
            ds.clear();
            await U.sleep(50);
            assert.equal(ds.load(), null);

            // QuotaExceededError resilience
            const throwingStorage = {
                getItem: function () { throw new Error('denied'); },
                setItem: function () { throw new Error('quota'); },
                removeItem: function () { throw new Error('denied'); },
            };
            const ds2 = Services.createDraftStorageService({ storage: throwingStorage });
            assert.equal(ds2.save({ rawLyricsText: 'Hi', lines: [] }), false);
            assert.equal(ds2.load(), null);
            ds2.clear();
        });

        it('AudioService rejects non-audio files, handles events/rates/mute, revokes old object URLs, and emits errors', async function () {
            const audioEl = document.createElement('audio');
            const svc = Services.createAudioService(audioEl, { lrc: LRC, tagReader: TagReader });

            assert.equal(Services.isLikelyAudioFile(null), false);
            assert.equal(Services.isLikelyAudioFile({ name: 'song.flac', type: '' }), true);

            await assert.rejects(svc.loadFile(null), /No file selected/);
            await assert.rejects(
                svc.loadFile(new File(['hello'], 'notes.txt', { type: 'text/plain' })),
                /Unsupported file type/
            );

            // Object URL revocation when switching tracks
            const origRevoke = URL.revokeObjectURL;
            const revokeSpy = createSpy(origRevoke.bind(URL));
            URL.revokeObjectURL = revokeSpy;
            try {
                await svc.loadFile(U.makeToneWavFile(0.5, 'track1.wav'));
                assert.equal(svc.hasAudio(), true);
                await svc.loadFile(U.makeToneWavFile(0.5, 'track2.wav'));
                assert.ok(revokeSpy.callCount >= 1, 'Previous object URL revoked on track switch');
            } finally {
                URL.revokeObjectURL = origRevoke;
            }

            // Events: ended, error, ratechange, volumechange
            const playStates = [];
            const errors = [];
            svc.on('playstate', function (e) { playStates.push(e); });
            svc.on('error', function (e) { errors.push(e); });

            audioEl.dispatchEvent(new Event('ended'));
            assert.equal(playStates[playStates.length - 1].ended, true);

            audioEl.dispatchEvent(new Event('error'));
            assert.equal(errors.length, 1);

            assert.equal(svc.stepPlaybackRate(-1), 0.75);
            assert.equal(svc.stepPlaybackRate(-1), 0.5);
            assert.equal(svc.stepPlaybackRate(-1), 0.5, 'Clamps at 0.5x');
            assert.equal(svc.stepPlaybackRate(1), 0.75);
            assert.equal(svc.stepPlaybackRate(1), 1.0);
            assert.equal(svc.stepPlaybackRate(1), 1.25);
            assert.equal(svc.stepPlaybackRate(1), 1.5);
            assert.equal(svc.stepPlaybackRate(1), 1.5, 'Clamps at 1.5x');
            assert.equal(svc.getPlaybackRate(), 1.5);

            svc.setVolume(0.6);
            assert.equal(svc.toggleMute(), true);
            assert.equal(svc.toggleMute(), false);
            assert.approx(audioEl.volume, 0.6);

            svc.dispose();
        });
    });
})(window);
