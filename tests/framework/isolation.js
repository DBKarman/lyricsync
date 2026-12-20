(function (global) {
    'use strict';

    const TF = (global._TFInternal = global._TFInternal || {});

    // ================= SEEDED PRNG & FUZZING =================
    function createRng(seed) {
        let a = (seed >>> 0) || 1;
        return {
            next: function () {
                a |= 0;
                a = (a + 0x6d2b79f5) | 0;
                let t = Math.imul(a ^ (a >>> 15), 1 | a);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            },
            int: function (min, max) {
                return min + Math.floor(this.next() * (max - min + 1));
            },
            pick: function (arr) {
                return arr[this.int(0, arr.length - 1)];
            },
            bytes: function (len) {
                const out = new Uint8Array(len);
                for (let i = 0; i < len; i++) out[i] = this.int(0, 255);
                return out;
            },
            shuffle: function (arr) {
                const copy = arr.slice();
                for (let i = copy.length - 1; i > 0; i--) {
                    const j = this.int(0, i);
                    const tmp = copy[i];
                    copy[i] = copy[j];
                    copy[j] = tmp;
                }
                return copy;
            },
        };
    }

    function forAll(seed, iterations, generator, property) {
        const rng = createRng(seed);
        for (let i = 0; i < iterations; i++) {
            const sample = generator(rng, i);
            try {
                property(sample, i);
            } catch (err) {
                throw new Error(
                    'Fuzz failed [seed=' +
                        seed +
                        ', iter=' +
                        i +
                        ']: ' +
                        (err && err.message ? err.message : err)
                );
            }
        }
    }

    // ================= GLOBAL LEAK DETECTOR =================
    let baselineWindowKeys = null;
    function getCleanWindowKeys() {
        if (baselineWindowKeys) return baselineWindowKeys;
        const blank = document.createElement('iframe');
        blank.style.display = 'none';
        document.body.appendChild(blank);
        baselineWindowKeys = new Set(Object.getOwnPropertyNames(blank.contentWindow));
        document.body.removeChild(blank);
        return baselineWindowKeys;
    }

    function assertNoGlobalLeaks(win, allowedExtras) {
        const base = getCleanWindowKeys();
        const allowed = new Set(['Lyricsync'].concat(allowedExtras || []));
        const leaked = Object.getOwnPropertyNames(win).filter(function (k) {
            return !base.has(k) && !allowed.has(k) && !/^\d+$/.test(k);
        });
        if (leaked.length > 0) {
            TF.fail('Unexpected global variables leaked onto window: ' + leaked.join(', '));
        }
    }

    // ================= PER-TEST DOM SANDBOX =================
    function getSandbox() {
        let el = document.getElementById('unit-sandbox');
        if (!el) {
            el = document.createElement('div');
            el.id = 'unit-sandbox';
            el.style.position = 'fixed';
            el.style.left = '-9999px';
            el.style.top = '0';
            document.body.appendChild(el);
        }
        return el;
    }

    function resetSandbox() {
        const el = document.getElementById('unit-sandbox');
        if (el) el.textContent = '';
    }

    // ================= RESOURCE & LISTENER LEAK SENTINEL =================
    function createLeakTracker(targetWin) {
        const win = targetWin || global;
        const doc = win.document;

        const origCreateUrl = win.URL.createObjectURL;
        const origRevokeUrl = win.URL.revokeObjectURL;
        const origWinAdd = win.addEventListener;
        const origWinRem = win.removeEventListener;
        const origDocAdd = doc.addEventListener;
        const origDocRem = doc.removeEventListener;
        const origAudioCtx = win.AudioContext;

        const activeUrls = new Set();
        const winListeners = [];
        const docListeners = [];
        const createdAudioContexts = [];
        let closedAudioContexts = 0;
        let restored = false;

        win.URL.createObjectURL = function () {
            const url = origCreateUrl.apply(win.URL, arguments);
            activeUrls.add(url);
            return url;
        };
        win.URL.revokeObjectURL = function (url) {
            activeUrls.delete(url);
            return origRevokeUrl.apply(win.URL, arguments);
        };

        win.addEventListener = function (type, fn, opts) {
            winListeners.push({ type: type, fn: fn });
            return origWinAdd.apply(win, arguments);
        };
        win.removeEventListener = function (type, fn, opts) {
            const idx = winListeners.findIndex(function (e) { return e.type === type && e.fn === fn; });
            if (idx !== -1) winListeners.splice(idx, 1);
            return origWinRem.apply(win, arguments);
        };

        doc.addEventListener = function (type, fn, opts) {
            docListeners.push({ type: type, fn: fn });
            return origDocAdd.apply(doc, arguments);
        };
        doc.removeEventListener = function (type, fn, opts) {
            const idx = docListeners.findIndex(function (e) { return e.type === type && e.fn === fn; });
            if (idx !== -1) docListeners.splice(idx, 1);
            return origDocRem.apply(doc, arguments);
        };

        if (typeof origAudioCtx === 'function') {
            win.AudioContext = function () {
                const instance = new origAudioCtx();
                createdAudioContexts.push(instance);
                const origClose = instance.close.bind(instance);
                instance.close = function () {
                    closedAudioContexts++;
                    return origClose();
                };
                return instance;
            };
            win.AudioContext.prototype = origAudioCtx.prototype;
        }

        function getStats() {
            return {
                leakedUrls: Array.from(activeUrls),
                leakedWinListeners: winListeners.map(function (e) { return e.type; }),
                leakedDocListeners: docListeners.map(function (e) { return e.type; }),
                createdAudioContexts: createdAudioContexts.length,
                closedAudioContexts: closedAudioContexts,
            };
        }

        function assertNoLeaks(label) {
            const s = getStats();
            const prefix = label ? label + ': ' : '';
            if (s.leakedUrls.length > 0) {
                TF.fail(prefix + 'Leaked ObjectURL(s): ' + s.leakedUrls.length);
            }
            if (s.leakedWinListeners.length > 0) {
                TF.fail(prefix + 'Leaked window event listener(s): ' + s.leakedWinListeners.join(', '));
            }
            if (s.leakedDocListeners.length > 0) {
                TF.fail(prefix + 'Leaked document event listener(s): ' + s.leakedDocListeners.join(', '));
            }
            if (s.createdAudioContexts > s.closedAudioContexts) {
                TF.fail(
                    prefix +
                        'Leaked AudioContext(s): created ' +
                        s.createdAudioContexts +
                        ', closed ' +
                        s.closedAudioContexts
                );
            }
        }

        function restore() {
            if (restored) return;
            restored = true;
            win.URL.createObjectURL = origCreateUrl;
            win.URL.revokeObjectURL = origRevokeUrl;
            win.addEventListener = origWinAdd;
            win.removeEventListener = origWinRem;
            doc.addEventListener = origDocAdd;
            doc.removeEventListener = origDocRem;
            if (origAudioCtx) win.AudioContext = origAudioCtx;
        }

        return {
            getStats: getStats,
            assertNoLeaks: assertNoLeaks,
            restore: restore,
        };
    }

    TF.fuzz = {
        createRng: createRng,
        forAll: forAll,
    };
    TF.assertNoGlobalLeaks = assertNoGlobalLeaks;
    TF.sandbox = {
        get: getSandbox,
        reset: resetSandbox,
    };
    TF.leaks = {
        track: createLeakTracker,
    };
})(window);
