(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Screen 1 (Enter Lyrics) view.
     * Supports plain lyrics input, drag-and-drop or file import of .lrc/.srt/.vtt/.txt,
     * auto-detection of pasted .lrc timestamps, and lyrics cleanup helpers.
     */
    function createLyricsView(deps) {
        const textarea = deps.textarea;
        const importInput = deps.importInput;
        const importBtn = deps.importBtn;
        const cleanBlankBtn = deps.cleanBlankBtn;
        const stripSectionsBtn = deps.stripSectionsBtn;
        const trimSpacesBtn = deps.trimSpacesBtn;
        const clearLyricsBtn = deps.clearLyricsBtn;
        const statsEl = deps.statsEl;
        const nextBtn = deps.nextBtn;
        const onNext = deps.onNext;
        const store = deps.store;
        const lrc = deps.lrc;
        const formats = deps.formats;
        const download = deps.download;
        const notifications = deps.notifications;
        const onFirstInput = deps.onFirstInput;

        let triggeredFirstInput = false;

        function updateStats(text) {
            if (!statsEl) return;
            const raw = String(text || '');
            const nonEmptyLines = raw
                .replace(/\r\n?/g, '\n')
                .split('\n')
                .filter(function (l) {
                    return l.trim().length > 0;
                });
            const words = raw.trim() ? raw.trim().split(/\s+/).length : 0;
            statsEl.textContent =
                nonEmptyLines.length +
                (nonEmptyLines.length === 1 ? ' line' : ' lines') +
                (words > 0 ? ' • ' + words + (words === 1 ? ' word' : ' words') : '');
        }

        function notifyFirstInputIfNeeded() {
            if (!triggeredFirstInput && store.hasLyrics()) {
                triggeredFirstInput = true;
                if (typeof onFirstInput === 'function') {
                    onFirstInput();
                }
            }
        }

        function tryImportStructuredText(text, filename) {
            const parsedMatch = formats.parseText(text, filename);
            if (!parsedMatch || !parsedMatch.result || parsedMatch.result.lines.length === 0) {
                return false;
            }
            const parsed = parsedMatch.result;
            const syncedCount = parsed.lines.filter(function (l) {
                return typeof l.time === 'number';
            }).length;

            if (syncedCount === 0 && !/\.lrc$/i.test(filename || '')) {
                return false;
            }

            store.importParsedLrc(parsed);
            notifyFirstInputIfNeeded();
            notifications.info(
                'Imported ' +
                    parsed.lines.length +
                    ' lines' +
                    (syncedCount > 0 ? ' (' + syncedCount + ' synced)' : '') +
                    (filename ? ' from ' + filename : '') +
                    '.',
                4000
            );
            return true;
        }

        function handleImportedFile(file) {
            if (!file) return;
            download
                .readTextFile(file)
                .then(function (content) {
                    if (!tryImportStructuredText(content, file.name)) {
                        store.setRawLyrics(content, 'import');
                        textarea.value = content;
                        notifyFirstInputIfNeeded();
                        notifications.info('Loaded lyrics from ' + file.name, 3000);
                    }
                })
                .catch(function (err) {
                    notifications.warn(err && err.message ? err.message : 'Could not read lyrics file.', 4000);
                });
        }

        textarea.addEventListener('input', function () {
            store.setRawLyrics(textarea.value, 'user');
            updateStats(textarea.value);
            notifyFirstInputIfNeeded();
        });

        // Auto-detect pasted .lrc / .srt content directly into Screen 1.
        // Guard against single-line snippet pastes overwriting existing lyrics unless empty/all-selected.
        textarea.addEventListener('paste', function (e) {
            const clip = e.clipboardData || global.clipboardData;
            if (!clip) return;
            const pasted = clip.getData('text');
            if (!pasted) return;
            const parsedMatch = formats.parseText(pasted, '');
            if (!parsedMatch || !parsedMatch.result) return;

            const existing = textarea.value;
            const allSelected =
                textarea.selectionStart === 0 && textarea.selectionEnd === existing.length;
            const syncedCount = parsedMatch.result.lines.filter(function (l) {
                return typeof l.time === 'number';
            }).length;

            if (existing.trim().length > 0 && !allSelected && syncedCount < 2) return;
            e.preventDefault();
            tryImportStructuredText(pasted, '');
        });

        // Drag-and-drop .lrc / .srt / .txt onto textarea
        ['dragenter', 'dragover'].forEach(function (evtName) {
            textarea.addEventListener(evtName, function (e) {
                e.preventDefault();
                e.stopPropagation();
                textarea.classList.add('drag-over');
            });
        });

        ['dragleave', 'drop'].forEach(function (evtName) {
            textarea.addEventListener(evtName, function (e) {
                e.preventDefault();
                e.stopPropagation();
                textarea.classList.remove('drag-over');
            });
        });

        textarea.addEventListener('drop', function (e) {
            const files = e.dataTransfer && e.dataTransfer.files;
            if (files && files.length > 0) {
                handleImportedFile(files[0]);
            }
        });

        if (importBtn && importInput) {
            importBtn.addEventListener('click', function () {
                importInput.value = '';
                importInput.click();
            });
            importInput.addEventListener('change', function (e) {
                const file = e.target.files && e.target.files[0];
                if (file) handleImportedFile(file);
            });
        }

        if (cleanBlankBtn) {
            cleanBlankBtn.addEventListener('click', function () {
                if (!textarea.value.trim()) return;
                const cleaned = lrc.cleanLyricsText(textarea.value, { removeBlankLines: true });
                textarea.value = cleaned;
                store.setRawLyrics(cleaned, 'clean');
                notifications.info('Removed blank lines.', 2000);
            });
        }

        if (stripSectionsBtn) {
            stripSectionsBtn.addEventListener('click', function () {
                if (!textarea.value.trim()) return;
                const cleaned = lrc.cleanLyricsText(textarea.value, { removeSectionHeaders: true });
                textarea.value = cleaned;
                store.setRawLyrics(cleaned, 'clean');
                updateStats(cleaned);
                notifications.info('Stripped [Section] headers.', 2000);
            });
        }

        if (trimSpacesBtn) {
            trimSpacesBtn.addEventListener('click', function () {
                if (!textarea.value.trim()) return;
                const cleaned = lrc.cleanLyricsText(textarea.value, { collapseSpaces: true });
                textarea.value = cleaned;
                store.setRawLyrics(cleaned, 'clean');
                updateStats(cleaned);
                notifications.info('Trimmed extra spaces.', 2000);
            });
        }

        if (clearLyricsBtn) {
            clearLyricsBtn.addEventListener('click', function () {
                if (!textarea.value) return;
                textarea.value = '';
                store.setRawLyrics('', 'clear');
                updateStats('');
                notifications.info('Cleared lyrics text.', 2000);
                textarea.focus();
            });
        }

        if (nextBtn && typeof onNext === 'function') {
            nextBtn.addEventListener('click', onNext);
        }

        const unsubscribe = store.subscribe(function (state, changeType) {
            if (changeType === 'rawLyrics') {
                if (textarea.value !== state.rawLyricsText) {
                    textarea.value = state.rawLyricsText;
                }
                updateStats(state.rawLyricsText);
            }
        });

        updateStats(textarea.value);

        return {
            focus: function () {
                textarea.focus();
            },
            destroy: unsubscribe,
        };
    }

    Lyricsync.UI.createLyricsView = createLyricsView;
})(window);
