(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Screen 3 (Song Info) view: title/artist/album inputs, time offset selector, and Options link.
     */
    function createSongInfoView(deps) {
        const form = deps.form;
        const titleInput = deps.titleInput;
        const artistInput = deps.artistInput;
        const albumInput = deps.albumInput;
        const byInput = deps.byInput;
        const offsetSelect = deps.offsetSelect;
        const openOptionsBtn = deps.openOptionsBtn;
        const store = deps.store;
        const onSubmit = deps.onSubmit;
        const onOpenOptions = deps.onOpenOptions;

        titleInput.addEventListener('input', function () {
            store.setMeta({ title: titleInput.value }, 'user');
        });
        artistInput.addEventListener('input', function () {
            store.setMeta({ artist: artistInput.value }, 'user');
        });
        albumInput.addEventListener('input', function () {
            store.setMeta({ album: albumInput.value }, 'user');
        });
        if (byInput) {
            byInput.addEventListener('input', function () {
                store.setMeta({ by: byInput.value }, 'user');
            });
        }

        offsetSelect.addEventListener('change', function () {
            store.setTimeOffset(offsetSelect.value);
        });

        if (form && typeof onSubmit === 'function') {
            form.addEventListener('submit', function (e) {
                e.preventDefault();
                onSubmit();
            });
        }

        if (openOptionsBtn && typeof onOpenOptions === 'function') {
            openOptionsBtn.addEventListener('click', onOpenOptions);
        }

        function flashField(inputEl) {
            inputEl.classList.add('field-warning');
            inputEl.focus();
            setTimeout(function () {
                inputEl.classList.remove('field-warning');
            }, 600);
        }

        function highlightMissingRequired() {
            const meta = store.getState().meta;
            if (meta.title.trim() === '') {
                flashField(titleInput);
            } else if (meta.artist.trim() === '') {
                flashField(artistInput);
            }
        }

        const unsubscribe = store.subscribe(function (state, changeType) {
            if (changeType === 'meta') {
                if (titleInput.value !== state.meta.title) titleInput.value = state.meta.title;
                if (artistInput.value !== state.meta.artist) artistInput.value = state.meta.artist;
                if (albumInput.value !== state.meta.album) albumInput.value = state.meta.album;
                if (byInput && byInput.value !== state.meta.by) byInput.value = state.meta.by;
            } else if (changeType === 'offset') {
                const targetVal = state.timeOffset === 0 ? '0' : state.timeOffset.toFixed(3);
                if (offsetSelect.value !== targetVal) {
                    offsetSelect.value = targetVal;
                }
            }
        });

        const initOffset = store.getState().timeOffset;
        const initTarget = initOffset === 0 ? '0' : initOffset.toFixed(3);
        if (offsetSelect.value !== initTarget) {
            offsetSelect.value = initTarget;
        }

        return {
            highlightMissingRequired: highlightMissingRequired,
            destroy: unsubscribe,
        };
    }

    Lyricsync.UI.createSongInfoView = createSongInfoView;
})(window);
