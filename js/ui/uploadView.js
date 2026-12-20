(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Screen 2 (Upload File) view: file input, drag-and-drop zone, formats help,
     * and one-click prompt if embedded lyrics (USLT/SYLT/LYRICS) were detected.
     */
    function formatFileSize(bytes) {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
        if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function createUploadView(deps) {
        const container = deps.container;
        const fileSelector = deps.fileSelector;
        const fileSelectorBtn = deps.fileSelectorBtn;
        const loadedStatusEl = deps.loadedStatusEl;
        const embeddedPromptEl = deps.embeddedPromptEl;
        const importEmbeddedBtn = deps.importEmbeddedBtn;
        const formatsHelpBtn = deps.formatsHelpBtn;
        const nextBtn = deps.nextBtn;
        const store = deps.store;
        const lrc = deps.lrc || (Lyricsync.Domain && Lyricsync.Domain.LRC);
        const onFileSelected = deps.onFileSelected;
        const onShowSupportedFormats = deps.onShowSupportedFormats;
        const onImportEmbeddedLyrics = deps.onImportEmbeddedLyrics;
        const onNext = deps.onNext;

        let pendingEmbeddedLyrics = null;

        function renderLoadedStatus(state) {
            if (state.audioFile) {
                fileSelector.classList.add('has-file');
                if (fileSelectorBtn) fileSelectorBtn.textContent = 'Change Audio File';
                const parts = ['Loaded: ' + state.audioFile.name];
                if (state.audioDuration > 0 && lrc && typeof lrc.formatDisplayTime === 'function') {
                    parts.push(lrc.formatDisplayTime(state.audioDuration));
                }
                const sz = formatFileSize(state.audioFile.size);
                if (sz) parts.push(sz);
                loadedStatusEl.textContent = parts.join(' • ');
                loadedStatusEl.classList.remove('hidden');
            } else {
                fileSelector.classList.remove('has-file');
                if (fileSelectorBtn) fileSelectorBtn.textContent = 'Choose Audio File';
                loadedStatusEl.textContent = '';
                loadedStatusEl.classList.add('hidden');
                offerEmbeddedLyrics(null);
            }
        }

        fileSelector.addEventListener('change', function (e) {
            const file = e.target.files && e.target.files[0];
            if (file && typeof onFileSelected === 'function') {
                onFileSelected(file);
            }
        });

        ['dragenter', 'dragover'].forEach(function (evtName) {
            container.addEventListener(evtName, function (e) {
                e.preventDefault();
                e.stopPropagation();
                container.classList.add('drag-over');
            });
        });

        ['dragleave', 'drop'].forEach(function (evtName) {
            container.addEventListener(evtName, function (e) {
                e.preventDefault();
                e.stopPropagation();
                container.classList.remove('drag-over');
            });
        });

        container.addEventListener('drop', function (e) {
            const files = e.dataTransfer && e.dataTransfer.files;
            if (files && files.length > 0 && typeof onFileSelected === 'function') {
                onFileSelected(files[0]);
            }
        });

        if (formatsHelpBtn && typeof onShowSupportedFormats === 'function') {
            formatsHelpBtn.addEventListener('click', onShowSupportedFormats);
        }

        if (nextBtn && typeof onNext === 'function') {
            nextBtn.addEventListener('click', onNext);
        }

        if (importEmbeddedBtn) {
            importEmbeddedBtn.addEventListener('click', function () {
                if (pendingEmbeddedLyrics && typeof onImportEmbeddedLyrics === 'function') {
                    onImportEmbeddedLyrics(pendingEmbeddedLyrics);
                    pendingEmbeddedLyrics = null;
                    if (embeddedPromptEl) embeddedPromptEl.classList.add('hidden');
                }
            });
        }

        function offerEmbeddedLyrics(payload) {
            pendingEmbeddedLyrics = payload;
            if (embeddedPromptEl) {
                embeddedPromptEl.classList.toggle('hidden', !payload);
            }
        }

        const unsubscribe = store.subscribe(function (state, changeType) {
            if (changeType === 'audio' || changeType === 'audioDuration') {
                renderLoadedStatus(state);
            }
        });

        return {
            offerEmbeddedLyrics: offerEmbeddedLyrics,
            destroy: unsubscribe,
        };
    }

    Lyricsync.UI.createUploadView = createUploadView;
})(window);
