(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;

    function runWorkerMessage(worker, payload) {
        return new Promise(function (resolve, reject) {
            const progress = [];
            const timer = setTimeout(function () {
                reject(new Error('Worker timed out on requestId=' + payload.requestId));
            }, 6000);

            worker.onmessage = function (ev) {
                const data = ev.data;
                if (!data || data.requestId !== payload.requestId) return;
                if (data.type === 'progress') {
                    progress.push(data);
                } else if (data.type === 'result') {
                    clearTimeout(timer);
                    resolve({ progress: progress, result: data });
                } else if (data.type === 'error') {
                    clearTimeout(timer);
                    resolve({ progress: progress, error: data });
                }
            };
            worker.onerror = function (err) {
                clearTimeout(timer);
                reject(new Error(err && err.message ? err.message : 'Worker onerror'));
            };
            worker.postMessage(payload);
        });
    }

    async function terminateWorker(worker) {
        if (typeof global.__cdpFlushWorkerCoverage === 'function') {
            // Flush now AND retain the idle worker until test-page teardown so CDP's final
            // collect_all_coverage() is 100% guaranteed to capture every worker script range.
            global.__cdpRetainedWorkers = global.__cdpRetainedWorkers || [];
            global.__cdpRetainedWorkers.push(worker);
            await new Promise(function (resolve) { setTimeout(resolve, 25); });
            await new Promise(function (resolve) {
                const token = String(Date.now()) + '-' + String(Math.random());
                global.__cdpFlushCallbacks = global.__cdpFlushCallbacks || {};
                const done = function () {
                    delete global.__cdpFlushCallbacks[token];
                    resolve();
                };
                global.__cdpFlushCallbacks[token] = done;
                setTimeout(done, 1500);
                global.__cdpFlushWorkerCoverage(token);
            });
            return;
        }
        worker.terminate();
    }

    function makeTonePcm(seconds) {
        const n = Math.floor(16000 * seconds);
        const pcm = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            pcm[i] = 0.25 * Math.sin(i * 0.15);
        }
        return pcm;
    }

    describe('Worker › Real whisperWorker.js (Module Web Worker + Mock CDN)', function () {
        it('loads runtime & model, caches pipeline on reuse, switches models with dispose(), skips silent windows, and filters hallucinations', async function () {
            if (global.location.protocol === 'file:') {
                TF.skip('Module Web Workers require HTTP origin');
            }
            const worker = new Worker(
                '../js/workers/whisperWorker.js?cdn=/__mock_cdn/transformers.js',
                { type: 'module' }
            );
            try {
                // Non-transcribe messages are safely ignored
                worker.postMessage(null);
                worker.postMessage({ type: 'ping', requestId: 0 });

                // 1. First transcription with Whisper Base English (downloads + caches model)
                const pcm1 = makeTonePcm(3.0);
                const r1 = await runWorkerMessage(worker, {
                    type: 'transcribe',
                    requestId: 1,
                    modelId: 'onnx-community/whisper-base.en_timestamped',
                    language: 'english',
                    audio: pcm1,
                });
                assert.ok(r1.result, 'First run returned result');
                assert.equal(r1.result.supportsRange, true, 'Worker advertises supportsRange for Pass 2 gap recovery');
                assert.ok(
                    r1.progress.some(function (p) { return p.phase === 'loading_runtime'; }),
                    'Reported loading_runtime phase'
                );
                assert.ok(
                    r1.progress.some(function (p) { return p.phase === 'downloading' && p.message.indexOf('~73 MB') !== -1; }),
                    'Reported Whisper Base ~73 MB download hint'
                );
                assert.ok(
                    r1.progress.some(function (p) { return p.phase === 'transcribing'; }),
                    'Reported transcribing phase'
                );
                // '[Music]' hallucination filtered out by mergeWindowChunks
                assert.equal(r1.result.chunks[0].text, 'Hello');
                assert.equal(r1.result.chunks[1].text, 'world');
                assert.equal(r1.result.chunks[2].text, 'default', '.en model omitted language option');

                // 1b. Pass 2 transcribe_range reuses cached pipeline & shifts chunk timestamps by offsetSec
                const rRange = await runWorkerMessage(worker, {
                    type: 'transcribe_range',
                    requestId: 101,
                    modelId: 'onnx-community/whisper-base.en_timestamped',
                    language: 'english',
                    offsetSec: 12.5,
                    audio: makeTonePcm(2.5),
                });
                assert.ok(rRange.result, 'transcribe_range returned result');
                assert.equal(
                    rRange.progress.some(function (p) { return p.phase === 'downloading'; }),
                    false,
                    'transcribe_range reused warm pipeline without re-downloading'
                );
                assert.equal(rRange.result.chunks[0].text, 'Hello');
                assert.approx(rRange.result.chunks[0].timestamp[0], 12.75, 0.05, 'Offset 12.5s applied to range chunk');

                // 1c. Empty PCM on transcribe_range returns empty chunks cleanly
                const rRangeEmpty = await runWorkerMessage(worker, {
                    type: 'transcribe_range',
                    requestId: 102,
                    modelId: 'onnx-community/whisper-base.en_timestamped',
                    offsetSec: 5.0,
                    audio: new Float32Array(0),
                });
                assert.ok(rRangeEmpty.result && rRangeEmpty.result.chunks.length === 0, 'Empty range returns [] cleanly');

                // 2. Reuse same modelId (no re-download!) + dead-silent audio skips inference cleanly
                const silentPcm = new Float32Array(16000 * 3);
                const r2 = await runWorkerMessage(worker, {
                    type: 'transcribe',
                    requestId: 2,
                    modelId: 'onnx-community/whisper-base.en_timestamped',
                    language: 'english',
                    audio: silentPcm,
                });
                assert.ok(r2.result);
                assert.equal(
                    r2.progress.some(function (p) { return p.phase === 'downloading'; }),
                    false,
                    'Cached pipeline reused without re-downloading'
                );
                assert.equal(r2.result.chunks.length, 0, 'Silent window skipped without emitting hallucinations');

                // 3. Switch to Whisper Small English -> reports ~150 MB hint + supports vocalActivity VAD payload
                const vadProb = new Float32Array(100).fill(0.8);
                const rSmall = await runWorkerMessage(worker, {
                    type: 'transcribe',
                    requestId: 30,
                    modelId: 'onnx-community/whisper-small.en_timestamped',
                    language: 'english',
                    audio: makeTonePcm(2.0),
                    vocalActivity: { vocalProb: vadProb, frameSec: 0.032 },
                });
                assert.ok(rSmall.result);
                assert.ok(
                    rSmall.progress.some(function (p) { return p.message.indexOf('~150 MB') !== -1; }),
                    'Reported Whisper Small ~150 MB hint on model switch'
                );

                // 4. Switch to Whisper Tiny Multilingual -> disposes old pipeline, passes language, reports ~39 MB hint
                const r3 = await runWorkerMessage(worker, {
                    type: 'transcribe',
                    requestId: 3,
                    modelId: 'onnx-community/whisper-tiny_timestamped',
                    language: 'japanese',
                    audio: makeTonePcm(2.0),
                });
                assert.ok(r3.result);
                assert.ok(
                    r3.progress.some(function (p) { return p.message.indexOf('~39 MB') !== -1; }),
                    'Reported Whisper Tiny ~39 MB hint on model switch'
                );
                assert.equal(r3.result.chunks[2].text, 'japanese', 'Multilingual model passed language option');

                // 5. Missing/empty PCM surfaces clean worker error message
                const r4 = await runWorkerMessage(worker, {
                    type: 'transcribe',
                    requestId: 4,
                    modelId: 'onnx-community/whisper-tiny_timestamped',
                    audio: new Float32Array(0),
                });
                assert.ok(r4.error && /No audio PCM/i.test(r4.error.message), 'Empty PCM rejected cleanly');
            } finally {
                await terminateWorker(worker);
            }
        });

        it('handles CDN load failure, pipeline error, word-to-segment fallback, and inference errors cleanly', async function () {
            if (global.location.protocol === 'file:') {
                TF.skip('Module Web Workers require HTTP origin');
            }

            // 1. CDN HTTP 404 -> friendly runtime load error
            const w404 = new Worker(
                '../js/workers/whisperWorker.js?cdn=/__mock_cdn/transformers.js?mode=http_404',
                { type: 'module' }
            );
            try {
                const res = await runWorkerMessage(w404, {
                    type: 'transcribe',
                    requestId: 10,
                    audio: makeTonePcm(1.0),
                });
                assert.ok(res.error && /Could not load Transformers\.js runtime/i.test(res.error.message));
            } finally {
                await terminateWorker(w404);
            }

            // 2. Word-timestamp error triggers automatic segment fallback inside real worker
            const wFallback = new Worker(
                '../js/workers/whisperWorker.js?cdn=/__mock_cdn/transformers.js?mode=word_fallback',
                { type: 'module' }
            );
            try {
                const res = await runWorkerMessage(wFallback, {
                    type: 'transcribe',
                    requestId: 11,
                    audio: makeTonePcm(2.0),
                });
                assert.ok(res.result && res.result.chunks.length === 3, 'Fallback succeeded in worker');
            } finally {
                await terminateWorker(wFallback);
            }

            // 3. Pipeline initialization failure surfaces clean worker error
            const wPipeErr = new Worker(
                '../js/workers/whisperWorker.js?cdn=/__mock_cdn/transformers.js?mode=pipeline_error',
                { type: 'module' }
            );
            try {
                const res = await runWorkerMessage(wPipeErr, {
                    type: 'transcribe',
                    requestId: 12,
                    audio: makeTonePcm(1.0),
                });
                assert.ok(res.error && /Mock model pipeline failure/i.test(res.error.message));
            } finally {
                await terminateWorker(wPipeErr);
            }

            // 4. Inference error propagates cleanly via error message
            const wErr = new Worker(
                '../js/workers/whisperWorker.js?cdn=/__mock_cdn/transformers.js?mode=transcribe_error',
                { type: 'module' }
            );
            try {
                const res = await runWorkerMessage(wErr, {
                    type: 'transcribe',
                    requestId: 13,
                    audio: makeTonePcm(1.0),
                });
                assert.ok(res.error && /Mock inference error/i.test(res.error.message));
            } finally {
                await terminateWorker(wErr);
            }
        });
    });
})(window);
