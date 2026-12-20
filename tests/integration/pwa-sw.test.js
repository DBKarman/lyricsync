(function (global) {
    'use strict';

    const TF = global.TestFramework;
    const describe = TF.describeIntegration;
    const it = TF.it;
    const assert = TF.assert;

    async function loadSwIntoMockEnv() {
        const resp = await fetch('../sw.js');
        assert.equal(resp.status, 200, 'sw.js must be reachable over HTTP');
        const source = await resp.text();

        const handlers = Object.create(null);
        const cacheStores = Object.create(null);
        let skippedWaiting = false;
        let claimedClients = false;

        function getStore(name) {
            if (!cacheStores[name]) cacheStores[name] = new Map();
            const map = cacheStores[name];
            return {
                addAll: async function (urls) {
                    for (let i = 0; i < urls.length; i++) {
                        map.set(urls[i], { url: urls[i], status: 200, body: 'precached:' + urls[i] });
                    }
                },
                put: async function (req, res) {
                    const key = typeof req === 'string' ? req : req.url;
                    map.set(key, res);
                },
            };
        }

        const mockCaches = {
            open: async function (name) { return getStore(name); },
            keys: async function () { return Object.keys(cacheStores); },
            delete: async function (name) {
                const existed = Object.prototype.hasOwnProperty.call(cacheStores, name);
                delete cacheStores[name];
                return existed;
            },
            match: async function (req) {
                const key = typeof req === 'string' ? req : req.url;
                const names = Object.keys(cacheStores);
                for (let i = 0; i < names.length; i++) {
                    if (cacheStores[names[i]].has(key)) return cacheStores[names[i]].get(key);
                }
                return undefined;
            },
        };

        let fetchImpl = async function () {
            return { status: 200, type: 'basic', body: 'fresh-network', clone: function () { return { status: 200, type: 'basic', body: 'fresh-network-clone' }; } };
        };

        const mockSelf = {
            location: { origin: 'https://dbkarman.github.io' },
            addEventListener: function (type, fn) { handlers[type] = fn; },
            skipWaiting: async function () { skippedWaiting = true; },
            clients: { claim: async function () { claimedClients = true; } },
        };

        const swUrl = new URL('../sw.js', global.location.href).href;
        const runner = new Function('self', 'caches', 'fetch', source + '\n//# sourceURL=' + swUrl);
        runner(mockSelf, mockCaches, function (req) { return fetchImpl(req); });

        return {
            handlers: handlers,
            cacheStores: cacheStores,
            setFetch: function (fn) { fetchImpl = fn; },
            didSkipWaiting: function () { return skippedWaiting; },
            didClaimClients: function () { return claimedClients; },
        };
    }

    describe('Integration › Service Worker & PWA Contract', function () {
        it('install precaches all ASSETS and calls skipWaiting(); activate purges stale caches & claims clients', async function () {
            const env = await loadSwIntoMockEnv();
            env.cacheStores['lyricsync-v5.0-old'] = new Map([['stale', true]]);

            let installPromise = null;
            env.handlers.install({ waitUntil: function (p) { installPromise = p; } });
            await installPromise;

            assert.equal(env.didSkipWaiting(), true, 'install calls skipWaiting()');
            const activeCacheName = Object.keys(env.cacheStores).find(function (k) { return k !== 'lyricsync-v5.0-old'; });
            assert.ok(activeCacheName, 'Created active cache');
            assert.ok(env.cacheStores[activeCacheName].size >= 30, 'Precached all app assets');
            assert.ok(env.cacheStores[activeCacheName].has('./index.html'));
            assert.ok(env.cacheStores[activeCacheName].has('./js/workers/whisperChunkHelpers.js'));

            let activatePromise = null;
            env.handlers.activate({ waitUntil: function (p) { activatePromise = p; } });
            await activatePromise;

            assert.equal(env.didClaimClients(), true, 'activate calls clients.claim()');
            assert.deepEqual(Object.keys(env.cacheStores), [activeCacheName], 'Stale caches deleted');
        });

        it('fetch uses network-first when online, falls back to cache offline, and ignores POST / cross-origin', async function () {
            const env = await loadSwIntoMockEnv();
            let installPromise = null;
            env.handlers.install({ waitUntil: function (p) { installPromise = p; } });
            await installPromise;

            // 1. Online same-origin GET -> returns fresh network response and updates cache
            let responded = null;
            env.handlers.fetch({
                request: { method: 'GET', url: 'https://dbkarman.github.io/lyricsync/index.html' },
                respondWith: function (p) { responded = p; },
            });
            const onlineRes = await responded;
            assert.equal(onlineRes.body, 'fresh-network');

            // 2. Offline same-origin GET -> falls back to cached copy saved during online fetch
            env.setFetch(async function () { throw new Error('Network offline'); });
            let offlinePromise = null;
            env.handlers.fetch({
                request: { method: 'GET', url: 'https://dbkarman.github.io/lyricsync/index.html' },
                respondWith: function (p) { offlinePromise = p; },
            });
            const offlineRes = await offlinePromise;
            assert.equal(offlineRes.body, 'fresh-network-clone', 'Served cached response while offline');

            // 3. POST request ignored
            let postHandled = false;
            env.handlers.fetch({
                request: { method: 'POST', url: 'https://dbkarman.github.io/lyricsync/api' },
                respondWith: function () { postHandled = true; },
            });
            assert.equal(postHandled, false, 'POST requests must bypass SW cache');

            // 4. Cross-origin request (e.g. Hugging Face / CDN) ignored
            let crossHandled = false;
            env.handlers.fetch({
                request: { method: 'GET', url: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/+esm' },
                respondWith: function () { crossHandled = true; },
            });
            assert.equal(crossHandled, false, 'Cross-origin requests must bypass SW cache');

            // 5. Non-200 same-origin response is returned without overwriting cache
            env.setFetch(async function () {
                return { status: 404, type: 'basic', body: 'not-found' };
            });
            let notFoundPromise = null;
            env.handlers.fetch({
                request: { method: 'GET', url: 'https://dbkarman.github.io/lyricsync/missing.txt' },
                respondWith: function (p) { notFoundPromise = p; },
            });
            const notFoundRes = await notFoundPromise;
            assert.equal(notFoundRes.status, 404);
        });

        it('manifest.json and icon.svg are valid and preserve classic dark theme colors', async function () {
            const mResp = await fetch('../manifest.json');
            assert.equal(mResp.status, 200);
            const manifest = await mResp.json();
            assert.equal(manifest.background_color, '#131417');
            assert.equal(manifest.theme_color, '#000000');
            assert.equal(manifest.start_url, './index.html');
            assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);

            const iconResp = await fetch('../icon.svg');
            assert.equal(iconResp.status, 200);
            const svgText = await iconResp.text();
            assert.includes(svgText, '<svg');
        });
    });
})(window);
