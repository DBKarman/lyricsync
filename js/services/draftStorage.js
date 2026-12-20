(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    const DEFAULT_KEY = 'lyricsync_session_draft_v1';
    const DEFAULT_PREFS_KEY = 'lyricsync_prefs_v1';

    /**
     * Crash-safe sessionStorage draft persistence + lightweight localStorage user preferences
     * (zero cookies, zero server uploads).
     */
    function createDraftStorageService(options) {
        const storage = (options && options.storage) || getSafeSessionStorage();
        const prefsStorage = (options && options.prefsStorage) || getSafeLocalStorage();
        const storageKey = (options && options.key) || DEFAULT_KEY;
        const prefsKey = (options && options.prefsKey) || DEFAULT_PREFS_KEY;
        let debounceTimer = null;

        function getSafeSessionStorage() {
            try {
                return global.sessionStorage || null;
            } catch (_err) {
                return null;
            }
        }

        function getSafeLocalStorage() {
            try {
                return global.localStorage || null;
            } catch (_err) {
                return null;
            }
        }

        function save(snapshot) {
            if (!storage || !snapshot) return false;
            try {
                const hasContent =
                    (snapshot.rawLyricsText && snapshot.rawLyricsText.trim().length > 0) ||
                    (Array.isArray(snapshot.lines) && snapshot.lines.length > 0);
                if (!hasContent) {
                    storage.removeItem(storageKey);
                    return false;
                }
                storage.setItem(storageKey, JSON.stringify(snapshot));
                return true;
            } catch (_err) {
                return false;
            }
        }

        function scheduleSave(getSnapshot, delayMs) {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(function () {
                debounceTimer = null;
                save(getSnapshot());
            }, typeof delayMs === 'number' ? delayMs : 450);
        }

        function load() {
            if (!storage) return null;
            try {
                const raw = storage.getItem(storageKey);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object') return null;
                const hasContent =
                    (parsed.rawLyricsText && parsed.rawLyricsText.trim().length > 0) ||
                    (Array.isArray(parsed.lines) && parsed.lines.length > 0);
                return hasContent ? parsed : null;
            } catch (_err) {
                return null;
            }
        }

        function clear() {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            if (!storage) return;
            try {
                storage.removeItem(storageKey);
            } catch (_err) {
                // Ignore storage restrictions
            }
        }

        function savePreferences(prefs) {
            if (!prefsStorage || !prefs || typeof prefs !== 'object') return false;
            try {
                prefsStorage.setItem(prefsKey, JSON.stringify(prefs));
                return true;
            } catch (_err) {
                return false;
            }
        }

        function loadPreferences() {
            if (!prefsStorage) return null;
            try {
                const raw = prefsStorage.getItem(prefsKey);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                return parsed && typeof parsed === 'object' ? parsed : null;
            } catch (_err) {
                return null;
            }
        }

        function clearPreferences() {
            if (!prefsStorage) return;
            try {
                prefsStorage.removeItem(prefsKey);
            } catch (_err) {
                // Ignore storage restrictions
            }
        }

        return {
            save: save,
            scheduleSave: scheduleSave,
            load: load,
            clear: clear,
            savePreferences: savePreferences,
            loadPreferences: loadPreferences,
            clearPreferences: clearPreferences,
        };
    }

    Lyricsync.Services.createDraftStorageService = createDraftStorageService;
})(window);
