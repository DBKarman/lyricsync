(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeMatrix;
    const it = TF.it;
    const assert = TF.assert;

    const Core = global.Lyricsync.Core;
    const Domain = global.Lyricsync.Domain;
    const LRC = Domain.LRC;
    const SyncStrategies = Domain.SyncStrategies;

    describe('Matrix › Exhaustive Mode x Format x Round-Trip Matrix', function () {
        const MODE_CONFIGS = [
            { name: 'Standard', wordByWord: false, dualLanguage: false, holdToSync: false, autoClear: true },
            { name: 'SafeReSync', wordByWord: false, dualLanguage: false, holdToSync: false, autoClear: false },
            { name: 'WordByWord', wordByWord: true, dualLanguage: false, holdToSync: false, autoClear: true },
            { name: 'DualLanguage', wordByWord: false, dualLanguage: true, holdToSync: false, autoClear: true },
            { name: 'HoldToSync', wordByWord: false, dualLanguage: false, holdToSync: true, autoClear: true },
            { name: 'Word+Dual', wordByWord: true, dualLanguage: true, holdToSync: false, autoClear: true },
            { name: 'Hold+Dual', wordByWord: false, dualLanguage: true, holdToSync: true, autoClear: true },
        ];

        const EXPORT_FORMATS = ['lrc', 'elrc', 'srt', 'vtt', 'txt'];

        it('exports & re-imports cleanly across all 7 valid sync mode combinations x 5 formats (35 cells)', function () {
            const formats = Domain.createFormatRegistry({ lrc: LRC });

            MODE_CONFIGS.forEach(function (cfg) {
                const store = Core.createStore({ lrc: LRC, strategies: SyncStrategies });
                store.setMeta({ title: 'Matrix ' + cfg.name, artist: 'Band & Co', album: 'Album' });
                store.setRawLyrics('Rock & Roll <live>\nTranslation one\nSecond verse --> go\nTranslation two');
                store.reconcileFromRawLyrics();

                store.setOption('autoClearLaterOnResync', cfg.autoClear);
                store.setOption('dualLanguage', cfg.dualLanguage);
                if (cfg.wordByWord) store.setOption('wordByWord', true);
                if (cfg.holdToSync) store.setOption('holdToSync', true);

                // Sync every line using the active mode's real sync strategy
                if (cfg.wordByWord) {
                    const times = cfg.dualLanguage
                        ? [1.15, 1.45, 1.75, 2.05, 6.15, 6.55, 6.95, 7.35]
                        : [1.15, 1.45, 1.75, 2.05, 3.15, 3.55, 6.15, 6.55, 6.95, 7.35, 9.15, 9.55];
                    for (let i = 0; i < times.length; i++) {
                        store.syncWord(times[i], 30);
                    }
                } else if (cfg.holdToSync) {
                    const pairs = cfg.dualLanguage
                        ? [
                              [0, 1.15, 3.65],
                              [2, 6.15, 8.65],
                          ]
                        : [
                              [0, 1.15, 2.65],
                              [1, 3.15, 4.65],
                              [2, 6.15, 7.65],
                              [3, 8.15, 9.65],
                          ];
                    pairs.forEach(function (p) {
                        store.beginHoldSync(p[0], p[1], 30);
                        store.endHoldSync(p[2], 30);
                    });
                } else {
                    const stamps = cfg.dualLanguage
                        ? [
                              [0, 1.15],
                              [2, 6.15],
                          ]
                        : [
                              [0, 1.15],
                              [1, 3.15],
                              [2, 6.15],
                              [3, 8.15],
                          ];
                    stamps.forEach(function (s) {
                        store.syncLine(s[0], s[1], 30);
                    });
                }

                assert.equal(store.getValidation().valid, true, cfg.name + ' must validate cleanly');
                const st = store.getState();

                EXPORT_FORMATS.forEach(function (fmtId) {
                    const out = formats.serialize(fmtId, {
                        lines: st.lines,
                        meta: st.meta,
                        duration: 30,
                        emitEndClearLines: cfg.holdToSync,
                    });
                    assert.ok(out && out.content.length > 0, cfg.name + ' x ' + fmtId + ' non-empty');

                    if (fmtId === 'lrc') {
                        assert.notIncludes(out.content, '<00:', cfg.name + ' standard .lrc omits word tags');
                        const parsed = formats.parseText(out.content, out.filename);
                        assert.equal(parsed.formatId, 'lrc');
                        assert.ok(parsed.result.lines.length >= 4);
                    } else if (fmtId === 'elrc') {
                        if (cfg.wordByWord) {
                            assert.includes(out.content, '<00:01.00>', cfg.name + ' elrc preserves word tags');
                        }
                        const parsed = formats.parseText(out.content, out.filename);
                        assert.equal(parsed.formatId, 'lrc');
                        if (cfg.wordByWord) {
                            assert.equal(LRC.hasWordTimings(parsed.result.lines), true, cfg.name + ' elrc round-trip keeps words');
                        }
                    } else if (fmtId === 'srt') {
                        assert.notIncludes(out.content, '<00:', cfg.name + ' srt has no LRC word tags');
                        assert.notIncludes(out.content, 'Second verse --> go', cfg.name + ' srt neutralizes --> inside cue text');
                        const parsed = formats.parseText(out.content, out.filename);
                        assert.equal(parsed.formatId, 'subtitles');
                        assert.equal(parsed.result.lines.length, 4, cfg.name + ' srt round-trips all 4 text lines');
                        if (cfg.dualLanguage) {
                            assert.equal(parsed.result.lines[0].time, parsed.result.lines[1].time, cfg.name + ' srt preserves dual pairing');
                        }
                    } else if (fmtId === 'vtt') {
                        assert.includes(out.content, 'WEBVTT');
                        const parsed = formats.parseText(out.content, out.filename);
                        assert.equal(parsed.formatId, 'subtitles');
                        assert.equal(parsed.result.lines.length, 4, cfg.name + ' vtt round-trips all 4 text lines');
                        assert.equal(parsed.result.lines[0].text, 'Rock & Roll <live>', cfg.name + ' vtt lossless unescape');
                        assert.equal(parsed.result.lines[2].text, 'Second verse --> go', cfg.name + ' vtt lossless --> unescape');
                    } else if (fmtId === 'txt') {
                        assert.equal(out.content.trim().split('\n').length, 4);
                    }
                });
            });
        });
    });
})(window);
