(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    const BAND_CUTOFF_LOW_HZ = 250;   // Sub-bass, kick drum, bass guitar
    const BAND_CUTOFF_HIGH_HZ = 3000; // Vocals, guitars, piano, snare body vs cymbals, hi-hats, air

    /**
     * Pure peak extraction from an array of audio PCM samples (Float32Array).
     * Returns a normalized Float32Array of `bucketCount` peak amplitudes in [0, 1].
     */
    function computePeaksFromSamples(samples, bucketCount) {
        const count = Math.max(16, Math.min(2000, bucketCount || 300));
        const peaks = new Float32Array(count);
        if (!samples || samples.length === 0) return peaks;

        const blockSize = Math.max(1, Math.floor(samples.length / count));
        let maxPeak = 0;

        for (let i = 0; i < count; i++) {
            const start = i * blockSize;
            const end = Math.min(samples.length, start + blockSize);
            let peak = 0;
            // Stride larger blocks for snappy CPU performance on long tracks
            const step = Math.max(1, Math.floor((end - start) / 256));
            for (let j = start; j < end; j += step) {
                const amp = Math.abs(samples[j]);
                if (amp > peak) peak = amp;
            }
            peaks[i] = peak;
            if (peak > maxPeak) maxPeak = peak;
        }

        if (maxPeak > 0) {
            for (let i = 0; i < count; i++) {
                peaks[i] = peaks[i] / maxPeak;
            }
        }
        return peaks;
    }

    /**
     * Fast, single-pass 3-band musical frequency crossover (2-pole Butterworth Cytomic SVF)
     * computing three separate jagged unipolar amplitude envelopes in [0, 1]:
     *   - low  (<250 Hz): kick, sub-bass, bass guitar
     *   - mid  (250-3000 Hz): vocals, guitars, piano, synths, snare body
     *   - high (>3000 Hz): hi-hats, cymbals, snare wires, vocal sibilance
     *
     * Returns a normalized Float32Array (`peaks` = max(low, mid, high)) with
     * `.bands = { low, mid, high }` attached for Spotify Mix / Rekordbox 3-band polygon rendering.
     *
     * @param {Float32Array} left - Left (or mono) PCM channel
     * @param {number} [sampleRate=44100] - PCM sample rate in Hz
     * @param {number} [bucketCount=480] - Number of polygon vertices across the track
     * @param {Float32Array|null} [right=null] - Optional right stereo channel (summed cleanly into mono)
     */
    function computeMultiBandPeaks(left, sampleRate, bucketCount, right) {
        const count = Math.max(16, Math.min(2000, bucketCount || 480));
        const peaks = new Float32Array(count);
        const low = new Float32Array(count);
        const mid = new Float32Array(count);
        const high = new Float32Array(count);
        peaks.bands = { low: low, mid: mid, high: high };

        if (!left || left.length === 0) {
            return peaks;
        }

        const n = left.length;
        const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
        const hasStereo = Boolean(right && right.length === n);

        // Decimate to ~22 kHz (Nyquist ~11 kHz) for fast filtering while preserving hi-hats/cymbals;
        // cap total filter iterations on ultra-long (>10 min) tracks while keeping Nyquist >= 5.5 kHz.
        let decim = sr > 28000 ? Math.max(1, Math.round(sr / 22050)) : 1;
        while (n / decim > 8000000 && sr / (decim + 1) >= 11025) {
            decim++;
        }
        const effSr = sr / decim;

        // 2-pole Butterworth (Q = 0.7071 -> k = sqrt(2)) Cytomic TPT SVF crossover coefficients
        const k = Math.SQRT2;
        const fcLow = Math.min(BAND_CUTOFF_LOW_HZ, effSr * 0.2);
        const fcHigh = Math.min(BAND_CUTOFF_HIGH_HZ, effSr * 0.4);

        const g1 = Math.tan(Math.PI * (fcLow / effSr));
        const a1_1 = 1 / (1 + g1 * (g1 + k));
        const a2_1 = g1 * a1_1;
        const a3_1 = g1 * a2_1;

        const g2 = Math.tan(Math.PI * (fcHigh / effSr));
        const a1_2 = 1 / (1 + g2 * (g2 + k));
        const a2_2 = g2 * a1_2;
        const a3_2 = g2 * a2_2;

        // Filter state variables (zero heap allocations in inner loop)
        let ic1_1 = 0;
        let ic2_1 = 0;
        let ic1_2 = 0;
        let ic2_2 = 0;

        const samplesPerBucket = n / count;
        const rawLow = new Float32Array(count);
        const rawMid = new Float32Array(count);
        const rawHigh = new Float32Array(count);

        for (let b = 0; b < count; b++) {
            const start = Math.floor(b * samplesPerBucket);
            const end = b === count - 1 ? n : Math.floor((b + 1) * samplesPerBucket);
            if (end <= start) continue;

            let sumLowSq = 0;
            let sumMidSq = 0;
            let sumHighSq = 0;
            let peakLow = 0;
            let peakMid = 0;
            let peakHigh = 0;
            let num = 0;

            for (let i = start; i < end; i += decim) {
                const x = hasStereo ? 0.5 * (left[i] + right[i]) : left[i];

                // Crossover 1 (250 Hz): split into low (<250 Hz) and rest (>250 Hz)
                const v3_1 = x - ic2_1;
                const v1_1 = a1_1 * ic1_1 + a2_1 * v3_1;
                const v2_1 = ic2_1 + a2_1 * ic1_1 + a3_1 * v3_1;
                ic1_1 = 2 * v1_1 - ic1_1;
                ic2_1 = 2 * v2_1 - ic2_1;

                const lowVal = v2_1;
                const restVal = x - k * v1_1 - v2_1;

                // Crossover 2 (3000 Hz): split rest into mid (250-3000 Hz) and high (>3000 Hz)
                const v3_2 = restVal - ic2_2;
                const v1_2 = a1_2 * ic1_2 + a2_2 * v3_2;
                const v2_2 = ic2_2 + a2_2 * ic1_2 + a3_2 * v3_2;
                ic1_2 = 2 * v1_2 - ic1_2;
                ic2_2 = 2 * v2_2 - ic2_2;

                const midVal = v2_2;
                const highVal = restVal - k * v1_2 - v2_2;

                const aL = lowVal < 0 ? -lowVal : lowVal;
                const aM = midVal < 0 ? -midVal : midVal;
                const aH = highVal < 0 ? -highVal : highVal;
                if (aL > peakLow) peakLow = aL;
                if (aM > peakMid) peakMid = aM;
                if (aH > peakHigh) peakHigh = aH;

                sumLowSq += lowVal * lowVal;
                sumMidSq += midVal * midVal;
                sumHighSq += highVal * highVal;
                num++;
            }

            if (num > 0) {
                const invN = 1 / num;
                // Peak-weighted envelopes keep polygonal peaks crisp and high-frequency spikes sharp
                rawLow[b] = 0.45 * Math.sqrt(sumLowSq * invN) + 0.55 * peakLow;
                rawMid[b] = 0.45 * Math.sqrt(sumMidSq * invN) + 0.55 * peakMid;
                rawHigh[b] = 0.30 * Math.sqrt(sumHighSq * invN) + 0.70 * peakHigh;
            }
        }

        function percentile98(arr) {
            const sorted = Float32Array.from(arr).sort();
            const p = sorted[Math.min(count - 1, Math.floor(count * 0.98))];
            return p > 1e-7 ? p : sorted[count - 1];
        }

        const p98L = percentile98(rawLow);
        const p98M = percentile98(rawMid);
        const p98H = percentile98(rawHigh);
        const refMax = Math.max(p98L, p98M, p98H);

        if (refMax > 1e-7) {
            // Balance per-band normalization with global floor so absent bands stay low
            // while full-mix songs show warm cream base overlap (~30-70%) under jagged top peaks.
            const refL = Math.max(p98L, refMax * 0.35);
            const refM = Math.max(p98M, refMax * 0.30);
            const refH = Math.max(p98H, refMax * 0.22);

            for (let b = 0; b < count; b++) {
                const nL = Math.min(1, rawLow[b] / refL);
                const nM = Math.min(1, rawMid[b] / refM);
                const nH = Math.min(1, rawHigh[b] / refH);

                const eL = nL > 0 ? Math.pow(nL, 0.85) : 0;
                const eM = nM > 0 ? Math.pow(nM, 0.85) : 0;
                const eH = nH > 0 ? Math.pow(nH, 0.9) : 0;

                low[b] = eL;
                mid[b] = eM;
                high[b] = eH;
                peaks[b] = eL >= eM ? (eL >= eH ? eL : eH) : eM >= eH ? eM : eH;
            }
        }

        return peaks;
    }

    /**
     * Web Audio API waveform decoder service.
     * Decodes uploaded audio asynchronously into normalized peak buckets.
     */
    function createWaveformService() {
        let decodeGeneration = 0;
        let currentPeaks = null;
        let audioCtx = null;

        function getAudioContext() {
            const Ctx = global.AudioContext || global.webkitAudioContext;
            if (!Ctx) return null;
            if (!audioCtx) {
                audioCtx = new Ctx();
            }
            return audioCtx;
        }

        function decodeFile(file, bucketCount) {
            const gen = ++decodeGeneration;
            currentPeaks = null;

            const ctx = getAudioContext();
            if (!ctx || !file) {
                return Promise.resolve(null);
            }

            // Skip decoding extremely large files (> 120MB) to avoid browser OOM on mobile
            if (file.size > 120 * 1024 * 1024) {
                return Promise.resolve(null);
            }

            const readPromise =
                typeof file.arrayBuffer === 'function'
                    ? file.arrayBuffer()
                    : new Promise(function (resolve, reject) {
                          const r = new FileReader();
                          r.onload = function () {
                              resolve(r.result);
                          };
                          r.onerror = reject;
                          r.readAsArrayBuffer(file);
                      });

            return readPromise
                .then(function (buffer) {
                    if (gen !== decodeGeneration) return null;
                    return ctx.decodeAudioData(buffer.slice(0));
                })
                .then(function (audioBuffer) {
                    if (!audioBuffer || gen !== decodeGeneration) return null;
                    const left = audioBuffer.getChannelData(0);
                    const right = audioBuffer.numberOfChannels >= 2 ? audioBuffer.getChannelData(1) : null;
                    currentPeaks = computeMultiBandPeaks(left, audioBuffer.sampleRate, bucketCount || 480, right);
                    return currentPeaks;
                })
                .catch(function () {
                    return null;
                });
        }

        function getPeaks() {
            return currentPeaks;
        }

        function clear() {
            decodeGeneration++;
            currentPeaks = null;
        }

        function dispose() {
            clear();
            if (audioCtx && typeof audioCtx.close === 'function') {
                audioCtx.close().catch(function () {});
            }
            audioCtx = null;
        }

        return {
            decodeFile: decodeFile,
            getPeaks: getPeaks,
            clear: clear,
            dispose: dispose,
        };
    }

    Lyricsync.Services.Waveform = {
        BAND_CUTOFF_LOW_HZ: BAND_CUTOFF_LOW_HZ,
        BAND_CUTOFF_HIGH_HZ: BAND_CUTOFF_HIGH_HZ,
        computePeaksFromSamples: computePeaksFromSamples,
        computeMultiBandPeaks: computeMultiBandPeaks,
        createWaveformService: createWaveformService,
    };
})(window);
