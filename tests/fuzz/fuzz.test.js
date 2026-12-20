(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeFuzz;
    const it = TF.it;
    const assert = TF.assert;
    const forAll = TF.fuzz.forAll;

    const Domain = global.Lyricsync.Domain;
    const Services = global.Lyricsync.Services;
    const LRC = Domain.LRC;
    const Aligner = Domain.Aligner;
    const Formats = Domain.createFormatRegistry({ lrc: LRC });
    const TagReader = Services.TagReader;

    describe('Fuzz › Property-Based & Resilience Fuzzing (Seeded PRNG)', function () {
        it('TagReader.parseBuffer never throws on 150 mutated ID3/FLAC/OGG/MP4/random binary payloads', function () {
            const prefixes = [
                [0x49, 0x44, 0x33, 0x03, 0x00], // ID3v2.3
                [0x49, 0x44, 0x33, 0x04, 0x00], // ID3v2.4
                [0x49, 0x44, 0x33, 0x02, 0x00], // ID3v2.2
                [0x66, 0x4c, 0x61, 0x43],       // fLaC
                [0x4f, 0x67, 0x67, 0x53],       // OggS
                [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70], // MP4 ftyp
                [],
            ];

            forAll(
                202601,
                150,
                function (rng) {
                    const pre = rng.pick(prefixes);
                    const bodyLen = rng.int(0, 512);
                    const head = new Uint8Array(pre.length + bodyLen);
                    head.set(pre, 0);
                    head.set(rng.bytes(bodyLen), pre.length);
                    const tail = rng.int(0, 1) === 1 ? rng.bytes(128) : rng.bytes(rng.int(0, 64));
                    return { head: head.buffer, tail: tail.buffer };
                },
                function (sample) {
                    const res = TagReader.parseBuffer(sample.head, sample.tail);
                    assert.equal(typeof res.title, 'string');
                    assert.equal(typeof res.artist, 'string');
                    assert.equal(typeof res.album, 'string');
                    assert.equal(typeof res.lyrics, 'string');
                }
            );
        });

        it('LRC.parseLrc and Formats.parseText never throw and always return valid lines on 150 random inputs', function () {
            const atoms = [
                '[00:01.00]', '[999:59.999]', '[00:60.00]', '[-1:00]', '<00:02.50>', '[ti:Song]', '[ar:Art]',
                '[offset:abc]', 'WEBVTT\n\n', '00:00:01,200 --> 00:00:04,500\n', '<i>text</i>', '🎵', '日本語', '\uFEFF', '\r\n', '\n', '   ',
            ];

            forAll(
                202602,
                150,
                function (rng) {
                    const parts = [];
                    const count = rng.int(0, 18);
                    for (let i = 0; i < count; i++) parts.push(rng.pick(atoms));
                    return parts.join('');
                },
                function (text) {
                    const parsed = LRC.parseLrc(text);
                    assert.ok(Array.isArray(parsed.lines));
                    for (let i = 0; i < parsed.lines.length; i++) {
                        const t = parsed.lines[i].time;
                        assert.ok(t === null || (typeof t === 'number' && Number.isFinite(t) && t >= 0));
                    }

                    const autoParsed = Formats.parseText(text, 'fuzz.srt');
                    if (autoParsed) {
                        assert.ok(Array.isArray(autoParsed.result.lines));
                    }
                }
            );
        });

        it('Aligner.alignLyricsToChunks always outputs monotonic, finite timestamps in [0, duration] across 100 fuzzed inputs', function () {
            const vocab = ['hello', 'world', 'night', 'dream', 'love', 'dance', 'light', 'sky', 'fire', '東京', '心', ''];

            forAll(
                202603,
                100,
                function (rng) {
                    const duration = rng.int(10, 240);
                    const lineCount = rng.int(1, 20);
                    const lines = [];
                    for (let i = 0; i < lineCount; i++) {
                        const wc = rng.int(0, 6);
                        const words = [];
                        for (let w = 0; w < wc; w++) words.push(rng.pick(vocab));
                        lines.push({ text: words.join(' ').trim() });
                    }
                    const chunkCount = rng.int(0, 40);
                    const chunks = [];
                    let t = 0;
                    for (let c = 0; c < chunkCount; c++) {
                        t = Math.min(duration - 0.1, t + rng.next() * 2.5);
                        const end = rng.int(0, 4) === 0 ? null : Math.min(duration, t + 0.1 + rng.next() * 0.8);
                        chunks.push({ text: rng.pick(vocab), timestamp: [t, end] });
                    }
                    return {
                        lines: lines,
                        chunks: chunks,
                        duration: duration,
                        dualLanguage: rng.int(0, 1) === 1,
                        includeWords: rng.int(0, 1) === 1,
                    };
                },
                function (input) {
                    const res = Aligner.alignLyricsToChunks(input);
                    assert.equal(res.lines.length, input.lines.length);
                    let prev = 0;
                    for (let i = 0; i < res.lines.length; i++) {
                        const lt = res.lines[i].time;
                        assert.ok(typeof lt === 'number' && Number.isFinite(lt), 'Finite line time');
                        assert.ok(lt >= prev - 1e-6, 'Monotonic line timestamps: ' + lt + ' < ' + prev);
                        assert.ok(lt <= input.duration + 0.01, 'Within duration');
                        prev = lt;

                        if (Array.isArray(res.lines[i].words)) {
                            let prevW = lt;
                            for (let w = 0; w < res.lines[i].words.length; w++) {
                                const wt = res.lines[i].words[w].time;
                                assert.ok(typeof wt === 'number' && Number.isFinite(wt));
                                assert.ok(wt >= prevW - 1e-6, 'Monotonic word timestamps');
                                prevW = wt;
                            }
                        }
                    }
                }
            );
        });

        it('LRC.sanitizeFilename always produces a safe, non-empty cross-OS filename across 150 hostile strings', function () {
            const hostile = ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\x00', '\x1f', '.', '..', '   ', 'a', '日本語', '🎵'];
            const illegalRe = /[<>:"/\\|?*\x00-\x1F]/;

            forAll(
                202604,
                150,
                function (rng) {
                    const n = rng.int(0, 25);
                    let s = '';
                    for (let i = 0; i < n; i++) s += rng.pick(hostile);
                    return s;
                },
                function (raw) {
                    const clean = LRC.sanitizeFilename(raw);
                    assert.ok(clean.length > 0, 'Non-empty filename');
                    assert.notOk(illegalRe.test(clean), 'No illegal OS filename chars in ' + JSON.stringify(clean));
                    assert.notOk(clean.startsWith('.') || clean.endsWith('.'), 'No leading/trailing dots');
                }
            );
        });

        it('VocalIsolator.isolateVocals & Waveform.computeMultiBandPeaks never emit NaN/Infinity across 120 random PCM buffers', function () {
            const VocalIsolator = Domain.VocalIsolator;
            const Waveform = Services.Waveform;

            forAll(
                202605,
                120,
                function (rng) {
                    const len = rng.int(0, 2600);
                    const stereo = rng.int(0, 1) === 1;
                    const left = new Float32Array(len);
                    const right = stereo ? new Float32Array(len) : null;
                    for (let i = 0; i < len; i++) {
                        left[i] = (rng.next() * 2 - 1) * 1.5;
                        if (right) right[i] = (rng.next() * 2 - 1) * 1.5;
                    }
                    return { left: left, right: right, buckets: rng.int(16, 128) };
                },
                function (sample) {
                    const iso = VocalIsolator.isolateVocals(sample.left, sample.right, 16000);
                    assert.equal(iso.pcm.length, sample.left.length);
                    for (let i = 0; i < iso.pcm.length; i += Math.max(1, Math.floor(iso.pcm.length / 32))) {
                        assert.ok(Number.isFinite(iso.pcm[i]), 'Finite vocal PCM');
                    }

                    const mb = Waveform.computeMultiBandPeaks(sample.left, 16000, sample.buckets, sample.right);
                    assert.equal(mb.length, sample.buckets);
                    for (let i = 0; i < mb.length; i++) {
                        assert.ok(Number.isFinite(mb[i]) && mb[i] >= 0 && mb[i] <= 1.0001, 'Waveform peaks in [0,1]');
                        assert.ok(Number.isFinite(mb.bands.low[i]) && mb.bands.low[i] >= 0 && mb.bands.low[i] <= 1.0001);
                        assert.ok(Number.isFinite(mb.bands.mid[i]) && mb.bands.mid[i] >= 0 && mb.bands.mid[i] <= 1.0001);
                        assert.ok(Number.isFinite(mb.bands.high[i]) && mb.bands.high[i] >= 0 && mb.bands.high[i] <= 1.0001);
                    }
                }
            );
        });
    });
})(window);
