(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Core = Lyricsync.Core || {};

    /**
     * Lightweight pub/sub EventBus for decoupling modules without global state.
     */
    function createEventBus() {
        const listeners = Object.create(null);

        function on(eventName, handler) {
            if (!listeners[eventName]) {
                listeners[eventName] = [];
            }
            listeners[eventName].push(handler);
            return function unsubscribe() {
                off(eventName, handler);
            };
        }

        function once(eventName, handler) {
            const unsub = on(eventName, function (payload) {
                unsub();
                handler(payload);
            });
            return unsub;
        }

        function off(eventName, handler) {
            const list = listeners[eventName];
            if (!list) return;
            listeners[eventName] = list.filter(function (fn) {
                return fn !== handler;
            });
        }

        function emit(eventName, payload) {
            const list = listeners[eventName];
            if (!list || list.length === 0) return;
            const snapshot = list.slice();
            for (let i = 0; i < snapshot.length; i++) {
                snapshot[i](payload);
            }
        }

        function clear() {
            Object.keys(listeners).forEach(function (key) {
                delete listeners[key];
            });
        }

        return {
            on: on,
            once: once,
            off: off,
            emit: emit,
            clear: clear,
        };
    }

    Lyricsync.Core.createEventBus = createEventBus;
})(window);
