export const SAMPLE_RATE = 16000;
export const WINDOW_SECONDS = 28;
export const STEP_SECONDS = 26;

// Bracketed/parenthesized annotations ("[Music]", "(applause)"), symbol-only chunks ("♪"), and
// well-known multi-word outro hallucinations. Bare single words like "music" or "silence"
// are intentionally NOT filtered because they are legitimate sung lyrics.
const HALLUCINATION_REGEX =
    /^(?:\[[^\]]*\]|\([^)]*\)|[♪♫♬\s.,!?;:\-\u2013\u2014"'`~*]+|(?:thanks?\s+for\s+watching|thank\s+you\s+for\s+watching|please\s+subscribe|subscribe\s+to\s+my\s+channel|subtitles?\s+by\b.*)[.!?\s]*)$/i;

// Whisper hallucination loops repeat one token many times; genuine sung repetition
// ("na na na na na", "oh oh oh oh") is kept up to this length.
const MAX_IDENTICAL_REPEATS = 8;

/**
 * Determine Whisper pipeline call options based on model ID and requested language.
 * English-only `.en` models reject `language`/`task` arguments in Transformers.js,
 * so they must be omitted for `.en` models.
 */
export function buildWhisperCallOptions(modelId, language) {
    const isEnglishOnly = /\.en(?:_|$)/i.test(String(modelId || ''));
    if (isEnglishOnly) {
        return {};
    }
    const opts = { task: 'transcribe' };
    if (language && language !== 'auto') {
        opts.language = language;
    }
    return opts;
}

/**
 * Detect common Whisper silence/instrumental hallucination tokens.
 */
export function isHallucinatedChunkText(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return true;
    return HALLUCINATION_REGEX.test(trimmed);
}

/**
 * Compute fixed-stride overlapping sample windows for chunked transcription.
 */
export function buildAudioWindows(totalSamples, sampleRate, windowSec, stepSec) {
    const sr = sampleRate || SAMPLE_RATE;
    const winSamples = Math.round((windowSec || WINDOW_SECONDS) * sr);
    const stepSamples = Math.round((stepSec || STEP_SECONDS) * sr);
    const minTailSamples = Math.round(sr * 0.25);

    if (!totalSamples || totalSamples < minTailSamples) {
        return [];
    }

    const totalWindows =
        totalSamples <= winSamples ? 1 : Math.ceil((totalSamples - winSamples) / stepSamples) + 1;

    const windows = [];
    for (let w = 0; w < totalWindows; w++) {
        const startSample = w * stepSamples;
        const endSample = Math.min(totalSamples, startSample + winSamples);
        if (endSample - startSample < minTailSamples) break;
        windows.push({
            index: w,
            startSample: startSample,
            endSample: endSample,
            offsetSec: startSample / sr,
            durationSec: (endSample - startSample) / sr,
        });
    }
    return windows;
}

/**
 * Detect contiguous vocal-active time regions `[startSample, endSample]` from `vocalActivity`,
 * skipping long pure-instrumental intros, solos, drops, and outros (> 4s without singing)
 * so Whisper never receives 15+ seconds of non-vocal drums at window t=0.
 */
export function detectVocalRegions(totalSamples, sampleRate, vocalActivity) {
    if (
        !vocalActivity ||
        !vocalActivity.vocalProb ||
        vocalActivity.vocalProb.length === 0 ||
        typeof vocalActivity.frameSec !== 'number' ||
        vocalActivity.frameSec <= 0
    ) {
        return null;
    }
    const prob = vocalActivity.vocalProb;
    const fSec = vocalActivity.frameSec;
    const sr = sampleRate || SAMPLE_RATE;

    // 5-frame moving average smooths brief consonant dips
    const n = prob.length;
    const smooth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        let sum = 0;
        let cnt = 0;
        for (let d = -2; d <= 2; d++) {
            const k = i + d;
            if (k >= 0 && k < n) {
                sum += prob[k];
                cnt++;
            }
        }
        smooth[i] = sum / cnt;
    }

    const activeThresh = 0.24;
    const minActiveFrames = Math.max(2, Math.round(0.25 / fSec));
    const mergeGapSec = 3.2;
    const padLeadSec = 0.65;
    const padTailSec = 0.75;

    const rawRegions = [];
    let inRegion = false;
    let regStart = 0;
    let run = 0;

    for (let i = 0; i < n; i++) {
        if (smooth[i] >= activeThresh) {
            if (!inRegion) {
                run++;
                if (run >= minActiveFrames) {
                    inRegion = true;
                    regStart = i - minActiveFrames + 1;
                }
            }
        } else {
            if (inRegion) {
                rawRegions.push({ startSec: regStart * fSec, endSec: i * fSec });
                inRegion = false;
            }
            run = 0;
        }
    }
    if (inRegion) {
        rawRegions.push({ startSec: regStart * fSec, endSec: n * fSec });
    }
    if (rawRegions.length === 0) return null;

    // Merge nearby vocal regions separated by <= mergeGapSec and pad lead-in / tail
    const merged = [];
    for (let i = 0; i < rawRegions.length; i++) {
        const s = Math.max(0, rawRegions[i].startSec - padLeadSec);
        const e = Math.min(totalSamples / sr, rawRegions[i].endSec + padTailSec);
        if (merged.length > 0 && s - merged[merged.length - 1].endSec <= mergeGapSec) {
            merged[merged.length - 1].endSec = Math.max(merged[merged.length - 1].endSec, e);
        } else {
            merged.push({ startSec: s, endSec: e });
        }
    }

    return merged.map(function (r) {
        return {
            startSample: Math.max(0, Math.floor(r.startSec * sr)),
            endSample: Math.min(totalSamples, Math.ceil(r.endSec * sr)),
            startSec: r.startSec,
            endSec: r.endSec,
        };
    });
}

/**
 * Compute pause-aware, Vocal-VAD-aligned overlapping windows (~18-24s, ~3.0-3.5s overlap).
 * When `options.vocalActivity` is supplied, skips pure instrumental intros/drops/outros and
 * starts windows cleanly before vocal phrase onsets for dramatically tighter Whisper DTW alignment.
 */
export function buildSmartAudioWindows(pcm, sampleRate, options) {
    const sr = sampleRate || SAMPLE_RATE;
    const opts = options || {};
    const hasVad = Boolean(opts.vocalActivity && opts.vocalActivity.vocalProb && opts.vocalActivity.vocalProb.length > 0);
    const targetSec = opts.windowSec || (hasVad ? 18 : 24);
    const overlapSec = opts.overlapSec || (hasVad ? 3.0 : 3.5);
    const searchSec = opts.valleySearchSec || 2.5;
    const silenceRmsThreshold = typeof opts.silenceThreshold === 'number' ? opts.silenceThreshold : 0.003;

    const totalSamples = pcm ? pcm.length : 0;
    const minTailSamples = Math.round(sr * 0.25);
    if (totalSamples < minTailSamples) return [];

    const targetSamples = Math.round(targetSec * sr);
    const overlapSamples = Math.round(overlapSec * sr);
    const searchSamples = Math.round(searchSec * sr);
    const rmsBlock = Math.max(1, Math.round(sr * 0.2));

    function blockRms(start, end) {
        const s = Math.max(0, start);
        const e = Math.min(totalSamples, end);
        if (e <= s) return 0;
        let sumSq = 0;
        const stride = Math.max(1, Math.floor((e - s) / 1600));
        let count = 0;
        for (let i = s; i < e; i += stride) {
            const v = pcm[i];
            sumSq += v * v;
            count++;
        }
        return count > 0 ? Math.sqrt(sumSq / count) : 0;
    }

    function findQuietestBoundary(idealCenter, regionLo, regionHi) {
        const lo = Math.max(regionLo + rmsBlock, idealCenter - searchSamples);
        const hi = Math.min(regionHi - rmsBlock, idealCenter + searchSamples);
        if (hi <= lo) return idealCenter;

        let bestPos = idealCenter;
        let bestEnergy = Infinity;
        const step = Math.round(sr * 0.1);
        for (let pos = lo; pos <= hi; pos += step) {
            const e = blockRms(pos - rmsBlock / 2, pos + rmsBlock / 2);
            if (e < bestEnergy) {
                bestEnergy = e;
                bestPos = pos;
            }
        }
        return bestPos;
    }

    const vadRegions = hasVad ? detectVocalRegions(totalSamples, sr, opts.vocalActivity) : null;
    const regions =
        vadRegions && vadRegions.length > 0
            ? vadRegions
            : [{ startSample: 0, endSample: totalSamples }];

    const windows = [];
    for (let r = 0; r < regions.length; r++) {
        const regStart = regions[r].startSample;
        const regEnd = regions[r].endSample;
        let startSample = regStart;

        while (startSample < regEnd) {
            if (regEnd - startSample < minTailSamples) break;

            let endSample;
            if (startSample + targetSamples >= regEnd) {
                endSample = regEnd;
            } else {
                endSample = findQuietestBoundary(startSample + targetSamples, regStart, regEnd);
                endSample = Math.max(startSample + Math.round(10 * sr), Math.min(regEnd, endSample));
                endSample = Math.min(startSample + Math.round(26 * sr), endSample);
            }

            const winRms = blockRms(startSample, endSample);

            windows.push({
                index: windows.length,
                startSample: startSample,
                endSample: endSample,
                offsetSec: startSample / sr,
                durationSec: (endSample - startSample) / sr,
                isSilent: winRms < silenceRmsThreshold,
            });

            if (endSample >= regEnd) break;
            startSample = Math.max(startSample + Math.round(sr * 4), endSample - overlapSamples);
        }
    }

    return windows;
}

/**
 * Gently normalize a Whisper audio window to target RMS (~0.10) with soft peak
 * protection so quiet opening verses are not drowned out relative to loud choruses.
 */
export function normalizeWindowSlice(slice) {
    if (!slice || slice.length === 0) return new Float32Array(0);
    let sumSq = 0;
    let maxAbs = 0;
    for (let i = 0; i < slice.length; i++) {
        const v = slice[i];
        sumSq += v * v;
        const a = Math.abs(v);
        if (a > maxAbs) maxAbs = a;
    }
    if (maxAbs < 1e-5) return new Float32Array(slice);

    const rms = Math.sqrt(sumSq / slice.length);
    const targetRms = 0.1;
    let gain = rms > 1e-5 ? targetRms / rms : 1.0;
    gain = Math.max(0.5, Math.min(4.0, gain));
    if (maxAbs * gain > 0.95) {
        gain = 0.95 / maxAbs;
    }

    const out = new Float32Array(slice.length);
    for (let i = 0; i < slice.length; i++) {
        out[i] = slice[i] * gain;
    }
    return out;
}

/**
 * Merge a window's raw Whisper chunks into the accumulated timeline with:
 *   - Hallucination & repeat-loop filtering
 *   - Runaway timestamp clamping to window bounds
 *   - Overlap Midpoint Stitching: when `prevWindowEndSec` overlaps `offsetSec`,
 *     replaces degraded edge tokens past the overlap midpoint with cleaner interior
 *     tokens from the incoming window (while keeping previous tokens if incoming is sparse).
 */
export function mergeWindowChunks(
    mergedChunks,
    rawChunks,
    offsetSec,
    windowIndex,
    lastEndSec,
    windowDurationSec,
    prevWindowEndSec
) {
    let nextLastEnd = lastEndSec || 0;
    const chunks = Array.isArray(rawChunks) ? rawChunks : [];
    const maxLocalSec =
        typeof windowDurationSec === 'number' && windowDurationSec > 0 ? windowDurationSec + 0.25 : 30.5;

    // Pre-parse valid non-hallucinated tokens for this window
    const parsed = [];
    let repeatWord = '';
    let repeatCount = 0;

    for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (!c || !c.text || !Array.isArray(c.timestamp)) continue;
        if (isHallucinatedChunkText(c.text)) continue;

        const normWord = String(c.text).trim().toLowerCase();
        if (normWord === repeatWord) {
            repeatCount++;
            if (repeatCount > MAX_IDENTICAL_REPEATS) continue;
        } else {
            repeatWord = normWord;
            repeatCount = 1;
        }

        const localStart = c.timestamp[0];
        const localEnd = c.timestamp[1];
        if (typeof localStart !== 'number' || !Number.isFinite(localStart) || localStart < 0) continue;
        if (localStart > maxLocalSec) continue;

        const clampedEnd =
            typeof localEnd === 'number' && Number.isFinite(localEnd) && localEnd >= localStart
                ? Math.min(localEnd, maxLocalSec)
                : Math.min(localStart + 0.35, maxLocalSec);

        parsed.push({
            text: c.text,
            absStart: offsetSec + localStart,
            absEnd: offsetSec + clampedEnd,
        });
    }

    // Overlap Midpoint Stitching: if incoming window has tokens around the overlap midpoint,
    // trim trailing edge-of-window tokens from Window N-1 after midpoint so cleaner Window N takes over.
    const hasOverlap =
        windowIndex > 0 &&
        typeof prevWindowEndSec === 'number' &&
        prevWindowEndSec > offsetSec + 0.8;

    let dedupCutoff = windowIndex > 0 && nextLastEnd > 0 ? nextLastEnd - 0.15 : -Infinity;
    if (hasOverlap && parsed.length > 0) {
        const midpoint = 0.5 * (offsetSec + prevWindowEndSec);
        const incomingCoversMidpoint = parsed.some(function (p) {
            return p.absStart >= midpoint - 0.5 && p.absStart <= prevWindowEndSec + 0.5;
        });
        if (incomingCoversMidpoint) {
            while (
                mergedChunks.length > 0 &&
                mergedChunks[mergedChunks.length - 1].timestamp[0] >= midpoint
            ) {
                mergedChunks.pop();
            }
            nextLastEnd =
                mergedChunks.length > 0
                    ? mergedChunks[mergedChunks.length - 1].timestamp[1]
                    : 0;
            dedupCutoff = Math.max(midpoint - 0.08, nextLastEnd - 0.12);
        }
    }

    for (let i = 0; i < parsed.length; i++) {
        let absStart = parsed[i].absStart;
        const absEnd = parsed[i].absEnd;

        if (absStart < dedupCutoff) {
            if (absEnd > dedupCutoff + 0.45) {
                absStart = dedupCutoff;
            } else {
                continue;
            }
        }

        mergedChunks.push({
            text: parsed[i].text,
            timestamp: [absStart, absEnd],
        });
        if (absEnd > nextLastEnd) nextLastEnd = absEnd;
    }

    return nextLastEnd;
}

/**
 * Run Whisper on a single audio window with anti-loop decoding options and automatic
 * fallback from word-level timestamps (`return_timestamps: 'word'`) to segment-level.
 */
export async function transcribeChunkSafe(pipe, audioSlice, baseOptions) {
    try {
        return await pipe(
            audioSlice,
            Object.assign({ return_timestamps: 'word', condition_on_previous_text: false }, baseOptions)
        );
    } catch (_wordErr) {
        return await pipe(audioSlice, Object.assign({ return_timestamps: true }, baseOptions));
    }
}
