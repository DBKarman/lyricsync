(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    // Spotify Mix / Rekordbox 3-band flat polygon palette (no gradients, blur, or glow)
    const COLOR_BG = '#121212';
    const COLOR_LOW = '#1D44B8';          // Cobalt blue (top-most low peaks)
    const COLOR_MID = '#CE7E2C';          // Warm amber-orange (top-most mid peaks)
    const COLOR_HIGH = '#E8F4FA';         // Crisp ice-white (sharp high spikes)
    const COLOR_LOW_MID = '#784118';      // Dark burnt brown (lows + mids overlap)
    const COLOR_LOW_HIGH = '#7A9CD8';     // Lows + highs overlap
    const COLOR_MID_HIGH = '#DFB887';     // Mids + highs overlap
    const COLOR_ALL_THREE = '#EFE4D1';    // Warm cream/off-white (base 3-band overlap)

    function resampleMax(src, targetCount) {
        const len = src.length;
        if (targetCount >= len) return src;
        const out = new Float32Array(targetCount);
        for (let i = 0; i < targetCount; i++) {
            const start = Math.floor((i * len) / targetCount);
            const end = Math.max(start + 1, Math.floor(((i + 1) * len) / targetCount));
            let peak = 0;
            for (let j = start; j < end; j++) {
                if (src[j] > peak) peak = src[j];
            }
            out[i] = peak;
        }
        return out;
    }

    /**
     * Build a continuous, unipolar (bottom-aligned) polygon resting flush on baselineY = height,
     * with steep polygonal attack/release slopes at track start and end.
     */
    function buildEnvelopePath(values, width, height) {
        const n = values.length;
        const baselineY = height;
        const maxH = Math.max(2, height - 3);
        const edgeSlopePx = Math.min(2, width * 0.01);
        const usableW = Math.max(1, width - edgeSlopePx * 2);

        const path = new global.Path2D();
        path.moveTo(0, baselineY);
        if (n === 1) {
            path.lineTo(width * 0.5, baselineY - values[0] * maxH);
        } else {
            const step = usableW / (n - 1);
            for (let i = 0; i < n; i++) {
                const x = edgeSlopePx + i * step;
                const y = baselineY - values[i] * maxH;
                path.lineTo(x, y);
            }
        }
        path.lineTo(width, baselineY);
        path.closePath();
        return path;
    }

    /**
     * Spotify Mix / Rekordbox 3-band unipolar polygon waveform rendered above #audioPlaybackBar.
     * Draws three independent jagged amplitude envelopes (lows, mids, highs) from a flat bottom
     * baseline against #121212 using exact geometric flat solid overlap fills (zero gradients/blur/glow).
     */
    function createWaveformView(deps) {
        const container = deps.container;
        const canvas = deps.canvas;
        const loadingEl = deps.loadingEl;
        const store = deps.store;
        const audio = deps.audio;
        const lrc = (deps && deps.lrc) || (Lyricsync.Domain && Lyricsync.Domain.LRC);

        let peaks = null;
        let bands = null;
        let cachedGeom = null;
        let isDragging = false;
        let isLoading = false;
        let hoverX = null;
        let currentTime = 0;
        let duration = 0;

        function shouldBeVisible() {
            const st = store.getState();
            return Boolean(st.options.showWaveform && (isLoading || (peaks && peaks.length > 0)) && st.step === 4);
        }

        function rebuildGeometryCache(width, height) {
            if (!peaks || peaks.length === 0 || width <= 0 || height <= 0) {
                cachedGeom = null;
                return;
            }

            const dataLen = peaks.length;
            // Preserve crisp jagged peaks (~1 vertex per 2px, up to full bucket count)
            const vertexCount =
                dataLen <= 16 ? dataLen : Math.max(16, Math.min(dataLen, Math.floor(width / 2)));

            const hasBands = Boolean(
                bands &&
                    bands.low &&
                    bands.mid &&
                    bands.high &&
                    bands.low.length === dataLen
            );

            if (hasBands) {
                const lowPts = resampleMax(bands.low, vertexCount);
                const midPts = resampleMax(bands.mid, vertexCount);
                const highPts = resampleMax(bands.high, vertexCount);
                cachedGeom = {
                    width: width,
                    height: height,
                    hasBands: true,
                    pathL: buildEnvelopePath(lowPts, width, height),
                    pathM: buildEnvelopePath(midPts, width, height),
                    pathH: buildEnvelopePath(highPts, width, height),
                };
            } else {
                const singlePts = resampleMax(peaks, vertexCount);
                cachedGeom = {
                    width: width,
                    height: height,
                    hasBands: false,
                    pathSingle: buildEnvelopePath(singlePts, width, height),
                };
            }
        }

        function updateVisibility() {
            const visible = shouldBeVisible();
            container.classList.toggle('hidden', !visible);
            if (loadingEl) {
                loadingEl.classList.toggle('hidden', !(isLoading && (!peaks || peaks.length === 0)));
            }
            if (visible && peaks && peaks.length > 0) {
                draw();
            }
        }

        function drawHoverTooltip(ctx, width, height, xPos) {
            if (duration <= 0) return;
            const ratio = Math.max(0, Math.min(1, xPos / width));
            const hoverSec = ratio * duration;
            const label =
                lrc && typeof lrc.formatDisplayTimeTenths === 'function'
                    ? lrc.formatDisplayTimeTenths(hoverSec)
                    : lrc && typeof lrc.formatDisplayTime === 'function'
                    ? lrc.formatDisplayTime(hoverSec)
                    : Math.floor(hoverSec) + 's';

            ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
            ctx.fillRect(Math.floor(xPos), 0, 1, height);

            ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
            const textW = ctx.measureText(label).width;
            const boxW = Math.ceil(textW + 8);
            const boxH = 15;
            const boxX = Math.max(2, Math.min(width - boxW - 2, Math.floor(xPos - boxW * 0.5)));
            const boxY = 2;

            ctx.fillStyle = COLOR_BG;
            ctx.fillRect(boxX, boxY, boxW, boxH);
            ctx.strokeStyle = '#333333';
            ctx.lineWidth = 1;
            ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
            ctx.fillStyle = '#EFE4D1';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, boxX + 4, boxY + boxH * 0.5 + 0.5);
        }

        function draw() {
            if (!peaks || peaks.length === 0 || container.classList.contains('hidden')) return;
            const rect = container.getBoundingClientRect();
            const width = Math.max(1, Math.floor(rect.width));
            const height = Math.max(1, Math.floor(rect.height));
            const dpr = Math.min(global.devicePixelRatio || 1, 2);

            if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
                canvas.width = Math.floor(width * dpr);
                canvas.height = Math.floor(height * dpr);
            }

            if (!cachedGeom || cachedGeom.width !== width || cachedGeom.height !== height) {
                rebuildGeometryCache(width, height);
            }
            if (!cachedGeom) return;

            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.save();
            ctx.scale(dpr, dpr);

            // Flat #121212 background (zero gradients, blur, or glow)
            ctx.fillStyle = COLOR_BG;
            ctx.fillRect(0, 0, width, height);

            if (cachedGeom.hasBands) {
                const pathL = cachedGeom.pathL;
                const pathM = cachedGeom.pathM;
                const pathH = cachedGeom.pathH;

                // 1-3. Top-most peeking peaks: Lows (#1D44B8), Mids (#CE7E2C), Highs (#E8F4FA)
                ctx.fillStyle = COLOR_LOW;
                ctx.fill(pathL);

                ctx.fillStyle = COLOR_MID;
                ctx.fill(pathM);

                ctx.fillStyle = COLOR_HIGH;
                ctx.fill(pathH);

                // 4. Lows + Highs exact polygon intersection
                ctx.save();
                ctx.clip(pathL);
                ctx.fillStyle = COLOR_LOW_HIGH;
                ctx.fill(pathH);
                ctx.restore();

                // 5. Mids + Highs exact polygon intersection
                ctx.save();
                ctx.clip(pathM);
                ctx.fillStyle = COLOR_MID_HIGH;
                ctx.fill(pathH);
                ctx.restore();

                // 6. Mid-level overlap (Lows + Mids): Dark burnt brown (#784118)
                ctx.save();
                ctx.clip(pathL);
                ctx.fillStyle = COLOR_LOW_MID;
                ctx.fill(pathM);
                ctx.restore();

                // 7. Base overlap (all three bands combined): Warm cream/off-white (#EFE4D1)
                ctx.save();
                ctx.clip(pathL);
                ctx.clip(pathM);
                ctx.fillStyle = COLOR_ALL_THREE;
                ctx.fill(pathH);
                ctx.restore();
            } else {
                // Single-band fallback rendered as the same flat bottom-aligned unipolar polygon
                ctx.fillStyle = COLOR_MID;
                ctx.fill(cachedGeom.pathSingle);
            }

            // Subtle flat unplayed dim overlay once playback progresses past start
            const progressRatio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
            const playheadX = progressRatio * width;
            if (duration > 0 && playheadX > 1 && playheadX < width) {
                ctx.fillStyle = 'rgba(18, 18, 18, 0.36)';
                ctx.fillRect(Math.floor(playheadX), 0, width - Math.floor(playheadX), height);
            }

            // Crisp synced lyric timestamp tick markers along the top edge
            // Normal: green (#49fc7c), Flagged: yellow (#f5ff00), Out-of-Order: red (#ef4444), Selected: tall cyan (#22b9e3)
            const st = store.getState();
            const lines = st.lines;
            if (duration > 0 && lines.length > 0) {
                const flaggedSet = new Set(st.flaggedIndices || []);
                const oooSet = new Set(store.getValidation().outOfOrderIndices || []);
                for (let i = 0; i < lines.length; i++) {
                    const t = lines[i].time;
                    if (typeof t === 'number' && Number.isFinite(t)) {
                        const mx = Math.floor((t / duration) * width);
                        if (i === st.selectedIndex) {
                            ctx.fillStyle = '#22b9e3';
                            ctx.fillRect(mx, 0, 2, 10);
                        } else if (oooSet.has(i)) {
                            ctx.fillStyle = '#ef4444';
                            ctx.fillRect(mx, 0, 2, 8);
                        } else if (flaggedSet.has(i)) {
                            ctx.fillStyle = '#f5ff00';
                            ctx.fillRect(mx, 0, 2, 8);
                        } else {
                            ctx.fillStyle = '#49fc7c';
                            ctx.fillRect(mx, 0, 1.5, 5);
                        }
                    }
                }
            }

            // Minimal flat hover hairline & timestamp tag
            if (hoverX !== null && duration > 0) {
                drawHoverTooltip(ctx, width, height, hoverX);
            }

            // Crisp flat playhead line
            if (duration > 0) {
                const px = Math.max(0, Math.min(width - 1.5, Math.floor(playheadX)));
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(px, 0, 1.5, height);
            }

            ctx.restore();
        }

        function seekFromPointerEvent(e) {
            if (duration <= 0) return;
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0) return;
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            audio.seekTo(ratio * duration);
        }

        function onPointerDown(e) {
            isDragging = true;
            seekFromPointerEvent(e);
        }

        function onPointerMove(e) {
            if (isDragging) {
                seekFromPointerEvent(e);
                return;
            }
            if (e.target === canvas) {
                const rect = canvas.getBoundingClientRect();
                if (rect.width > 0) {
                    hoverX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                    draw();
                }
            }
        }

        function onPointerLeave() {
            if (hoverX !== null) {
                hoverX = null;
                draw();
            }
        }

        function onDblClick(e) {
            seekFromPointerEvent(e);
            if (typeof audio.togglePlay === 'function') {
                audio.togglePlay();
            }
        }

        function stopDrag() {
            isDragging = false;
        }

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointerleave', onPointerLeave);
        canvas.addEventListener('dblclick', onDblClick);
        global.addEventListener('pointermove', onPointerMove);
        global.addEventListener('pointerup', stopDrag);
        global.addEventListener('pointercancel', stopDrag);
        global.addEventListener('resize', draw);

        const unsubStore = store.subscribe(function (_state, changeType) {
            if (changeType === 'options' || changeType === 'step') {
                updateVisibility();
            } else if (changeType === 'lines' || changeType === 'selection') {
                draw();
            }
        });

        const unsubTick = audio.on('tick', function (snap) {
            currentTime = snap.currentTime;
            duration = snap.duration;
            draw();
        });

        function setLoading(flag) {
            isLoading = Boolean(flag);
            updateVisibility();
        }

        function setPeaks(newPeaks) {
            isLoading = false;
            if (newPeaks && (Array.isArray(newPeaks.peaks) || newPeaks.peaks instanceof Float32Array)) {
                peaks = newPeaks.peaks;
                bands = newPeaks.bands || { low: newPeaks.low, mid: newPeaks.mid, high: newPeaks.high };
            } else {
                peaks = newPeaks || null;
                bands = peaks && peaks.bands ? peaks.bands : null;
            }
            cachedGeom = null;
            updateVisibility();
        }

        return {
            setLoading: setLoading,
            setPeaks: setPeaks,
            draw: draw,
            destroy: function () {
                unsubStore();
                unsubTick();
                canvas.removeEventListener('pointerdown', onPointerDown);
                canvas.removeEventListener('pointerleave', onPointerLeave);
                canvas.removeEventListener('dblclick', onDblClick);
                global.removeEventListener('pointermove', onPointerMove);
                global.removeEventListener('pointerup', stopDrag);
                global.removeEventListener('pointercancel', stopDrag);
                global.removeEventListener('resize', draw);
            },
        };
    }

    Lyricsync.UI.createWaveformView = createWaveformView;
})(window);
