(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Controllers = Lyricsync.Controllers || {};

    /**
     * Application workflow controller:
     * Owns step validation & transitions, audio upload orchestration, batch shift, and format export.
     */
    function createWorkflowController(deps) {
        const store = deps.store;
        const audio = deps.audio;
        const formats = deps.formats;
        const waveformService = deps.waveformService;
        const download = deps.download;
        const notifications = deps.notifications;
        const modal = deps.modal;
        const views = deps.views;

        let hasShownMetadataNotice = false;
        let hasShownSyncHint = false;

        function requestStep(stepNumber) {
            if (views.syncTable) views.syncTable.commitActiveInput();

            if (stepNumber === 5) {
                if (store.getState().step === 1) store.reconcileFromRawLyrics();
                store.setStep(5);
                return true;
            }

            if (stepNumber >= 2 && !store.hasLyrics()) {
                notifications.warn('Please enter lyrics first.', 3500);
                if (store.getState().step !== 1) store.setStep(1);
                if (views.lyrics) views.lyrics.focus();
                return false;
            }

            if (stepNumber >= 3 && !store.hasAudio()) {
                notifications.warn('Please upload an audio file first.', 3500);
                if (store.getState().step !== 2) requestStep(2);
                return false;
            }

            if (stepNumber === 4 && !store.hasRequiredSongInfo()) {
                notifications.warn('Please enter both the Song Name and Artist Name in Song Info.', 4000);
                if (store.getState().step !== 3) requestStep(3);
                if (views.songInfo) views.songInfo.highlightMissingRequired();
                return false;
            }

            const prevStep = store.getState().step;
            if (prevStep === 1 || stepNumber === 4) {
                store.reconcileFromRawLyrics();
            }

            store.setStep(stepNumber);

            if (stepNumber === 3 && !hasShownMetadataNotice && store.hasAudio()) {
                const meta = store.getState().meta;
                if (meta.title.trim() || meta.artist.trim()) {
                    hasShownMetadataNotice = true;
                    notifications.info("Some fields have been automatically filled in from the song's metadata.", 4500);
                }
            }

            if (stepNumber === 4 && !hasShownSyncHint) {
                hasShownSyncHint = true;
                setTimeout(function () {
                    if (store.getState().step === 4) {
                        notifications.info(
                            "Hint: Press P/Shift to sync lines\nPress HELP or click 'More ▾' for extra tools",
                            5000
                        );
                    }
                }, 800);
            }

            return true;
        }

        function handleAudioFileUpload(file) {
            waveformService.clear();
            if (views.waveform) views.waveform.setPeaks(null);

            audio
                .loadFile(file)
                .then(function (result) {
                    store.setAudioFile(result.file);
                    store.fillEmptyMeta(result.metadata, result.metadata.source);
                    audio.updateMediaSessionMetadata(store.getState().meta);

                    if (views.upload) {
                        if (result.metadata.syncedLyrics && result.metadata.syncedLyrics.length > 0) {
                            views.upload.offerEmbeddedLyrics({
                                type: 'synced',
                                lines: result.metadata.syncedLyrics,
                            });
                        } else if (result.metadata.lyrics) {
                            views.upload.offerEmbeddedLyrics({
                                type: 'plain',
                                text: result.metadata.lyrics,
                            });
                        } else {
                            views.upload.offerEmbeddedLyrics(null);
                        }
                    }

                    if (views.nav) views.nav.blipStep(3);

                    if (result.file && result.file.size > 120 * 1024 * 1024) {
                        notifications.info(
                            'Audio loaded (waveform preview is skipped for files larger than 120 MB to save memory).',
                            4000
                        );
                    } else {
                        if (views.waveform && typeof views.waveform.setLoading === 'function') {
                            views.waveform.setLoading(true);
                        }
                        waveformService.decodeFile(result.file, 480).then(function (peaks) {
                            if (views.waveform) {
                                if (peaks) views.waveform.setPeaks(peaks);
                                else if (typeof views.waveform.setLoading === 'function') views.waveform.setLoading(false);
                            }
                        });
                    }
                })
                .catch(function (err) {
                    notifications.warn(err && err.message ? err.message : 'Failed to load audio file.', 4500);
                });
        }

        function importEmbeddedLyrics(payload) {
            if (payload.type === 'synced' && payload.lines) {
                store.importParsedLrc({ meta: {}, lines: payload.lines });
                notifications.info('Imported ' + payload.lines.length + ' synced lyrics from audio tags.', 3500);
            } else if (payload.text) {
                const parsed = formats.parseText(payload.text, '');
                if (parsed && parsed.result && parsed.result.lines.length > 0) {
                    store.importParsedLrc(parsed.result);
                    notifications.info('Imported synced lyrics from audio tags.', 3500);
                } else {
                    store.setRawLyrics(payload.text, 'import');
                    notifications.info('Loaded lyrics from audio tags.', 3000);
                }
            }
        }

        function applyBatchShift(deltaSeconds) {
            if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) return;
            const changed = store.shiftAllTimestamps(deltaSeconds, audio.getDuration());
            if (changed) {
                const sign = deltaSeconds > 0 ? '+' : '';
                notifications.info('Shifted all timestamps by ' + sign + deltaSeconds.toFixed(2) + 's.', 2400);
            } else {
                notifications.warn('No synced timestamps to shift yet.', 2500);
            }
        }

        function exportFormat(formatId) {
            if (views.syncTable) views.syncTable.commitActiveInput();
            const st = store.getState();
            const exporter = formats.getExporter(formatId);
            if (!exporter) return;

            if (exporter.requiresSync) {
                if (!st.meta.title.trim()) {
                    notifications.warn('Please enter the song name inside the "Song Info" tab.', 4000);
                    if (views.nav) views.nav.blipStep(3);
                    return;
                }
                if (!st.meta.artist.trim()) {
                    notifications.warn('Please enter the artist name inside the "Song Info" tab.', 4000);
                    if (views.nav) views.nav.blipStep(3);
                    return;
                }

                const validation = store.getValidation();
                if (validation.unsyncedCount > 0) {
                    const firstUnsynced = st.lines.findIndex(function (l) {
                        return typeof l.time !== 'number';
                    });
                    if (firstUnsynced !== -1) store.selectLine(firstUnsynced, { scroll: true });
                    notifications.warn(
                        'Not all lines have been synced (' + validation.unsyncedCount + ' remaining).',
                        4500
                    );
                    return;
                }

                if (validation.outOfOrderIndices.length > 0) {
                    const firstBad = validation.outOfOrderIndices[0];
                    store.selectLine(firstBad, { scroll: true });
                    notifications.warn(
                        'Line ' + (firstBad + 1) + ' has a timestamp earlier than the previous line.',
                        4500
                    );
                    return;
                }
            }

            const serialized = formats.serialize(formatId, {
                lines: st.lines,
                meta: st.meta,
                duration: audio.getDuration(),
                emitEndClearLines: st.options.holdToSync,
            });

            download.downloadTextFile(serialized.filename, serialized.content, serialized.mimeType);
            store.markSaved();

            const lrcMod = deps.lrc || (Lyricsync.Domain && Lyricsync.Domain.LRC);
            if (formatId === 'elrc' && lrcMod && !lrcMod.hasWordTimings(st.lines)) {
                notifications.info(
                    'Generated ' +
                        serialized.filename +
                        ' (no word timings yet - exported standard line timings).',
                    4200
                );
            } else {
                notifications.info('Generated ' + serialized.filename, 3500);
            }

            if (serialized.extension === 'lrc' && download.detectFirefoxMobile()) {
                modal.open(
                    'Firefox Mobile Notice',
                    'Firefox Mobile may automatically rename .lrc downloads to .txt.\n\nIf that happens, rename the extension back from .txt to .lrc.'
                );
            }
        }

        return {
            requestStep: requestStep,
            handleAudioFileUpload: handleAudioFileUpload,
            importEmbeddedLyrics: importEmbeddedLyrics,
            applyBatchShift: applyBatchShift,
            exportFormat: exportFormat,
        };
    }

    Lyricsync.Controllers.createWorkflowController = createWorkflowController;
})(window);
