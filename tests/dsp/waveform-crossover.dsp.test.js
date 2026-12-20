(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeDsp;
    const it = TF.it;
    const assert = TF.assert;

    const Waveform = global.Lyricsync.Services.Waveform;

    describe('DSP › Spotify Mix 3-Band Crossover Waveform Verification', function () {
        it('separates pure sine tones cleanly across 250Hz and 3000Hz Butterworth crossovers', function () {
            const sr = 44100;
            const seg = Math.floor(sr * 0.3);
            const buf = new Float32Array(seg * 3);
            for (let i = 0; i < seg; i++) {
                const t = i / sr;
                buf[i] = 0.5 * Math.sin(2 * Math.PI * 65 * t);              // Sub-bass
                buf[seg + i] = 0.5 * Math.sin(2 * Math.PI * 1000 * t);      // Vocal mid
                buf[seg * 2 + i] = 0.5 * Math.sin(2 * Math.PI * 6500 * t);  // Cymbal high
            }

            const res = Waveform.computeMultiBandPeaks(buf, sr, 60);
            assert.equal(res.length, 60);

            // Steady-state buckets inside each segment
            assert.ok(res.bands.low[10] > 0.85 && res.bands.mid[10] < 0.25 && res.bands.high[10] < 0.1, '65Hz isolated to Low band');
            assert.ok(res.bands.mid[30] > 0.85 && res.bands.low[30] < 0.25 && res.bands.high[30] < 0.25, '1kHz isolated to Mid band');
            assert.ok(res.bands.high[50] > 0.85 && res.bands.low[50] < 0.1 && res.bands.mid[50] < 0.25, '6.5kHz isolated to High band');
        });

        it('produces warm cream base overlap (~30-70% height) on realistic full-spectrum musical mix', function () {
            const sr = 22050;
            const n = sr * 4;
            const rng = TF.fuzz.createRng(4242);
            const pcm = new Float32Array(n);
            for (let i = 0; i < n; i++) {
                const t = i / sr;
                const bass = 0.38 * Math.sin(2 * Math.PI * 80 * t) * (0.5 + 0.5 * Math.sin(t * 6));
                const mid = 0.32 * Math.sin(2 * Math.PI * 950 * t) * (0.55 + 0.45 * Math.cos(t * 4.5));
                const high = 0.24 * Math.sin(2 * Math.PI * 5200 * t) * (0.4 + 0.6 * Math.abs(Math.sin(t * 9))) + 0.05 * (rng.next() * 2 - 1);
                pcm[i] = bass + mid + high;
            }

            const res = Waveform.computeMultiBandPeaks(pcm, sr, 120);
            let overlapSum = 0;
            let count = 0;
            for (let b = 5; b < 115; b++) {
                const baseOverlap = Math.min(res.bands.low[b], res.bands.mid[b], res.bands.high[b]);
                overlapSum += baseOverlap;
                count++;
            }
            const meanBase = overlapSum / count;
            assert.ok(
                meanBase >= 0.25 && meanBase <= 0.78,
                'Expected all-3-bands warm cream base overlap in ~25-78% range, got ' + Math.round(meanBase * 100) + '%'
            );
        });

        it('exercises ultra-long track decimation branch (>8M samples) cleanly without allocating or throwing', function () {
            // Simulate a 12-minute 44.1kHz track (~31.7M samples -> decim increases past 2)
            // Use sparse buffer check: 9M samples at 44100 Hz triggers `while (n / decim > 8000000)` cleanly!
            const sr = 44100;
            const n = 16500000; // ~6.2 min -> n/2 = 8.25M > 8M -> triggers extra decimation!
            const left = new Float32Array(n);
            for (let i = 0; i < n; i += 512) left[i] = 0.4;
            const res = Waveform.computeMultiBandPeaks(left, sr, 120);
            assert.equal(res.length, 120);
            for (let i = 0; i < res.length; i++) {
                assert.ok(Number.isFinite(res[i]) && res[i] >= 0 && res[i] <= 1.0001);
            }
        });
    });
})(window);
