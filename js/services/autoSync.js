(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    const TARGET_SAMPLE_RATE = 16000;

    const TIERS = [
        {
            id: 'fast',
            label: 'Fast',
            size: '~39 MB',
            enModelId: 'onnx-community/whisper-tiny.en_timestamped',
            multiModelId: 'onnx-community/whisper-tiny_timestamped',
        },
        {
            id: 'balanced',
            label: 'Balanced',
            size: '~73 MB',
            enModelId: 'onnx-community/whisper-base.en_timestamped',
            multiModelId: 'onnx-community/whisper-base_timestamped',
        },
        {
            id: 'accurate',
            label: 'Accurate',
            size: '~150 MB',
            enModelId: 'onnx-community/whisper-small.en_timestamped',
            multiModelId: 'onnx-community/whisper-small_timestamped',
        },
    ];

    function resolveModelId(tierId, multilingual) {
        const tier = TIERS.find(function (t) { return t.id === tierId; }) || TIERS[1];
        return multilingual ? tier.multiModelId : tier.enModelId;
    }

    function parseModelSpec(modelId) {
        const id = String(modelId || '');
        for (let i = 0; i < TIERS.length; i++) {
            if (TIERS[i].enModelId === id) return { tierId: TIERS[i].id, multilingual: false };
            if (TIERS[i].multiModelId === id) return { tierId: TIERS[i].id, multilingual: true };
        }
        return { tierId: 'balanced', multilingual: false };
    }

    const MODELS = [
        {
            id: 'onnx-community/whisper-base.en_timestamped',
            label: 'Whisper Base - English (~73 MB, balanced)',
            multilingual: false,
        },
        {
            id: 'onnx-community/whisper-small.en_timestamped',
            label: 'Whisper Small - English (~150 MB, highest music accuracy)',
            multilingual: false,
        },
        {
            id: 'onnx-community/whisper-base_timestamped',
            label: 'Whisper Base - Multilingual (~73 MB, 99 languages)',
            multilingual: true,
        },
        {
            id: 'onnx-community/whisper-small_timestamped',
            label: 'Whisper Small - Multilingual (~150 MB, 99 languages, best accuracy)',
            multilingual: true,
        },
        {
            id: 'onnx-community/whisper-tiny.en_timestamped',
            label: 'Whisper Tiny - English (~39 MB, fastest)',
            multilingual: false,
        },
        {
            id: 'onnx-community/whisper-tiny_timestamped',
            label: 'Whisper Tiny - Multilingual (~39 MB, 99 languages, fastest)',
            multilingual: true,
        },
    ];

    const LANGUAGES = [
        { code: 'auto', label: 'Auto-detect language' },
        { code: 'english', label: 'English' },
        { code: 'spanish', label: 'Spanish' },
        { code: 'french', label: 'French' },
        { code: 'german', label: 'German' },
        { code: 'japanese', label: 'Japanese' },
        { code: 'korean', label: 'Korean' },
        { code: 'chinese', label: 'Chinese' },
        { code: 'portuguese', label: 'Portuguese' },
        { code: 'italian', label: 'Italian' },
        { code: 'russian', label: 'Russian' },
        { code: 'arabic', label: 'Arabic' },
        { code: 'hindi', label: 'Hindi' },
    ];

    /**
     * Decode an audio File to 16 kHz preserving stereo L/R channels when available
     * so center-channel vocal isolation & HPSS can suppress wide instruments and drums.
     */
    function decodeAudioForWhisper(file) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (!AudioCtx || !OfflineCtx) {
            return Promise.reject(new Error('Web Audio API is not supported in this browser.'));
        }

        const readPromise =
            typeof file.arrayBuffer === 'function'
                ? file.arrayBuffer()
                : new Promise(function (resolve, reject) {
                      const reader = new FileReader();
                      reader.onload = function () { resolve(reader.result); };
                      reader.onerror = function () { reject(new Error('Could not read audio file.')); };
                      reader.readAsArrayBuffer(file);
                  });

        let decodeCtx = null;
        return readPromise
            .then(function (arrayBuffer) {
                decodeCtx = new AudioCtx();
                return decodeCtx.decodeAudioData(arrayBuffer.slice(0));
            })
            .then(function (decoded) {
                const duration = decoded.duration;
                const channels = decoded.numberOfChannels >= 2 ? 2 : 1;
                const targetFrames = Math.max(1, Math.ceil(duration * TARGET_SAMPLE_RATE));
                const offline = new OfflineCtx(channels, targetFrames, TARGET_SAMPLE_RATE);
                const src = offline.createBufferSource();
                src.buffer = decoded;
                src.connect(offline.destination);
                src.start(0);
                return offline.startRendering().then(function (rendered) {
                    const left = new Float32Array(rendered.getChannelData(0));
                    const right = channels >= 2 ? new Float32Array(rendered.getChannelData(1)) : null;
                    let mono;
                    if (right) {
                        mono = new Float32Array(left.length);
                        for (let i = 0; i < left.length; i++) {
                            mono[i] = 0.5 * (left[i] + right[i]);
                        }
                    } else {
                        mono = left;
                    }
                    return { pcm: mono, left: left, right: right, duration: duration };
                });
            })
            .finally(function () {
                if (decodeCtx && typeof decodeCtx.close === 'function') {
                    decodeCtx.close().catch(function () {});
                }
            });
    }

    function decodeToMono16k(file) {
        return decodeAudioForWhisper(file).then(function (res) {
            return { pcm: res.pcm, duration: res.duration };
        });
    }

    function defaultWorkerFactory() {
        if (typeof global.Worker !== 'function') {
            throw new Error('Web Workers are not supported in this browser.');
        }
        if (global.location && global.location.protocol === 'file:') {
            throw new Error(
                'Auto Generate requires running over HTTPS (GitHub Pages) or a local HTTP server - browsers block WebAssembly Workers on file:// URLs.'
            );
        }
        return new global.Worker('./js/workers/whisperWorker.js', { type: 'module' });
    }

    /**
     * Merge recovered Pass 2 chunks for [startSec, endSec] into the Pass 1 chunk timeline,
     * replacing sparse tokens inside the recovered gap and keeping timeline sorted.
     */
    function spliceRecoveredChunks(baseChunks, gapChunks, startSec, endSec) {
        const marginLo = startSec + 0.05;
        const marginHi = endSec - 0.05;
        const kept = baseChunks.filter(function (c) {
            const t = c && Array.isArray(c.timestamp) ? c.timestamp[0] : -1;
            return t < marginLo || t > marginHi;
        });
        const scopedGap = (gapChunks || []).filter(function (c) {
            const t = c && Array.isArray(c.timestamp) ? c.timestamp[0] : -1;
            return t >= startSec - 0.15 && t <= endSec + 0.15;
        });
        const merged = kept.concat(scopedGap);
        merged.sort(function (a, b) {
            const ta = a && Array.isArray(a.timestamp) ? a.timestamp[0] : 0;
            const tb = b && Array.isArray(b.timestamp) ? b.timestamp[0] : 0;
            return ta - tb;
        });
        return merged;
    }

    /**
     * In-Browser AI Auto-Sync Service (WebAssembly Whisper + HPSS/Mid-Side Vocal Isolation
     * + Vocal-VAD Windowing + Two-Pass Targeted Gap Recovery + Hierarchical Forced Alignment).
     */
    function createAutoSyncService(deps) {
        const aligner = (deps && deps.aligner) || Lyricsync.Domain.Aligner;
        const vocalIsolator = (deps && deps.vocalIsolator) || (Lyricsync.Domain && Lyricsync.Domain.VocalIsolator);
        const workerFactory = (deps && deps.workerFactory) || defaultWorkerFactory;
        const decodeAudio = (deps && deps.decodeAudio) || decodeAudioForWhisper;

        let worker = null;
        let activeRunId = 0;
        let nextWorkerMsgId = 0;
        let activeReject = null;
        let busy = false;

        function resetWorker() {
            if (worker) {
                try {
                    worker.terminate();
                } catch (_e) {
                    // ignore
                }
                worker = null;
            }
        }

        function cancel() {
            if (!busy) return false;
            busy = false;
            activeRunId++;
            resetWorker();
            if (activeReject) {
                const rejectFn = activeReject;
                activeReject = null;
                const err = new Error('Auto Generate cancelled.');
                err.cancelled = true;
                rejectFn(err);
            }
            return true;
        }

        function postWorkerJob(reqId, message, transfer, onProgress) {
            return new Promise(function (resolve, reject) {
                activeReject = reject;

                try {
                    if (!worker) {
                        worker = workerFactory();
                    }
                } catch (workerErr) {
                    activeReject = null;
                    reject(workerErr);
                    return;
                }

                function cleanupHandlers() {
                    if (!worker) return;
                    worker.onmessage = null;
                    worker.onerror = null;
                }

                worker.onmessage = function (event) {
                    const data = event.data;
                    if (!data || data.requestId !== reqId) return;

                    if (data.type === 'progress') {
                        if (onProgress) {
                            onProgress({
                                phase: data.phase,
                                percent: data.percent,
                                message: data.message,
                            });
                        }
                    } else if (data.type === 'result') {
                        cleanupHandlers();
                        activeReject = null;
                        resolve(data);
                    } else if (data.type === 'error') {
                        cleanupHandlers();
                        activeReject = null;
                        reject(new Error(data.message || 'Auto Generate failed.'));
                    }
                };

                worker.onerror = function (err) {
                    cleanupHandlers();
                    resetWorker();
                    activeReject = null;
                    reject(new Error(err && err.message ? err.message : 'Whisper WebAssembly worker error.'));
                };

                worker.postMessage(message, transfer);
            });
        }

        function run(params) {
            if (busy) {
                return Promise.reject(new Error('Auto Generate is already running.'));
            }
            const file = params.file;
            const lines = params.lines || [];
            const modelId = params.modelId || MODELS[0].id;
            const language = params.language || 'auto';
            const dualLanguage = Boolean(params.dualLanguage);
            const includeWords = Boolean(params.includeWords);
            const isolateVocals = Boolean(params.isolateVocals);
            const enableGapRecovery = params.enableGapRecovery !== false;
            const onProgress = typeof params.onProgress === 'function' ? params.onProgress : function () {};

            if (!file) return Promise.reject(new Error('Please upload an audio file first.'));
            if (lines.length === 0) return Promise.reject(new Error('Please enter lyrics first.'));

            busy = true;
            const runId = ++activeRunId;
            const pass1MsgId = ++nextWorkerMsgId;

            onProgress({
                phase: 'decoding',
                percent: 4,
                message: 'Decoding & resampling audio to 16 kHz…',
            });

            function throwIfCancelled() {
                if (!busy || runId !== activeRunId) {
                    const cancelled = new Error('Auto Generate cancelled.');
                    cancelled.cancelled = true;
                    throw cancelled;
                }
            }

            const canIsolate = isolateVocals && vocalIsolator && typeof vocalIsolator.isolateVocals === 'function';
            const canAnalyzeVad =
                !canIsolate && vocalIsolator && typeof vocalIsolator.analyzeVocalActivity === 'function';

            return decodeAudio(file)
                .then(function (decoded) {
                    throwIfCancelled();
                    if (!canIsolate && !canAnalyzeVad) return decoded;
                    onProgress({
                        phase: 'isolating',
                        percent: 8,
                        message: canIsolate
                            ? 'Isolating vocals & suppressing drums…'
                            : 'Analyzing vocal activity & onsets…',
                    });
                    return new Promise(function (resolve) {
                        setTimeout(function () {
                            resolve(decoded);
                        }, 30);
                    });
                })
                .then(function (decoded) {
                    throwIfCancelled();

                    const duration = decoded.duration || params.duration || 0;
                    const rawMono = decoded.pcm;
                    const rawLeft = decoded.left || rawMono;
                    const rawRight = decoded.right || null;
                    let pcm = rawMono;
                    let firstVocalSec = 0;
                    let vocalEnvelope = null;
                    let vocalActivity = null;

                    if (canIsolate) {
                        const iso = vocalIsolator.isolateVocals(rawLeft, rawRight, TARGET_SAMPLE_RATE);
                        pcm = iso.pcm;
                        vocalActivity = iso.vocalActivity || null;
                    } else {
                        if (vocalIsolator && typeof vocalIsolator.prepareRawAudioForWhisper === 'function' && rawMono) {
                            pcm = vocalIsolator.prepareRawAudioForWhisper(rawMono, TARGET_SAMPLE_RATE);
                        }
                        if (canAnalyzeVad && rawLeft) {
                            vocalActivity = vocalIsolator.analyzeVocalActivity(rawLeft, rawRight, TARGET_SAMPLE_RATE);
                        }
                    }
                    if (vocalIsolator && typeof vocalIsolator.computeVocalEnvelope === 'function') {
                        vocalEnvelope = vocalIsolator.computeVocalEnvelope(pcm, TARGET_SAMPLE_RATE, 50);
                    }
                    if (vocalIsolator && typeof vocalIsolator.detectFirstVocalSec === 'function') {
                        firstVocalSec = vocalIsolator.detectFirstVocalSec(pcm, TARGET_SAMPLE_RATE, vocalActivity);
                    }

                    // Keep rawMono available for Pass 2 gap recovery (avoid transferring rawMono's buffer if aliased)
                    const workerPcm = pcm === rawMono && rawMono ? new Float32Array(rawMono) : pcm;
                    const transfer = workerPcm && workerPcm.buffer ? [workerPcm.buffer] : undefined;
                    const vadPayload =
                        vocalActivity && vocalActivity.vocalProb && vocalActivity.vocalProb.length > 0
                            ? {
                                  vocalProb: new Float32Array(vocalActivity.vocalProb),
                                  frameSec: vocalActivity.frameSec,
                              }
                            : null;

                    return postWorkerJob(
                        pass1MsgId,
                        {
                            type: 'transcribe',
                            requestId: pass1MsgId,
                            modelId: modelId,
                            language: language,
                            audio: workerPcm,
                            vocalActivity: vadPayload,
                        },
                        transfer,
                        onProgress
                    ).then(function (pass1Data) {
                        throwIfCancelled();

                        onProgress({
                            phase: 'aligning',
                            percent: 93,
                            message: 'Aligning lyrics to detected vocals…',
                        });

                        let combinedChunks = (pass1Data.chunks || []).slice();
                        let bestAlignment = aligner.alignLyricsToChunks({
                            lines: lines,
                            chunks: combinedChunks,
                            duration: duration,
                            dualLanguage: dualLanguage,
                            includeWords: includeWords,
                            firstVocalSec: firstVocalSec,
                            vocalEnvelope: vocalEnvelope,
                            vocalActivity: vocalActivity,
                        });

                        // Pass 2 Targeted Gap Recovery: re-transcribe up to 3 unmatched gaps using
                        // mono-EQ (without center-channel suppression) to rescue double-tracked choruses & quiet intros!
                        const canRecover =
                            enableGapRecovery &&
                            pass1Data.supportsRange === true &&
                            rawMono &&
                            rawMono.length >= TARGET_SAMPLE_RATE &&
                            typeof aligner.findUnmatchedGaps === 'function';

                        const gaps = canRecover
                            ? aligner.findUnmatchedGaps(bestAlignment, duration, { maxGaps: 3, minLines: 2 })
                            : [];

                        if (gaps.length === 0) {
                            busy = false;
                            return bestAlignment;
                        }

                        let chain = Promise.resolve();
                        let recoveredGaps = 0;

                        gaps.forEach(function (gap, gIdx) {
                            chain = chain.then(function () {
                                throwIfCancelled();
                                const sSample = Math.max(0, Math.floor(gap.startSec * TARGET_SAMPLE_RATE));
                                const eSample = Math.min(rawMono.length, Math.ceil(gap.endSec * TARGET_SAMPLE_RATE));
                                if (eSample - sSample < TARGET_SAMPLE_RATE * 0.8) return;

                                onProgress({
                                    phase: 'transcribing',
                                    percent: 94 + Math.min(4, gIdx + 1),
                                    message: 'Refining unmatched section ' + (gIdx + 1) + ' of ' + gaps.length + '…',
                                });

                                let gapPcm = rawMono.slice(sSample, eSample);
                                // Complementary Pass 2 strategy:
                                // - If Pass 1 used raw audio, apply vocal isolation (Mid/Side + HPSS) to rescue buried vocals
                                // - If Pass 1 used vocal isolation, use mono-EQ without center mask to rescue wide choruses
                                if (vocalIsolator && typeof vocalIsolator.isolateVocals === 'function') {
                                    if (canIsolate) {
                                        gapPcm = vocalIsolator.isolateVocals(gapPcm, null, TARGET_SAMPLE_RATE, {
                                            disableCenterMask: true,
                                            hpssStrength: 0.9,
                                        }).pcm;
                                    } else {
                                        const gLeft = rawLeft ? rawLeft.slice(sSample, eSample) : gapPcm;
                                        const gRight = rawRight ? rawRight.slice(sSample, eSample) : null;
                                        gapPcm = vocalIsolator.isolateVocals(gLeft, gRight, TARGET_SAMPLE_RATE).pcm;
                                    }
                                }

                                const gapMsgId = ++nextWorkerMsgId;
                                const gapTransfer = gapPcm && gapPcm.buffer ? [gapPcm.buffer] : undefined;
                                return postWorkerJob(
                                    gapMsgId,
                                    {
                                        type: 'transcribe_range',
                                        requestId: gapMsgId,
                                        modelId: modelId,
                                        language: language,
                                        audio: gapPcm,
                                        offsetSec: sSample / TARGET_SAMPLE_RATE,
                                    },
                                    gapTransfer,
                                    null
                                )
                                    .then(function (gapRes) {
                                        if (gapRes && Array.isArray(gapRes.chunks) && gapRes.chunks.length > 0) {
                                            const spStart =
                                                typeof gap.spliceStartSec === 'number' ? gap.spliceStartSec : gap.startSec;
                                            const spEnd =
                                                typeof gap.spliceEndSec === 'number' ? gap.spliceEndSec : gap.endSec;
                                            combinedChunks = spliceRecoveredChunks(
                                                combinedChunks,
                                                gapRes.chunks,
                                                spStart,
                                                spEnd
                                            );
                                            recoveredGaps++;
                                        }
                                    })
                                    .catch(function (gapErr) {
                                        if (gapErr && gapErr.cancelled) throw gapErr;
                                        throwIfCancelled();
                                        // Non-fatal gap failure: keep Pass 1 alignment intact
                                    });
                            });
                        });

                        return chain.then(function () {
                            throwIfCancelled();
                            if (recoveredGaps > 0) {
                                onProgress({
                                    phase: 'aligning',
                                    percent: 99,
                                    message: 'Re-aligning with recovered vocal sections…',
                                });
                                const pass2Alignment = aligner.alignLyricsToChunks({
                                    lines: lines,
                                    chunks: combinedChunks,
                                    duration: duration,
                                    dualLanguage: dualLanguage,
                                    includeWords: includeWords,
                                    firstVocalSec: firstVocalSec,
                                    vocalEnvelope: vocalEnvelope,
                                    vocalActivity: vocalActivity,
                                });
                                if (pass2Alignment.matchedLineCount >= bestAlignment.matchedLineCount) {
                                    bestAlignment = pass2Alignment;
                                }
                            }
                            bestAlignment.pass2RecoveredGaps = recoveredGaps;
                            busy = false;
                            return bestAlignment;
                        });
                    });
                })
                .catch(function (err) {
                    busy = false;
                    activeReject = null;
                    throw err;
                });
        }

        return {
            TIERS: TIERS,
            MODELS: MODELS,
            LANGUAGES: LANGUAGES,
            resolveModelId: resolveModelId,
            parseModelSpec: parseModelSpec,
            run: run,
            cancel: cancel,
            isBusy: function () {
                return busy;
            },
            dispose: resetWorker,
        };
    }

    Lyricsync.Services.AutoSync = {
        TIERS: TIERS,
        MODELS: MODELS,
        LANGUAGES: LANGUAGES,
        resolveModelId: resolveModelId,
        parseModelSpec: parseModelSpec,
        decodeAudioForWhisper: decodeAudioForWhisper,
        decodeToMono16k: decodeToMono16k,
        spliceRecoveredChunks: spliceRecoveredChunks,
        createAutoSyncService: createAutoSyncService,
    };
})(window);
