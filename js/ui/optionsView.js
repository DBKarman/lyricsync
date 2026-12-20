(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Screen 5 (Options & Sync Modes) view.
     */
    function createOptionsView(deps) {
        const backBtn = deps.backBtn;
        const optWordByWord = deps.optWordByWord;
        const optDualLanguage = deps.optDualLanguage;
        const optHoldToSync = deps.optHoldToSync;
        const optAutoClearLater = deps.optAutoClearLater;
        const optShowWaveform = deps.optShowWaveform;
        const optAutoFollowPlayback = deps.optAutoFollowPlayback;
        const optDraftAutoSave = deps.optDraftAutoSave;
        const offsetSelect = deps.offsetSelect;
        const clearDraftBtn = deps.clearDraftBtn;
        const resetPrefsBtn = deps.resetPrefsBtn;
        const batchShiftInput = deps.batchShiftInput;
        const batchShiftApplyBtn = deps.batchShiftApplyBtn;
        const batchShiftMinusBtn = deps.batchShiftMinusBtn;
        const batchShiftPlusBtn = deps.batchShiftPlusBtn;

        const store = deps.store;
        const onBack = deps.onBack;
        const onClearDraft = deps.onClearDraft;
        const onResetPrefs = deps.onResetPrefs;
        const onBatchShift = deps.onBatchShift;

        function syncControlsFromStore(state) {
            optWordByWord.checked = state.options.wordByWord;
            optDualLanguage.checked = state.options.dualLanguage;
            optHoldToSync.checked = state.options.holdToSync;
            optAutoClearLater.checked = state.options.autoClearLaterOnResync;
            optShowWaveform.checked = state.options.showWaveform;
            if (optAutoFollowPlayback) {
                optAutoFollowPlayback.checked = Boolean(state.options.autoFollowPlayback);
            }
            optDraftAutoSave.checked = state.options.draftAutoSave;

            const targetVal = state.timeOffset === 0 ? '0' : state.timeOffset.toFixed(3);
            if (offsetSelect.value !== targetVal) {
                offsetSelect.value = targetVal;
            }
        }

        optWordByWord.addEventListener('change', function () {
            store.setOption('wordByWord', optWordByWord.checked);
        });
        optDualLanguage.addEventListener('change', function () {
            store.setOption('dualLanguage', optDualLanguage.checked);
        });
        optHoldToSync.addEventListener('change', function () {
            store.setOption('holdToSync', optHoldToSync.checked);
        });
        optAutoClearLater.addEventListener('change', function () {
            store.setOption('autoClearLaterOnResync', optAutoClearLater.checked);
        });
        optShowWaveform.addEventListener('change', function () {
            store.setOption('showWaveform', optShowWaveform.checked);
        });
        if (optAutoFollowPlayback) {
            optAutoFollowPlayback.addEventListener('change', function () {
                store.setOption('autoFollowPlayback', optAutoFollowPlayback.checked);
            });
        }
        optDraftAutoSave.addEventListener('change', function () {
            store.setOption('draftAutoSave', optDraftAutoSave.checked);
        });
        offsetSelect.addEventListener('change', function () {
            store.setTimeOffset(offsetSelect.value);
        });

        if (backBtn && typeof onBack === 'function') {
            backBtn.addEventListener('click', onBack);
        }
        if (clearDraftBtn && typeof onClearDraft === 'function') {
            clearDraftBtn.addEventListener('click', onClearDraft);
        }
        if (resetPrefsBtn && typeof onResetPrefs === 'function') {
            resetPrefsBtn.addEventListener('click', onResetPrefs);
        }
        if (batchShiftApplyBtn && typeof onBatchShift === 'function') {
            batchShiftApplyBtn.addEventListener('click', function () {
                const val = parseFloat(batchShiftInput.value);
                if (Number.isFinite(val) && val !== 0) {
                    onBatchShift(val);
                }
            });
        }
        if (batchShiftMinusBtn && typeof onBatchShift === 'function') {
            batchShiftMinusBtn.addEventListener('click', function () {
                onBatchShift(-0.1);
            });
        }
        if (batchShiftPlusBtn && typeof onBatchShift === 'function') {
            batchShiftPlusBtn.addEventListener('click', function () {
                onBatchShift(0.1);
            });
        }

        const unsubscribe = store.subscribe(function (state, changeType) {
            if (changeType === 'options' || changeType === 'offset') {
                syncControlsFromStore(state);
            }
        });

        syncControlsFromStore(store.getState());

        return {
            destroy: unsubscribe,
        };
    }

    Lyricsync.UI.createOptionsView = createOptionsView;
})(window);
