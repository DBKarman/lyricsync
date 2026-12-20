(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;

    let helpersPromise = null;
    function loadHelpers() {
        if (!helpersPromise) {
            helpersPromise = import('../../js/workers/whisperChunkHelpers.js');
        }
        return helpersPromise;
    }

    describe('Worker › whisperChunkHelpers (Pure ES Module)', function () {
        it('buildWhisperCallOptions omits language/task for .en models and includes them for multilingual models', async function () {
            const H = await loadHelpers();

            assert.deepEqual(
                H.buildWhisperCallOptions('onnx-community/whisper-tiny.en_timestamped', 'english'),
                {},
                'English-only .en model must not receive task or language'
            );
            assert.deepEqual(
                H.buildWhisperCallOptions('onnx-community/whisper-tiny_timestamped', 'auto'),
                { task: 'transcribe' },
                'Multilingual auto omits language key'
            );
            assert.deepEqual(
                H.buildWhisperCallOptions('onnx-community/whisper-tiny_timestamped', 'japanese'),
                { task: 'transcribe', language: 'japanese' }
            );
        });

        it('buildAudioWindows computes single, exact, multi-window (28s/26s stride), and skips tiny tails', async function () {
            const H = await loadHelpers();
            const SR = H.SAMPLE_RATE;

            // Empty or < 0.25s audio -> []
            assert.deepEqual(H.buildAudioWindows(0, SR), []);
            assert.deepEqual(H.buildAudioWindows(Math.floor(SR * 0.1), SR), []);

            // Short 10s audio -> 1 window
            const w10 = H.buildAudioWindows(10 * SR, SR);
            assert.equal(w10.length, 1);
            assert.equal(w10[0].startSample, 0);
            assert.equal(w10[0].endSample, 10 * SR);
            assert.equal(w10[0].offsetSec, 0);

            // Exact 28s audio -> 1 window
            const w28 = H.buildAudioWindows(28 * SR, SR);
            assert.equal(w28.length, 1);

            // 60s audio -> 3 overlapping windows: [0..28], [26..54], [52..60]
            const w60 = H.buildAudioWindows(60 * SR, SR);
            assert.equal(w60.length, 3);
            assert.equal(w60[0].offsetSec, 0);
            assert.equal(w60[1].offsetSec, 26);
            assert.equal(w60[1].endSample, 54 * SR);
            assert.equal(w60[2].offsetSec, 52);
            assert.equal(w60[2].endSample, 60 * SR);

            // 28.1s audio -> window 2 starts at 26s (2.1s long >= 0.25s) so 2 windows; 52.1s with 26s step -> third window <0.25s skipped
            const wSkipTail = H.buildAudioWindows(Math.floor(26.1 * SR), SR, 26, 26);
            assert.equal(wSkipTail.length, 1, 'Tiny <0.25s tail window skipped');
        });

        it('mergeWindowChunks shifts offsets, deduplicates 2s stride overlaps, and fills null end timestamps', async function () {
            const H = await loadHelpers();
            const merged = [];

            let lastEnd = H.mergeWindowChunks(
                merged,
                [
                    { text: 'First', timestamp: [1.0, 2.0] },
                    { text: 'OverlapWord', timestamp: [26.5, 27.2] },
                    { text: 'NullEnd', timestamp: [27.3, null] },
                    { text: 'Invalid', timestamp: [NaN, 1] },
                ],
                0,
                0,
                0
            );
            assert.equal(merged.length, 3);
            assert.approx(merged[2].timestamp[1], 27.65, 0.01, 'Null end defaults to start + 0.35s');
            assert.approx(lastEnd, 27.65, 0.01);

            // Second window at offset 26s repeats OverlapWord (abs 26.5 < 27.65 - 0.15) -> deduplicated!
            lastEnd = H.mergeWindowChunks(
                merged,
                [
                    { text: 'OverlapWord', timestamp: [0.5, 1.2] },
                    { text: 'FreshWord', timestamp: [2.0, 2.6] },
                ],
                26,
                1,
                lastEnd
            );
            assert.equal(merged.length, 4);
            assert.equal(merged[3].text, 'FreshWord');
            assert.approx(merged[3].timestamp[0], 28.0);
            assert.approx(merged[3].timestamp[1], 28.6);
            assert.approx(lastEnd, 28.6);
        });

        it('transcribeChunkSafe falls back from word timestamps to segment timestamps on error', async function () {
            const H = await loadHelpers();
            const calls = [];
            const fakePipe = async function (_slice, opts) {
                calls.push(opts);
                if (opts.return_timestamps === 'word') {
                    throw new Error('Model does not support word timestamps');
                }
                return { chunks: [{ text: 'Fallback segment', timestamp: [0, 2] }] };
            };

            const res = await H.transcribeChunkSafe(fakePipe, new Float32Array(1600), { task: 'transcribe' });
            assert.equal(calls.length, 2);
            assert.equal(calls[0].return_timestamps, 'word');
            assert.equal(calls[1].return_timestamps, true);
            assert.equal(res.chunks[0].text, 'Fallback segment');
        });

        it('buildSmartAudioWindows snaps cuts to vocal pauses, detects silence, normalizes slices & filters hallucinations', async function () {
            const H = await loadHelpers();
            const SR = H.SAMPLE_RATE;

            // 50s track with loud singing everywhere EXCEPT a silent pause valley at 23.0s..23.6s
            const pcm = new Float32Array(50 * SR);
            for (let i = 0; i < pcm.length; i++) {
                const sec = i / SR;
                if (sec >= 23.0 && sec <= 23.6) continue;
                pcm[i] = 0.05 * Math.sin(i * 0.1);
            }
            const smart = H.buildSmartAudioWindows(pcm, SR, { windowSec: 24, overlapSec: 3.5, valleySearchSec: 2.5 });
            assert.ok(smart.length >= 2);
            const firstEndSec = smart[0].endSample / SR;
            assert.ok(firstEndSec >= 22.8 && firstEndSec <= 23.8, 'Snapped cut to quiet pause valley (~23.3s), got ' + firstEndSec);
            assert.equal(smart[0].isSilent, false);

            // Dead-silent buffer flagged as isSilent: true
            const silentWins = H.buildSmartAudioWindows(new Float32Array(5 * SR), SR);
            assert.equal(silentWins[0].isSilent, true);

            // normalizeWindowSlice boosts quiet signal safely without clipping
            const quiet = new Float32Array(1600).fill(0.02);
            const norm = H.normalizeWindowSlice(quiet);
            assert.ok(norm[0] > 0.05 && norm[0] <= 0.95);

            // Hallucination filtering keeps genuine single-word lyrics
            assert.equal(H.isHallucinatedChunkText('[Music]'), true);
            assert.equal(H.isHallucinatedChunkText('(applause)'), true);
            assert.equal(H.isHallucinatedChunkText('Thanks for watching!'), true);
            assert.equal(H.isHallucinatedChunkText('♪'), true);
            assert.equal(H.isHallucinatedChunkText('Hello'), false);
            assert.equal(H.isHallucinatedChunkText('music'), false, 'Bare word "music" is a real lyric');
            assert.equal(H.isHallucinatedChunkText(' Silence'), false, 'Bare word "silence" is a real lyric');

            // Genuine sung repetition ("you" x5) is preserved
            const filtered = [];
            H.mergeWindowChunks(
                filtered,
                [
                    { text: '[Music]', timestamp: [0.0, 1.0] },
                    { text: 'you', timestamp: [1.0, 1.2] },
                    { text: 'you', timestamp: [1.2, 1.4] },
                    { text: 'you', timestamp: [1.4, 1.6] },
                    { text: 'you', timestamp: [1.6, 1.8] },
                    { text: 'you', timestamp: [1.8, 2.0] },
                    { text: 'realword', timestamp: [2.2, 2.6] },
                ],
                0,
                0,
                0,
                24
            );
            assert.equal(filtered.length, 6, 'Dropped [Music] but kept all 5 sung repeats');
            assert.equal(filtered[5].text, 'realword');

            // Runaway hallucination loop (12 identical tokens) is capped at 8
            const loopChunks = [];
            for (let r = 0; r < 12; r++) loopChunks.push({ text: 'na', timestamp: [r * 0.2, r * 0.2 + 0.15] });
            const loopOut = [];
            H.mergeWindowChunks(loopOut, loopChunks, 0, 0, 0, 24);
            assert.equal(loopOut.length, 8);
        });

        it('mergeWindowChunks never duplicates overlap words and never drops words after a silent previous window', async function () {
            const H = await loadHelpers();

            // Window 0 (0-24s) ends with a word at 22.0-22.6s; window 1 starts at 20.5s and re-hears it
            const merged = [];
            let lastEnd = H.mergeWindowChunks(
                merged,
                [
                    { text: 'alpha', timestamp: [10.0, 10.5] },
                    { text: 'bravo', timestamp: [22.0, 22.6] },
                ],
                0,
                0,
                0,
                24
            );
            lastEnd = H.mergeWindowChunks(
                merged,
                [
                    { text: 'bravo', timestamp: [1.5, 2.1] }, // abs 22.0 duplicate
                    { text: 'charlie', timestamp: [3.0, 3.5] }, // abs 23.5 new
                ],
                20.5,
                1,
                lastEnd,
                24
            );
            assert.deepEqual(
                merged.map(function (c) { return c.text; }),
                ['alpha', 'bravo', 'charlie'],
                'Overlap word kept exactly once'
            );

            // Previous window produced nothing (lastEnd 0): every word of window 1 must be kept
            const afterSilence = [];
            H.mergeWindowChunks(
                afterSilence,
                [
                    { text: 'first', timestamp: [0.5, 1.0] },
                    { text: 'sung', timestamp: [1.0, 1.4] },
                ],
                20.5,
                1,
                0,
                24
            );
            assert.equal(afterSilence.length, 2, 'No words lost after a silent window');
            assert.approx(afterSilence[0].timestamp[0], 21.0);

            // Stretched post-bridge word starting inside overlap (20.5s) but ending far past dedupCutoff (32.4s) is preserved
            const bridgeMerged = [];
            let bridgeLastEnd = H.mergeWindowChunks(
                bridgeMerged,
                [{ text: 'verseEnd', timestamp: [21.5, 22.0] }],
                0,
                0,
                0,
                24
            );
            bridgeLastEnd = H.mergeWindowChunks(
                bridgeMerged,
                [
                    { text: 'Chorus', timestamp: [0.0, 11.9] }, // abs [20.5, 32.4], stretched across 11s bridge
                    { text: 'starts', timestamp: [11.9, 12.4] },
                ],
                20.5,
                1,
                bridgeLastEnd,
                24
            );
            assert.deepEqual(
                bridgeMerged.map(function (c) { return c.text; }),
                ['verseEnd', 'Chorus', 'starts'],
                'Post-bridge stretched word preserved instead of dropped by overlap dedup'
            );
            assert.approx(bridgeMerged[1].timestamp[0], 21.85, 0.05);
            assert.approx(bridgeMerged[1].timestamp[1], 32.4, 0.05);
        });

        it('detectVocalRegions & buildSmartAudioWindows skip pure instrumental intros/breaks using vocalActivity', async function () {
            const H = await loadHelpers();
            const SR = H.SAMPLE_RATE;
            const totalSec = 50;
            const pcm = new Float32Array(totalSec * SR);
            for (let i = 0; i < pcm.length; i++) pcm[i] = 0.06 * Math.sin(i * 0.12);

            // Build vocalActivity with 16s pure drum intro, singing [16..28s], 10s guitar solo [28..38s], singing [38..48s]
            const fSec = 0.032;
            const nFrames = Math.ceil(totalSec / fSec);
            const vocalProb = new Float32Array(nFrames);
            for (let f = 0; f < nFrames; f++) {
                const t = f * fSec;
                if ((t >= 16.0 && t <= 28.0) || (t >= 38.0 && t <= 48.0)) {
                    vocalProb[f] = 0.82;
                } else {
                    vocalProb[f] = 0.05;
                }
            }

            const regions = H.detectVocalRegions(pcm.length, SR, { vocalProb: vocalProb, frameSec: fSec });
            assert.equal(regions.length, 2, 'Detected 2 vocal regions skipping intro & solo');
            assert.ok(regions[0].startSec >= 15.0 && regions[0].startSec <= 16.0, 'Region 0 starts ~0.65s before 16s vocal onset');
            assert.ok(regions[1].startSec >= 37.0 && regions[1].startSec <= 38.0, 'Region 1 starts ~0.65s before 38s vocal onset');

            const vadWindows = H.buildSmartAudioWindows(pcm, SR, {
                vocalActivity: { vocalProb: vocalProb, frameSec: fSec },
            });
            assert.equal(vadWindows.length, 2, 'Built 2 vocal-aligned windows skipping instrumental sections');
            assert.ok(vadWindows[0].offsetSec >= 15.0, 'Window 0 skips 15s of drum intro');
            assert.ok(vadWindows[1].offsetSec >= 37.0, 'Window 1 skips mid-song solo');

            // All-quiet vocalActivity falls back gracefully to null -> standard energy windowing
            const quietRegions = H.detectVocalRegions(pcm.length, SR, {
                vocalProb: new Float32Array(nFrames),
                frameSec: fSec,
            });
            assert.equal(quietRegions, null, 'All-quiet vocalActivity returns null to trigger fallback');
        });

        it('mergeWindowChunks performs overlap midpoint stitching and transcribeChunkSafe disables previous-text conditioning', async function () {
            const H = await loadHelpers();

            // Window 0 covers [0..18s] and produces a garbled edge token at 16.8..17.4s (past overlap midpoint 16.5s)
            // Window 1 covers [15..33s] (midpoint = (15 + 18) / 2 = 16.5s) and produces clean interior tokens
            const stitched = [];
            let lastEnd = H.mergeWindowChunks(
                stitched,
                [
                    { text: 'clean_before', timestamp: [14.0, 14.6] },
                    { text: 'keep_left', timestamp: [15.6, 16.1] },
                    { text: 'garbled_edge', timestamp: [16.8, 17.4] },
                ],
                0,
                0,
                0,
                18,
                0
            );
            lastEnd = H.mergeWindowChunks(
                stitched,
                [
                    { text: 'keep_left', timestamp: [0.6, 1.1] },        // abs 15.6 (before midpoint 16.5) -> skipped
                    { text: 'clean_right', timestamp: [1.7, 2.3] },      // abs 16.7 (past midpoint 16.5) -> replaces garbled_edge!
                    { text: 'next_word', timestamp: [2.5, 3.0] },        // abs 17.5 -> kept
                ],
                15.0,
                1,
                lastEnd,
                18,
                18.0
            );
            assert.deepEqual(
                stitched.map(function (c) { return c.text; }),
                ['clean_before', 'keep_left', 'clean_right', 'next_word'],
                'Overlap midpoint stitching replaced degraded trailing edge token with cleaner Window 1 interior token'
            );

            // Verify condition_on_previous_text: false is passed on word-timestamp call
            let seenOpts = null;
            await H.transcribeChunkSafe(
                async function (_slice, opts) {
                    seenOpts = opts;
                    return { chunks: [{ text: 'ok', timestamp: [0, 0.5] }] };
                },
                new Float32Array(1600),
                {}
            );
            assert.equal(seenOpts.return_timestamps, 'word');
            assert.equal(seenOpts.condition_on_previous_text, false);
        });
    });
})(window);
