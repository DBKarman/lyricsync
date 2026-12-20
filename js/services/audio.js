(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Services = Lyricsync.Services || {};

    const AUDIO_EXTENSIONS = /\.(mp3|wav|flac|ogg|oga|m4a|aac|opus|webm|mp4)$/i;
    const PLAYBACK_RATES = [0.5, 0.75, 1.0, 1.25, 1.5];

    function isLikelyAudioFile(file) {
        if (!file) return false;
        if (file.type && file.type.toLowerCase().startsWith('audio/')) {
            return true;
        }
        return AUDIO_EXTENSIONS.test(file.name || '');
    }

    /**
     * Audio Playback, Metadata & Media Session Service.
     */
    function createAudioService(audioElement, deps) {
        const lrc = (deps && deps.lrc) || Lyricsync.Domain.LRC;
        const tagReader = (deps && deps.tagReader) || Lyricsync.Services.TagReader;
        const bus = (deps && deps.eventBus) || Lyricsync.Core.createEventBus();

        let currentObjectUrl = null;
        let currentFile = null;
        let lastNonZeroVolume = 0.8;
        let rafId = null;
        let isMetadataReady = false;

        audioElement.volume = lastNonZeroVolume;

        function stopTickLoop() {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        }

        function getDuration() {
            return Number.isFinite(audioElement.duration) && audioElement.duration > 0
                ? audioElement.duration
                : 0;
        }

        function getCurrentTime() {
            return Number.isFinite(audioElement.currentTime) ? audioElement.currentTime : 0;
        }

        function getPlaybackSnapshot() {
            return {
                currentTime: getCurrentTime(),
                duration: getDuration(),
                paused: audioElement.paused,
                ended: audioElement.ended,
                loading: currentFile !== null && !isMetadataReady,
            };
        }

        function startTickLoop() {
            if (rafId !== null) return;
            function step() {
                bus.emit('tick', getPlaybackSnapshot());
                if (!audioElement.paused && !audioElement.ended) {
                    rafId = requestAnimationFrame(step);
                } else {
                    rafId = null;
                }
            }
            rafId = requestAnimationFrame(step);
        }

        function setupMediaSessionHandlers() {
            if (!('mediaSession' in navigator)) return;
            try {
                navigator.mediaSession.setActionHandler('play', function () {
                    play();
                });
                navigator.mediaSession.setActionHandler('pause', function () {
                    pause();
                });
                navigator.mediaSession.setActionHandler('seekbackward', function (details) {
                    seekBy(-(details && details.seekOffset ? details.seekOffset : 5));
                });
                navigator.mediaSession.setActionHandler('seekforward', function (details) {
                    seekBy(details && details.seekOffset ? details.seekOffset : 5);
                });
                navigator.mediaSession.setActionHandler('seekto', function (details) {
                    if (details && typeof details.seekTime === 'number') {
                        seekTo(details.seekTime);
                    }
                });
            } catch (_err) {
                // Unsupported action handler in some browsers
            }
        }

        function updateMediaSessionMetadata(meta) {
            if (!('mediaSession' in navigator) || typeof global.MediaMetadata !== 'function') return;
            try {
                navigator.mediaSession.metadata = new global.MediaMetadata({
                    title: (meta && meta.title) || (currentFile ? currentFile.name : 'Lyricsync'),
                    artist: (meta && meta.artist) || 'Lyricsync',
                    album: (meta && meta.album) || '',
                });
            } catch (_err) {
                // Ignore unsupported metadata
            }
        }

        function updateMediaSessionState(playing) {
            if (!('mediaSession' in navigator)) return;
            try {
                navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
            } catch (_err) {
                // Ignore
            }
        }

        function clearMediaSessionHandlers() {
            if (!('mediaSession' in navigator)) return;
            ['play', 'pause', 'seekbackward', 'seekforward', 'seekto'].forEach(function (action) {
                try {
                    navigator.mediaSession.setActionHandler(action, null);
                } catch (_err) {
                    // Ignore unsupported action
                }
            });
        }

        setupMediaSessionHandlers();

        function onPlay() {
            updateMediaSessionState(true);
            bus.emit('playstate', { playing: true });
            startTickLoop();
        }

        function onPause() {
            stopTickLoop();
            updateMediaSessionState(false);
            bus.emit('playstate', { playing: false });
            bus.emit('tick', getPlaybackSnapshot());
        }

        function onEnded() {
            stopTickLoop();
            updateMediaSessionState(false);
            bus.emit('playstate', { playing: false, ended: true });
            bus.emit('tick', getPlaybackSnapshot());
        }

        function onTimeUpdate() {
            bus.emit('tick', getPlaybackSnapshot());
        }

        function onLoadedMetadata() {
            isMetadataReady = true;
            bus.emit('metadata', {
                duration: getDuration(),
                file: currentFile,
            });
            bus.emit('tick', getPlaybackSnapshot());
        }

        function onVolumeChange() {
            bus.emit('volume', {
                volume: audioElement.volume,
                muted: audioElement.muted || audioElement.volume === 0,
            });
        }

        function onRateChange() {
            bus.emit('rate', { rate: audioElement.playbackRate });
        }

        function onError() {
            stopTickLoop();
            isMetadataReady = true;
            bus.emit('playstate', { playing: false });
            const err = audioElement.error;
            let message = 'Could not decode this audio file. Try MP3, WAV, FLAC, OGG, or M4A.';
            if (err && err.code === 4) {
                message = 'This audio format is not supported by your browser.';
            }
            bus.emit('error', { message: message, code: err ? err.code : 0 });
        }

        const audioListeners = [
            ['play', onPlay],
            ['pause', onPause],
            ['ended', onEnded],
            ['timeupdate', onTimeUpdate],
            ['loadedmetadata', onLoadedMetadata],
            ['volumechange', onVolumeChange],
            ['ratechange', onRateChange],
            ['error', onError],
        ];
        audioListeners.forEach(function (pair) {
            audioElement.addEventListener(pair[0], pair[1]);
        });

        function loadFile(file) {
            if (!file) {
                return Promise.reject(new Error('No file selected.'));
            }
            if (!isLikelyAudioFile(file)) {
                return Promise.reject(
                    new Error('Unsupported file type. Please select an audio file (MP3, WAV, FLAC, OGG, M4A, AAC).')
                );
            }

            audioElement.pause();
            stopTickLoop();
            isMetadataReady = false;

            if (currentObjectUrl) {
                URL.revokeObjectURL(currentObjectUrl);
                currentObjectUrl = null;
            }

            currentFile = file;
            currentObjectUrl = URL.createObjectURL(file);
            audioElement.src = currentObjectUrl;
            audioElement.load();
            bus.emit('tick', getPlaybackSnapshot());

            return tagReader.readTags(file, lrc).then(function (metadata) {
                updateMediaSessionMetadata(metadata);
                bus.emit('fileLoaded', { file: file, metadata: metadata });
                return { file: file, metadata: metadata };
            });
        }

        function play() {
            if (!currentFile) return Promise.resolve();
            const promise = audioElement.play();
            if (promise && typeof promise.catch === 'function') {
                return promise.catch(function (err) {
                    bus.emit('playstate', { playing: false });
                    bus.emit('error', {
                        message: 'Playback could not start: ' + (err && err.message ? err.message : 'Unknown error'),
                    });
                });
            }
            return Promise.resolve();
        }

        function pause() {
            audioElement.pause();
        }

        function togglePlay() {
            if (audioElement.paused || audioElement.ended) {
                return play();
            }
            pause();
            return Promise.resolve();
        }

        function seekTo(seconds) {
            const dur = getDuration();
            if (dur <= 0) return;
            audioElement.currentTime = lrc.clampTime(seconds, dur);
            bus.emit('tick', getPlaybackSnapshot());
        }

        function seekBy(deltaSeconds) {
            const dur = getDuration();
            if (dur <= 0) return;
            seekTo(getCurrentTime() + deltaSeconds);
        }

        function setVolume(vol) {
            const clamped = Math.max(0, Math.min(1, Number(vol) || 0));
            if (clamped > 0) {
                lastNonZeroVolume = clamped;
                audioElement.muted = false;
            }
            audioElement.volume = clamped;
        }

        function toggleMute() {
            if (audioElement.muted || audioElement.volume === 0) {
                audioElement.muted = false;
                if (audioElement.volume === 0) {
                    audioElement.volume = lastNonZeroVolume > 0 ? lastNonZeroVolume : 0.8;
                }
                return false;
            }
            lastNonZeroVolume = audioElement.volume;
            audioElement.muted = true;
            return true;
        }

        function setPlaybackRate(rate) {
            const clamped = Math.max(0.25, Math.min(2.0, Number(rate) || 1));
            audioElement.playbackRate = clamped;
            return audioElement.playbackRate;
        }

        function stepPlaybackRate(direction) {
            const current = audioElement.playbackRate;
            let closestIdx = 0;
            let bestDiff = Infinity;
            for (let i = 0; i < PLAYBACK_RATES.length; i++) {
                const diff = Math.abs(PLAYBACK_RATES[i] - current);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    closestIdx = i;
                }
            }
            const nextIdx = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, closestIdx + (direction > 0 ? 1 : -1)));
            return setPlaybackRate(PLAYBACK_RATES[nextIdx]);
        }

        function getPlaybackRate() {
            return audioElement.playbackRate;
        }

        function dispose() {
            stopTickLoop();
            audioElement.pause();
            audioListeners.forEach(function (pair) {
                audioElement.removeEventListener(pair[0], pair[1]);
            });
            clearMediaSessionHandlers();
            if (currentObjectUrl) {
                URL.revokeObjectURL(currentObjectUrl);
                currentObjectUrl = null;
            }
            audioElement.removeAttribute('src');
            currentFile = null;
            bus.clear();
        }

        return {
            on: bus.on,
            off: bus.off,
            loadFile: loadFile,
            play: play,
            pause: pause,
            togglePlay: togglePlay,
            seekTo: seekTo,
            seekBy: seekBy,
            setVolume: setVolume,
            toggleMute: toggleMute,
            setPlaybackRate: setPlaybackRate,
            stepPlaybackRate: stepPlaybackRate,
            getPlaybackRate: getPlaybackRate,
            updateMediaSessionMetadata: updateMediaSessionMetadata,
            getCurrentTime: getCurrentTime,
            getDuration: getDuration,
            isPlaying: function () {
                return !audioElement.paused && !audioElement.ended;
            },
            hasAudio: function () {
                return currentFile !== null;
            },
            getFile: function () {
                return currentFile;
            },
            getAudioElement: function () {
                return audioElement;
            },
            dispose: dispose,
        };
    }

    Lyricsync.Services.isLikelyAudioFile = isLikelyAudioFile;
    Lyricsync.Services.createAudioService = createAudioService;
    Lyricsync.Audio = {
        isLikelyAudioFile: isLikelyAudioFile,
        createAudioController: createAudioService,
    };
})(window);
