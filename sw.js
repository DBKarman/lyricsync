'use strict';

const CACHE_NAME = 'lyricsync-v6.1.0';
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './favicon.ico',
    './favicon-48x48.png',
    './icon-192.png',
    './icon.svg',
    './apple-touch-icon.png',
    './og-image.png',
    './manifest.json',
    './LICENSE',
    './js/core/eventBus.js',
    './js/core/debug.js',
    './js/core/commands.js',
    './js/core/store.js',
    './js/domain/lrc.js',
    './js/domain/syncStrategies.js',
    './js/domain/vocalIsolator.js',
    './js/domain/aligner.js',
    './js/domain/formats.js',
    './js/services/tagReader.js',
    './js/services/audio.js',
    './js/services/download.js',
    './js/services/waveform.js',
    './js/services/draftStorage.js',
    './js/services/autoSync.js',
    './js/workers/whisperChunkHelpers.js',
    './js/workers/whisperWorker.js',
    './js/controllers/workflowController.js',
    './js/commands/defaultCommands.js',
    './js/ui/notifications.js',
    './js/ui/modal.js',
    './js/ui/navView.js',
    './js/ui/lyricsView.js',
    './js/ui/uploadView.js',
    './js/ui/songInfoView.js',
    './js/ui/optionsView.js',
    './js/ui/syncTableView.js',
    './js/ui/waveformView.js',
    './js/ui/playerBarView.js',
    './js/ui/moreMenuView.js',
    './js/ui/autoSyncView.js',
    './js/ui/karaokeView.js',
    './js/app.js',
];

self.addEventListener('install', function (event) {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then(function (cache) {
                return cache.addAll(ASSETS);
            })
            .then(function () {
                return self.skipWaiting();
            })
    );
});

self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches
            .keys()
            .then(function (keys) {
                return Promise.all(
                    keys
                        .filter(function (k) {
                            return k !== CACHE_NAME;
                        })
                        .map(function (k) {
                            return caches.delete(k);
                        })
                );
            })
            .then(function () {
                return self.clients.claim();
            })
    );
});

/**
 * Network-first with offline cache fallback:
 * Always delivers fresh GitHub Pages deployments immediately when online,
 * while remaining 100% functional offline from cache.
 */
self.addEventListener('fetch', function (event) {
    if (event.request.method !== 'GET') return;
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;

    event.respondWith(
        fetch(event.request)
            .then(function (response) {
                if (response && response.status === 200 && response.type === 'basic') {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then(function (cache) {
                        cache.put(event.request, copy);
                    });
                }
                return response;
            })
            .catch(function () {
                return caches.match(event.request);
            })
    );
});
