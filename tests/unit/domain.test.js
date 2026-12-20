(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeUnit;
    const it = TF.it;
    const assert = TF.assert;

    const Domain = global.Lyricsync.Domain;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    describe('Domain › LRC Time & Formatting', function () {
        it('formats centiseconds with leading zeros, rollover, long durations (>99 min), and invalid inputs', function () {
            assert.equal(LRC.formatLrcTime(0), '00:00.00');
            assert.equal(LRC.formatLrcTime(0.01), '00:00.01');
            assert.equal(LRC.formatLrcTime(0.05), '00:00.05');
            assert.equal(LRC.formatLrcTime(1.994), '00:01.99');
            assert.equal(LRC.formatLrcTime(1.996), '00:02.00');
            assert.equal(LRC.formatLrcTime(59.996), '01:00.00');
            assert.equal(LRC.formatLrcTime(6005.5), '100:05.50');
            assert.equal(LRC.formatLrcTime(-10), '00:00.00');
            assert.equal(LRC.formatLrcTime(NaN), '00:00.00');
            assert.equal(LRC.formatLrcTime(Infinity), '00:00.00');
        });

        it('formats display time, SRT, and WebVTT timestamps with hours and milliseconds', function () {
            assert.equal(LRC.formatDisplayTime(0), '0:00');
            assert.equal(LRC.formatDisplayTime(65.9), '1:05');
            assert.equal(LRC.formatDisplayTime(-5), '0:00');
            assert.equal(LRC.formatDisplayTime(NaN), '0:00');

            assert.equal(LRC.formatSrtTime(0), '00:00:00,000');
            assert.equal(LRC.formatSrtTime(3661.255), '01:01:01,255');
            assert.equal(LRC.formatVttTime(65.5), '00:01:05.500');
            assert.equal(LRC.formatVttTime(-2), '00:00:00.000');
        });

        it('parses LRC timestamps (0, 1, 2, 3 decimal digits) and rejects invalid timestamps', function () {
            assert.equal(LRC.parseLrcTime('00:05.05'), 5.05);
            assert.equal(LRC.parseLrcTime('1:02.5'), 62.5);
            assert.equal(LRC.parseLrcTime('02:10.125'), 130.125);
            assert.equal(LRC.parseLrcTime('03:00'), 180);
            assert.equal(LRC.parseLrcTime('00:60.00'), null);
            assert.equal(LRC.parseLrcTime('abc'), null);
            assert.equal(LRC.parseLrcTime(''), null);
            assert.equal(LRC.parseLrcTime(123), null);
        });

        it('parses subtitle timestamps (HH:MM:SS,mmm and MM:SS.mmm)', function () {
            assert.approx(LRC.parseSubtitleTime('01:02:03,450'), 3723.45);
            assert.approx(LRC.parseSubtitleTime('02:03.500'), 123.5);
            assert.equal(LRC.parseSubtitleTime('bad'), null);
            assert.equal(LRC.parseSubtitleTime(null), null);
        });
    });

    describe('Domain › LRC Parsing, Generation & Enhanced LRC', function () {
        it('strips UTF-8 BOM, parses metadata, expands multi-timestamp lines, and preserves tie order', function () {
            const raw = [
                '\uFEFF[ar:Daft Punk]',
                '[ti:Digital Love]',
                '[al:Discovery]',
                '[by:Syncer]',
                '[offset:-100]',
                '[00:10.00][01:00.00]Chorus',
                '[00:05.00]First',
                '[00:05.00]Second same time',
            ].join('\r\n');

            const parsed = LRC.parseLrc(raw);
            assert.equal(parsed.meta.artist, 'Daft Punk');
            assert.equal(parsed.meta.title, 'Digital Love');
            assert.equal(parsed.meta.album, 'Discovery');
            assert.equal(parsed.meta.by, 'Syncer');
            assert.equal(parsed.meta.offset, -100);
            assert.equal(parsed.lines.length, 4);
            assert.equal(parsed.lines[0].text, 'First');
            assert.equal(parsed.lines[1].text, 'Second same time');
            assert.equal(parsed.lines[2].text, 'Chorus');
            assert.equal(parsed.lines[3].time, 60);

            // Non-string & plain untimed input
            assert.deepEqual(LRC.parseLrc(null).lines, []);
            assert.equal(LRC.parseLrc('Just plain line\nSecond plain').lines.length, 2);
            assert.equal(LRC.hasLrcTimestamps(null), false);
            assert.equal(LRC.hasLrcTimestamps('[00:01.00]Hi'), true);
        });

        it('preserves Unicode, emoji, CJK, and RTL Arabic/Hebrew lyrics through LRC round-trip', function () {
            const src = [
                '[ar:宇多田ヒカル]',
                '[ti:First Love 🎵]',
                '[00:01.50]最後のキスは タバコのflavorがした',
                '[00:05.25]مرحبا بالعالم שלום עולם 🎤',
            ].join('\n');
            const parsed = LRC.parseLrc(src);
            const out = LRC.generateLrc({ lines: parsed.lines, meta: parsed.meta, duration: 30 });
            const reparsed = LRC.parseLrc(out);
            assert.equal(reparsed.meta.artist, '宇多田ヒカル');
            assert.equal(reparsed.meta.title, 'First Love 🎵');
            assert.equal(reparsed.lines[0].text, '最後のキスは タバコのflavorがした');
            assert.equal(reparsed.lines[1].text, 'مرحبا بالعالم שלום עולם 🎤');
        });

        it('round-trips Enhanced LRC word timings and locates active words accurately', function () {
            const elrc = '[ti:Song]\n[ar:Artist]\n[00:01.00]<00:01.00>Last <00:01.40>night <00:01.90>dream\n';
            const parsed = LRC.parseLrc(elrc);
            assert.equal(parsed.lines[0].text, 'Last night dream');
            assert.equal(parsed.lines[0].words.length, 3);
            assert.equal(LRC.hasWordTimings(parsed.lines), true);
            assert.equal(LRC.hasWordTimings(null), false);
            assert.equal(LRC.findActiveWordIndex(parsed.lines[0], 0.5), -1);
            assert.equal(LRC.findActiveWordIndex(parsed.lines[0], 1.1), 0);
            assert.equal(LRC.findActiveWordIndex(parsed.lines[0], 1.5), 1);
            assert.equal(LRC.findActiveWordIndex(parsed.lines[0], 5.0), 2);
            assert.equal(LRC.findActiveWordIndex(null, 1.0), -1);
            assert.equal(LRC.findActiveWordIndex(parsed.lines[0], NaN), -1);

            const out = LRC.generateEnhancedLrc({
                lines: parsed.lines.concat([{ text: 'Plain line', time: 5.0, words: null }]),
                meta: parsed.meta,
                duration: 25,
            });
            assert.includes(out, '[00:01.00]<00:01.00>Last <00:01.40>night <00:01.90>dream');
            assert.includes(out, '[00:05.00]Plain line');
        });

        it('emits clear-line timestamps when emitEndClearLines is enabled and gap > 0.5s', function () {
            const out = LRC.generateLrc({
                meta: { title: 'T', artist: 'A', by: 'Maker' },
                duration: 30,
                emitEndClearLines: true,
                lines: [
                    { text: 'Line 1', time: 1.0, endTime: 3.0 },
                    { text: 'Line 2', time: 8.0, endTime: 9.8 },
                    { text: 'Line 3', time: 10.0, endTime: 12.0 },
                ],
            });
            assert.includes(out, '[by:Maker]');
            assert.includes(out, '[00:01.00]Line 1\n[00:03.00]\n[00:08.00]Line 2\n[00:10.00]Line 3\n[00:12.00]\n');
        });

        it('finds active indices for single lines, final lines, invalid times, and dual-language paired timestamps', function () {
            const lines = [
                { text: 'JP 1', time: 2.0 },
                { text: 'EN 1', time: 2.0 },
                { text: 'JP 2', time: 8.0 },
                { text: 'EN 2', time: 8.0 },
            ];
            assert.equal(LRC.findActiveLineIndex(lines, NaN), -1);
            assert.deepEqual(LRC.findActiveLineIndices(lines, 1.0), []);
            assert.deepEqual(LRC.findActiveLineIndices(lines, 4.0), [0, 1]);
            assert.deepEqual(LRC.findActiveLineIndices(lines, 99.0), [2, 3]);
        });
    });

    describe('Domain › Reconciliation, Cleanup & Filenames', function () {
        it('reconciles edits via LCS while preserving timestamps, endTimes, and words', function () {
            const old = [
                { text: 'Verse', time: 1.0, endTime: 3.0, words: [{ text: 'Verse', time: 1.0 }] },
                { text: 'Typo', time: 4.0, endTime: null, words: null },
                { text: 'Chorus', time: 8.0, endTime: 11.0, words: null },
            ];
            const next = LRC.reconcileLyrics(old, 'Intro\nVerse\nFixed\nChorus');
            assert.equal(next.length, 4);
            assert.equal(next[0].time, null);
            assert.equal(next[1].time, 1.0);
            assert.equal(next[1].endTime, 3.0);
            assert.equal(next[1].words[0].time, 1.0);
            assert.equal(next[2].time, null);
            assert.equal(next[3].time, 8.0);

            assert.deepEqual(LRC.reconcileLyrics(old, ''), []);
        });

        it('uses linear greedy fallback in reconcileLyrics when n*m > 1,000,000', function () {
            const oldLines = [];
            const newTexts = [];
            for (let i = 0; i < 1100; i++) {
                oldLines.push({ text: 'Line ' + i, time: i * 0.5, endTime: null, words: null });
                newTexts.push(i === 500 ? 'Edited 500' : 'Line ' + i);
            }
            const res = LRC.reconcileLyrics(oldLines, newTexts.join('\n'));
            assert.equal(res.length, 1100);
            assert.equal(res[0].time, 0);
            assert.equal(res[499].time, 499 * 0.5);
            assert.equal(res[500].time, null);
            assert.equal(res[501].time, 501 * 0.5);
        });

        it('cleans blank lines and [Section] headers independently', function () {
            const sample = '[Intro]\nLine 1\n\n[Chorus]\nLine 2\n';
            assert.equal(LRC.cleanLyricsText(sample, { removeSectionHeaders: true }), 'Line 1\n\nLine 2\n');
            assert.equal(
                LRC.cleanLyricsText(sample, { removeBlankLines: true, removeSectionHeaders: true }),
                'Line 1\nLine 2'
            );
        });

        it('sanitizes illegal filename characters and extracts Artist - Title from filenames', function () {
            assert.equal(LRC.sanitizeFilename('Track: <1> / "Best"? *'), 'Track 1 Best');
            assert.equal(LRC.sanitizeFilename('   ...   '), 'lyrics');
            assert.deepEqual(LRC.parseMetadataFromFilename(''), { artist: '', title: '' });
            assert.deepEqual(LRC.parseMetadataFromFilename("07. Queen - Don't Stop Me Now.flac"), {
                artist: 'Queen',
                title: "Don't Stop Me Now",
            });
            assert.deepEqual(LRC.parseMetadataFromFilename('Instrumental Demo.wav'), {
                artist: '',
                title: 'Instrumental Demo',
            });
        });
    });

    describe('Domain › SyncStrategies (All 5 Pure Methods)', function () {
        it('handles empty line arrays, before_previous rejection, and standard/dual applyLineSync', function () {
            const opts = { wordByWord: false, dualLanguage: true, holdToSync: false, autoClearLaterOnResync: true };
            assert.equal(
                SyncStrategies.applyLineSync({ lines: [], lrc: LRC, options: opts, index: 0, currentTime: 1, timeOffset: 0 }).reason,
                'empty'
            );

            const lines = [
                { text: 'Primary 1', time: null, endTime: null, words: null },
                { text: 'Sub 1', time: null, endTime: null, words: null },
                { text: 'Primary 2', time: 10.0, endTime: null, words: null },
            ];
            const res = SyncStrategies.applyLineSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                index: 0,
                currentTime: 2.15,
                timeOffset: 0.15,
                maxDuration: 60,
            });
            assert.equal(res.ok, true);
            assert.equal(res.dualPaired, true);
            assert.equal(res.nextSelected, 2);
            assert.equal(lines[0].time, 2);
            assert.equal(lines[1].time, 2);

            const rej = SyncStrategies.applyLineSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                index: 2,
                currentTime: 1.0,
                timeOffset: 0.15,
                maxDuration: 60,
            });
            assert.equal(rej.ok, false);
            assert.equal(rej.reason, 'before_previous');
        });

        it('handles applyWordSync across words, before_previous on word 0, and empty-line fallback', function () {
            const opts = { wordByWord: true, dualLanguage: false, holdToSync: false, autoClearLaterOnResync: true };
            assert.equal(
                SyncStrategies.applyWordSync({ lines: [], lrc: LRC, options: opts, selectedIndex: 0, selectedWordIndex: 0, currentTime: 1, timeOffset: 0 }).reason,
                'empty'
            );

            const lines = [
                { text: 'One two', time: null, endTime: null, words: null },
                { text: '', time: null, endTime: null, words: null },
                { text: 'Three', time: null, endTime: null, words: null },
            ];

            const w0 = SyncStrategies.applyWordSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                selectedIndex: 0,
                selectedWordIndex: 0,
                currentTime: 1.15,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(w0.ok, true);
            assert.equal(lines[0].time, 1);
            assert.equal(lines[0].words[0].time, 1);
            assert.equal(w0.nextWordIndex, 1);

            const w1 = SyncStrategies.applyWordSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                selectedIndex: 0,
                selectedWordIndex: 1,
                currentTime: 2.15,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(w1.scrolled, true);
            assert.equal(w1.nextSelected, 1);

            // Empty line falls back to applyLineSync
            const blankRes = SyncStrategies.applyWordSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                selectedIndex: 1,
                selectedWordIndex: 0,
                currentTime: 3.15,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(blankRes.ok, true);
            assert.equal(lines[1].time, 3);

            // revertWordsToFirstWord sets line.time to words[0].time (or first timed word) and clears words
            lines[0].time = 0.5;
            lines[0].words[0].time = 1.25;
            lines[0].words[1].time = 2.5;
            lines[2].words = [{ text: 'Three', time: null }, { text: 'four', time: 5.75 }];
            assert.equal(SyncStrategies.revertWordsToFirstWord(lines), true);
            assert.equal(lines[0].time, 1.25, 'Reverted line 0 timestamp to first word');
            assert.equal(lines[0].words, null);
            assert.equal(lines[2].time, 5.75, 'Reverted line 2 to first timed word');
            assert.equal(lines[2].words, null);
            assert.equal(SyncStrategies.revertWordsToFirstWord(lines), false, 'Idempotent when no words arrays');

            // Word 0 earlier than previous line fails
            const badW = SyncStrategies.applyWordSync({
                lines: lines,
                lrc: LRC,
                options: opts,
                selectedIndex: 2,
                selectedWordIndex: 0,
                currentTime: 1.0,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(badW.ok, false);
            assert.equal(badW.reason, 'before_previous');
        });

        it('handles applyHoldStart, applyHoldEnd (with Dual-Language), and applyBatchShift', function () {
            const opts = { wordByWord: false, dualLanguage: true, holdToSync: true, autoClearLaterOnResync: true };
            assert.equal(
                SyncStrategies.applyHoldStart({ lines: [], lrc: LRC, options: opts, index: 0, currentTime: 1, timeOffset: 0 }).reason,
                'empty'
            );
            assert.equal(
                SyncStrategies.applyHoldEnd({ lines: [], lrc: LRC, options: opts, holdingLineIndex: -1, currentTime: 2, timeOffset: 0 }).ok,
                false
            );

            const lines = [
                { text: 'Orig', time: null, endTime: null, words: [{ text: 'Orig', time: 2.0 }] },
                { text: 'Trans', time: null, endTime: null, words: null },
                { text: 'Next', time: null, endTime: null, words: null },
            ];
            const hs = SyncStrategies.applyHoldStart({
                lines: lines,
                lrc: LRC,
                options: opts,
                index: 0,
                currentTime: 2.15,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(hs.ok, true);
            assert.equal(hs.dualPaired, true);

            const he = SyncStrategies.applyHoldEnd({
                lines: lines,
                lrc: LRC,
                options: opts,
                holdingLineIndex: 0,
                currentTime: 5.15,
                timeOffset: 0.15,
                maxDuration: 30,
            });
            assert.equal(he.ok, true);
            assert.equal(lines[0].endTime, 5);
            assert.equal(lines[1].endTime, 5);
            assert.equal(he.nextSelected, 2);

            SyncStrategies.applyBatchShift(lines, 1.5, 30, LRC);
            assert.equal(lines[0].time, 3.5);
            assert.equal(lines[0].endTime, 6.5);
            assert.equal(lines[0].words[0].time, 3.5);
        });
    });

    describe('Domain › FormatRegistry', function () {
        it('exports .lrc, .elrc, .srt, .vtt, .txt and merges dual-language cues in subtitles', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            assert.equal(formats.listExporters().length, 5);
            assert.equal(formats.getExporter('missing'), null);

            const payload = {
                meta: { title: 'My: Song', artist: 'Band' },
                duration: 20,
                lines: [
                    { text: 'Orig 1', time: 1.0, endTime: 4.5, words: [{ text: 'Orig', time: 1.0 }, { text: '1', time: 2.0 }] },
                    { text: 'Trans 1', time: 1.0, endTime: 4.5, words: null },
                    { text: '', time: 5.0, endTime: null, words: null },
                    { text: 'Line 2', time: 9.0, endTime: null, words: null },
                ],
            };

            const lrcRes = formats.serialize('lrc', payload);
            assert.equal(lrcRes.filename, 'My Song.lrc');
            assert.includes(lrcRes.content, '[00:01.00]Orig 1');

            const elrc = formats.serialize('elrc', payload);
            assert.includes(elrc.content, '[00:01.00]<00:01.00>Orig <00:02.00>1');

            const srt = formats.serialize('srt', payload);
            assert.equal(srt.filename, 'My Song.srt');
            assert.includes(srt.content, '1\n00:00:01,000 --> 00:00:04,500\nOrig 1\nTrans 1');
            assert.includes(srt.content, '2\n00:00:09,000 --> 00:00:14,000\nLine 2');

            const vtt = formats.serialize('vtt', payload);
            assert.ok(vtt.content.startsWith('WEBVTT\n\n'));
            assert.includes(vtt.content, '00:00:01.000 --> 00:00:04.500\nOrig 1\nTrans 1');

            const txt = formats.serialize('txt', payload);
            assert.equal(txt.filename, 'My Song.txt');
            assert.equal(txt.content, 'Orig 1\nTrans 1\n\nLine 2\n');
        });

        it('imports BOM-prefixed WebVTT and SRT files, stripping HTML tags, and returns null for plain text', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            const vtt = '\uFEFFWEBVTT\r\n\r\n00:00:01.200 --> 00:00:04.000\r\n<i>Hello</i> <b>world</b>\r\n';
            const parsed = formats.parseText(vtt, 'test.vtt');
            assert.equal(parsed.formatId, 'subtitles');
            assert.equal(parsed.result.lines.length, 1);
            assert.equal(parsed.result.lines[0].text, 'Hello world');
            assert.approx(parsed.result.lines[0].time, 1.2);
            assert.approx(parsed.result.lines[0].endTime, 4.0);

            assert.equal(formats.parseText('Plain lyrics without timestamps', 'notes.txt'), null);
        });

        it('supports registering custom exporters & importers and validates inputs', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });
            formats.registerExporter({
                id: 'json',
                extension: 'json',
                serialize: function (p) { return JSON.stringify(p.lines); },
            });
            const res = formats.serialize('json', { meta: { title: 'X' }, lines: [{ text: 'Hi', time: 1 }] });
            assert.equal(res.filename, 'X.json');
            assert.equal(res.content, '[{"text":"Hi","time":1}]');

            assert.throws(function () { formats.registerExporter({}); });
            assert.throws(function () { formats.registerImporter({}); });
            assert.throws(function () { formats.serialize('unknown_fmt', {}); });
        });
    });
})(window);
