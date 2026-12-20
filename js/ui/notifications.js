(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    /**
     * Queued #WarningBox notification service preserving the classic Lyricsync look.
     */
    function createNotificationService(warningBoxEl) {
        const queue = [];
        let active = false;
        let showTimer = null;
        let hideTimer = null;

        function clearTimers() {
            if (showTimer) {
                clearTimeout(showTimer);
                showTimer = null;
            }
            if (hideTimer) {
                clearTimeout(hideTimer);
                hideTimer = null;
            }
        }

        function processNext() {
            if (queue.length === 0) {
                active = false;
                return;
            }
            active = true;
            const item = queue.shift();

            warningBoxEl.textContent = item.message;
            warningBoxEl.style.backgroundColor =
                item.backgroundColor && item.backgroundColor !== 'default'
                    ? item.backgroundColor
                    : 'rgb(131, 13, 13)';
            warningBoxEl.style.color =
                item.textColor && item.textColor !== 'default' ? item.textColor : '#ffffff';

            warningBoxEl.style.display = 'block';
            void warningBoxEl.offsetWidth;
            warningBoxEl.style.opacity = '1';

            showTimer = setTimeout(function () {
                warningBoxEl.style.opacity = '0';
                hideTimer = setTimeout(function () {
                    warningBoxEl.style.display = 'none';
                    processNext();
                }, 220);
            }, item.durationMs);
        }

        function show(message, options) {
            const opts = options || {};
            const entry = {
                message: String(message || ''),
                durationMs: typeof opts.durationMs === 'number' ? opts.durationMs : 4000,
                backgroundColor: opts.backgroundColor || 'default',
                textColor: opts.textColor || 'default',
            };

            if (opts.immediate) {
                clearTimers();
                queue.length = 0;
                queue.push(entry);
                processNext();
                return;
            }

            // Avoid flooding duplicate consecutive messages
            const last = queue[queue.length - 1];
            if (last && last.message === entry.message) return;

            queue.push(entry);
            if (!active) {
                processNext();
            }
        }

        function warn(message, durationMs) {
            show(message, { durationMs: durationMs || 4000, backgroundColor: 'default', immediate: true });
        }

        function info(message, durationMs) {
            show(message, { durationMs: durationMs || 3500, backgroundColor: '#1f6934', textColor: '#ffffff' });
        }

        function dismissCurrent() {
            if (!active) return;
            clearTimers();
            warningBoxEl.style.opacity = '0';
            hideTimer = setTimeout(function () {
                warningBoxEl.style.display = 'none';
                processNext();
            }, 150);
        }

        warningBoxEl.title = 'Click to dismiss';
        warningBoxEl.addEventListener('click', dismissCurrent);

        function destroy() {
            clearTimers();
            queue.length = 0;
            active = false;
            warningBoxEl.style.display = 'none';
            warningBoxEl.style.opacity = '0';
            warningBoxEl.removeEventListener('click', dismissCurrent);
        }

        return {
            show: show,
            warn: warn,
            info: info,
            dismiss: dismissCurrent,
            destroy: destroy,
        };
    }

    Lyricsync.UI.createNotificationService = createNotificationService;
})(window);
