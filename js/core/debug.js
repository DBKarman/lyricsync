(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Core = Lyricsync.Core || {};

    /**
     * Lightweight opt-in debug tracer.
     * Enable via URL query `?debug=1` or `Lyricsync.setDebug(true)` in DevTools.
     * Zero overhead when disabled.
     */
    function createDebugTracer(options) {
        const logger = (options && options.logger) || console;
        let enabled = Boolean(
            options && typeof options.enabled === 'boolean'
                ? options.enabled
                : typeof global.location === 'object' &&
                      new URLSearchParams(global.location.search || '').get('debug') === '1'
        );
        const history = [];
        const maxEntries = (options && options.maxEntries) || 200;

        function log(channel, event, detail) {
            if (!enabled) return;
            const entry = {
                time: Math.round(performance.now()),
                channel: channel,
                event: event,
                detail: detail || null,
            };
            history.push(entry);
            if (history.length > maxEntries) history.shift();
            if (logger && typeof logger.debug === 'function') {
                logger.debug('[Lyricsync:' + channel + ']', event, detail || '');
            }
        }

        function setEnabled(val) {
            enabled = Boolean(val);
            return enabled;
        }

        function isEnabled() {
            return enabled;
        }

        function getHistory() {
            return history.slice();
        }

        function clearHistory() {
            history.length = 0;
        }

        function attach(deps) {
            const unsubs = [];
            if (deps.store) {
                unsubs.push(
                    deps.store.subscribe(function (_state, changeType, payload) {
                        log('store', changeType, payload);
                    })
                );
            }
            if (deps.audio) {
                ['playstate', 'metadata', 'rate', 'error', 'fileLoaded'].forEach(function (evt) {
                    unsubs.push(
                        deps.audio.on(evt, function (payload) {
                            log('audio', evt, payload);
                        })
                    );
                });
            }
            return function detach() {
                unsubs.forEach(function (fn) {
                    fn();
                });
            };
        }

        return {
            log: log,
            setEnabled: setEnabled,
            isEnabled: isEnabled,
            getHistory: getHistory,
            clearHistory: clearHistory,
            attach: attach,
        };
    }

    Lyricsync.Core.createDebugTracer = createDebugTracer;
})(window);
