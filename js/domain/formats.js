(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Domain = Lyricsync.Domain || {};

    function escapeVttText(text) {
        return String(text || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/-->/g, '--&gt;');
    }

    function sanitizeSrtText(text) {
        return String(text || '')
            .replace(/-->/g, '->')
            .replace(/\n{2,}/g, '\n');
    }

    function unescapeSubtitleEntities(text) {
        return String(text || '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
    }

    /**
     * Build non-overlapping, duration-clamped subtitle cues from lines.
     * Merges consecutive lines with identical timestamps (Dual-Language pairs) into
     * stacked 2-line cues and uses blank instrumental lines as end boundaries.
     */
    function buildSubtitleCues(lines, duration) {
        const cues = [];
        const synced = lines.filter(function (l) {
            return typeof l.time === 'number' && Number.isFinite(l.time);
        });
        const hasDuration = typeof duration === 'number' && Number.isFinite(duration) && duration > 0;

        for (let i = 0; i < synced.length; i++) {
            const line = synced[i];
            const text = (line.text || '').trim();
            if (!text) continue; // Blank instrumental line acts as end boundary for previous cue

            const start = line.time;
            const textParts = [text];
            let explicitEnd = typeof line.endTime === 'number' && line.endTime > start ? line.endTime : null;

            // Merge paired lines with identical timestamp (dual-language)
            while (
                i + 1 < synced.length &&
                Math.abs(synced[i + 1].time - start) < 0.005 &&
                (synced[i + 1].text || '').trim()
            ) {
                i++;
                textParts.push(synced[i].text.trim());
                if (typeof synced[i].endTime === 'number' && synced[i].endTime > start) {
                    explicitEnd = Math.max(explicitEnd || 0, synced[i].endTime);
                }
            }

            const nextBoundary =
                i + 1 < synced.length && synced[i + 1].time > start ? synced[i + 1].time : null;

            let end;
            if (explicitEnd !== null) {
                end = explicitEnd;
                // Clamp explicit end time so cues never overlap the next cue or instrumental clear marker
                if (nextBoundary !== null && end > nextBoundary) {
                    end = nextBoundary;
                }
                if (hasDuration && duration > start && end > duration) {
                    end = duration;
                }
            } else if (nextBoundary !== null) {
                end = nextBoundary;
            } else if (hasDuration && duration > start) {
                end = Math.min(start + 5, duration);
            } else {
                end = start + 4;
            }

            if (end <= start) end = nextBoundary !== null ? nextBoundary : start + 0.5;
            cues.push({ start: start, end: end, text: textParts.join('\n') });
        }
        return cues;
    }

    /**
     * Parse SRT or WebVTT text into Lyricsync lines with start & end times.
     */
    function parseSubtitleFile(text, lrc) {
        const blocks = String(text || '')
            .replace(/^\uFEFF/, '')
            .replace(/\r\n?/g, '\n')
            .replace(/^WEBVTT[^\n]*\n*/i, '')
            .split(/\n{2,}/);

        const lines = [];
        const arrowRegex = /^(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/;

        for (let i = 0; i < blocks.length; i++) {
            const blockLines = blocks[i]
                .split('\n')
                .map(function (s) {
                    return s.trim();
                })
                .filter(Boolean);
            if (blockLines.length === 0) continue;

            let timeLineIdx = -1;
            let match = null;
            for (let j = 0; j < Math.min(2, blockLines.length); j++) {
                const m = arrowRegex.exec(blockLines[j]);
                if (m) {
                    timeLineIdx = j;
                    match = m;
                    break;
                }
            }
            if (!match) continue;

            const start = lrc.parseSubtitleTime(match[1]);
            const end = lrc.parseSubtitleTime(match[2]);
            if (start === null) continue;

            const textLines = blockLines.slice(timeLineIdx + 1);
            for (let k = 0; k < textLines.length; k++) {
                lines.push({
                    text: unescapeSubtitleEntities(textLines[k].replace(/<[^>]+>/g, '')),
                    time: start,
                    endTime: end,
                    words: null,
                });
            }
        }

        return {
            meta: { title: '', artist: '', album: '', by: '', offset: 0 },
            lines: lines,
        };
    }

    /**
     * Pluggable Importer & Exporter Registry.
     * Built-in exporters: .lrc, Enhanced .lrc (word-by-word), .srt, .vtt, .txt.
     * Built-in importers: .lrc (standard & enhanced), .srt, .vtt.
     */
    function createFormatRegistry(deps) {
        const lrc = (deps && deps.lrc) || Lyricsync.Domain.LRC;
        const exporters = Object.create(null);
        const importers = [];

        function registerExporter(format) {
            if (!format || !format.id || typeof format.serialize !== 'function') {
                throw new Error('Exporter must provide id and serialize().');
            }
            exporters[format.id] = format;
            return format;
        }

        function registerImporter(importer) {
            if (!importer || !importer.id || typeof importer.parse !== 'function') {
                throw new Error('Importer must provide id and parse().');
            }
            importers.push(importer);
            return importer;
        }

        function getExporter(id) {
            return exporters[id] || null;
        }

        function listExporters() {
            return Object.keys(exporters).map(function (id) {
                return exporters[id];
            });
        }

        function serialize(id, payload) {
            const exporter = getExporter(id);
            if (!exporter) {
                throw new Error('Unknown export format: ' + id);
            }
            const baseName = lrc.sanitizeFilename(payload.meta && payload.meta.title);
            return {
                content: exporter.serialize(payload),
                extension: exporter.extension,
                mimeType: exporter.mimeType || 'text/plain;charset=utf-8',
                filename: baseName + (exporter.filenameSuffix || '') + '.' + exporter.extension,
            };
        }

        function parseText(text, filename) {
            for (let i = 0; i < importers.length; i++) {
                const imp = importers[i];
                if (typeof imp.canParse === 'function' && imp.canParse(text, filename)) {
                    return {
                        formatId: imp.id,
                        result: imp.parse(text, filename),
                    };
                }
            }
            return null;
        }

        // 1. Standard LRC
        registerExporter({
            id: 'lrc',
            label: 'Standard LRC (.lrc)',
            extension: 'lrc',
            mimeType: 'text/plain;charset=utf-8',
            requiresSync: true,
            serialize: function (payload) {
                return lrc.generateLrc(payload);
            },
        });

        // 2. Enhanced LRC (Word-by-Word)
        registerExporter({
            id: 'elrc',
            label: 'Enhanced LRC - Word-by-Word (.lrc)',
            extension: 'lrc',
            mimeType: 'text/plain;charset=utf-8',
            requiresSync: true,
            serialize: function (payload) {
                return lrc.generateEnhancedLrc(payload);
            },
        });

        // 3. SubRip Subtitles (.srt)
        registerExporter({
            id: 'srt',
            label: 'SubRip Subtitles (.srt)',
            extension: 'srt',
            mimeType: 'application/x-subrip;charset=utf-8',
            requiresSync: true,
            serialize: function (payload) {
                const cues = buildSubtitleCues(payload.lines || [], payload.duration);
                return (
                    cues
                        .map(function (cue, idx) {
                            return (
                                String(idx + 1) +
                                '\n' +
                                lrc.formatSrtTime(cue.start) +
                                ' --> ' +
                                lrc.formatSrtTime(cue.end) +
                                '\n' +
                                sanitizeSrtText(cue.text)
                            );
                        })
                        .join('\n\n') + '\n'
                );
            },
        });

        // 4. WebVTT Captions (.vtt)
        registerExporter({
            id: 'vtt',
            label: 'WebVTT Captions (.vtt)',
            extension: 'vtt',
            mimeType: 'text/vtt;charset=utf-8',
            requiresSync: true,
            serialize: function (payload) {
                const cues = buildSubtitleCues(payload.lines || [], payload.duration);
                const body = cues
                    .map(function (cue) {
                        return (
                            lrc.formatVttTime(cue.start) +
                            ' --> ' +
                            lrc.formatVttTime(cue.end) +
                            '\n' +
                            escapeVttText(cue.text)
                        );
                    })
                    .join('\n\n');
                return 'WEBVTT\n\n' + body + '\n';
            },
        });

        // 5. Plain Lyrics (.txt)
        registerExporter({
            id: 'txt',
            label: 'Plain Lyrics (.txt)',
            extension: 'txt',
            mimeType: 'text/plain;charset=utf-8',
            requiresSync: false,
            serialize: function (payload) {
                return (
                    (payload.lines || [])
                        .map(function (l) {
                            return l.text || '';
                        })
                        .join('\n') + '\n'
                );
            },
        });

        // Importers
        registerImporter({
            id: 'lrc',
            canParse: function (text, filename) {
                return Boolean(lrc.hasLrcTimestamps(text) || /\.lrc$/i.test(filename || ''));
            },
            parse: function (text) {
                return lrc.parseLrc(text);
            },
        });

        registerImporter({
            id: 'subtitles',
            canParse: function (text, filename) {
                return (
                    /\.(srt|vtt)$/i.test(filename || '') ||
                    /\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}\s*-->\s*\d{1,2}:\d{2}/.test(text || '')
                );
            },
            parse: function (text) {
                return parseSubtitleFile(text, lrc);
            },
        });

        return {
            registerExporter: registerExporter,
            registerImporter: registerImporter,
            getExporter: getExporter,
            listExporters: listExporters,
            serialize: serialize,
            parseText: parseText,
        };
    }

    Lyricsync.Domain.createFormatRegistry = createFormatRegistry;
})(window);
