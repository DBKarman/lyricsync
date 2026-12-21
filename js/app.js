(function (global) {
    'use strict';

    const Lyricsync = global.Lyricsync;
    const BASE_TITLE = 'Lyricsync - Free .LRC Lyrics Generator & Sync Editor';

    function byId(id) {
        return document.getElementById(id);
    }

    function registerServiceWorker() {
        if (
            'serviceWorker' in navigator &&
            (global.location.protocol === 'https:' || global.location.protocol === 'http:')
        ) {
            navigator.serviceWorker.register('./sw.js').catch(function () {});
        }
    }

    /**
     * Thin composition root: instantiates services, store, workflow controller, commands, and views.
     */
    function bootstrapApp() {
        registerServiceWorker();

        const LRC = Lyricsync.Domain.LRC;
        const Download = Lyricsync.Services.Download;

        const debug = Lyricsync.Core.createDebugTracer();
        const formats = Lyricsync.Domain.createFormatRegistry({ lrc: LRC });
        const store = Lyricsync.Core.createStore({ lrc: LRC, strategies: Lyricsync.Domain.SyncStrategies });
        const waveformService = Lyricsync.Services.Waveform.createWaveformService();
        const draftStorage = Lyricsync.Services.createDraftStorageService();

        // Restore lightweight user preferences (zero cookies, 100% local)
        const savedPrefs = draftStorage.loadPreferences() || {};
        if (typeof savedPrefs.timeOffset === 'number') store.setTimeOffset(savedPrefs.timeOffset);
        if (typeof savedPrefs.showWaveform === 'boolean') store.setOption('showWaveform', savedPrefs.showWaveform);
        if (typeof savedPrefs.autoClearLaterOnResync === 'boolean') {
            store.setOption('autoClearLaterOnResync', savedPrefs.autoClearLaterOnResync);
        }
        if (typeof savedPrefs.autoFollowPlayback === 'boolean') {
            store.setOption('autoFollowPlayback', savedPrefs.autoFollowPlayback);
        }

        function persistPrefs(extra) {
            const st = store.getState();
            const merged = Object.assign({}, draftStorage.loadPreferences() || {}, extra || {}, {
                timeOffset: st.timeOffset,
                showWaveform: st.options.showWaveform,
                autoClearLaterOnResync: st.options.autoClearLaterOnResync,
                autoFollowPlayback: st.options.autoFollowPlayback,
            });
            draftStorage.savePreferences(merged);
        }
        const audio = Lyricsync.Services.createAudioService(byId('audioPlayback'), {
            lrc: LRC,
            tagReader: Lyricsync.Services.TagReader,
        });

        const notifications = Lyricsync.UI.createNotificationService(byId('WarningBox'));
        const autoSyncService = Lyricsync.Services.AutoSync.createAutoSyncService({
            aligner: Lyricsync.Domain.Aligner,
            vocalIsolator: Lyricsync.Domain.VocalIsolator,
        });

        const modal = Lyricsync.UI.createModalService({
            backdrop: byId('modalBackdrop'),
            title: byId('modalTitle'),
            body: byId('modalBody'),
            closeButton: byId('modalCloseButton'),
            onClose: function () {
                if (autoSyncService.isBusy()) {
                    autoSyncService.cancel();
                }
            },
        });

        const views = {};
        const workflow = Lyricsync.Controllers.createWorkflowController({
            store: store,
            audio: audio,
            formats: formats,
            waveformService: waveformService,
            download: Download,
            notifications: notifications,
            modal: modal,
            views: views,
        });

        const commands = Lyricsync.Core.createCommandRegistry(
            function getContext() {
                const st = store.getState();
                return {
                    state: st,
                    step: st.step,
                    isEditing: st.editingIndex !== -1 || st.editingTimeIndex !== -1,
                    isModalOpen: modal.isOpen(),
                    isKaraokeOpen: Boolean(views.karaoke && views.karaoke.isOpen()),
                };
            },
            {
                onExecute: function (id, via) {
                    debug.log('command', id, { via: via });
                },
            }
        );

        const detachHoldListeners = Lyricsync.Commands.registerDefaultCommands({
            commands: commands,
            store: store,
            audio: audio,
            lrc: LRC,
            modal: modal,
            notifications: notifications,
            workflow: workflow,
            views: views,
        });

        const detachDebug = debug.attach({ store: store, audio: audio });

        // Audio -> Store / Notifications
        const unsubAudioMeta = audio.on('metadata', function (info) { store.setAudioDuration(info.duration); });
        const unsubAudioErr = audio.on('error', function (evt) { notifications.warn(evt.message, 5000); });

        // Document title, Media Session & sessionStorage draft auto-save
        const unsubStoreApp = store.subscribe(function (state, changeType) {
            if (changeType === 'meta') audio.updateMediaSessionMetadata(state.meta);
            if (changeType === 'step' || changeType === 'lines') {
                if (state.step === 4 && state.lines.length > 0) {
                    const v = store.getValidation();
                    document.title = 'Lyricsync (' + v.syncedCount + '/' + v.totalCount + ')';
                } else {
                    document.title = BASE_TITLE;
                }
            }
            if (changeType === 'offset' || changeType === 'options') {
                persistPrefs();
            }
            if (
                state.options.draftAutoSave &&
                (changeType === 'rawLyrics' ||
                    changeType === 'lines' ||
                    changeType === 'meta' ||
                    changeType === 'offset' ||
                    changeType === 'options')
            ) {
                draftStorage.scheduleSave(function () { return store.exportSnapshot(); });
            } else if (changeType === 'options' && !state.options.draftAutoSave) {
                draftStorage.clear();
            }
        });

        // Session draft restore bar
        const draftBar = byId('draftRestoreBar');
        const savedDraft = draftStorage.load();
        if (savedDraft && draftBar) {
            draftBar.classList.remove('hidden');
            byId('restoreDraftButton').addEventListener('click', function () {
                store.restoreSnapshot(savedDraft);
                draftBar.classList.add('hidden');
                notifications.info(
                    'Draft restored - re-select your audio file on Step 2 to resume syncing.',
                    4500
                );
            });
            byId('dismissDraftButton').addEventListener('click', function () {
                draftStorage.clear();
                draftBar.classList.add('hidden');
            });
        }

        // Mount independent UI views
        views.nav = Lyricsync.UI.createNavView({
            buttons: [
                byId('topBarEntryLyricsButton'),
                byId('topBarUploadFileButton'),
                byId('topBarSongInfoButton'),
                byId('topBarSyncLinesButton'),
                byId('topBarOptionsButton'),
            ],
            screens: [
                byId('enterLyricsScreen'),
                byId('uploadFileScreen'),
                byId('songInfoScreen'),
                byId('syncLyricsScreen'),
                byId('optionsScreen'),
            ],
            audioBar: byId('audioPlayerBar'),
            store: store,
            onStepRequest: workflow.requestStep,
        });

        views.lyrics = Lyricsync.UI.createLyricsView({
            textarea: byId('lyricsTextArea'),
            importInput: byId('lyricsFileImportInput'),
            importBtn: byId('importLyricsFileBtn'),
            cleanBlankBtn: byId('cleanBlankLinesBtn'),
            stripSectionsBtn: byId('stripSectionTagsBtn'),
            trimSpacesBtn: byId('trimSpacesBtn'),
            clearLyricsBtn: byId('clearLyricsBtn'),
            statsEl: byId('lyricsStats'),
            nextBtn: byId('lyricsNextBtn'),
            store: store,
            lrc: LRC,
            formats: formats,
            download: Download,
            notifications: notifications,
            onFirstInput: function () { views.nav.blipStep(2); },
            onNext: function () { workflow.requestStep(2); },
        });

        views.upload = Lyricsync.UI.createUploadView({
            container: byId('uploadFileScreen'),
            fileSelector: byId('fileSelector'),
            fileSelectorBtn: byId('fileSelectorBtn'),
            loadedStatusEl: byId('loadedFileStatus'),
            embeddedPromptEl: byId('embeddedLyricsPrompt'),
            importEmbeddedBtn: byId('importEmbeddedLyricsBtn'),
            formatsHelpBtn: byId('supportedFormatsHelp'),
            nextBtn: byId('uploadNextBtn'),
            store: store,
            lrc: LRC,
            onFileSelected: workflow.handleAudioFileUpload,
            onShowSupportedFormats: function () { commands.execute('ui.showSupportedFormats'); },
            onImportEmbeddedLyrics: workflow.importEmbeddedLyrics,
            onNext: function () { workflow.requestStep(3); },
        });

        views.songInfo = Lyricsync.UI.createSongInfoView({
            form: byId('songInfoForm'),
            titleInput: byId('SongNameInput'),
            artistInput: byId('ArtistNameInput'),
            albumInput: byId('AlbumNameInput'),
            byInput: byId('SyncedByInput'),
            offsetSelect: byId('cogPopupSelectTimeOffset'),
            openOptionsBtn: byId('openOptionsFromInfoBtn'),
            store: store,
            onSubmit: function () { workflow.requestStep(4); },
            onOpenOptions: function () { workflow.requestStep(5); },
        });

        views.options = Lyricsync.UI.createOptionsView({
            backBtn: byId('optionsBackButton'),
            optWordByWord: byId('optWordByWord'),
            optDualLanguage: byId('optDualLanguage'),
            optHoldToSync: byId('optHoldToSync'),
            optAutoClearLater: byId('optAutoClearLater'),
            optShowWaveform: byId('optShowWaveform'),
            optAutoFollowPlayback: byId('optAutoFollowPlayback'),
            optDraftAutoSave: byId('optDraftAutoSave'),
            offsetSelect: byId('optTimeOffsetSelect'),
            clearDraftBtn: byId('clearDraftButton'),
            resetPrefsBtn: byId('resetPrefsButton'),
            batchShiftInput: byId('batchShiftInput'),
            batchShiftApplyBtn: byId('batchShiftApplyBtn'),
            batchShiftMinusBtn: byId('batchShiftMinusBtn'),
            batchShiftPlusBtn: byId('batchShiftPlusBtn'),
            store: store,
            onBack: function () { workflow.requestStep(store.getState().lastMainStep || 1); },
            onClearDraft: function () {
                draftStorage.clear();
                if (draftBar) draftBar.classList.add('hidden');
                notifications.info('Cleared saved session draft.', 2500);
            },
            onResetPrefs: function () {
                draftStorage.clearPreferences();
                store.setTimeOffset(0.15);
                store.setOption('showWaveform', true);
                store.setOption('autoClearLaterOnResync', true);
                store.setOption('autoFollowPlayback', false);
                notifications.info('Reset preferences to defaults.', 2500);
            },
            onBatchShift: workflow.applyBatchShift,
        });

        views.syncTable = Lyricsync.UI.createSyncTableView({
            tbody: byId('lyricsTableBody'),
            modesBanner: byId('activeModesBanner'),
            progressTextEl: byId('syncProgressText'),
            jumpUnsyncedBtn: byId('jumpUnsyncedBtn'),
            jumpFlaggedBtn: byId('jumpFlaggedBtn'),
            jumpOutOfOrderBtn: byId('jumpOutOfOrderBtn'),
            autoFollowBtn: byId('studioAutoFollowBtn'),
            undoBtn: byId('studioUndoBtn'),
            redoBtn: byId('studioRedoBtn'),
            store: store,
            audio: audio,
            lrc: LRC,
            notifications: notifications,
            onRemoveLine: function (idx) {
                const res = store.removeLineAt(idx);
                if (!res.ok && res.reason === 'last_line') {
                    notifications.warn('At least one lyric line is required.', 3000);
                }
            },
        });

        views.waveform = Lyricsync.UI.createWaveformView({
            container: byId('waveformContainer'),
            canvas: byId('waveformCanvas'),
            loadingEl: byId('waveformLoadingLabel'),
            store: store,
            audio: audio,
            lrc: LRC,
        });

        views.karaoke = Lyricsync.UI.createKaraokeView({
            overlay: byId('karaokeOverlay'),
            trackTitleEl: byId('karaokeTrackTitle'),
            prevLineEl: byId('karaokePrevLine'),
            currentLineEl: byId('karaokeCurrentLine'),
            nextLineEl: byId('karaokeNextLine'),
            flagBtn: byId('karaokeFlagBtn'),
            closeBtn: byId('karaokeCloseBtn'),
            backBtn: byId('karaokeBackBtn'),
            playBtn: byId('karaokePlayBtn'),
            fwdBtn: byId('karaokeFwdBtn'),
            seekBar: byId('karaokeSeekBar'),
            timeEl: byId('karaokeTimeDisplay'),
            store: store,
            audio: audio,
            lrc: LRC,
            notifications: notifications,
        });

        views.autoSync = Lyricsync.UI.createAutoSyncView({
            modal: modal,
            store: store,
            audio: audio,
            autoSync: autoSyncService,
            notifications: notifications,
            initialPrefs: savedPrefs,
            onPrefsChange: persistPrefs,
            onAutoSyncComplete: function (_alignment, info) {
                if (info && info.flaggedCount > 0 && views.syncTable && typeof views.syncTable.flashFlaggedAlert === 'function') {
                    views.syncTable.flashFlaggedAlert();
                }
            },
        });

        views.moreMenu = Lyricsync.UI.createMoreMenuView({
            modal: modal,
            store: store,
            audio: audio,
            formats: formats,
            lrc: LRC,
            download: Download,
            notifications: notifications,
            onExportFormat: workflow.exportFormat,
            onOpenAutoSync: function () { views.autoSync.open(); },
            onOpenKaraoke: function () { views.karaoke.open(); },
            onOpenOptions: function () { workflow.requestStep(5); },
            onInsertInstrumental: function () { commands.execute('sync.instrumental'); },
            onBatchShift: workflow.applyBatchShift,
        });

        views.playerBar = Lyricsync.UI.createPlayerBarView({
            scrubber: byId('audioPlaybackBar'),
            timeDisplay: byId('timeDisplay'),
            syncButton: byId('syncButton'),
            autoSyncButton: byId('autoSyncButton'),
            backwardButton: byId('backwardButton'),
            playButton: byId('playButton'),
            forwardButton: byId('forwardButton'),
            hintsButton: byId('hintsButton'),
            volumeSlider: byId('volumeSlider'),
            generateFileButton: byId('GenerateFileButton'),
            moreExportButton: byId('moreExportButton'),
            store: store,
            audio: audio,
            lrc: LRC,
            commands: commands,
        });

        const detachCommands = commands.attach(document);

        function onBeforeUnload(e) {
            if (store.getState().hasUnsavedChanges) {
                e.preventDefault();
                e.returnValue = '';
            }
        }
        global.addEventListener('beforeunload', onBeforeUnload);

        function destroy() {
            detachCommands();
            detachHoldListeners();
            detachDebug();
            unsubAudioMeta();
            unsubAudioErr();
            unsubStoreApp();
            global.removeEventListener('beforeunload', onBeforeUnload);
            Object.keys(views).forEach(function (k) {
                if (views[k] && typeof views[k].destroy === 'function') {
                    views[k].destroy();
                }
            });
            modal.destroy();
            notifications.destroy();
            audio.dispose();
            waveformService.dispose();
            autoSyncService.dispose();
        }

        Lyricsync.setDebug = debug.setEnabled;
        Lyricsync.app = {
            debug: debug,
            store: store,
            formats: formats,
            audio: audio,
            autoSync: autoSyncService,
            waveformService: waveformService,
            draftStorage: draftStorage,
            commands: commands,
            workflow: workflow,
            notifications: notifications,
            modal: modal,
            views: views,
            requestStep: workflow.requestStep,
            exportFormat: workflow.exportFormat,
            applyBatchShift: workflow.applyBatchShift,
            destroy: destroy,
        };
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrapApp);
    } else {
        bootstrapApp();
    }
})(window);
