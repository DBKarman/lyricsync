(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Top bar navigation view: steps 1–4 + Options (step 5), responsive labels, and ready-hint blips.
     */
    function createNavView(deps) {
        const buttons = deps.buttons;
        const screens = deps.screens;
        const audioBar = deps.audioBar;
        const onStepRequest = deps.onStepRequest;
        const store = deps.store;

        function updateResponsiveLabels() {
            const narrow = global.innerWidth <= 580;
            buttons.forEach(function (btn) {
                btn.textContent = narrow ? btn.dataset.shortLabel : btn.dataset.fullLabel;
            });
        }

        let blipTimers = [];

        function clearReadyHints() {
            blipTimers.forEach(function (id) {
                clearTimeout(id);
            });
            blipTimers = [];
            buttons.forEach(function (btn) {
                btn.classList.remove('ready-hint');
            });
        }

        function blipStep(stepNumber) {
            const btn = buttons[stepNumber - 1];
            if (!btn) return;
            let count = 0;
            function tick() {
                btn.classList.toggle('ready-hint');
                count++;
                if (count < 5) {
                    blipTimers.push(setTimeout(tick, 200));
                }
            }
            tick();
        }

        function renderStep(stepNumber) {
            clearReadyHints();
            buttons.forEach(function (btn, idx) {
                const isActive = idx + 1 === stepNumber;
                btn.classList.toggle('active', isActive);
                if (isActive) {
                    btn.setAttribute('aria-current', 'step');
                } else {
                    btn.removeAttribute('aria-current');
                }
            });
            screens.forEach(function (screenEl, idx) {
                screenEl.classList.toggle('hidden', idx + 1 !== stepNumber);
            });
            if (audioBar) {
                audioBar.classList.toggle('hidden', stepNumber !== 4);
            }
        }

        buttons.forEach(function (btn, idx) {
            btn.addEventListener('click', function () {
                if (typeof onStepRequest === 'function') {
                    onStepRequest(idx + 1);
                }
            });
        });

        global.addEventListener('resize', updateResponsiveLabels);
        updateResponsiveLabels();

        const unsubscribe = store.subscribe(function (state, changeType) {
            if (changeType === 'step') {
                renderStep(state.step);
            }
        });

        renderStep(store.getState().step);

        return {
            blipStep: blipStep,
            clearReadyHints: clearReadyHints,
            destroy: function () {
                clearReadyHints();
                unsubscribe();
                global.removeEventListener('resize', updateResponsiveLabels);
            },
        };
    }

    Lyricsync.UI.createNavView = createNavView;
})(window);
