import {
    SAMPLE_RATE,
    buildWhisperCallOptions,
    buildSmartAudioWindows,
    normalizeWindowSlice,
    mergeWindowChunks,
    transcribeChunkSafe,
} from './whisperChunkHelpers.js';

const DEFAULT_TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/+esm';

function resolveTransformersUrl() {
    try {
        const loc = self.location;
        if (loc && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost')) {
            const override = new URLSearchParams(loc.search).get('cdn');
            if (override && override.startsWith('/') && !override.startsWith('//')) {
                return new URL(override, loc.origin).href;
            }
        }
    } catch (_e) {
        // Fall back to pinned CDN
    }
    return DEFAULT_TRANSFORMERS_CDN;
}

const TRANSFORMERS_CDN = resolveTransformersUrl();

let transformersModule = null;
let loadedModelId = null;
let transcriber = null;

async function getTransformers() {
    if (transformersModule) return transformersModule;
    try {
        transformersModule = await import(TRANSFORMERS_CDN);
    } catch (err) {
        throw new Error(
            'Could not load Transformers.js runtime from CDN. Check your internet connection (' +
                (err && err.message ? err.message : 'network error') +
                ').'
        );
    }

    const env = transformersModule.env;
    if (env) {
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
            // Single-threaded WASM + SIMD avoids SharedArrayBuffer / COOP-COEP requirements
            // on GitHub Pages, ensuring maximum cross-browser stability (desktop & mobile).
            env.backends.onnx.wasm.numThreads = 1;
            env.backends.onnx.wasm.proxy = false;
        }
    }
    return transformersModule;
}

function getModelSizeHint(modelId) {
    if (/whisper-small/i.test(modelId)) return '~150 MB';
    if (/whisper-base/i.test(modelId)) return '~73 MB';
    return '~39 MB';
}

async function ensurePipeline(modelId, requestId) {
    if (transcriber && loadedModelId === modelId) {
        return transcriber;
    }

    if (transcriber && typeof transcriber.dispose === 'function') {
        try {
            await transcriber.dispose();
        } catch (_e) {
            // Ignore disposal errors
        }
    }
    transcriber = null;
    loadedModelId = null;

    self.postMessage({
        type: 'progress',
        requestId: requestId,
        phase: 'loading_runtime',
        percent: 2,
        message: 'Loading WebAssembly runtime…',
    });

    const tf = await getTransformers();
    const fileTotals = Object.create(null);
    const fileLoaded = Object.create(null);
    let lastSentPct = -1;
    let lastSentAt = 0;

    const sizeHint = getModelSizeHint(modelId);
    self.postMessage({
        type: 'progress',
        requestId: requestId,
        phase: 'downloading',
        percent: 5,
        message: 'Downloading quantized Whisper model (' + sizeHint + ', cached after first run)…',
    });

    transcriber = await tf.pipeline('automatic-speech-recognition', modelId, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: function (info) {
            if (!info || !info.file) return;
            if (info.status === 'progress' || info.status === 'initiate' || info.status === 'done') {
                if (typeof info.total === 'number' && info.total > 0) {
                    fileTotals[info.file] = info.total;
                }
                if (info.status === 'done' && fileTotals[info.file]) {
                    fileLoaded[info.file] = fileTotals[info.file];
                } else if (typeof info.loaded === 'number') {
                    fileLoaded[info.file] = info.loaded;
                }

                let sumTotal = 0;
                let sumLoaded = 0;
                const keys = Object.keys(fileTotals);
                for (let i = 0; i < keys.length; i++) {
                    sumTotal += fileTotals[keys[i]];
                    sumLoaded += fileLoaded[keys[i]] || 0;
                }

                const pct =
                    sumTotal > 0
                        ? Math.min(99, Math.max(5, Math.round((sumLoaded / sumTotal) * 100)))
                        : typeof info.progress === 'number'
                        ? Math.round(info.progress)
                        : 10;

                const shortFile = String(info.file).split('/').pop();
                const now = performance.now();
                // Throttle redundant IPC messages during concurrent byte-chunk downloads
                if (info.status !== 'done' && now - lastSentAt < 100 && pct === lastSentPct) {
                    return;
                }
                lastSentPct = pct;
                lastSentAt = now;

                self.postMessage({
                    type: 'progress',
                    requestId: requestId,
                    phase: 'downloading',
                    percent: pct,
                    message: 'Loading ' + shortFile + ' (' + pct + '%)…',
                });
            }
        },
    });

    loadedModelId = modelId;
    return transcriber;
}

async function handleTranscribe(msg) {
    const requestId = msg.requestId;
    const modelId = msg.modelId || 'onnx-community/whisper-base.en_timestamped';
    const language = msg.language || '';
    const audio = msg.audio;
    const vocalActivity = msg.vocalActivity || null;

    if (!(audio instanceof Float32Array) || audio.length === 0) {
        throw new Error('No audio PCM samples provided for transcription.');
    }

    const pipe = await ensurePipeline(modelId, requestId);
    const baseOptions = buildWhisperCallOptions(modelId, language);
    const windows = buildSmartAudioWindows(audio, SAMPLE_RATE, { vocalActivity: vocalActivity });

    const mergedChunks = [];
    let lastEndSec = 0;
    let prevWindowEndSec = 0;

    for (let i = 0; i < windows.length; i++) {
        const win = windows[i];
        const pct = Math.min(92, Math.round(10 + (i / Math.max(1, windows.length)) * 82));

        self.postMessage({
            type: 'progress',
            requestId: requestId,
            phase: 'transcribing',
            percent: pct,
            message: 'Transcribing vocal region ' + (i + 1) + ' of ' + windows.length + '…',
        });

        if (win.isSilent) {
            prevWindowEndSec = win.offsetSec + win.durationSec;
            continue;
        }

        const slice = normalizeWindowSlice(audio.subarray(win.startSample, win.endSample));
        const output = await transcribeChunkSafe(pipe, slice, baseOptions);
        const rawChunks = output && Array.isArray(output.chunks) ? output.chunks : [];
        lastEndSec = mergeWindowChunks(
            mergedChunks,
            rawChunks,
            win.offsetSec,
            win.index,
            lastEndSec,
            win.durationSec,
            prevWindowEndSec
        );
        prevWindowEndSec = win.offsetSec + win.durationSec;
    }

    self.postMessage({
        type: 'result',
        requestId: requestId,
        chunks: mergedChunks,
        modelId: modelId,
        supportsRange: true,
    });
}

async function handleTranscribeRange(msg) {
    const requestId = msg.requestId;
    const modelId = msg.modelId || loadedModelId || 'onnx-community/whisper-base.en_timestamped';
    const language = msg.language || '';
    const audio = msg.audio;
    const offsetSec = typeof msg.offsetSec === 'number' && Number.isFinite(msg.offsetSec) ? msg.offsetSec : 0;

    if (!(audio instanceof Float32Array) || audio.length === 0) {
        self.postMessage({ type: 'result', requestId: requestId, chunks: [], modelId: modelId });
        return;
    }

    const pipe = await ensurePipeline(modelId, requestId);
    const baseOptions = buildWhisperCallOptions(modelId, language);
    const windows = buildSmartAudioWindows(audio, SAMPLE_RATE, { windowSec: 20, overlapSec: 2.5 });
    const mergedChunks = [];
    let lastEndSec = 0;
    let prevWindowEndSec = 0;

    for (let i = 0; i < windows.length; i++) {
        const win = windows[i];
        if (win.isSilent) {
            prevWindowEndSec = offsetSec + win.offsetSec + win.durationSec;
            continue;
        }
        const slice = normalizeWindowSlice(audio.subarray(win.startSample, win.endSample));
        const output = await transcribeChunkSafe(pipe, slice, baseOptions);
        const rawChunks = output && Array.isArray(output.chunks) ? output.chunks : [];
        lastEndSec = mergeWindowChunks(
            mergedChunks,
            rawChunks,
            offsetSec + win.offsetSec,
            i,
            lastEndSec,
            win.durationSec,
            prevWindowEndSec
        );
        prevWindowEndSec = offsetSec + win.offsetSec + win.durationSec;
    }

    self.postMessage({
        type: 'result',
        requestId: requestId,
        chunks: mergedChunks,
        modelId: modelId,
    });
}

self.addEventListener('message', function (event) {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'transcribe') {
        handleTranscribe(msg).catch(function (err) {
            self.postMessage({
                type: 'error',
                requestId: msg.requestId,
                message: err && err.message ? err.message : 'Whisper transcription failed.',
            });
        });
    } else if (msg.type === 'transcribe_range') {
        handleTranscribeRange(msg).catch(function (err) {
            self.postMessage({
                type: 'error',
                requestId: msg.requestId,
                message: err && err.message ? err.message : 'Gap recovery transcription failed.',
            });
        });
    }
});
