(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    const FOCUSABLE_SELECTOR =
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function getFocusableElements(container) {
        return Array.prototype.slice.call(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(function (el) {
            return !el.closest('.hidden') && el.offsetParent !== null;
        });
    }

    /**
     * Accessible modal dialog service wrapping #modalBackdrop with Tab focus trap & focus restoration.
     */
    function createModalService(elements) {
        const backdrop = elements.backdrop;
        const titleEl = elements.title;
        const bodyEl = elements.body;
        const closeBtn = elements.closeButton;
        const onClose = typeof elements.onClose === 'function' ? elements.onClose : null;

        let openState = false;
        let previousFocus = null;

        function onBackdropClick(e) {
            if (e.target === backdrop) close();
        }

        function onKeydown(e) {
            if (!openState || e.key !== 'Tab') return;
            const focusables = getFocusableElements(backdrop);
            if (focusables.length === 0) return;

            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = document.activeElement;

            if (e.shiftKey) {
                if (active === first || !backdrop.contains(active)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (active === last || !backdrop.contains(active)) {
                e.preventDefault();
                first.focus();
            }
        }

        function open(title, content) {
            previousFocus = document.activeElement;
            openState = true;
            titleEl.textContent = '';
            if (title && typeof title === 'object' && typeof title.text === 'string') {
                titleEl.appendChild(document.createTextNode(title.text));
                if (title.badge) {
                    titleEl.appendChild(document.createTextNode(' '));
                    const badge = document.createElement('span');
                    badge.className = title.badgeClass || 'betaTag';
                    badge.textContent = title.badge;
                    titleEl.appendChild(badge);
                }
            } else {
                titleEl.textContent = title || '';
            }
            bodyEl.textContent = '';

            if (typeof content === 'function') {
                content(bodyEl);
            } else {
                bodyEl.textContent = String(content || '');
            }

            backdrop.classList.remove('hidden');
            if (closeBtn) closeBtn.focus();
        }

        function close() {
            if (!openState) return;
            openState = false;
            backdrop.classList.add('hidden');
            if (onClose) onClose();
            if (previousFocus && typeof previousFocus.focus === 'function') {
                previousFocus.focus();
            }
            previousFocus = null;
        }

        function isOpen() {
            return openState;
        }

        function destroy() {
            if (closeBtn) closeBtn.removeEventListener('click', close);
            backdrop.removeEventListener('click', onBackdropClick);
            backdrop.removeEventListener('keydown', onKeydown);
        }

        if (closeBtn) {
            closeBtn.addEventListener('click', close);
        }
        backdrop.addEventListener('click', onBackdropClick);
        backdrop.addEventListener('keydown', onKeydown);

        return {
            open: open,
            close: close,
            isOpen: isOpen,
            destroy: destroy,
        };
    }

    Lyricsync.UI.createModalService = createModalService;
})(window);
