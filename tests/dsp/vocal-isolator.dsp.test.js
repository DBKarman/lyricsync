(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeDsp;
    const it = TF.it;
    const assert = TF.assert;

    const VocalIsolator = global.Lyricsync.Domain.VocalIsolator;

    function rms(arr, start, end) {
        const s = start || 0;
        const e = end || arr.length;
        let sum = 0;
        for (let i = s; i < e; i++) sum += arr[i] * arr[i];
        return Math.sqrt(sum / Math.max(1, e - s));
    }

    function dftMagAtFreq(pcm, sr, freqHz) {
        // Compute narrowband DFT magnitude over steady-state middle segment (skip edge Hann windows)
        const s = Math.floor(sr * 0.2);
        const e = Math.min(pcm.length, Math.floor(sr * 0.8));
        const n = Math.max(1, e - s);
        let re = 0;
        let im = 0;
        const omega = (2 * Math.PI * freqHz) / sr;
        for (let i = s; i < e; i++) {
            const v = pcm[i];
            re += v * Math.cos(omega * i);
            im -= v * Math.sin(omega * i);
        }
        return (2 * Math.hypot(re, im)) / n;
    }

    describe('DSP › VocalIsolator Quantitative Spectral & SNR Verification', function () {
        it('measures real STFT frequency response: strongly attenuates 60Hz sub-bass, boosts 2.6kHz formants, rolls off 7.5kHz sizzle', function () {
            const sr = 16000;
            const n = sr; // 1.0s
            const mix = new Float32Array(n);
            // Equal-amplitude multi-tone probe across the full spectrum
            const freqs = [60, 500, 2600, 7500];
            for (let i = 0; i < n; i++) {
                const t = i / sr;
                let v = 0;
                for (let f = 0; f < freqs.length; f++) {
                    v += 0.2 * Math.sin(2 * Math.PI * freqs[f] * t);
                }
                mix[i] = v;
            }

            const iso = VocalIsolator.isolateVocals(mix, null, sr);
            assert.equal(iso.usedStereoCenterMask, false);

            const m60 = dftMagAtFreq(iso.pcm, sr, 60);
            const m500 = dftMagAtFreq(iso.pcm, sr, 500);
            const m2600 = dftMagAtFreq(iso.pcm, sr, 2600);
            const m7500 = dftMagAtFreq(iso.pcm, sr, 7500);

            const bassDb = 20 * Math.log10(m60 / m500);
            const presenceDb = 20 * Math.log10(m2600 / m500);
            const sizzleDb = 20 * Math.log10(m7500 / m500);

            assert.ok(bassDb < -18, '60 Hz sub-bass attenuated > 18 dB relative to 500 Hz, got ' + bassDb.toFixed(1) + ' dB');
            assert.ok(presenceDb > 1.0 && presenceDb < 3.5, '2.6 kHz presence boosted +1..+3.5 dB, got ' + presenceDb.toFixed(1) + ' dB');
            assert.ok(sizzleDb < -4.0, '7.5 kHz cymbal sizzle rolled off > 4 dB, got ' + sizzleDb.toFixed(1) + ' dB');
        });

        it('achieves measurable stereo vocal SNR gain over wide-panned instruments while preserving dual-mono & hard-panned safety', function () {
            const sr = 16000;
            const n = sr; // 1s
            const left = new Float32Array(n);
            const right = new Float32Array(n);
            const monoMix = new Float32Array(n);

            // Center 1500Hz vocal + loud decorrelated/opposite-phase 1100Hz & 2100Hz stereo guitars
            for (let i = 0; i < n; i++) {
                const t = i / sr;
                const vocal = 0.2 * Math.sin(2 * Math.PI * 1500 * t);
                const guitarL = 0.45 * Math.sin(2 * Math.PI * 1100 * t) + 0.3 * Math.sin(2 * Math.PI * 2100 * t + 0.5);
                const guitarR = -0.35 * Math.sin(2 * Math.PI * 1100 * t + 0.9) - 0.35 * Math.sin(2 * Math.PI * 2100 * t);
                left[i] = vocal + guitarL;
                right[i] = vocal + guitarR;
                monoMix[i] = 0.5 * (left[i] + right[i]);
            }

            const rawSnr = dftMagAtFreq(monoMix, sr, 1500) / (dftMagAtFreq(monoMix, sr, 1100) + dftMagAtFreq(monoMix, sr, 2100));
            const iso = VocalIsolator.isolateVocals(left, right, sr);
            assert.equal(iso.usedStereoCenterMask, true);
            const isoSnr = dftMagAtFreq(iso.pcm, sr, 1500) / (dftMagAtFreq(iso.pcm, sr, 1100) + dftMagAtFreq(iso.pcm, sr, 2100));
            const gainDb = 20 * Math.log10(isoSnr / rawSnr);
            assert.ok(gainDb > 3.0, 'Center-vocal Wiener mask improved SNR by > 3 dB, got ' + gainDb.toFixed(1) + ' dB');

            // Dual-mono (L === R) must NOT engage stereo center mask
            assert.equal(VocalIsolator.hasStereoSeparation(monoMix, monoMix), false);
            const dualMono = VocalIsolator.isolateVocals(monoMix, monoMix, sr);
            assert.equal(dualMono.usedStereoCenterMask, false);

            // Hard-panned vocal (only in Left channel) is still preserved via maskFloor (never annihilated!)
            const hardL = new Float32Array(n);
            const hardR = new Float32Array(n);
            for (let i = 0; i < n; i++) hardL[i] = 0.4 * Math.sin((2 * Math.PI * 1200 * i) / sr);
            const hardRes = VocalIsolator.isolateVocals(hardL, hardR, sr);
            assert.ok(rms(hardRes.pcm, 3000, 12000) > 0.1, 'maskFloor preserves hard-panned vocals');
        });

        it('handles sub-frame buffers, silence, and ignores brief transient clicks in detectFirstVocalSec', function () {
            const sr = 16000;
            // Arbitrary sub-FFT-frame & non-power-of-two lengths preserve exact length & finite samples
            [0, 1, 17, 512, 1023, 1024, 1025, 2500].forEach(function (len) {
                const buf = new Float32Array(len).fill(0.1);
                const res = VocalIsolator.isolateVocals(buf, null, sr);
                assert.equal(res.pcm.length, len);
                for (let i = 0; i < len; i++) assert.ok(Number.isFinite(res.pcm[i]));
            });

            // Pure silence returns zeros cleanly
            const silent = VocalIsolator.isolateVocals(new Float32Array(4096), new Float32Array(4096), sr);
            assert.equal(rms(silent.pcm), 0);

            // Brief 40ms drum/click transient at 0.5s MUST be ignored; sustained vocal at 3.2s is detected!
            const pcm = new Float32Array(sr * 6);
            for (let i = Math.floor(sr * 0.5); i < Math.floor(sr * 0.54); i++) {
                pcm[i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / sr);
            }
            for (let i = Math.floor(sr * 3.2); i < Math.floor(sr * 5.5); i++) {
                pcm[i] = 0.35 * Math.sin((2 * Math.PI * 1000 * i) / sr);
            }
            const onset = VocalIsolator.detectFirstVocalSec(pcm, sr);
            assert.ok(onset >= 3.0 && onset <= 3.3, 'Ignored 40ms click at 0.5s and found vocal at 3.2s, got ' + onset);
        });

        it('suppresses center-panned broadband snare/percussion transients via 2D HPSS while preserving sustained center vocals', function () {
            const sr = 16000;
            const n = sr * 2; // 2.0s
            const mix = new Float32Array(n);

            // Deterministic pseudo-random generator for realistic broadband snare crack
            let seed = 424242;
            function rnd() {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                return (seed / 4294967296) * 2 - 1;
            }

            // Sustained center vocal harmonic (600 Hz + 1200 Hz + 1800 Hz) during [0.2s..0.9s]
            for (let i = Math.floor(sr * 0.2); i < Math.floor(sr * 0.9); i++) {
                const t = i / sr;
                mix[i] +=
                    0.22 * Math.sin(2 * Math.PI * 600 * t) +
                    0.16 * Math.sin(2 * Math.PI * 1200 * t) +
                    0.1 * Math.sin(2 * Math.PI * 1800 * t);
            }

            // Sharp 25ms center-panned broadband snare hit at 1.40s..1.425s (Mid/Side cannot touch dead-center drums!)
            const snareStart = Math.floor(sr * 1.4);
            const snareLen = Math.floor(sr * 0.025);
            for (let i = 0; i < snareLen; i++) {
                const env = Math.exp(-i / (sr * 0.008));
                mix[snareStart + i] += 0.75 * env * rnd();
            }

            const withHpss = VocalIsolator.isolateVocals(mix, null, sr);
            const noHpss = VocalIsolator.isolateVocals(mix, null, sr, { disableHpss: true });
            assert.equal(withHpss.usedHpss, true);
            assert.equal(noHpss.usedHpss, false);

            const vocNoHpss = rms(noHpss.pcm, Math.floor(sr * 0.3), Math.floor(sr * 0.8));
            const vocWithHpss = rms(withHpss.pcm, Math.floor(sr * 0.3), Math.floor(sr * 0.8));
            const snareNoHpss = rms(noHpss.pcm, snareStart, snareStart + snareLen);
            const snareWithHpss = rms(withHpss.pcm, snareStart, snareStart + snareLen);

            const snrNoHpss = vocNoHpss / Math.max(1e-9, snareNoHpss);
            const snrWithHpss = vocWithHpss / Math.max(1e-9, snareWithHpss);
            const hpssGainDb = 20 * Math.log10(snrWithHpss / snrNoHpss);

            assert.ok(
                hpssGainDb > 6.0,
                '2D HPSS improved center vocal-to-snare ratio by > 6 dB, got ' + hpssGainDb.toFixed(1) + ' dB'
            );
            assert.ok(vocWithHpss / vocNoHpss > 0.75, 'Sustained harmonic vocal energy preserved > 75%');
        });

        it('produces vocalActivity that distinguishes loud drum intros from singing and guides detectFirstVocalSec', function () {
            const sr = 16000;
            const n = sr * 5; // 5.0s
            const left = new Float32Array(n);
            const right = new Float32Array(n);

            let seed = 98765;
            function rnd() {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                return (seed / 4294967296) * 2 - 1;
            }

            // [0.0s..2.2s]: Loud center kick (65Hz) + sharp center snare hits every 0.35s + wide stereo synth
            for (let i = 0; i < Math.floor(sr * 2.2); i++) {
                const t = i / sr;
                const beat = t % 0.35;
                const kick = beat < 0.08 ? 0.55 * Math.sin(2 * Math.PI * 65 * t) : 0;
                const snare = beat >= 0.175 && beat < 0.2 ? 0.5 * rnd() : 0;
                const wideL = 0.2 * Math.sin(2 * Math.PI * 440 * t);
                const wideR = -0.2 * Math.sin(2 * Math.PI * 440 * t);
                left[i] = kick + snare + wideL;
                right[i] = kick + snare + wideR;
            }

            // [2.5s..4.6s]: Clear center-panned sustained vocal formants (500Hz + 1000Hz + 2400Hz)
            for (let i = Math.floor(sr * 2.5); i < Math.floor(sr * 4.6); i++) {
                const t = i / sr;
                const voc =
                    0.28 * Math.sin(2 * Math.PI * 500 * t) +
                    0.2 * Math.sin(2 * Math.PI * 1000 * t) +
                    0.14 * Math.sin(2 * Math.PI * 2400 * t);
                left[i] += voc;
                right[i] += voc;
            }

            const iso = VocalIsolator.isolateVocals(left, right, sr);
            assert.ok(iso.vocalActivity && iso.vocalActivity.vocalProb.length > 50, 'vocalActivity emitted');
            assert.ok(iso.vocalActivity.flux.length === iso.vocalActivity.vocalProb.length);

            const fSec = iso.vocalActivity.frameSec;
            let drumSum = 0;
            let drumCnt = 0;
            let vocSum = 0;
            let vocCnt = 0;
            for (let f = 0; f < iso.vocalActivity.vocalProb.length; f++) {
                const t = f * fSec;
                if (t >= 0.2 && t <= 2.0) {
                    drumSum += iso.vocalActivity.vocalProb[f];
                    drumCnt++;
                } else if (t >= 2.7 && t <= 4.3) {
                    vocSum += iso.vocalActivity.vocalProb[f];
                    vocCnt++;
                }
            }
            const avgDrumProb = drumSum / Math.max(1, drumCnt);
            const avgVocProb = vocSum / Math.max(1, vocCnt);
            assert.ok(
                avgVocProb > avgDrumProb + 0.35,
                'vocalProb clearly separates singing (' + avgVocProb.toFixed(2) + ') from drum intro (' + avgDrumProb.toFixed(2) + ')'
            );

            const firstVocal = VocalIsolator.detectFirstVocalSec(iso.pcm, sr, iso.vocalActivity);
            assert.ok(
                firstVocal >= 2.3 && firstVocal <= 2.8,
                'detectFirstVocalSec skipped drum+synth intro and found singing near 2.5s, got ' + firstVocal
            );

            // Read-only analyzeVocalActivity matches full isolation's vocalProb without modifying PCM
            const vadOnly = VocalIsolator.analyzeVocalActivity(left, right, sr);
            assert.equal(vadOnly.vocalProb.length, iso.vocalActivity.vocalProb.length);
            const firstFromVadOnly = VocalIsolator.detectFirstVocalSec(left, sr, vadOnly);
            assert.ok(
                firstFromVadOnly >= 2.3 && firstFromVadOnly <= 2.8,
                'analyzeVocalActivity detects singing onset at ~2.5s cleanly, got ' + firstFromVadOnly
            );

            // prepareRawAudioForWhisper removes DC offset & 20Hz sub-sonic rumble while preserving 1kHz vocals
            const dirty = new Float32Array(sr);
            for (let i = 0; i < sr; i++) {
                dirty[i] = 0.25 + 0.18 * Math.sin((2 * Math.PI * 1000 * i) / sr);
            }
            const cleaned = VocalIsolator.prepareRawAudioForWhisper(dirty, sr);
            assert.equal(cleaned.length, sr);
            let meanVal = 0;
            for (let i = Math.floor(sr * 0.2); i < sr; i++) meanVal += cleaned[i];
            meanVal /= sr * 0.8;
            assert.ok(Math.abs(meanVal) < 0.02, 'DC offset removed cleanly, mean=' + meanVal.toFixed(4));
            assert.ok(dftMagAtFreq(cleaned, sr, 1000) > 0.5, '1 kHz vocal tone preserved & normalized');
            assert.equal(VocalIsolator.prepareRawAudioForWhisper(new Float32Array(0), sr).length, 0);
        });
    });
})(window);
