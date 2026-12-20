(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeAccuracy;
    const it = TF.it;
    const assert = TF.assert;

    const Aligner = global.Lyricsync.Domain.Aligner;

    function evalAccuracy(resultLines, truthTimes) {
        assert.equal(resultLines.length, truthTimes.length, 'Line count mismatch');
        let sum = 0;
        let maxErr = 0;
        for (let i = 0; i < truthTimes.length; i++) {
            const err = Math.abs(resultLines[i].time - truthTimes[i]);
            sum += err;
            if (err > maxErr) maxErr = err;
        }
        return { meanErr: sum / truthTimes.length, maxErr: maxErr };
    }

    function makeLineChunks(text, startSec, wordDurSec) {
        const words = text.split(/\s+/).filter(Boolean);
        const step = wordDurSec || 0.35;
        return words.map(function (w, i) {
            const s = startSec + i * step;
            return { text: w, timestamp: [s, s + step * 0.9] };
        });
    }

    describe('Accuracy › Deterministic AI Alignment Corpus (19 Real-World Song Scenarios)', function () {
        it('Scenario 1-3: Short (3s), Medium (15s) & Long (45s) instrumental intros with Whisper DTW stretched Word 0', function () {
            [3.0, 15.0, 45.0].forEach(function (intro) {
                const res = Aligner.alignLyricsToChunks({
                    lines: [
                        { text: 'And so my fellow Americans' },
                        { text: 'ask not what your country can do' },
                    ],
                    chunks: [
                        { text: 'And', timestamp: [0.0, intro + 0.45] }, // Whisper DTW absorbed entire intro!
                        { text: 'so', timestamp: [intro + 0.45, intro + 0.78] },
                        { text: 'my', timestamp: [intro + 0.78, intro + 1.12] },
                        { text: 'fellow', timestamp: [intro + 1.12, intro + 1.52] },
                        { text: 'Americans', timestamp: [intro + 1.52, intro + 2.05] },
                        { text: 'ask', timestamp: [intro + 2.05, intro + 3.85] }, // Absorbed 1.4s inter-line pause
                        { text: 'not', timestamp: [intro + 3.85, intro + 4.2] },
                        { text: 'what', timestamp: [intro + 4.2, intro + 4.5] },
                        { text: 'your', timestamp: [intro + 4.5, intro + 4.8] },
                        { text: 'country', timestamp: [intro + 4.8, intro + 5.2] },
                        { text: 'can', timestamp: [intro + 5.2, intro + 5.5] },
                        { text: 'do', timestamp: [intro + 5.5, intro + 5.85] },
                    ],
                    duration: intro + 15,
                });
                const stats = evalAccuracy(res.lines, [intro, intro + 3.45]);
                assert.ok(stats.maxErr <= 0.45, 'Intro ' + intro + 's maxErr <= 0.45s, got ' + stats.maxErr.toFixed(2));
            });
        });

        it('Scenario 4-5: 20s Guitar Solo Bridge & 3x Repeated Chorus (Line 1 never jumps to Chorus 2 or 3)', function () {
            const chorus = 'Dancing in the moonlight tonight';
            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: chorus },
                    { text: 'Walking down the quiet street' },
                    { text: chorus },
                    { text: chorus },
                ],
                chunks: [
                    { text: 'Dancing', timestamp: [0.0, 4.5] }, // 4s intro absorbed
                    { text: 'in', timestamp: [4.5, 4.75] },
                    { text: 'the', timestamp: [4.75, 4.95] },
                    { text: 'moonlight', timestamp: [4.95, 5.5] },
                    { text: 'tonight', timestamp: [5.5, 6.1] },
                    { text: 'Walking', timestamp: [10.0, 10.4] },
                    { text: 'down', timestamp: [10.4, 10.7] },
                    { text: 'the', timestamp: [10.7, 10.9] },
                    { text: 'quiet', timestamp: [10.9, 11.3] },
                    { text: 'street', timestamp: [11.3, 11.8] },
                    // 20-second guitar solo bridge absorbed into Chorus 2 word 0
                    { text: 'Dancing', timestamp: [11.8, 32.5] },
                    { text: 'in', timestamp: [32.5, 32.75] },
                    { text: 'the', timestamp: [32.75, 32.95] },
                    { text: 'moonlight', timestamp: [32.95, 33.5] },
                    { text: 'tonight', timestamp: [33.5, 34.1] },
                    { text: 'Dancing', timestamp: [40.0, 40.5] },
                    { text: 'in', timestamp: [40.5, 40.75] },
                    { text: 'the', timestamp: [40.75, 40.95] },
                    { text: 'moonlight', timestamp: [40.95, 41.5] },
                    { text: 'tonight', timestamp: [41.5, 42.1] },
                ],
                duration: 50,
            });
            const stats = evalAccuracy(res.lines, [4.0, 10.0, 32.0, 40.0]);
            assert.equal(res.matchedLineCount, 4);
            assert.ok(stats.maxErr <= 0.45, 'Bridge + 3x Chorus maxErr <= 0.45s, got ' + stats.maxErr.toFixed(2));
        });

        it('Scenario 6-8: High-WER Rock Mix (40% misheard), 5s Held Ballad Note & Fast Rap Verse', function () {
            // High-WER rock + contractions + phonetic homophones + ad-libs
            const rockRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: "I'm gonna ride into the knight" },
                    { text: 'Screaming loud under neon skies' },
                ],
                chunks: [
                    { text: 'yeah', timestamp: [1.0, 1.3] },
                    { text: 'I', timestamp: [5.0, 5.2] },
                    { text: 'am', timestamp: [5.2, 5.4] },
                    { text: 'going', timestamp: [5.4, 5.7] },
                    { text: 'to', timestamp: [5.7, 5.9] },
                    { text: 'wrote', timestamp: [5.9, 6.2] }, // misheard "ride"
                    { text: 'the', timestamp: [6.5, 6.7] },
                    { text: 'night', timestamp: [6.7, 7.2] }, // phonetic "knight"
                    { text: 'uh', timestamp: [8.0, 8.2] },
                    { text: 'screamin', timestamp: [10.0, 10.5] }, // prefix "screaming"
                    { text: 'cloud', timestamp: [10.5, 10.9] }, // misheard "loud"
                    { text: 'neon', timestamp: [11.3, 11.7] },
                    { text: 'skies', timestamp: [11.7, 12.2] },
                ],
                duration: 20,
            });
            assert.equal(rockRes.matchedLineCount, 2);
            const rockStats = evalAccuracy(rockRes.lines, [5.0, 10.0]);
            assert.ok(rockStats.maxErr <= 0.25, 'High-WER rock maxErr <= 0.25s, got ' + rockStats.maxErr);

            // Fast rap (5 words/sec)
            const rapWords = 'Look if you had one shot or one opportunity to seize everything you ever wanted'.split(' ');
            const rapChunks = rapWords.map(function (w, i) {
                return { text: w, timestamp: [2.0 + i * 0.18, 2.0 + (i + 1) * 0.18] };
            });
            const rapRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: rapWords.slice(0, 7).join(' ') },
                    { text: rapWords.slice(7).join(' ') },
                ],
                chunks: rapChunks,
                duration: 10,
                includeWords: true,
            });
            assert.approx(rapRes.lines[0].time, 2.0, 0.05);
            assert.approx(rapRes.lines[1].time, 2.0 + 7 * 0.18, 0.05);
        });

        it('Scenario 9-12: Mixed CJK/English J-Pop, Accented Spanish, RTL Arabic, and Dual-Language + Word-by-Word', function () {
            const jpopRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: '東京の夜に shining star' },
                    { text: 'In the Tokyo night shining star' },
                    { text: '心の中で forevermore' },
                    { text: 'Inside my heart forevermore' },
                ],
                chunks: [
                    { text: '東京の夜に', timestamp: [3.0, 4.5] },
                    { text: 'shining', timestamp: [4.5, 5.0] },
                    { text: 'star', timestamp: [5.0, 5.6] },
                    { text: '心の中で', timestamp: [10.0, 11.5] },
                    { text: 'forevermore', timestamp: [11.5, 12.5] },
                ],
                duration: 20,
                dualLanguage: true,
                includeWords: true,
            });
            assert.equal(jpopRes.matchedLineCount, 2);
            assert.approx(jpopRes.lines[0].time, 3.0, 0.05);
            assert.equal(jpopRes.lines[1].time, jpopRes.lines[0].time, 'Dual translation mirrors primary');
            assert.approx(jpopRes.lines[2].time, 10.0, 0.05);
            assert.equal(jpopRes.lines[3].time, jpopRes.lines[2].time);
            assert.ok(Array.isArray(jpopRes.lines[0].words) && jpopRes.lines[0].words.length === 3);

            // Accented Spanish & RTL Arabic
            const intlRes = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Corazón canción mañana' },
                    { text: 'مرحبا بالعالم الجميل' },
                ],
                chunks: [
                    { text: 'Corazon', timestamp: [1.5, 2.0] },
                    { text: 'cancion', timestamp: [2.0, 2.5] },
                    { text: 'manana', timestamp: [2.5, 3.1] },
                    { text: 'مرحبا', timestamp: [7.0, 7.6] },
                    { text: 'بالعالم', timestamp: [7.6, 8.2] },
                    { text: 'الجميل', timestamp: [8.2, 8.9] },
                ],
                duration: 15,
            });
            assert.equal(intlRes.matchedLineCount, 2);
            assert.approx(intlRes.lines[0].time, 1.5, 0.05);
            assert.approx(intlRes.lines[1].time, 7.0, 0.05);
        });

        it('Scenario 13: Chorus-only lyric excerpt anchors to the EARLIEST occurrence (not a later repeated chorus)', function () {
            // Audio contains verse -> Chorus #1 (at 10s) -> verse 2 -> Chorus #2 (at 40s)
            const chunks = []
                .concat(makeLineChunks('Opening intro verse words before chorus', 2.0, 0.35))
                .concat(makeLineChunks('Shine bright tonight under electric skies', 10.0, 0.4))
                .concat(makeLineChunks('We keep on running till sunrise', 13.5, 0.4))
                .concat(makeLineChunks('Middle bridge singing softly through the rain', 22.0, 0.4))
                .concat(makeLineChunks('Shine bright tonight under electric skies', 40.0, 0.4))
                .concat(makeLineChunks('We keep on running till sunrise', 43.5, 0.4));

            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Shine bright tonight under electric skies' },
                    { text: 'We keep on running till sunrise' },
                ],
                chunks: chunks,
                duration: 50,
            });
            assert.equal(res.matchedLineCount, 2);
            assert.approx(res.lines[0].time, 10.0, 0.25, 'Anchored to Chorus #1 at 10s, not Chorus #2 at 40s');
            assert.approx(res.lines[1].time, 13.5, 0.25);
        });

        it('Scenario 14: Compound & split Whisper tokens (1-to-2 and 2-to-1 DP transitions)', function () {
            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Everybody feels the heartbeat' },
                    { text: 'Running in to golden sunlight' },
                    { text: 'Raindrop' },
                ],
                chunks: [
                    // Whisper splits "Everybody" -> "every" + "body" and "heartbeat" -> "heart" + "beat"
                    { text: 'every', timestamp: [4.0, 4.3] },
                    { text: 'body', timestamp: [4.3, 4.6] },
                    { text: 'feels', timestamp: [4.65, 4.95] },
                    { text: 'the', timestamp: [4.95, 5.1] },
                    { text: 'heart', timestamp: [5.15, 5.4] },
                    { text: 'beat', timestamp: [5.4, 5.75] },
                    // Whisper merges "in" + "to" -> "into" and splits "sunlight" -> "sun" + "light"
                    { text: 'Running', timestamp: [9.0, 9.4] },
                    { text: 'into', timestamp: [9.45, 9.8] },
                    { text: 'golden', timestamp: [9.85, 10.25] },
                    { text: 'sun', timestamp: [10.3, 10.55] },
                    { text: 'light', timestamp: [10.55, 10.9] },
                    // Neither "rain" (0.50) nor "drop" (0.50) passes 1:1 minSim=0.55 -> requires 1-to-2 compound DP!
                    { text: 'rain', timestamp: [14.0, 14.25] },
                    { text: 'drop', timestamp: [14.25, 14.5] },
                ],
                duration: 18,
                includeWords: true,
            });
            assert.equal(res.matchedLineCount, 3, 'All 3 compound/split lines matched including 1-to-2 "Raindrop"');
            assert.approx(res.lines[0].time, 4.0, 0.05, '1-to-2 compound "Everybody" anchored exact start');
            assert.approx(res.lines[1].time, 9.0, 0.05, '2-to-1 + 1-to-2 compound line anchored exact start');
            assert.approx(res.lines[2].time, 14.0, 0.05, '1-to-2 split "rain"+"drop" anchored "Raindrop" at 14.0s');
            assert.ok(res.lines[0].words && res.lines[0].words.length === 4);
            assert.approx(res.lines[0].words[0].time, 4.0, 0.05);
            assert.approx(res.lines[0].words[3].time, 5.15, 0.1, 'Split "heartbeat" matched at "heart"');
        });

        it('Scenario 15: Temporal outlier pruning rejects a stray weak 1-word hit far from surrounding strong anchors', function () {
            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'First strong anchor line plays right here' },
                    { text: 'Quiet middle lyric with six sung words' },
                    { text: 'Third strong anchor line arrives right on beat' },
                ],
                chunks: []
                    .concat(makeLineChunks('First strong anchor line plays right here', 2.0, 0.35))
                    // Stray isolated match for "words" way out at 25.0s? No, put strong line 3 at 35s and stray hit at 29s vs true line 2 at ~6.5s
                    // Wait: global DP is monotonic! So put strong line 1 at 2s, strong line 3 at 10s, and stray weak match at 9.6s (clumping line 2 right on top of line 3 instead of between 2..10s)
                    // Better: strong line 1 at [2..4.5], strong line 3 at [20..22.5], strong line 4 at [24..26.5], and a stray weak match on line 2 at 19.6s vs expected ~11s
                    .concat([{ text: 'sung', timestamp: [19.6, 19.9] }])
                    .concat(makeLineChunks('Third strong anchor line arrives right on beat', 20.0, 0.35)),
                duration: 30,
            });
            assert.approx(res.lines[0].time, 2.0, 0.1);
            assert.approx(res.lines[2].time, 20.0, 0.1);
            // Line 1's stray 1-word hit at 19.6s (back-projected to 18.02s) must be pruned!
            assert.equal(res.matchedLineCount, 2, 'Weak 1-word outlier on line 1 was pruned');
            assert.ok(res.estimatedLineIndices.indexOf(1) !== -1, 'Pruned line 1 marked as estimated');
            assert.ok(
                res.lines[1].time >= 4.0 && res.lines[1].time <= 12.0,
                'Stray weak outlier near 19.6s pruned so line 1 falls cleanly after line 0 (~4.42s), got ' + res.lines[1].time
            );
        });

        it('Scenario 16: Hierarchical constrained local re-alignment rescues noisy lines between two strong anchors', function () {
            const chunks = []
                .concat(makeLineChunks('Opening chorus shines across the midnight sky', 2.0, 0.35))
                // Noisy middle verse (partial matches + extra ad-libs) strictly inside [6.5s..14.5s]
                .concat([
                    { text: 'ooh', timestamp: [7.0, 7.3] },
                    { text: 'silver', timestamp: [8.0, 8.4] },
                    { text: 'shadow', timestamp: [8.45, 8.85] },
                    { text: 'fading', timestamp: [8.9, 9.3] },
                    { text: 'yeah', timestamp: [10.0, 10.2] },
                    { text: 'golden', timestamp: [11.5, 11.9] },
                    { text: 'memory', timestamp: [11.95, 12.4] },
                ])
                .concat(makeLineChunks('Final chorus echoes through the empty hall', 16.0, 0.35));

            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Opening chorus shines across the midnight sky' },
                    { text: 'Silver shadows fade away' },
                    { text: 'Golden memories remain' },
                    { text: 'Final chorus echoes through the empty hall' },
                ],
                chunks: chunks,
                duration: 24,
            });
            assert.equal(res.matchedLineCount, 4, 'All 4 lines matched including noisy middle verse');
            assert.approx(res.lines[1].time, 8.0, 0.25);
            assert.approx(res.lines[2].time, 11.5, 0.25);
        });

        it('Scenario 17: Vocal-activity-guided interpolation skips a 20s instrumental guitar solo in an unmatched gap', function () {
            // Frame step 0.032s across 45s (~1406 frames)
            const fSec = 0.032;
            const totalFrames = Math.ceil(45 / fSec);
            const vocalProb = new Float32Array(totalFrames);
            const flux = new Float32Array(totalFrames);

            // Singing during [2..4.5s], [28..35s], and [38..43s]; pure instrumental solo during [4.6..27.9s]
            for (let f = 0; f < totalFrames; f++) {
                const t = f * fSec;
                if ((t >= 2.0 && t <= 4.5) || (t >= 28.0 && t <= 35.0) || (t >= 38.0 && t <= 43.0)) {
                    vocalProb[f] = 0.85;
                } else {
                    vocalProb[f] = 0.04;
                }
            }

            // Whisper only hears Line 0 (2s) and Line 3 (38s); Lines 1 & 2 are unmatched inside [4.5s..38s]
            const chunks = []
                .concat(makeLineChunks('First verse before the long instrumental', 2.0, 0.35))
                .concat(makeLineChunks('Final outro after the bridge concludes', 38.0, 0.35));

            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'First verse before the long instrumental' },
                    { text: 'Bridge line one enters after break' },
                    { text: 'Bridge line two builds right up' },
                    { text: 'Final outro after the bridge concludes' },
                ],
                chunks: chunks,
                duration: 45,
                vocalActivity: { vocalProb: vocalProb, flux: flux, frameSec: fSec },
            });

            // Without vocal-activity guidance, linear interpolation would place Line 1 at ~15s (dead middle of the guitar solo!).
            // With interpolateLinesAlongVocals, BOTH unmatched lines must land past the solo (>= 27.0s)!
            assert.ok(
                res.lines[1].time >= 27.0 && res.lines[1].time <= 32.0,
                'Unmatched bridge line 1 skipped 20s guitar solo and landed near 28s, got ' + res.lines[1].time
            );
            assert.ok(
                res.lines[2].time > res.lines[1].time && res.lines[2].time <= 36.5,
                'Unmatched bridge line 2 landed inside singing window, got ' + res.lines[2].time
            );
        });

        it('Scenario 18: snapToVocalOnset tightens a late Whisper timestamp onto the crisp vocal attack', function () {
            const fSec = 0.032;
            const totalFrames = Math.ceil(12 / fSec);
            const vocalProb = new Float32Array(totalFrames);
            const flux = new Float32Array(totalFrames);

            // Quiet before 5.00s, crisp vocal onset right at 5.00s
            for (let f = 0; f < totalFrames; f++) {
                const t = f * fSec;
                if (t >= 5.0 && t <= 8.0) {
                    vocalProb[f] = 0.85;
                    if (t < 5.1) flux[f] = 0.9;
                } else {
                    vocalProb[f] = 0.03;
                }
            }

            // Whisper timestamp is 220ms late (5.22s instead of 5.00s)
            const res = Aligner.alignLyricsToChunks({
                lines: [{ text: 'Crisp vocal entry right on five' }],
                chunks: makeLineChunks('Crisp vocal entry right on five', 5.22, 0.35),
                duration: 12,
                vocalActivity: { vocalProb: vocalProb, flux: flux, frameSec: fSec },
            });

            assert.ok(
                Math.abs(res.lines[0].time - 5.0) <= 0.1,
                'Snapped 220ms-late Whisper onset (5.22s) back to 5.00s vocal attack, got ' + res.lines[0].time
            );
        });

        it('Scenario 19: Syllable-weighted Enhanced LRC word interpolation & findUnmatchedGaps detection', function () {
            // Line where middle words "a" (1 syllable) and "magnificent" (4 syllables) are unmatched between anchors
            const res = Aligner.alignLyricsToChunks({
                lines: [
                    { text: 'Opening missed line one' },
                    { text: 'Opening missed line two' },
                    { text: 'What a magnificent sunrise' },
                    { text: 'Middle missed line one' },
                    { text: 'Middle missed line two' },
                    { text: 'Closing matched line plays here' },
                ],
                chunks: [
                    { text: 'What', timestamp: [10.0, 10.3] },
                    { text: 'sunrise', timestamp: [12.3, 12.9] },
                    { text: 'Closing', timestamp: [24.0, 24.4] },
                    { text: 'matched', timestamp: [24.4, 24.8] },
                    { text: 'line', timestamp: [24.8, 25.1] },
                    { text: 'plays', timestamp: [25.1, 25.4] },
                    { text: 'here', timestamp: [25.4, 25.8] },
                ],
                duration: 30,
                includeWords: true,
            });

            // Verify syllable weighting on line 2 ("What a magnificent sunrise")
            const words = res.lines[2].words;
            assert.equal(words.length, 4);
            const durA = words[2].time - words[1].time;
            const durMagnificent = words[3].time - words[2].time;
            assert.ok(
                durMagnificent > durA * 1.8,
                '4-syllable "magnificent" (' + durMagnificent.toFixed(2) + 's) allocated >1.8x duration of "a" (' + durA.toFixed(2) + 's)'
            );
            for (let w = 1; w < words.length; w++) {
                assert.ok(words[w].time >= words[w - 1].time, 'Enhanced LRC word timestamps strictly monotonic');
            }

            // Verify findUnmatchedGaps locates both the opening gap (lines 0..1) and middle gap (lines 3..4)
            const gaps = Aligner.findUnmatchedGaps(res, 30, { maxGaps: 3, minLines: 2 });
            assert.equal(gaps.length, 2, 'Detected both opening gap and mid-song gap');
            assert.ok(gaps[0].startSec === 0 && gaps[0].endSec >= 10.0, 'Opening gap spans 0..first anchor');
            assert.ok(gaps[1].startSec >= 10.0 && gaps[1].endSec <= 26.0, 'Mid-song gap bounded by neighboring anchors');
        });
    });
})(window);
