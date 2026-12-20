(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    function detectFirefoxMobile() {
        return /android.+firefox\//i.test(navigator.userAgent || '');
    }

    function downloadTextFile(filename, text, mimeType) {
        const blob = new Blob([text], { type: mimeType || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 1000);
    }

    function readTextFile(file) {
        return new Promise(function (resolve, reject) {
            if (!file) {
                reject(new Error('No file provided.'));
                return;
            }
            const reader = new FileReader();
            reader.onload = function () {
                resolve(typeof reader.result === 'string' ? reader.result : '');
            };
            reader.onerror = function () {
                reject(new Error('Could not read file: ' + file.name));
            };
            reader.readAsText(file);
        });
    }

    function fallbackExecCommandCopy(text) {
        if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
            return false;
        }
        const ta = document.createElement('textarea');
        ta.value = String(text || '');
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        let ok = false;
        try {
            ok = Boolean(document.execCommand('copy'));
        } catch (_err) {
            ok = false;
        }
        document.body.removeChild(ta);
        return ok;
    }

    function copyToClipboard(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            return navigator.clipboard.writeText(text).catch(function (err) {
                if (fallbackExecCommandCopy(text)) return;
                throw err;
            });
        }
        if (fallbackExecCommandCopy(text)) {
            return Promise.resolve();
        }
        return Promise.reject(new Error('Clipboard API unavailable.'));
    }

    Lyricsync.Services.Download = {
        detectFirefoxMobile: detectFirefoxMobile,
        downloadTextFile: downloadTextFile,
        readTextFile: readTextFile,
        copyToClipboard: copyToClipboard,
    };
})(window);
