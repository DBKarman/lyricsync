(function (global) {
    'use strict';

    const TF = (global._TFInternal = global._TFInternal || {});

    function isVisibleElement(el, win) {
        if (!el || el.nodeType !== 1) return false;
        let cur = el;
        while (cur && cur.nodeType === 1) {
            if (cur.classList && cur.classList.contains('hidden')) return false;
            const style = win.getComputedStyle(cur);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            cur = cur.parentElement;
        }
        return true;
    }

    // ================= WCAG 2.1 AA CONTRAST AUDITOR =================
    function parseRgba(cssColor) {
        if (!cssColor || cssColor === 'transparent') return [0, 0, 0, 0];
        const m = cssColor.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
        if (!m) return null;
        return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), m[4] !== undefined ? parseFloat(m[4]) : 1];
    }

    function compositeOver(fg, bg) {
        const a = fg[3];
        if (a >= 0.999) return [fg[0], fg[1], fg[2], 1];
        return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
            1,
        ];
    }

    function resolveEffectiveBackground(el, win) {
        const layers = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
            const bg = parseRgba(win.getComputedStyle(cur).backgroundColor);
            if (bg && bg[3] > 0) {
                layers.push(bg);
                if (bg[3] >= 0.999) break;
            }
            cur = cur.parentElement;
        }
        // Default canvas beneath body is classic dark (#131417)
        let rgb = [19, 20, 23, 1];
        for (let i = layers.length - 1; i >= 0; i--) {
            rgb = compositeOver(layers[i], rgb);
        }
        return rgb;
    }

    function relativeLuminance(rgb) {
        function chan(c) {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        }
        return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
    }

    function contrastRatio(fgRgb, bgRgb) {
        const l1 = relativeLuminance(fgRgb);
        const l2 = relativeLuminance(bgRgb);
        const hi = Math.max(l1, l2);
        const lo = Math.min(l1, l2);
        return (hi + 0.05) / (lo + 0.05);
    }

    /**
     * Automated WCAG 2.1 AA contrast check across visible buttons, badges, and headings.
     */
    function auditContrast(win, doc) {
        const violations = [];
        const nodes = doc.querySelectorAll('button, .betaTag, .alphaTag, h2, h3, h4, .topBarButton');
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (!isVisibleElement(el, win)) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            const txt = (el.textContent || '').trim();
            if (!txt) continue;

            const style = win.getComputedStyle(el);
            const fgRaw = parseRgba(style.color);
            if (!fgRaw || fgRaw[3] < 0.5) continue;

            const bgRgb = resolveEffectiveBackground(el, win);
            const fgRgb = compositeOver(fgRaw, bgRgb);
            const ratio = contrastRatio(fgRgb, bgRgb);
            const fontSize = parseFloat(style.fontSize) || 14;
            const fontWeight = parseInt(style.fontWeight, 10) || 400;
            const isLarge = fontSize >= 18.66 || (fontSize >= 14 && fontWeight >= 700);
            const minRequired = isLarge ? 3.0 : 4.2;

            if (ratio < minRequired) {
                violations.push(
                    'Low contrast (' +
                        ratio.toFixed(2) +
                        ':1 < ' +
                        minRequired +
                        ':1) on <' +
                        el.tagName.toLowerCase() +
                        (el.id ? '#' + el.id : '.' + el.className) +
                        '> "' +
                        txt.slice(0, 28) +
                        '"'
                );
            }
        }
        if (violations.length > 0) {
            TF.fail('WCAG contrast violations:\n  - ' + violations.join('\n  - '));
        }
        return true;
    }

    /**
     * Mobile touch-target ergonomics audit for visible controls.
     */
    function auditTouchTargets(win, doc, label) {
        const violations = [];
        const buttons = doc.querySelectorAll('#topBar button, #audioPlayerBar button, .modalBox button');
        for (let i = 0; i < buttons.length; i++) {
            const btn = buttons[i];
            if (!isVisibleElement(btn, win)) continue;
            const r = btn.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            if (r.width < 22 || r.height < 22) {
                violations.push(
                    (label ? label + ' ' : '') +
                        'Touch target too small (' +
                        Math.round(r.width) +
                        'x' +
                        Math.round(r.height) +
                        'px): #' +
                        (btn.id || btn.className)
                );
            }
        }
        if (violations.length > 0) {
            TF.fail('Touch target violations:\n  - ' + violations.join('\n  - '));
        }
        return true;
    }

    // ================= ACCESSIBILITY AUDITOR =================
    function auditAccessibility(doc) {
        const win = doc.defaultView || global;
        const violations = [];

        const mains = doc.querySelectorAll('main');
        if (mains.length !== 1) {
            violations.push('Expected 1 <main> landmark, found ' + mains.length);
        }

        doc.querySelectorAll('button').forEach(function (btn) {
            if (!isVisibleElement(btn, win)) return;
            const label = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
            if (!label) {
                violations.push('Visible <button> without accessible name: #' + (btn.id || btn.className));
            }
        });

        doc.querySelectorAll('input, select, textarea').forEach(function (ctrl) {
            if (ctrl.type === 'hidden' || !isVisibleElement(ctrl, win)) return;
            const hasAria = Boolean(ctrl.getAttribute('aria-label') || ctrl.getAttribute('aria-labelledby'));
            const hasExplicitLabel = Boolean(ctrl.id && doc.querySelector('label[for="' + ctrl.id + '"]'));
            const hasWrappingLabel = Boolean(ctrl.closest('label'));
            if (!hasAria && !hasExplicitLabel && !hasWrappingLabel) {
                violations.push(
                    'Visible <' + ctrl.tagName.toLowerCase() + '> lacks label/aria-label: #' + (ctrl.id || ctrl.name)
                );
            }
        });

        doc.querySelectorAll('[tabindex]').forEach(function (el) {
            const val = parseInt(el.getAttribute('tabindex'), 10);
            if (Number.isFinite(val) && val > 0) {
                violations.push('Positive tabindex="' + val + '" on #' + (el.id || el.tagName));
            }
        });

        ['modalBackdrop', 'karaokeOverlay'].forEach(function (id) {
            const el = doc.getElementById(id);
            if (el && isVisibleElement(el, win)) {
                if (el.getAttribute('role') !== 'dialog' || el.getAttribute('aria-modal') !== 'true') {
                    violations.push('Visible overlay #' + id + ' missing role="dialog" / aria-modal="true"');
                }
            }
        });

        if (violations.length > 0) {
            TF.fail('Accessibility violations:\n  - ' + violations.join('\n  - '));
        }
        return true;
    }

    function assertFocusTrapped(win, container, label) {
        const selector =
            'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const focusables = Array.prototype.slice
            .call(container.querySelectorAll(selector))
            .filter(function (el) {
                return !el.closest('.hidden') && el.offsetParent !== null;
            });
        TF.assert.ok(focusables.length >= 2, (label || 'Focus trap') + ' needs at least 2 visible focusable elements');

        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        last.focus();
        last.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        TF.assert.equal(win.document.activeElement, first, (label || 'Focus trap') + ': Tab from last wraps to first');

        first.focus();
        first.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        TF.assert.equal(win.document.activeElement, last, (label || 'Focus trap') + ': Shift+Tab from first wraps to last');
    }

    // ================= LAYOUT & CLASSIC THEME AUDITOR =================
    function assertNoHorizontalOverflow(doc, maxWidth, label) {
        const actual = doc.documentElement.scrollWidth;
        if (actual > maxWidth) {
            TF.fail((label || 'Horizontal overflow') + ': scrollWidth=' + actual + ' > ' + maxWidth);
        }
    }

    function assertNoSiblingOverlap(elements, label) {
        const visible = [];
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i];
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
                visible.push({ el: el, rect: r });
            }
        }

        for (let i = 0; i < visible.length; i++) {
            for (let j = i + 1; j < visible.length; j++) {
                const a = visible[i].rect;
                const b = visible[j].rect;
                const overlapX = a.left + 1 < b.right && b.left + 1 < a.right;
                const overlapY = a.top + 1 < b.bottom && b.top + 1 < a.bottom;
                if (overlapX && overlapY) {
                    TF.fail(
                        (label || 'Sibling overlap') +
                            ': #' +
                            (visible[i].el.id || visible[i].el.textContent.trim()) +
                            ' overlaps #' +
                            (visible[j].el.id || visible[j].el.textContent.trim())
                    );
                }
            }
        }
    }

    function assertWithinViewport(elements, viewportWidth, label) {
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i];
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (r.left < -1 || r.right > viewportWidth + 1) {
                TF.fail(
                    (label || 'Element outside viewport') +
                        ': #' +
                        (el.id || el.className) +
                        ' bounds [' +
                        Math.round(r.left) +
                        ', ' +
                        Math.round(r.right) +
                        '] outside [0, ' +
                        viewportWidth +
                        ']'
                );
            }
        }
    }

    function assertClassicTheme(win, doc) {
        const topBarBg = win.getComputedStyle(doc.getElementById('topBar')).backgroundColor;
        TF.assert.equal(topBarBg, 'rgb(0, 0, 0)', 'Classic #topBar must stay solid black (#000000)');

        const bodyBg = win.getComputedStyle(doc.body).backgroundColor;
        const expectedBodyBg = win.innerWidth <= 659 ? 'rgb(46, 49, 50)' : 'rgb(19, 20, 23)';
        TF.assert.equal(bodyBg, expectedBodyBg, 'Classic body background color must stay intact');

        const syncScreen = doc.getElementById('syncLyricsScreen');
        if (syncScreen && !syncScreen.classList.contains('hidden')) {
            TF.assert.equal(
                win.getComputedStyle(syncScreen).backgroundColor,
                'rgb(31, 40, 57)',
                'Classic #syncLyricsScreen must stay #1f2839'
            );
            TF.assert.equal(
                win.getComputedStyle(doc.getElementById('syncButton')).backgroundColor,
                'rgb(40, 116, 237)',
                'Classic #syncButton must stay #2874ed'
            );
            const genBtn = doc.getElementById('GenerateFileButton');
            const expectedGenBg = genBtn.classList.contains('is-enhanced-lrc')
                ? 'rgb(124, 58, 237)'
                : 'rgb(73, 252, 124)';
            TF.assert.equal(
                win.getComputedStyle(genBtn).backgroundColor,
                expectedGenBg,
                'Classic #GenerateFileButton must stay #49fc7c (or #7c3aed when Enhanced LRC is active)'
            );
            const wf = doc.getElementById('waveformContainer');
            if (wf && !wf.classList.contains('hidden')) {
                TF.assert.equal(
                    win.getComputedStyle(wf).backgroundColor,
                    'rgb(18, 18, 18)',
                    'Spotify Mix 3-band #waveformContainer must stay #121212'
                );
            }
            const betaBadge = doc.querySelector('#autoSyncButton .betaTag');
            if (betaBadge) {
                TF.assert.equal(
                    win.getComputedStyle(betaBadge).color,
                    'rgb(245, 255, 0)',
                    'BETA badge must stay neon yellow (#f5ff00)'
                );
            }
        }
    }

    TF.a11y = {
        audit: auditAccessibility,
        auditContrast: auditContrast,
        auditTouchTargets: auditTouchTargets,
        assertFocusTrapped: assertFocusTrapped,
        contrastRatio: contrastRatio,
    };
    TF.layout = {
        assertNoHorizontalOverflow: assertNoHorizontalOverflow,
        assertNoSiblingOverlap: assertNoSiblingOverlap,
        assertWithinViewport: assertWithinViewport,
        assertClassicTheme: assertClassicTheme,
    };
})(window);
