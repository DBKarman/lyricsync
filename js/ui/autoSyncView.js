(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * AI Auto-Sync (Whisper WebAssembly) Modal View.
     */
    function createAutoSyncView(deps) {
        const modal = deps.modal;
        const store = deps.store;
        const audio = deps.audio;
        const autoSync = deps.autoSync;
        const notifications = deps.notifications;
        const onPrefsChange = typeof deps.onPrefsChange === 'function' ? deps.onPrefsChange : null;
        const onAutoSyncComplete = typeof deps.onAutoSyncComplete === 'function' ? deps.onAutoSyncComplete : null;
        const initialPrefs = deps.initialPrefs || {};

        const TIERS =
            autoSync.TIERS ||
            (Lyricsync.Services && Lyricsync.Services.AutoSync && Lyricsync.Services.AutoSync.TIERS) || [
                { id: 'fast', label: 'Fast', size: '~39 MB', enModelId: 'onnx-community/whisper-tiny.en_timestamped', multiModelId: 'onnx-community/whisper-tiny_timestamped' },
                { id: 'balanced', label: 'Balanced', size: '~73 MB', enModelId: 'onnx-community/whisper-base.en_timestamped', multiModelId: 'onnx-community/whisper-base_timestamped' },
                { id: 'accurate', label: 'Accurate', size: '~150 MB', enModelId: 'onnx-community/whisper-small.en_timestamped', multiModelId: 'onnx-community/whisper-small_timestamped' },
            ];

        function resolveModelId(tierId, multi) {
            if (typeof autoSync.resolveModelId === 'function') {
                return autoSync.resolveModelId(tierId, multi);
            }
            const t = TIERS.find(function (item) { return item.id === tierId; }) || TIERS[1];
            return multi ? t.multiModelId : t.enModelId;
        }

        function parseInitialModel() {
            if (typeof initialPrefs.whisperTier === 'string' && TIERS.some(function (t) { return t.id === initialPrefs.whisperTier; })) {
                return {
                    tierId: initialPrefs.whisperTier,
                    multilingual: Boolean(initialPrefs.multilingual),
                };
            }
            if (initialPrefs.whisperModel && typeof autoSync.parseModelSpec === 'function') {
                return autoSync.parseModelSpec(initialPrefs.whisperModel);
            }
            return { tierId: 'balanced', multilingual: false };
        }

        const initialSpec = parseInitialModel();
        let selectedTierId = initialSpec.tierId;
        let selectedMultilingual = initialSpec.multilingual;
        let selectedLanguage = 'auto';
        let selectedIsolateVocals =
            typeof initialPrefs.isolateVocals === 'boolean' ? initialPrefs.isolateVocals : false;
        let selectedFlagEstimated =
            typeof initialPrefs.flagEstimated === 'boolean' ? initialPrefs.flagEstimated : true;
        let unsubModalStore = null;
        let elapsedTimer = null;

        function getSelectedModelId() {
            return resolveModelId(selectedTierId, selectedMultilingual);
        }

        function clearElapsedTimer() {
            if (elapsedTimer) {
                clearInterval(elapsedTimer);
                elapsedTimer = null;
            }
        }

        function emitPrefs() {
            if (onPrefsChange) {
                onPrefsChange({
                    whisperTier: selectedTierId,
                    multilingual: selectedMultilingual,
                    whisperModel: getSelectedModelId(),
                    isolateVocals: selectedIsolateVocals,
                    flagEstimated: selectedFlagEstimated,
                });
            }
        }

        function clearModalStoreSub() {
            clearElapsedTimer();
            if (unsubModalStore) {
                unsubModalStore();
                unsubModalStore = null;
            }
        }

        function checkModelCached(modelId, badgeEl) {
            if (!badgeEl || !global.caches || typeof global.caches.keys !== 'function') return;
            const slug = String(modelId || '').split('/').pop();
            if (!slug) return;
            global.caches
                .keys()
                .then(function (keys) {
                    const tfKeys = keys.filter(function (k) { return /transformers/i.test(k); });
                    if (tfKeys.length === 0) return false;
                    return Promise.all(
                        tfKeys.map(function (k) {
                            return global.caches.open(k).then(function (c) { return c.keys(); });
                        })
                    ).then(function (lists) {
                        for (let i = 0; i < lists.length; i++) {
                            for (let j = 0; j < lists[i].length; j++) {
                                if (lists[i][j].url.indexOf(slug) !== -1) return true;
                            }
                        }
                        return false;
                    });
                })
                .then(function (cached) {
                    if (cached && badgeEl.isConnected) {
                        badgeEl.textContent = 'Cached offline';
                        badgeEl.classList.remove('hidden');
                    } else if (badgeEl.isConnected) {
                        badgeEl.classList.add('hidden');
                    }
                })
                .catch(function () {});
        }

        function open() {
            const st = store.getState();
            if (!st.audioFile) {
                notifications.warn('Please upload an audio file first.', 3500);
                return;
            }
            if (st.lines.length === 0) {
                notifications.warn('Please enter lyrics first.', 3500);
                return;
            }

            modal.open({ text: 'Auto Generate', badge: 'BETA', badgeClass: 'betaTag' }, function (body) {
                const note = document.createElement('p');
                note.className = 'autoSyncNote';
                const noteBadge = document.createElement('span');
                noteBadge.className = 'betaTag';
                noteBadge.textContent = 'BETA';
                note.appendChild(noteBadge);
                note.appendChild(
                    document.createTextNode(
                        ' Runs 100% locally in your browser via WebAssembly (no audio leaves your device). Aligns your lyrics using a quantized Whisper model (cached offline after first download). Running overwrites existing timestamps (Ctrl+Z undoes).'
                    )
                );
                body.appendChild(note);

                // Immediate file:// warning so users don't configure options before discovering it's blocked
                if (global.location && global.location.protocol === 'file:') {
                    const fileWarn = document.createElement('div');
                    fileWarn.className = 'autoSyncWarnBanner';
                    fileWarn.textContent =
                        'Opened via file:// - browsers block WebAssembly Workers from local files. Open Lyricsync via GitHub Pages or a local HTTP server to run Auto Generate.';
                    body.appendChild(fileWarn);
                }

                // Inline overwrite notice when existing timestamps are present
                const existingSynced = st.lines.filter(function (l) {
                    return typeof l.time === 'number' && Number.isFinite(l.time);
                }).length;
                if (existingSynced > 0) {
                    const overwriteNote = document.createElement('div');
                    overwriteNote.className = 'autoSyncOverwriteNote';
                    overwriteNote.textContent =
                        'Note: ' +
                        existingSynced +
                        (existingSynced === 1 ? ' existing synced line' : ' existing synced lines') +
                        ' will be replaced (Ctrl+Z undoes).';
                    body.appendChild(overwriteNote);
                }

                // Quality Tier Selector (Fast / Balanced / Accurate) with model sizes underneath
                const modelGroup = document.createElement('div');
                modelGroup.className = 'autoSyncField';
                const modelLabelRow = document.createElement('div');
                modelLabelRow.className = 'autoSyncLabelRow';
                const modelLabel = document.createElement('span');
                modelLabel.className = 'autoSyncFieldLabel';
                modelLabel.id = 'autoSyncTierLabel';
                modelLabel.textContent = 'Accuracy Engine:';
                const cachedBadge = document.createElement('span');
                cachedBadge.className = 'cachedOfflineBadge hidden';
                modelLabelRow.appendChild(modelLabel);
                modelLabelRow.appendChild(cachedBadge);

                const tierGroup = document.createElement('div');
                tierGroup.id = 'autoSyncTierGroup';
                tierGroup.className = 'autoSyncTierGroup';
                tierGroup.setAttribute('role', 'group');
                tierGroup.setAttribute('aria-labelledby', 'autoSyncTierLabel');

                const tierButtons = [];
                TIERS.forEach(function (tier) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'autoSyncTierBtn';
                    btn.id = 'autoSyncTier_' + tier.id;
                    btn.dataset.tier = tier.id;
                    btn.setAttribute('aria-pressed', tier.id === selectedTierId ? 'true' : 'false');
                    if (tier.id === selectedTierId) btn.classList.add('is-selected');

                    const nameEl = document.createElement('span');
                    nameEl.className = 'autoSyncTierName';
                    nameEl.textContent = tier.label;
                    const sizeEl = document.createElement('span');
                    sizeEl.className = 'autoSyncTierSize';
                    sizeEl.textContent = tier.size;

                    btn.appendChild(nameEl);
                    btn.appendChild(sizeEl);
                    btn.addEventListener('click', function () {
                        selectedTierId = tier.id;
                        syncTierUI();
                        checkModelCached(getSelectedModelId(), cachedBadge);
                        emitPrefs();
                    });
                    tierButtons.push(btn);
                    tierGroup.appendChild(btn);
                });

                function syncTierUI() {
                    tierButtons.forEach(function (b) {
                        const active = b.dataset.tier === selectedTierId;
                        b.classList.toggle('is-selected', active);
                        b.setAttribute('aria-pressed', active ? 'true' : 'false');
                    });
                }

                modelGroup.appendChild(modelLabelRow);
                modelGroup.appendChild(tierGroup);
                body.appendChild(modelGroup);

                // Multilanguage toggle with English accuracy warning
                const multiWrap = document.createElement('label');
                multiWrap.className = 'optionToggle autoSyncCheck';
                const multiCb = document.createElement('input');
                multiCb.type = 'checkbox';
                multiCb.id = 'autoSyncMultilingualToggle';
                multiCb.checked = selectedMultilingual;
                const multiTextWrap = document.createElement('span');
                const multiTitle = document.createElement('span');
                multiTitle.textContent = 'Multilanguage support (99 languages)';
                const multiWarn = document.createElement('small');
                multiWarn.className = 'autoSyncInlineWarn';
                multiWarn.textContent = 'Decreases accuracy for English songs';
                multiTextWrap.appendChild(multiTitle);
                multiTextWrap.appendChild(multiWarn);
                multiWrap.appendChild(multiCb);
                multiWrap.appendChild(multiTextWrap);
                body.appendChild(multiWrap);

                // Language selector (visible when Multilanguage toggle is enabled)
                const langGroup = document.createElement('div');
                langGroup.className = 'autoSyncField';
                const langLabel = document.createElement('label');
                langLabel.setAttribute('for', 'autoSyncLangSelect');
                langLabel.textContent = 'Vocal Language:';
                const langSelect = document.createElement('select');
                langSelect.id = 'autoSyncLangSelect';
                langSelect.className = 'autoSyncSelect';

                autoSync.LANGUAGES.forEach(function (lang) {
                    const opt = document.createElement('option');
                    opt.value = lang.code;
                    opt.textContent = lang.label;
                    if (lang.code === selectedLanguage) opt.selected = true;
                    langSelect.appendChild(opt);
                });
                langGroup.appendChild(langLabel);
                langGroup.appendChild(langSelect);
                body.appendChild(langGroup);

                function syncLangVisibility() {
                    langGroup.classList.toggle('hidden', !selectedMultilingual);
                }
                syncLangVisibility();
                checkModelCached(getSelectedModelId(), cachedBadge);
                multiCb.addEventListener('change', function () {
                    selectedMultilingual = multiCb.checked;
                    syncLangVisibility();
                    checkModelCached(getSelectedModelId(), cachedBadge);
                    emitPrefs();
                });
                langSelect.addEventListener('change', function () {
                    selectedLanguage = langSelect.value;
                });

                // Isolate vocals toggle (OFF by default, with clear caution)
                const isolateWrap = document.createElement('label');
                isolateWrap.className = 'optionToggle autoSyncCheck';
                const isolateCb = document.createElement('input');
                isolateCb.type = 'checkbox';
                isolateCb.id = 'autoSyncIsolateVocals';
                isolateCb.checked = selectedIsolateVocals;
                isolateCb.addEventListener('change', function () {
                    selectedIsolateVocals = isolateCb.checked;
                    emitPrefs();
                });
                const isolateTextWrap = document.createElement('span');
                const isolateTitle = document.createElement('span');
                isolateTitle.textContent = 'Isolate vocals from music';
                const isolateWarn = document.createElement('small');
                isolateWarn.className = 'autoSyncInlineWarn';
                isolateWarn.textContent = 'May improve accuracy for some songs, not recommended';
                isolateTextWrap.appendChild(isolateTitle);
                isolateTextWrap.appendChild(isolateWarn);
                isolateWrap.appendChild(isolateCb);
                isolateWrap.appendChild(isolateTextWrap);
                body.appendChild(isolateWrap);

                const flagWrap = document.createElement('label');
                flagWrap.className = 'optionToggle autoSyncCheck';
                const flagCb = document.createElement('input');
                flagCb.type = 'checkbox';
                flagCb.id = 'autoSyncFlagEstimated';
                flagCb.checked = selectedFlagEstimated;
                flagCb.addEventListener('change', function () {
                    selectedFlagEstimated = flagCb.checked;
                    emitPrefs();
                });
                const flagSpan = document.createElement('span');
                flagSpan.textContent = 'Flag estimated / low-confidence lines (⚑) for quick review';
                flagWrap.appendChild(flagCb);
                flagWrap.appendChild(flagSpan);
                body.appendChild(flagWrap);

                // Alpha options live-linked two-way with store (Options tab, More ▾ menu, Sync Studio)
                const wordWrap = document.createElement('label');
                wordWrap.className = 'optionToggle autoSyncCheck';
                const wordCb = document.createElement('input');
                wordCb.type = 'checkbox';
                wordCb.id = 'autoSyncIncludeWords';
                wordCb.checked = Boolean(st.options.wordByWord);
                wordCb.addEventListener('change', function () {
                    store.setOption('wordByWord', wordCb.checked);
                });
                const wordSpan = document.createElement('span');
                const wordTitleRow = document.createElement('span');
                wordTitleRow.className = 'optionTitleRow';
                wordTitleRow.appendChild(document.createTextNode('Word-by-Word timings (Enhanced LRC)'));
                const wordAlphaBadge = document.createElement('span');
                wordAlphaBadge.className = 'alphaTag';
                wordAlphaBadge.textContent = 'ALPHA';
                wordTitleRow.appendChild(wordAlphaBadge);
                wordSpan.appendChild(wordTitleRow);
                wordWrap.appendChild(wordCb);
                wordWrap.appendChild(wordSpan);
                body.appendChild(wordWrap);

                const dualWrap = document.createElement('label');
                dualWrap.className = 'optionToggle autoSyncCheck';
                const dualCb = document.createElement('input');
                dualCb.type = 'checkbox';
                dualCb.id = 'autoSyncDualLanguage';
                dualCb.checked = Boolean(st.options.dualLanguage);
                dualCb.addEventListener('change', function () {
                    store.setOption('dualLanguage', dualCb.checked);
                });
                const dualSpan = document.createElement('span');
                const dualTitleRow = document.createElement('span');
                dualTitleRow.className = 'optionTitleRow';
                dualTitleRow.appendChild(document.createTextNode('Dual-Language / Paired Lines Mode'));
                const dualAlphaBadge = document.createElement('span');
                dualAlphaBadge.className = 'alphaTag';
                dualAlphaBadge.textContent = 'ALPHA';
                dualTitleRow.appendChild(dualAlphaBadge);
                dualSpan.appendChild(dualTitleRow);
                dualWrap.appendChild(dualCb);
                dualWrap.appendChild(dualSpan);
                body.appendChild(dualWrap);

                clearModalStoreSub();
                unsubModalStore = store.subscribe(function (nextState, changeType) {
                    if (!modal.isOpen() || !body.contains(wordCb)) {
                        clearModalStoreSub();
                        return;
                    }
                    if (changeType === 'options') {
                        wordCb.checked = Boolean(nextState.options.wordByWord);
                        dualCb.checked = Boolean(nextState.options.dualLanguage);
                    }
                });

                // Progress bar
                const progressWrap = document.createElement('div');
                progressWrap.id = 'autoSyncProgressWrap';
                progressWrap.className = 'autoSyncProgressWrap hidden';
                const statusEl = document.createElement('div');
                statusEl.id = 'autoSyncStatusText';
                statusEl.className = 'autoSyncStatusText';
                statusEl.textContent = 'Starting…';
                const track = document.createElement('div');
                track.className = 'autoSyncProgressTrack';
                const fill = document.createElement('div');
                fill.id = 'autoSyncProgressFill';
                fill.className = 'autoSyncProgressFill';
                fill.style.width = '0%';
                track.appendChild(fill);
                progressWrap.appendChild(statusEl);
                progressWrap.appendChild(track);
                body.appendChild(progressWrap);

                // Error line
                const errorEl = document.createElement('div');
                errorEl.id = 'autoSyncErrorText';
                errorEl.className = 'autoSyncErrorText hidden';
                body.appendChild(errorEl);

                // Actions
                const actionsRow = document.createElement('div');
                actionsRow.className = 'autoSyncActions';

                const startBtn = document.createElement('button');
                startBtn.type = 'button';
                startBtn.id = 'autoSyncStartBtn';
                startBtn.className = 'miniActionBtn autoSyncPrimaryBtn';
                startBtn.textContent = 'Start Auto Generate';

                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.id = 'autoSyncCancelBtn';
                cancelBtn.className = 'miniActionBtn';
                cancelBtn.textContent = 'Cancel';

                actionsRow.appendChild(startBtn);
                actionsRow.appendChild(cancelBtn);
                body.appendChild(actionsRow);

                function setRunningUI(running) {
                    startBtn.disabled = running;
                    tierButtons.forEach(function (b) { b.disabled = running; });
                    multiCb.disabled = running;
                    langSelect.disabled = running;
                    isolateCb.disabled = running;
                    flagCb.disabled = running;
                    wordCb.disabled = running;
                    dualCb.disabled = running;
                    startBtn.textContent = running ? 'Running…' : 'Start Auto Generate';
                    cancelBtn.textContent = running ? 'Stop / Cancel' : 'Close';
                }

                cancelBtn.addEventListener('click', function () {
                    if (autoSync.isBusy()) {
                        autoSync.cancel();
                    }
                    clearModalStoreSub();
                    modal.close();
                });

                startBtn.addEventListener('click', function () {
                    const currentState = store.getState();
                    errorEl.classList.add('hidden');
                    errorEl.textContent = '';
                    progressWrap.classList.remove('hidden');
                    fill.style.width = '4%';
                    let latestMessage = 'Preparing audio…';
                    const startedAt = Date.now();
                    function renderStatusWithElapsed() {
                        const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
                        statusEl.textContent =
                            elapsedSec > 0 ? latestMessage + ' (' + elapsedSec + 's)' : latestMessage;
                    }
                    renderStatusWithElapsed();
                    clearElapsedTimer();
                    elapsedTimer = setInterval(renderStatusWithElapsed, 1000);
                    setRunningUI(true);

                    // Strip any previous timings so every Auto Generate pass starts fresh and overwrites cleanly
                    const freshLines = currentState.lines.map(function (l) {
                        return { text: l.text };
                    });

                    autoSync
                        .run({
                            file: currentState.audioFile,
                            lines: freshLines,
                            duration: audio.getDuration(),
                            modelId: getSelectedModelId(),
                            language: selectedMultilingual ? langSelect.value : 'english',
                            dualLanguage: dualCb.checked,
                            includeWords: wordCb.checked,
                            isolateVocals: isolateCb.checked,
                            onProgress: function (p) {
                                if (typeof p.percent === 'number') {
                                    fill.style.width = Math.max(0, Math.min(100, p.percent)) + '%';
                                }
                                if (p.message) {
                                    latestMessage = p.message;
                                    renderStatusWithElapsed();
                                }
                            },
                        })
                        .then(function (alignment) {
                            clearElapsedTimer();
                            fill.style.width = '100%';
                            clearModalStoreSub();
                            store.applyAutoSyncResult(alignment, {
                                flagEstimated: flagCb.checked,
                                includeWords: wordCb.checked,
                            });
                            modal.close();

                            if (onAutoSyncComplete) {
                                onAutoSyncComplete(alignment, {
                                    flaggedCount: (store.getState().flaggedIndices || []).length,
                                });
                            }

                            const estCount = alignment.estimatedLineIndices.length;
                            if (alignment.recognizedTokenCount === 0) {
                                notifications.warn(
                                    'No vocals detected - timestamps were evenly estimated. Press Ctrl+Z to undo.',
                                    5000
                                );
                            } else {
                                notifications.info(
                                    'Auto Generate complete: ' +
                                        alignment.matchedLineCount +
                                        '/' +
                                        alignment.totalActiveLines +
                                        ' lines matched' +
                                        (estCount > 0 ? ' (' + estCount + ' flagged ⚑ for review)' : '') +
                                        '. Press Ctrl+Z to undo.',
                                    5500
                                );
                            }
                        })
                        .catch(function (err) {
                            clearElapsedTimer();
                            setRunningUI(false);
                            if (err && err.cancelled) {
                                notifications.info('Auto Generate cancelled.', 2200);
                                return;
                            }
                            errorEl.textContent =
                                err && err.message ? err.message : 'Auto Generate failed. Please try again.';
                            errorEl.classList.remove('hidden');
                        });
                });
            });
        }

        return {
            open: open,
            destroy: clearModalStoreSub,
        };
    }

    Lyricsync.UI.createAutoSyncView = createAutoSyncView;
})(window);
