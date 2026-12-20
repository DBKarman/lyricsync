(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;
    const U = TF.utils;
    const createSpy = U.createSpy;

    const Aligner = global.Lyricsync.Domain.Aligner;
    const VocalIsolator = global.Lyricsync.Domain.VocalIsolator;
    const LRC = global.Lyricsync.Domain.LRC;
    const SyncStrategies = global.Lyricsync.Domain.SyncStrategies;
    const StoreMod = global.Lyricsync.Core;
    const AutoSync = global.Lyricsync.Services.AutoSync;

    describe('Domain › Aligner (Forced Alignment)', function () {
        it('normalizes accents/punctuation and splits mixed CJK + Latin characters cleanly', function () {
            assert.equal(Aligner.normalizeToken("Café's!"), 'cafes');
            assert.equal(Aligner.normalizeToken("wishin'"), 'wishin');
            assert.equal(Aligner.normalizeToken(''), '');
            assert.ok(Aligner.tokenSimilarity('wishin', 'wishing') >= 0.8);
            assert.equal(Aligner.tokenSimilarity('a', 'b'), 0);
            assert.equal(Aligner.tokenSimilarity('cat', 'elephant'), 0);

            const jpTokens = Aligner.tokenizeForAlignment('helloこんにちはworld');
            assert.equal(jpTokens.length, 7); // "hello" + 5 hiragana + "world"
            assert.equal(jpTokens[0].norm, 'hello');
            assert.equal(jpTokens[6].norm, 'world');
        });

        it('aligns repeated choruses monotonically despite intros, ad-libs, and misheard words', function () {
            const lines = [
                { text: 'Hello darkness my old friend' },
                { text: 'I have come to talk with you again' },
                { text: 'Hello darkness my old friend' },
            ];
            const chunks = [
                { text: 'yeah', timestamp: [1.0, 1.4] },
                { text: 'alright', timestamp: [2.0, 2.5] },
                { text: 'Hello', timestamp: [5.0, 5.4] },
                { text: 'darknes', timestamp: [5.4, 6.0] },
                { text: 'my', timestamp: [6.0, 6.3] },
                { text: 'friend', timestamp: [6.7, 7.2] },
                { text: 'I have come to talk with you again', timestamp: [10.0, 13.2] },
                { text: 'Hello', timestamp: [30.0, 30.5] },
                { text: 'darkness', timestamp: [30.5, 31.1] },
                { text: 'my', timestamp: [31.1, 31.4] },
                { text: 'old', timestamp: [31.4, 31.7] },
                { text: 'friend', timestamp: [31.7, 32.3] },
            ];

            const res = Aligner.alignLyricsToChunks({ lines: lines, chunks: chunks, duration: 40 });
            assert.equal(res.matchedLineCount, 3);
            assert.deepEqual(res.estimatedLineIndices, []);
            assert.approx(res.lines[0].time, 5.0, 0.05);
            assert.approx(res.lines[1].time, 10.0, 0.05);
            assert.approx(res.lines[2].time, 30.0, 0.05);
            assert.ok(res.lines[0].time < res.lines[1].time && res.lines[1].time < res.lines[2].time);
        });

        it('rejects >8s outlier first-word matches and back-estimates missed opening words', function () {
            const lines = [
                { text: 'alpha beta gamma delta' },
                { text: 'missed opening target phrase' },
            ];
            const chunks = [
                // Outlier "alpha" at 1.0s while rest of line is clustered at 15.0s (>8s gap!)
                { text: 'alpha', timestamp: [1.0, 1.3] },
                { text: 'beta', timestamp: [15.0, 15.4] },
                { text: 'gamma', timestamp: [15.4, 15.8] },
                { text: 'delta', timestamp: [15.8, 16.2] },
                // Second line misses first two words ("missed opening"), hits "target" at 25.0s
                { text: 'target', timestamp: [25.0, 25.4] },
                { text: 'phrase', timestamp: [25.4, 25.8] },
            ];

            const res = Aligner.alignLyricsToChunks({ lines: lines, chunks: chunks, duration: 40 });
            assert.equal(res.matchedLineCount, 2);
            // Line 0 dropped 1.0s outlier, anchored around beta (wordIndex 1 -> ~14.6s)
            assert.ok(res.lines[0].time >= 14.0 && res.lines[0].time <= 15.0, 'Outlier dropped cleanly');
            // Line 1 back-estimated before 25.0s for 2 missed opening words
            assert.ok(res.lines[1].time >= 23.5 && res.lines[1].time < 25.0, 'Opening words back-estimated');
        });

        it('handles null end timestamps, blank instrumental lines, and greedy fallback for huge sequences (>8M cells)', function () {
            // Null end timestamps in flattenWhisperChunks
            const flattened = Aligner.flattenWhisperChunks(
                [
                    { text: 'First', timestamp: [2.0, null] },
                    { text: 'Second', timestamp: [3.2, null] },
                    { text: 'Bad', timestamp: [-1, 1] },
                ],
                10
            );
            assert.equal(flattened.length, 2);
            assert.approx(flattened[0].end, 3.2);
            assert.approx(flattened[1].end, 3.7);

            // Blank instrumental line takes previous line's endTime
            const withBlank = Aligner.alignLyricsToChunks({
                lines: [{ text: 'First' }, { text: '' }, { text: 'Second' }],
                chunks: [
                    { text: 'First', timestamp: [2.0, 3.0] },
                    { text: 'Second', timestamp: [8.0, 9.0] },
                ],
                duration: 15,
            });
            assert.equal(withBlank.lines[1].text, '');
            assert.ok(withBlank.lines[1].time >= 3.0 && withBlank.lines[1].time <= 8.0);

            // >8M DP cells triggers greedyFallbackAlign without OOM
            const bigLyrics = [];
            const bigWhisper = [];
            for (let i = 0; i < 3000; i++) {
                bigLyrics.push({ norm: 'w' + i });
                bigWhisper.push({ norm: 'w' + i });
            }
            const matches = Aligner.alignTokenSequences(bigLyrics, bigWhisper);
            assert.equal(matches.length, 3000);
            assert.equal(matches[0], 0);
            assert.equal(matches[2999], 2999);
        });

        it('interpolates unmatched lines smoothly and reports them in estimatedLineIndices', function () {
            const lines = [
                { text: 'First sung line' },
                { text: 'Drowned out by guitars' },
                { text: 'Final sung line' },
            ];
            const chunks = [
                { text: 'First', timestamp: [2.0, 2.5] },
                { text: 'sung', timestamp: [2.5, 3.0] },
                { text: 'line', timestamp: [3.0, 3.5] },
                { text: 'Final', timestamp: [15.5, 16.0] },
                { text: 'sung', timestamp: [16.0, 16.5] },
                { text: 'line', timestamp: [16.5, 17.0] },
            ];

            const res = Aligner.alignLyricsToChunks({ lines: lines, chunks: chunks, duration: 25 });
            assert.equal(res.matchedLineCount, 2);
            assert.deepEqual(res.estimatedLineIndices, [1]);
            assert.approx(res.lines[0].time, 2.0, 0.05);
            assert.ok(res.lines[1].time >= 3.5 && res.lines[1].time <= 15.5, 'Interpolated in gap');
            assert.approx(res.lines[2].time, 15.5, 0.05);
        });

        it('supports Word-by-Word Enhanced LRC output and Dual-Language paired mirroring', function () {
            const lines = [
                { text: 'Last night dream' },
                { text: 'Translation line one' },
                { text: 'Dancing beside you' },
                { text: 'Translation line two' },
            ];
            const chunks = [
                { text: 'Last', timestamp: [1.0, 1.3] },
                { text: 'night', timestamp: [1.3, 1.7] },
                { text: 'dream', timestamp: [1.7, 2.2] },
                { text: 'Dancing', timestamp: [6.0, 6.5] },
                { text: 'beside', timestamp: [6.5, 7.0] },
                { text: 'you', timestamp: [7.0, 7.5] },
            ];

            const dualRes = Aligner.alignLyricsToChunks({
                lines: lines,
                chunks: chunks,
                duration: 20,
                dualLanguage: true,
            });
            assert.equal(dualRes.totalActiveLines, 2);
            assert.equal(dualRes.lines[0].time, 1.0);
            assert.equal(dualRes.lines[1].time, 1.0, 'Translation mirrors primary line');
            assert.equal(dualRes.lines[2].time, 6.0);
            assert.equal(dualRes.lines[3].time, 6.0);

            const wordRes = Aligner.alignLyricsToChunks({
                lines: [{ text: 'Last night dream' }],
                chunks: chunks.slice(0, 3),
                duration: 20,
                includeWords: true,
            });
            assert.equal(wordRes.lines[0].words.length, 3);
            assert.equal(wordRes.lines[0].words[0].time, 1.0);
            assert.equal(wordRes.lines[0].words[1].time, 1.3);
            assert.equal(wordRes.lines[0].words[2].time, 1.7);
        });

        it('handles empty Whisper chunks (pure instrumental) gracefully with monotonic estimates', function () {
            const res = Aligner.alignLyricsToChunks({
                lines: [{ text: 'Line 1' }, { text: 'Line 2' }],
                chunks: [],
                duration: 20,
            });
            assert.equal(res.recognizedTokenCount, 0);
            assert.equal(res.matchedLineCount, 0);
            assert.deepEqual(res.estimatedLineIndices, [0, 1]);
            assert.ok(res.lines[0].time <= res.lines[1].time);
        });

        it('matches Line 1 at its earliest occurrence, back-projects missed intros using firstVocalSec, and matches sung contractions/phonetics', function () {
            // 1. Repeated opening chorus must anchor Line 1 to earliest occurrence (5s), not skip to 45s
            const repRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Shine bright tonight' },
                    { text: 'Verse words missed by whisper' },
                    { text: 'Shine bright tonight' },
                ],
                chunks: [
                    { text: 'Shine', timestamp: [5.0, 5.4] },
                    { text: 'bright', timestamp: [5.4, 5.8] },
                    { text: 'tonight', timestamp: [5.8, 6.4] },
                    { text: 'random', timestamp: [20.0, 20.5] },
                    { text: 'noise', timestamp: [25.0, 25.5] },
                    { text: 'Shine', timestamp: [45.0, 45.4] },
                    { text: 'bright', timestamp: [45.4, 45.8] },
                    { text: 'tonight', timestamp: [45.8, 46.4] },
                ],
                duration: 60,
            });
            assert.approx(repRes.lines[0].time, 5.0, 0.1, 'Line 1 anchors to earliest occurrence');
            assert.approx(repRes.lines[2].time, 45.0, 0.1, 'Repeated chorus anchors to 45s');

            // 2. Missed Line 1 after 15s instrumental intro uses firstVocalSec instead of snapping to 00:00.00
            const introRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Quiet opening line drowned out' },
                    { text: 'Second verse comes through clear' },
                ],
                chunks: [
                    { text: 'Second', timestamp: [19.0, 19.4] },
                    { text: 'verse', timestamp: [19.4, 19.8] },
                    { text: 'comes', timestamp: [19.8, 20.1] },
                    { text: 'through', timestamp: [20.1, 20.4] },
                    { text: 'clear', timestamp: [20.4, 20.9] },
                ],
                duration: 40,
                firstVocalSec: 15.2,
            });
            assert.ok(introRes.lines[0].time >= 15.2 && introRes.lines[0].time < 19.0, 'Opening line back-projected after intro, not 0:00');

            // 3. Sung contractions + phonetic homophones ("I'm gonna see the knight loooove" vs "I am going to see the night love")
            const phonRes = Aligner.alignLyricsToChunks({
                lines: [{ text: "I'm gonna see the knight loooove" }],
                chunks: [
                    { text: 'I', timestamp: [2.0, 2.2] },
                    { text: 'am', timestamp: [2.2, 2.4] },
                    { text: 'going', timestamp: [2.4, 2.7] },
                    { text: 'to', timestamp: [2.7, 2.9] },
                    { text: 'see', timestamp: [2.9, 3.2] },
                    { text: 'the', timestamp: [3.2, 3.4] },
                    { text: 'night', timestamp: [3.4, 3.8] },
                    { text: 'love', timestamp: [3.8, 4.3] },
                ],
                duration: 15,
            });
            assert.equal(phonRes.matchedLineCount, 1);
            assert.approx(phonRes.lines[0].time, 2.0, 0.05);
            assert.ok(Aligner.tokenSimilarity('knight', 'night') >= 0.75);
            assert.ok(Aligner.tokenSimilarity('loooove', 'love') >= 0.75);

            // 4. Rejects weak lone stop-word anchor on long line and drops trailing outlier cluster
            const clusterRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Alpha bravo charlie delta' },
                    { text: 'The unheard mysterious bridge line' },
                    { text: 'Echo foxtrot golf hotel' },
                ],
                chunks: [
                    { text: 'Alpha', timestamp: [4.0, 4.4] },
                    { text: 'bravo', timestamp: [4.4, 4.8] },
                    { text: 'charlie', timestamp: [4.8, 5.2] },
                    { text: 'delta', timestamp: [5.2, 5.6] },
                    // Stray "the" far away at 18s should NOT anchor Line 1
                    { text: 'the', timestamp: [18.0, 18.2] },
                    { text: 'Echo', timestamp: [12.0, 12.4] },
                    { text: 'foxtrot', timestamp: [12.4, 12.8] },
                    { text: 'golf', timestamp: [12.8, 13.2] },
                    { text: 'hotel', timestamp: [55.0, 55.4] }, // trailing outlier at 55s
                ],
                duration: 60,
            });
            assert.equal(clusterRes.lines[0].time, 4.0);
            assert.includes(clusterRes.estimatedLineIndices, 1, 'Weak stop-word single hit rejected');
            assert.ok(clusterRes.lines[2].endTime < 20.0, 'Trailing 55s outlier rejected by coherent cluster');

            // 5. Short unrelated words never collide phonetically
            assert.equal(Aligner.tokenSimilarity('bad', 'pat'), 0);
            assert.equal(Aligner.tokenSimilarity('dig', 'tick'), 0);

            // 6. A 5-second held note inside one line keeps the line together (starts at first word)
            const heldRes = Aligner.alignLyricsToChunks({
                lines: [{ text: 'And I will always love you' }],
                chunks: [
                    { text: 'And', timestamp: [10.0, 10.3] },
                    { text: 'I', timestamp: [10.3, 15.3] }, // long held "Iiiiii"
                    { text: 'will', timestamp: [15.4, 15.7] },
                    { text: 'always', timestamp: [15.7, 16.3] },
                    { text: 'love', timestamp: [16.3, 16.8] },
                    { text: 'you', timestamp: [16.8, 17.5] },
                ],
                duration: 30,
            });
            assert.approx(heldRes.lines[0].time, 10.0, 0.05, 'Held note does not split the line');

            // 7. A 4-second inter-word silence gap rejects a bogus early verse outlier
            const jumpRes = Aligner.alignLyricsToChunks({
                lines: [{ text: 'alpha beta gamma delta' }],
                chunks: [
                    { text: 'alpha', timestamp: [1.0, 1.3] },
                    { text: 'beta', timestamp: [5.5, 5.9] },
                    { text: 'gamma', timestamp: [5.9, 6.3] },
                    { text: 'delta', timestamp: [6.3, 6.7] },
                ],
                duration: 20,
            });
            assert.ok(jumpRes.lines[0].time >= 4.8 && jumpRes.lines[0].time <= 5.5, '4.2s silence gap drops 1.0s outlier');
        });

        it('repairs Whisper pause-stretched leading word timestamps (intros, inter-line breaks, Enhanced LRC & vocal envelope)', function () {
            // 1. 15s instrumental intro absorbed into Line 1 first word + inter-line pause absorbed into Line 2
            const stretchedRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Hello world tonight' },
                    { text: 'Ask not what happens next' },
                ],
                chunks: [
                    { text: 'Hello', timestamp: [0.0, 15.5] },
                    { text: 'world', timestamp: [15.5, 15.9] },
                    { text: 'tonight', timestamp: [15.9, 16.4] },
                    // 1.8s pause between "tonight" (16.4) and "Ask" (~18.2), stretched backward by Whisper to 16.4
                    { text: 'Ask', timestamp: [16.4, 18.6] },
                    { text: 'not', timestamp: [18.6, 18.95] },
                    { text: 'what', timestamp: [18.95, 19.3] },
                    { text: 'happens', timestamp: [19.3, 19.75] },
                    { text: 'next', timestamp: [19.75, 20.1] },
                ],
                duration: 30,
                includeWords: true,
            });
            assert.ok(
                stretchedRes.lines[0].time >= 14.7 && stretchedRes.lines[0].time <= 15.35,
                'Intro-stretched Line 1 repaired from 0.00s to ~15.0s, got ' + stretchedRes.lines[0].time
            );
            assert.equal(
                stretchedRes.lines[0].words[0].time,
                stretchedRes.lines[0].time,
                'Enhanced LRC word 0 also receives repaired start'
            );
            assert.ok(
                stretchedRes.lines[1].time >= 17.9 && stretchedRes.lines[1].time <= 18.45,
                'Post-pause stretched Line 2 repaired from 16.4s to ~18.2s, got ' + stretchedRes.lines[1].time
            );

            // 2. Vocal RMS envelope locates exact vocal attack of a genuine 1.4s held opening word after a 3.6s quiet intro
            const rms = new Float32Array(120); // 6.0s at 50ms/frame
            for (let f = 72; f < 102; f++) rms[f] = 0.35; // 3.6s..5.1s loud vocal
            const envRes = Aligner.alignLyricsToChunks({
                lines: [{ text: 'Hey Jude tonight' }],
                chunks: [
                    { text: 'Hey', timestamp: [0.0, 5.0] },
                    { text: 'Jude', timestamp: [5.0, 5.4] },
                    { text: 'tonight', timestamp: [5.4, 5.8] },
                ],
                duration: 10,
                vocalEnvelope: { rms: rms, frameSec: 0.05 },
            });
            assert.ok(
                envRes.lines[0].time >= 3.45 && envRes.lines[0].time <= 3.75,
                'Envelope found exact 3.6s vocal onset of held word, got ' + envRes.lines[0].time
            );

            // 3. Unmatched opening lines de-stretch whisperTokens[0] for vocalFloor so Line 1 doesn't collapse to 00:00
            const floorRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Unheard opening line one' },
                    { text: 'Unheard opening line two' },
                    { text: 'Unheard opening line three' },
                    { text: 'Unheard opening line four' },
                    { text: 'Clear chorus line arrives' },
                ],
                chunks: [
                    { text: 'intro', timestamp: [0.0, 15.4] },
                    { text: 'Clear', timestamp: [24.0, 24.4] },
                    { text: 'chorus', timestamp: [24.4, 24.8] },
                    { text: 'line', timestamp: [24.8, 25.1] },
                    { text: 'arrives', timestamp: [25.1, 25.6] },
                ],
                duration: 40,
            });
            assert.ok(
                floorRes.lines[0].time >= 14.5 && floorRes.lines[0].time < 24.0,
                'Unmatched opening line bounded by de-stretched whisperFloor (~14.9s), got ' + floorRes.lines[0].time
            );
        });
    });

    describe('Domain › VocalIsolator (DSP Center-Vocal Isolation & Onset Detection)', function () {
        it('suppresses wide stereo instruments and <130 Hz sub-bass while preserving center-panned vocals', function () {
            const sr = 16000;
            const len = sr; // 1.0s
            const left = new Float32Array(len);
            const right = new Float32Array(len);

            // Center 1500 Hz vocal (same in L & R) + wide opposite-phase 1500 Hz stereo guitar + 60 Hz kick drum
            for (let i = 0; i < len; i++) {
                const t = i / sr;
                const centerVocal = 0.25 * Math.sin(2 * Math.PI * 1500 * t);
                const wideGuitar = 0.5 * Math.sin(2 * Math.PI * 600 * t);
                const subBass = 0.6 * Math.sin(2 * Math.PI * 60 * t);
                left[i] = centerVocal + wideGuitar + subBass;
                right[i] = centerVocal - wideGuitar + subBass;
            }

            assert.equal(VocalIsolator.hasStereoSeparation(left, right), true);
            const iso = VocalIsolator.isolateVocals(left, right, sr);
            assert.equal(iso.usedStereoCenterMask, true);
            assert.equal(iso.pcm.length, len);

            // Pure sub-bass mono track gets heavily attenuated relative to mid-band 1.5 kHz vocal
            const bassOnly = new Float32Array(len);
            const vocalOnly = new Float32Array(len);
            for (let i = 0; i < len; i++) {
                bassOnly[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / sr);
                vocalOnly[i] = 0.5 * Math.sin((2 * Math.PI * 1800 * i) / sr);
            }
            const eq = VocalIsolator.buildVocalEqCurve(sr);
            const bin60 = Math.round((60 * VocalIsolator.FFT_SIZE) / sr);
            const bin1800 = Math.round((1800 * VocalIsolator.FFT_SIZE) / sr);
            assert.ok(eq[bin60] < 0.1, '60 Hz sub-bass strongly attenuated');
            assert.ok(eq[bin1800] > 1.15, '1.8 kHz vocal presence boosted');

            // Mono fallback works cleanly without center mask
            const monoRes = VocalIsolator.isolateVocals(vocalOnly, null, sr);
            assert.equal(monoRes.usedStereoCenterMask, false);
            assert.equal(monoRes.pcm.length, len);
        });

        it('detectFirstVocalSec locates sustained vocal entrance after a silent lead-in', function () {
            const sr = 16000;
            const pcm = new Float32Array(sr * 5); // 5 seconds: 0..2.5s silent, 2.5..5.0s vocal tone
            for (let i = Math.floor(sr * 2.5); i < pcm.length; i++) {
                pcm[i] = 0.35 * Math.sin((2 * Math.PI * 1000 * i) / sr);
            }
            const onset = VocalIsolator.detectFirstVocalSec(pcm, sr);
            assert.ok(onset >= 2.2 && onset <= 2.6, 'Detected vocal entrance ~2.4s, got ' + onset);
            assert.equal(VocalIsolator.detectFirstVocalSec(new Float32Array(0), sr), 0);
        });
    });

    describe('Services › AutoSyncService (Worker Protocol, Cancel, Errors & Resampling)', function () {
        it('runs worker transcription, reports progress, aligns lyrics, and applies atomically with Undo', async function () {
            const progressSpy = createSpy();
            let terminated = false;

            const fakeWorkerFactory = function () {
                return {
                    onmessage: null,
                    onerror: null,
                    terminate: function () { terminated = true; },
                    postMessage: function (msg) {
                        const self = this;
                        setTimeout(function () {
                            if (self.onmessage) {
                                self.onmessage({
                                    data: { type: 'progress', requestId: msg.requestId, phase: 'transcribing', percent: 50, message: 'Halfway' },
                                });
                                self.onmessage({
                                    data: {
                                        type: 'result',
                                        requestId: msg.requestId,
                                        chunks: [
                                            { text: 'Hello', timestamp: [1.5, 2.0] },
                                            { text: 'world', timestamp: [2.0, 2.5] },
                                        ],
                                    },
                                });
                            }
                        }, 10);
                    },
                };
            };

            const svc = AutoSync.createAutoSyncService({
                aligner: Aligner,
                workerFactory: fakeWorkerFactory,
                decodeAudio: function () {
                    return Promise.resolve({ pcm: new Float32Array(16000), duration: 10 });
                },
            });

            const store = StoreMod.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('Hello world\nUnmatched line');
            store.reconcileFromRawLyrics();

            const alignment = await svc.run({
                file: new File(['x'], 'song.wav', { type: 'audio/wav' }),
                lines: store.getState().lines,
                duration: 10,
                includeWords: true,
                onProgress: progressSpy,
            });

            assert.equal(terminated, false);
            assert.ok(progressSpy.callCount >= 2);
            assert.equal(alignment.matchedLineCount, 1);
            assert.deepEqual(alignment.estimatedLineIndices, [1]);

            store.applyAutoSyncResult(alignment, { flagEstimated: true, includeWords: true });
            assert.equal(store.getState().lines[0].time, 1.5);
            assert.equal(store.getState().options.wordByWord, true);
            assert.deepEqual(store.getState().flaggedIndices, [1]);

            assert.equal(store.undo(), true);
            assert.equal(store.getState().lines[0].time, null);
            svc.dispose();
            assert.equal(terminated, true);
        });

        it('rejects concurrent run(), missing inputs, worker error message, and worker.onerror cleanly', async function () {
            let mode = 'hang';
            let terminatedCount = 0;

            const svc = AutoSync.createAutoSyncService({
                aligner: Aligner,
                decodeAudio: function () {
                    return Promise.resolve({ pcm: new Float32Array(16000), duration: 5 });
                },
                workerFactory: function () {
                    return {
                        onmessage: null,
                        onerror: null,
                        terminate: function () { terminatedCount++; },
                        postMessage: function (msg) {
                            const self = this;
                            if (mode === 'msg_err') {
                                setTimeout(function () {
                                    self.onmessage({ data: { type: 'error', requestId: msg.requestId, message: 'OOM error' } });
                                }, 5);
                            } else if (mode === 'onerror') {
                                setTimeout(function () {
                                    self.onerror({ message: 'Worker crashed' });
                                }, 5);
                            }
                        },
                    };
                },
            });

            await assert.rejects(svc.run({ file: null, lines: [{ text: 'A' }] }), /upload an audio file/i);
            await assert.rejects(svc.run({ file: new File(['x'], 'a.wav'), lines: [] }), /enter lyrics/i);

            // Concurrent run rejection
            const first = svc.run({ file: new File(['x'], 'a.wav'), lines: [{ text: 'A' }], duration: 5 });
            await assert.rejects(
                svc.run({ file: new File(['x'], 'a.wav'), lines: [{ text: 'A' }], duration: 5 }),
                /already running/i
            );
            svc.cancel();
            await assert.rejects(first, /cancelled/i);

            // Worker error message
            mode = 'msg_err';
            await assert.rejects(
                svc.run({ file: new File(['x'], 'a.wav'), lines: [{ text: 'A' }], duration: 5 }),
                /OOM error/
            );
            assert.equal(svc.isBusy(), false);

            // worker.onerror resets worker and recovers
            mode = 'onerror';
            const beforeTerm = terminatedCount;
            await assert.rejects(
                svc.run({ file: new File(['x'], 'a.wav'), lines: [{ text: 'A' }], duration: 5 }),
                /Worker crashed/
            );
            assert.equal(terminatedCount, beforeTerm + 1);
            assert.equal(svc.isBusy(), false);
        });

        it('cancels in-flight transcription cleanly by terminating worker', async function () {
            let terminated = false;
            let posted = false;
            let factoryCalls = 0;
            const svc = AutoSync.createAutoSyncService({
                aligner: Aligner,
                decodeAudio: function () {
                    return Promise.resolve({ pcm: new Float32Array(16000), duration: 10 });
                },
                workerFactory: function () {
                    factoryCalls++;
                    return {
                        onmessage: null,
                        onerror: null,
                        postMessage: function () { posted = true; },
                        terminate: function () { terminated = true; },
                    };
                },
            });

            assert.equal(svc.cancel(), false, 'No-op when idle');

            // 1. Cancel while the worker is transcribing -> worker terminated
            const p = svc.run({
                file: new File(['x'], 'song.wav', { type: 'audio/wav' }),
                lines: [{ text: 'Test' }],
                duration: 10,
            });
            await U.waitFor(function () { return posted; }, 2000);
            assert.equal(svc.isBusy(), true);
            assert.equal(svc.cancel(), true);

            const err = await assert.rejects(p, /cancelled/i);
            assert.equal(err.cancelled, true);
            assert.equal(terminated, true);
            assert.equal(svc.isBusy(), false);

            // 2. Cancel during the vocal-isolation pause -> rejects cleanly, no worker is ever created
            factoryCalls = 0;
            const p2 = svc.run({
                file: new File(['x'], 'song.wav', { type: 'audio/wav' }),
                lines: [{ text: 'Test' }],
                duration: 10,
            });
            await U.sleep(5);
            assert.equal(svc.cancel(), true);
            const err2 = await assert.rejects(p2, /cancelled/i);
            assert.equal(err2.cancelled, true);
            assert.equal(factoryCalls, 0, 'Worker never created after early cancel');
            assert.equal(svc.isBusy(), false);
        });

        it('decodeToMono16k resamples a real synthetic WAV file into 16kHz mono Float32Array', async function () {
            const wav = U.makeToneWavFile(0.5, 'tone.wav');
            const res = await AutoSync.decodeToMono16k(wav);
            assert.ok(res.pcm instanceof Float32Array, 'Returns Float32Array');
            assert.ok(res.duration >= 0.45 && res.duration <= 0.55, 'Duration ~0.5s');
            assert.ok(res.pcm.length >= 7000 && res.pcm.length <= 9000, 'Resampled to 16kHz (~8000 samples)');
        });
    });
})(window);
