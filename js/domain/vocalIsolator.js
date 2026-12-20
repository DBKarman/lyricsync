(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Domain = Lyricsync.Domain || {};

    const FFT_SIZE = 1024;
    const HOP_SIZE = 512;
    const HALF_FFT = FFT_SIZE / 2;

    // Precompute bit-reversal table, twiddle factors, and Hann window once for 1024-pt FFT
    const bitRev = new Uint16Array(FFT_SIZE);
    const cosTable = new Float32Array(HALF_FFT);
    const sinTable = new Float32Array(HALF_FFT);
    const hannWindow = new Float32Array(FFT_SIZE);

    (function initTables() {
        const logN = 10; // log2(1024)
        for (let i = 0; i < FFT_SIZE; i++) {
            let rev = 0;
            let x = i;
            for (let b = 0; b < logN; b++) {
                rev = (rev << 1) | (x & 1);
                x >>= 1;
            }
            bitRev[i] = rev;
            hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE));
        }
        for (let i = 0; i < HALF_FFT; i++) {
            const angle = (-2 * Math.PI * i) / FFT_SIZE;
            cosTable[i] = Math.cos(angle);
            sinTable[i] = Math.sin(angle);
        }
    })();

    /**
     * In-place Radix-2 Cooley-Tukey FFT / IFFT (N = 1024).
     */
    function fft1024(re, im, inverse) {
        const n = FFT_SIZE;
        for (let i = 0; i < n; i++) {
            const j = bitRev[i];
            if (j > i) {
                const tr = re[i];
                re[i] = re[j];
                re[j] = tr;
                const ti = im[i];
                im[i] = im[j];
                im[j] = ti;
            }
        }

        const dir = inverse ? -1 : 1;
        for (let len = 2; len <= n; len <<= 1) {
            const half = len >> 1;
            const step = n / len;
            for (let i = 0; i < n; i += len) {
                for (let j = 0; j < half; j++) {
                    const idx = j * step;
                    const wr = cosTable[idx];
                    const wi = dir * sinTable[idx];
                    const uRe = re[i + j];
                    const uIm = im[i + j];
                    const vRe = re[i + j + half] * wr - im[i + j + half] * wi;
                    const vIm = re[i + j + half] * wi + im[i + j + half] * wr;
                    re[i + j] = uRe + vRe;
                    im[i + j] = uIm + vIm;
                    re[i + j + half] = uRe - vRe;
                    im[i + j + half] = uIm - vIm;
                }
            }
        }

        if (inverse) {
            const invN = 1 / n;
            for (let i = 0; i < n; i++) {
                re[i] *= invN;
                im[i] *= invN;
            }
        }
    }

    /**
     * Exact branchless 5-element median (zero heap allocations, zero branches) for 2D HPSS.
     * Drops the min and max of {a,b,c,d} to isolate {s1,s2}, then returns median3(s1, s2, e).
     */
    function median5(a, b, c, d, e) {
        const a1 = Math.min(a, b);
        const b1 = Math.max(a, b);
        const c1 = Math.min(c, d);
        const d1 = Math.max(c, d);
        const u = Math.max(a1, c1);
        const v = Math.min(b1, d1);
        return Math.max(Math.min(u, v), Math.min(Math.max(u, v), e));
    }

    /**
     * Build smooth vocal frequency response curve across FFT bins [0..FFT_SIZE/2].
     * - Strongly attenuates sub-bass/kick/808 rumble (< 165 Hz) that swamps Whisper mel normalization
     * - Gently boosts vocal formant clarity (900 - 4,400 Hz)
     * - Smoothly rolls off cymbal/hi-hat sizzle (> 6,600 Hz)
     */
    function buildVocalEqCurve(sampleRate) {
        const half = HALF_FFT;
        const eq = new Float32Array(half + 1);
        const binHz = sampleRate / FFT_SIZE;

        for (let k = 0; k <= half; k++) {
            const f = k * binHz;
            let gain = 1.0;

            if (f < 90) {
                gain = 0.03;
            } else if (f < 170) {
                const t = (f - 90) / 80;
                gain = 0.03 + 0.97 * t * t;
            } else if (f >= 900 && f <= 4400) {
                // Smooth raised-cosine presence boost (+1.8 dB peak around 2.6 kHz)
                const phase = ((f - 900) / 3500) * Math.PI;
                gain = 1.0 + 0.22 * Math.sin(phase);
            } else if (f > 6600) {
                const t = Math.min(1, (f - 6600) / 1400);
                gain = 1.0 - 0.72 * t;
            }

            eq[k] = gain;
        }
        return eq;
    }

    /**
     * Check whether a stereo buffer has meaningful L/R stereo separation (not dual-mono).
     */
    function hasStereoSeparation(left, right) {
        if (!left || !right || left.length !== right.length || left.length === 0) return false;
        const stride = Math.max(1, Math.floor(left.length / 8000));
        let midEnergy = 0;
        let sideEnergy = 0;
        for (let i = 0; i < left.length; i += stride) {
            const m = 0.5 * (left[i] + right[i]);
            const s = 0.5 * (left[i] - right[i]);
            midEnergy += m * m;
            sideEnergy += s * s;
        }
        return midEnergy > 1e-8 && sideEnergy / midEnergy > 0.015;
    }

    /**
     * Isolate & enhance singing vocals from stereo or mono 16 kHz PCM using:
     *   1. Temporally + spectrally smoothed Mid/Side Wiener center-channel masking (strips wide stereo instruments)
     *   2. 2D Harmonic-Percussive Source Separation (HPSS) via 5-frame temporal median vs 5-bin spectral median
     *      (strips center-panned snares, kicks, claps, and hi-hats that Mid/Side alone cannot touch)
     *   3. Vocal formant EQ (170 Hz high-pass, +1.8 dB 2.6 kHz presence boost, 6.6 kHz sizzle rolloff)
     *
     * Also computes a compact `vocalActivity` descriptor (`{ rms, vocalProb, flux, frameSec }`)
     * in the same single STFT pass (zero extra FFTs) for Vocal-VAD windowing & onset alignment.
     *
     * @param {Float32Array} left - Left (or mono) channel PCM
     * @param {Float32Array|null} right - Right channel PCM (or null for mono)
     * @param {number} [sampleRate=16000]
     * @param {Object} [options]
     * @returns {{ pcm: Float32Array, usedStereoCenterMask: boolean, usedHpss: boolean, vocalActivity: Object }}
     */
    function isolateVocals(left, right, sampleRate, options) {
        const sr = sampleRate || 16000;
        const opts = options || {};
        const nSamples = left ? left.length : 0;
        const frameSec = HOP_SIZE / sr;
        if (nSamples === 0) {
            return {
                pcm: new Float32Array(0),
                usedStereoCenterMask: false,
                usedHpss: false,
                vocalActivity: {
                    rms: new Float32Array(0),
                    vocalProb: new Float32Array(0),
                    flux: new Float32Array(0),
                    frameSec: frameSec,
                },
            };
        }

        const analysisOnly = Boolean(opts.analysisOnly);
        const useStereo = opts.disableCenterMask ? false : hasStereoSeparation(left, right);
        const useHpss = opts.disableHpss ? false : nSamples >= FFT_SIZE * 3;
        const beta = typeof opts.sideSuppression === 'number' ? opts.sideSuppression : 1.75;
        const maskFloor = typeof opts.maskFloor === 'number' ? opts.maskFloor : 0.22;
        const hpssStrength = typeof opts.hpssStrength === 'number' ? opts.hpssStrength : 1.35;
        const hpssFloor = typeof opts.hpssFloor === 'number' ? opts.hpssFloor : 0.16;

        const eq = buildVocalEqCurve(sr);
        const half = HALF_FFT;
        const bins = half + 1;
        const binHz = sr / FFT_SIZE;
        const vocBinLo = Math.max(2, Math.floor(240 / binHz));
        const vocBinHi = Math.min(half - 2, Math.ceil(3600 / binHz));

        const out = analysisOnly ? null : new Float32Array(nSamples);
        const mRe = new Float32Array(FFT_SIZE);
        const mIm = new Float32Array(FFT_SIZE);
        const sRe = new Float32Array(FFT_SIZE);
        const sIm = new Float32Array(FFT_SIZE);

        const rawMask = new Float32Array(bins);
        const smoothM = new Float32Array(bins);
        const smoothS = new Float32Array(bins);
        const currMag = new Float32Array(bins);
        const hGainBuf = new Float32Array(bins);
        const prevVocMag = new Float32Array(bins);

        // 5-frame ring buffer (2-frame lookahead latency compensated on IFFT output) for true centered 2D HPSS
        const ringMag = [
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
        ];
        const ringRe = [
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
        ];
        const ringIm = [
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
        ];
        const ringCenterMask = [
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
            new Float32Array(bins),
        ];
        for (let r = 0; r < 5; r++) ringCenterMask[r].fill(1.0);

        const totalFrames = Math.ceil((nSamples + HOP_SIZE) / HOP_SIZE);
        const actRms = new Float32Array(totalFrames);
        const actProb = new Float32Array(totalFrames);
        const actFlux = new Float32Array(totalFrames);

        const lookahead = useHpss ? 2 : 0;
        const loopEnd = totalFrames + lookahead;

        for (let f = 0; f < loopEnd; f++) {
            const slot = f % 5;

            if (f < totalFrames) {
                const start = f * HOP_SIZE - HOP_SIZE;
                mRe.fill(0);
                mIm.fill(0);
                if (useStereo) {
                    sRe.fill(0);
                    sIm.fill(0);
                }

                for (let i = 0; i < FFT_SIZE; i++) {
                    const idx = start + i;
                    if (idx >= 0 && idx < nSamples) {
                        const w = hannWindow[i];
                        if (useStereo) {
                            const l = left[idx];
                            const r = right[idx];
                            mRe[i] = 0.5 * (l + r) * w;
                            sRe[i] = 0.5 * (l - r) * w;
                        } else {
                            mRe[i] = left[idx] * w;
                        }
                    }
                }

                fft1024(mRe, mIm, false);
                const rMaskTarget = ringCenterMask[slot];

                if (useStereo) {
                    fft1024(sRe, sIm, false);
                    const alpha = f === 0 ? 1.0 : 0.55;
                    const keep = 1.0 - alpha;
                    for (let k = 0; k <= half; k++) {
                        const mMag2 = mRe[k] * mRe[k] + mIm[k] * mIm[k];
                        const sMag2 = sRe[k] * sRe[k] + sIm[k] * sIm[k];
                        const smM = alpha * mMag2 + keep * smoothM[k];
                        const smS = alpha * sMag2 + keep * smoothS[k];
                        smoothM[k] = smM;
                        smoothS[k] = smS;
                        const wiener = smM / (smM + beta * smS + 1e-10);
                        rawMask[k] = maskFloor + (1 - maskFloor) * wiener;
                    }
                    // 3-bin spectral smoothing prevents musical noise
                    for (let k = 0; k <= half; k++) {
                        const leftM = k > 0 ? rawMask[k - 1] : rawMask[k];
                        const rightM = k < half ? rawMask[k + 1] : rawMask[k];
                        rMaskTarget[k] = 0.25 * leftM + 0.5 * rawMask[k] + 0.25 * rightM;
                    }
                } else {
                    rMaskTarget.fill(1.0);
                }

                const rRe = ringRe[slot];
                const rIm = ringIm[slot];
                const rMag = ringMag[slot];
                for (let k = 0; k <= half; k++) {
                    const reK = mRe[k];
                    const imK = mIm[k];
                    rRe[k] = reK;
                    rIm[k] = imK;
                    const mag = Math.sqrt(reK * reK + imK * imK);
                    rMag[k] = mag;
                    currMag[k] = mag;
                }
            } else {
                ringRe[slot].fill(0);
                ringIm[slot].fill(0);
                ringMag[slot].fill(0);
                ringCenterMask[slot].fill(1.0);
            }

            const outFrame = f - lookahead;
            if (outFrame < 0 || outFrame >= totalFrames) continue;

            const cSlot = outFrame % 5;
            const cRe = ringRe[cSlot];
            const cIm = ringIm[cSlot];
            const cMag = ringMag[cSlot];
            const cMask = ringCenterMask[cSlot];

            const m0 = ringMag[(outFrame + 3) % 5];
            const m1 = ringMag[(outFrame + 4) % 5];
            const m2 = cMag;
            const m3 = ringMag[(outFrame + 1) % 5];
            const m4 = ringMag[(outFrame + 2) % 5];

            let vocEnergy = 0;
            let fullEnergy = 0;
            let harmSum = 0;
            let percSum = 0;
            let centerSum = 0;
            let fluxSum = 0;
            const vocBinsCount = vocBinHi - vocBinLo + 1;

            hGainBuf.fill(1.0);
            if (useHpss) {
                for (let k = 4; k <= half - 2; k++) {
                    const hMed = median5(m0[k], m1[k], m2[k], m3[k], m4[k]);
                    const pMed = median5(cMag[k - 2], cMag[k - 1], cMag[k], cMag[k + 1], cMag[k + 2]);
                    const h2 = hMed * hMed;
                    const p2 = pMed * pMed;
                    const hMask = h2 / (h2 + hpssStrength * p2 + 1e-12);
                    hGainBuf[k] = hpssFloor + (1 - hpssFloor) * hMask;
                    if (k >= vocBinLo && k <= vocBinHi) {
                        harmSum += hMed;
                        percSum += pMed;
                    }
                }
            } else {
                for (let k = vocBinLo; k <= vocBinHi; k++) {
                    harmSum += cMag[k];
                }
            }

            // DC (k=0) and Nyquist (k=half)
            const g0 = cMask[0] * eq[0];
            mRe[0] = cRe[0] * g0;
            mIm[0] = cIm[0] * g0;
            fullEnergy += mRe[0] * mRe[0] + mIm[0] * mIm[0];

            const gH = cMask[half] * eq[half];
            mRe[half] = cRe[half] * gH;
            mIm[half] = cIm[half] * gH;
            fullEnergy += mRe[half] * mRe[half] + mIm[half] * mIm[half];

            // Interior bins (1..half-1) with Hermitian conjugate symmetry, zero per-bin branches
            for (let k = 1; k < half; k++) {
                const totalGain = cMask[k] * hGainBuf[k] * eq[k];
                const outRe = cRe[k] * totalGain;
                const outIm = cIm[k] * totalGain;
                mRe[k] = outRe;
                mIm[k] = outIm;
                const mirror = FFT_SIZE - k;
                mRe[mirror] = outRe;
                mIm[mirror] = -outIm;
                fullEnergy += outRe * outRe + outIm * outIm;
            }

            // Tight vocal-band activity + onset flux accumulation (zero branches)
            for (let k = vocBinLo; k <= vocBinHi; k++) {
                const magSq = mRe[k] * mRe[k] + mIm[k] * mIm[k];
                vocEnergy += magSq;
                centerSum += cMask[k];
                const magOut = Math.sqrt(magSq);
                fluxSum += Math.max(0, magOut - prevVocMag[k]);
                prevVocMag[k] = magOut;
            }

            // Record compact per-frame vocal activity metrics
            const frameRms = Math.sqrt(vocEnergy) / FFT_SIZE;
            actRms[outFrame] = frameRms;
            actFlux[outFrame] = fluxSum / FFT_SIZE;

            const bandRatio = fullEnergy > 1e-12 ? Math.min(1, vocEnergy / (fullEnergy + 1e-12)) : 0;
            const harmRatio = harmSum + percSum > 1e-12 ? harmSum / (harmSum + percSum + 1e-12) : 0;
            const centerRatio = vocBinsCount > 0 ? centerSum / vocBinsCount : 1;
            actProb[outFrame] = Math.max(0, Math.min(1, bandRatio * (0.45 + 0.55 * harmRatio) * centerRatio));

            if (!analysisOnly) {
                fft1024(mRe, mIm, true);

                const outStart = outFrame * HOP_SIZE - HOP_SIZE;
                for (let i = 0; i < FFT_SIZE; i++) {
                    const idx = outStart + i;
                    if (idx >= 0 && idx < nSamples) {
                        out[idx] += mRe[i];
                    }
                }
            }
        }

        // Normalize vocalProb by its 90th-percentile energy gate so quiet noise floors stay near 0
        const sortedRms = Float32Array.from(actRms).sort();
        const p90Rms = sortedRms[Math.min(sortedRms.length - 1, Math.floor(sortedRms.length * 0.9))];
        if (p90Rms > 1e-6) {
            const energyRef = p90Rms * 0.25;
            for (let f = 0; f < totalFrames; f++) {
                const eGate = Math.min(1, actRms[f] / (energyRef + 1e-9));
                actProb[f] = Math.min(1, actProb[f] * eGate * 1.45);
            }
        } else {
            actProb.fill(0);
        }

        // Gentle peak normalization so vocals sit cleanly in Whisper's expected dynamic range
        if (!analysisOnly) {
            let maxAbs = 0;
            for (let i = 0; i < nSamples; i++) {
                const a = Math.abs(out[i]);
                if (a > maxAbs) maxAbs = a;
            }
            if (maxAbs > 1e-5) {
                const scale = Math.min(3.5, 0.92 / maxAbs);
                for (let i = 0; i < nSamples; i++) {
                    out[i] *= scale;
                }
            }
        }

        return {
            pcm: out || new Float32Array(0),
            usedStereoCenterMask: useStereo,
            usedHpss: useHpss,
            vocalActivity: {
                rms: actRms,
                vocalProb: actProb,
                flux: actFlux,
                frameSec: frameSec,
            },
        };
    }

    /**
     * Read-only spectral vocal-activity analysis (skips inverse FFT & synthesis).
     * Allows raw natural audio to be fed to Whisper while still powering Vocal-VAD windowing,
     * onset attack snapping, and solo-skipping interpolation.
     */
    function analyzeVocalActivity(left, right, sampleRate) {
        return isolateVocals(left, right, sampleRate, { analysisOnly: true }).vocalActivity;
    }

    /**
     * Clean raw mono audio for Whisper without spectral isolation artifacts:
     * removes DC offset & < 75 Hz sub-sonic rumble via a single-pole high-pass filter,
     * then softly peak-normalizes to 0.92.
     */
    function prepareRawAudioForWhisper(pcm, sampleRate) {
        if (!pcm || pcm.length === 0) return new Float32Array(0);
        const sr = sampleRate || 16000;
        const n = pcm.length;
        const out = new Float32Array(n);
        const rc = 1 / (2 * Math.PI * 75);
        const dt = 1 / sr;
        const alpha = rc / (rc + dt);

        let prevX = pcm[0];
        let prevY = 0;
        let maxAbs = 0;
        for (let i = 0; i < n; i++) {
            const x = pcm[i];
            const y = alpha * (prevY + x - prevX);
            prevX = x;
            prevY = y;
            out[i] = y;
            const a = Math.abs(y);
            if (a > maxAbs) maxAbs = a;
        }
        if (maxAbs > 1e-5) {
            const scale = Math.min(3.5, 0.92 / maxAbs);
            for (let i = 0; i < n; i++) {
                out[i] *= scale;
            }
        }
        return out;
    }

    /**
     * Compute a compact RMS energy envelope (default 50 ms frame step) from vocal PCM.
     */
    function computeVocalEnvelope(pcm, sampleRate, frameMs) {
        const sr = sampleRate || 16000;
        const stepMs = frameMs || 50;
        const frameSamples = Math.max(1, Math.round((sr * stepMs) / 1000));
        if (!pcm || pcm.length === 0) {
            return { rms: new Float32Array(0), frameSec: stepMs / 1000 };
        }
        const count = Math.ceil(pcm.length / frameSamples);
        const rms = new Float32Array(count);

        for (let i = 0; i < count; i++) {
            const start = i * frameSamples;
            const end = Math.min(pcm.length, start + frameSamples);
            let sumSq = 0;
            for (let j = start; j < end; j++) {
                const v = pcm[j];
                sumSq += v * v;
            }
            rms[i] = Math.sqrt(sumSq / Math.max(1, end - start));
        }

        return { rms: rms, frameSec: stepMs / 1000 };
    }

    /**
     * Estimate when sustained vocal energy first begins (seconds), skipping silence
     * or percussive/instrumental lead-ins so unmatched opening lines don't snap to 00:00.00.
     */
    function detectFirstVocalSec(pcm, sampleRate, vocalActivity) {
        if (
            vocalActivity &&
            vocalActivity.vocalProb &&
            vocalActivity.vocalProb.length > 0 &&
            typeof vocalActivity.frameSec === 'number' &&
            vocalActivity.frameSec > 0
        ) {
            const prob = vocalActivity.vocalProb;
            const fSec = vocalActivity.frameSec;
            const minRun = Math.max(3, Math.round(0.18 / fSec));
            let run = 0;
            for (let i = 0; i < prob.length; i++) {
                if (prob[i] >= 0.35) {
                    run++;
                    if (run >= minRun) {
                        const startFrame = i - minRun + 1;
                        return Math.max(0, Math.round((startFrame * fSec - 0.1) * 100) / 100);
                    }
                } else {
                    run = 0;
                }
            }
        }

        const env = computeVocalEnvelope(pcm, sampleRate, 50);
        const rms = env.rms;
        if (rms.length === 0) return 0;

        // Compute 85th percentile RMS as robust vocal level reference
        const sorted = Float32Array.from(rms).sort();
        const p85 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.85))];
        const threshold = Math.max(0.015, p85 * 0.16);

        // Require 3 consecutive frames (150 ms) above threshold to avoid transient clicks
        const minRun = 3;
        let run = 0;
        for (let i = 0; i < rms.length; i++) {
            if (rms[i] >= threshold) {
                run++;
                if (run >= minRun) {
                    const startFrame = i - minRun + 1;
                    return Math.max(0, Math.round((startFrame * env.frameSec - 0.1) * 100) / 100);
                }
            } else {
                run = 0;
            }
        }
        return 0;
    }

    Lyricsync.Domain.VocalIsolator = {
        FFT_SIZE: FFT_SIZE,
        HOP_SIZE: HOP_SIZE,
        buildVocalEqCurve: buildVocalEqCurve,
        hasStereoSeparation: hasStereoSeparation,
        isolateVocals: isolateVocals,
        analyzeVocalActivity: analyzeVocalActivity,
        prepareRawAudioForWhisper: prepareRawAudioForWhisper,
        computeVocalEnvelope: computeVocalEnvelope,
        detectFirstVocalSec: detectFirstVocalSec,
    };
})(window);
