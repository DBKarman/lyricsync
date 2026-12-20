(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describePerf;
    const it = TF.it;
    const assert = TF.assert;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const UI = global.Lyricsync.UI;
    const LRC = Domain.LRC;
    const Aligner = Domain.Aligner;
    const SyncStrategies = Domain.SyncStrategies;

    describe('Perf › Algorithmic & DOM Rendering Budgets', function () {
        it('500-line LRC.reconcileLyrics completes within 80ms', function () {
            const oldLines = [];
            const newLines = [];
            for (let i = 0; i < 500; i++) {
                oldLines.push({ text: 'Verse line number ' + i, time: i * 0.5, endTime: null, words: null });
                newLines.push(i % 25 === 0 ? 'Edited lyric line ' + i : 'Verse line number ' + i);
            }
            const newText = newLines.join('\n');

            const run = assert.withinMs('500-line LRC.reconcileLyrics', 80, function () {
                return LRC.reconcileLyrics(oldLines, newText);
            });
            assert.equal(run.result.length, 500);
            assert.equal(run.result[1].time, 0.5);
            assert.equal(run.result[25].time, null);
        });

        it('400-word Aligner.alignLyricsToChunks DP completes within 120ms', function () {
            const lines = [];
            const chunks = [];
            let t = 1.0;
            for (let l = 0; l < 50; l++) {
                const words = [];
                for (let w = 0; w < 8; w++) {
                    const token = 'word' + ((l * 8 + w) % 97);
                    words.push(token);
                    chunks.push({ text: token, timestamp: [t, t + 0.3] });
                    t += 0.32;
                }
                lines.push({ text: words.join(' ') });
            }

            const run = assert.withinMs('400-word Aligner DP', 120, function () {
                return Aligner.alignLyricsToChunks({ lines: lines, chunks: chunks, duration: 200, includeWords: true });
            });
            assert.equal(run.result.matchedLineCount, 50);
        });

        it('1,000-line SyncTableView renderFull (< 350ms) and targeted O(1) single-row patch (< 20ms)', function () {
            const table = document.createElement('table');
            const tbody = document.createElement('tbody');
            table.appendChild(tbody);
            document.body.appendChild(table);

            try {
                const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
                const lines = [];
                for (let i = 0; i < 1000; i++) lines.push('Performance lyric line #' + (i + 1));
                store.setRawLyrics(lines.join('\n'));
                store.reconcileFromRawLyrics();
                store.setStep(4);

                const fakeAudio = {
                    on: function () { return function () {}; },
                    getCurrentTime: function () { return 0; },
                    getDuration: function () { return 600; },
                    seekTo: function () {},
                };

                const view = UI.createSyncTableView({
                    tbody: tbody,
                    modesBanner: null,
                    store: store,
                    audio: fakeAudio,
                    lrc: LRC,
                });

                assert.withinMs('1,000-line renderFull()', 350, function () {
                    view.renderFull();
                });
                assert.equal(tbody.children.length, 1000);

                const row0Before = tbody.children[0];
                const row999Before = tbody.children[999];

                assert.withinMs('1,000-line O(1) patchRows([500])', 20, function () {
                    store.setLineTime(500, 123.45, 600);
                });

                assert.equal(tbody.children[0], row0Before, 'Untouched row 0 kept');
                assert.equal(tbody.children[999], row999Before, 'Untouched row 999 kept');
                assert.equal(tbody.children[500].querySelector('.tableTimeColumns').textContent, '02:03.45');

                view.destroy();
            } finally {
                document.body.removeChild(table);
            }
        });

        it('3-band Spotify waveform DSP over a 3-minute 44.1kHz stereo song completes within 250ms', function () {
            const Waveform = global.Lyricsync.Services.Waveform;
            const sr = 44100;
            const n = sr * 180; // 3 minutes = 7.93M samples
            const left = new Float32Array(n);
            const right = new Float32Array(n);
            // Populate representative low/mid/high energy without slow per-sample trig
            for (let i = 0; i < n; i += 64) {
                left[i] = ((i % 256) - 128) / 256;
                right[i] = (((i + 32) % 256) - 128) / 256;
            }
            const underCoverage = new URLSearchParams(global.location.search).get('coverage') === '1';
            const budgetMs = underCoverage ? 750 : 250;
            const run = assert.withinMs('3-min 44.1kHz stereo 3-band waveform DSP', budgetMs, function () {
                return Waveform.computeMultiBandPeaks(left, sr, 360, right);
            });
            assert.equal(run.result.length, 360);
            assert.equal(run.result.bands.low.length, 360);
        });

        it('VocalIsolator 4-minute 16kHz stereo vocal isolation completes within 800ms', function () {
            const VocalIsolator = Domain.VocalIsolator;
            const sr = 16000;
            const n = sr * 240; // 4 minutes = 3.84M samples
            const left = new Float32Array(n);
            const right = new Float32Array(n);
            for (let i = 0; i < n; i += 64) {
                left[i] = ((i % 256) - 128) / 256;
                right[i] = (((i + 48) % 256) - 128) / 256;
            }
            // V8 precise coverage injects block counters into every FFT loop iteration (~2.5x overhead)
            const underCoverage = new URLSearchParams(global.location.search).get('coverage') === '1';
            const budgetMs = underCoverage ? 3000 : 800;
            const run = assert.withinMs('4-min 16kHz stereo VocalIsolator', budgetMs, function () {
                return VocalIsolator.isolateVocals(left, right, sr);
            });
            assert.equal(run.result.pcm.length, n);
            assert.equal(run.result.usedStereoCenterMask, true);
        });

        it('WaveformView 60fps cached polygon redraw averages < 3ms per frame (60 consecutive frames)', function () {
            const sandbox = TF.sandbox.get();
            const container = document.createElement('div');
            container.style.width = '1000px';
            container.style.height = '56px';
            const canvas = document.createElement('canvas');
            container.appendChild(canvas);
            sandbox.appendChild(container);

            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setRawLyrics('L1\nL2\nL3');
            store.reconcileFromRawLyrics();
            store.setLineTime(0, 2, 180);
            store.setLineTime(1, 30, 180);
            store.setLineTime(2, 90, 180);
            store.setStep(4);

            let tickCb = null;
            const fakeAudio = {
                on: function (evt, fn) { if (evt === 'tick') tickCb = fn; return function () {}; },
                seekTo: function () {},
            };
            const view = UI.createWaveformView({ container: container, canvas: canvas, store: store, audio: fakeAudio, lrc: LRC });

            const peaks = new Float32Array(480).fill(0.9);
            peaks.bands = {
                low: new Float32Array(480).fill(0.85),
                mid: new Float32Array(480).fill(0.6),
                high: new Float32Array(480).fill(0.35),
            };
            view.setPeaks(peaks);
            tickCb({ currentTime: 0, duration: 180 }); // Warm Path2D cache once

            // 60 frames must complete in < 180ms (< 3ms/frame avg)
            assert.withinMs('WaveformView 60 cached playback frames', 180, function () {
                for (let f = 1; f <= 60; f++) {
                    tickCb({ currentTime: f * 2.5, duration: 180 });
                }
            });
            view.destroy();
        });
    });
})(window);
