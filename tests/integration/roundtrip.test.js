(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeIntegration;
    const it = TF.it;
    const assert = TF.assert;
    const U = TF.utils;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const Services = global.Lyricsync.Services;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    describe('Integration › Format & Service Contracts (Round-Trip)', function () {
        it('round-trips Standard LRC, Enhanced LRC, SRT, and WebVTT with Store + FormatRegistry', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });

            store.setMeta({ title: 'Digital Love', artist: 'Daft Punk', album: 'Discovery' });
            store.setRawLyrics('Last night I had a dream\nAbout you');
            store.reconcileFromRawLyrics();
            store.setOption('wordByWord', true);

            // Sync words of line 0
            [1.15, 1.55, 2.05, 2.45, 2.85, 3.35].forEach(function (t) {
                store.syncWord(t, 120);
            });
            // Sync words of line 1
            [6.15, 6.75].forEach(function (t) {
                store.syncWord(t, 120);
            });

            const st = store.getState();
            assert.equal(store.getValidation().valid, true);

            // 1. Standard .lrc round-trip
            const lrcOut = formats.serialize('lrc', { lines: st.lines, meta: st.meta, duration: 120 });
            const lrcIn = formats.parseText(lrcOut.content, lrcOut.filename);
            assert.equal(lrcIn.formatId, 'lrc');
            assert.equal(lrcIn.result.meta.title, 'Digital Love');
            assert.equal(lrcIn.result.lines.length, 2);
            assert.approx(lrcIn.result.lines[0].time, 1.0, 0.01);
            assert.approx(lrcIn.result.lines[1].time, 6.0, 0.01);

            // 2. Enhanced .lrc round-trip preserves every word timestamp
            const elrcOut = formats.serialize('elrc', { lines: st.lines, meta: st.meta, duration: 120 });
            const elrcIn = formats.parseText(elrcOut.content, elrcOut.filename);
            assert.equal(elrcIn.result.lines[0].words.length, 6);
            assert.approx(elrcIn.result.lines[0].words[5].time, 3.2, 0.01);

            // 3. SRT -> parse -> WebVTT -> parse round-trip preserves cues & timings
            const srtOut = formats.serialize('srt', { lines: st.lines, meta: st.meta, duration: 120 });
            const srtIn = formats.parseText(srtOut.content, srtOut.filename);
            assert.equal(srtIn.formatId, 'subtitles');
            assert.equal(srtIn.result.lines.length, 2);
            assert.approx(srtIn.result.lines[0].time, 1.0, 0.01);
            assert.approx(srtIn.result.lines[0].endTime, 6.0, 0.01);

            const vttOut = formats.serialize('vtt', { lines: srtIn.result.lines, meta: st.meta, duration: 120 });
            const vttIn = formats.parseText(vttOut.content, vttOut.filename);
            assert.equal(vttIn.result.lines.length, 2);
            assert.equal(vttIn.result.lines[0].text, 'Last night I had a dream');
            assert.approx(vttIn.result.lines[1].time, 6.0, 0.01);
        });

        it('round-trips Dual-Language paired cues through SRT and WebVTT', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setMeta({ title: 'Bilingual', artist: 'Duo' });
            store.setRawLyrics('こんにちは\nHello\nさようなら\nGoodbye');
            store.reconcileFromRawLyrics();
            store.setOption('dualLanguage', true);

            store.syncLine(0, 2.15, 30);
            store.syncLine(2, 8.15, 30);

            const srt = formats.serialize('srt', { lines: store.getState().lines, meta: store.getState().meta, duration: 30 });
            const parsed = formats.parseText(srt.content, 'dual.srt');
            assert.equal(parsed.result.lines.length, 4);
            assert.equal(parsed.result.lines[0].time, parsed.result.lines[1].time);
            assert.equal(parsed.result.lines[2].time, parsed.result.lines[3].time);
            assert.equal(parsed.result.lines[0].text, 'こんにちは');
            assert.equal(parsed.result.lines[1].text, 'Hello');
        });

        it('integrates real AudioService + WaveformService + TagReader on a synthetic WAV file', async function () {
            const audioEl = document.createElement('audio');
            const audio = Services.createAudioService(audioEl, { lrc: LRC, tagReader: Services.TagReader });
            const wf = Services.Waveform.createWaveformService();

            const wav = U.makeToneWavFile(1.0, '05 - Coldplay - Yellow.wav');
            const loaded = await audio.loadFile(wav);
            assert.equal(loaded.metadata.artist, 'Coldplay');
            assert.equal(loaded.metadata.title, 'Yellow');
            assert.equal(loaded.metadata.source, 'filename');

            const peaks = await wf.decodeFile(wav, 64);
            assert.ok(peaks instanceof Float32Array);
            assert.equal(peaks.length, 64);
            let maxPeak = 0;
            for (let i = 0; i < peaks.length; i++) if (peaks[i] > maxPeak) maxPeak = peaks[i];
            assert.approx(maxPeak, 1.0, 0.01, 'Waveform peaks normalized to 1.0');

            audio.dispose();
            wf.clear();
        });

        it('Mode x Format Matrix: Word-by-Word + Dual-Language exports cleanly across .lrc, .elrc, .srt, .vtt, and .txt', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
            store.setMeta({ title: 'Bilingual Karaoke', artist: 'Duo' });
            store.setRawLyrics('Hello world\nこんにちは世界\nGood night\nおやすみ');
            store.reconcileFromRawLyrics();
            store.setOption('wordByWord', true);
            store.setOption('dualLanguage', true);

            // Sync word 0 ("Hello") -> immediately mirrors line time 1.0 onto paired translation row 1
            const w0 = store.syncWord(1.15, 30);
            assert.equal(w0.dualPaired, true);
            assert.equal(store.getState().lines[0].time, 1.0);
            assert.equal(store.getState().lines[1].time, 1.0);

            // Sync word 1 ("world") -> finishes pair and advances by 2 rows straight to row 2
            const w1 = store.syncWord(2.15, 30);
            assert.equal(w1.nextSelected, 2);
            assert.equal(store.getState().selectedIndex, 2);

            // Sync pair 2 words
            store.syncWord(6.15, 30);
            store.syncWord(7.15, 30);
            assert.equal(store.getState().lines[2].time, 6.0);
            assert.equal(store.getState().lines[3].time, 6.0);

            const payload = { lines: store.getState().lines, meta: store.getState().meta, duration: 30 };

            // Standard .lrc: universal compatibility (no <mm:ss.xx> tags, shared timestamps on pairs)
            const stdLrc = formats.serialize('lrc', payload);
            assert.notIncludes(stdLrc.content, '<00:');
            assert.includes(stdLrc.content, '[00:01.00]Hello world\n[00:01.00]こんにちは世界');

            // Enhanced .lrc: preserves <mm:ss.xx> word tags on primary line + paired translation timestamp
            const elrc = formats.serialize('elrc', payload);
            assert.includes(elrc.content, '[00:01.00]<00:01.00>Hello <00:02.00>world\n[00:01.00]こんにちは世界');

            // SRT & VTT: merge paired rows into 2-line cues without word tags
            const srt = formats.serialize('srt', payload);
            assert.notIncludes(srt.content, '<00:');
            assert.includes(srt.content, '1\n00:00:01,000 --> 00:00:06,000\nHello world\nこんにちは世界');
            assert.includes(srt.content, '2\n00:00:06,000 --> 00:00:11,000\nGood night\nおやすみ');

            const vtt = formats.serialize('vtt', payload);
            assert.includes(vtt.content, '00:00:01.000 --> 00:00:06.000\nHello world\nこんにちは世界');

            // Plain .txt: clean un-timed lines
            const txt = formats.serialize('txt', payload);
            assert.equal(txt.content, 'Hello world\nこんにちは世界\nGood night\nおやすみ\n');
        });

        it('Mode x Format Matrix: clamps overlapping/out-of-duration Hold-to-Sync endTimes & escapes VTT/SRT special characters losslessly', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const lines = [
                // endTime 9.0 overlaps Line 1 start 5.0 -> must clamp to 5.0!
                { text: 'Rock & Roll <chorus> --> live', time: 1.0, endTime: 9.0, words: null },
                // endTime 45.0 exceeds duration 20.0 -> must clamp to 20.0!
                { text: 'Final line', time: 5.0, endTime: 45.0, words: null },
            ];
            const payload = { lines: lines, meta: { title: 'Edge', artist: 'Band' }, duration: 20, emitEndClearLines: true };

            // WebVTT escapes &, <, >, and --> cleanly, and round-trips back losslessly
            const vtt = formats.serialize('vtt', payload);
            assert.includes(vtt.content, '00:00:01.000 --> 00:00:05.000', 'Overlapping endTime clamped to next cue start');
            assert.includes(vtt.content, '00:00:05.000 --> 00:00:20.000', 'Out-of-range endTime clamped to duration');
            assert.includes(vtt.content, 'Rock &amp; Roll &lt;chorus&gt; --&gt; live');

            const reparsedVtt = formats.parseText(vtt.content, 'edge.vtt');
            assert.equal(reparsedVtt.result.lines[0].text, 'Rock & Roll <chorus> --> live', 'WebVTT special chars round-trip losslessly');
            assert.approx(reparsedVtt.result.lines[0].endTime, 5.0, 0.01);
            assert.approx(reparsedVtt.result.lines[1].endTime, 20.0, 0.01);

            // SRT clamps overlaps/duration and neutralizes literal '-->' inside text
            const srt = formats.serialize('srt', payload);
            assert.includes(srt.content, '00:00:01,000 --> 00:00:05,000\nRock & Roll <chorus> -> live');
            assert.includes(srt.content, '00:00:05,000 --> 00:00:20,000\nFinal line');
        });
    });
})(window);
