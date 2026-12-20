(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.UI = Lyricsync.UI || {};

    function createSvgIcon(pathD) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'tableEditButtonImageClass');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('aria-hidden', 'true');

        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', pathD);
        p.setAttribute('stroke', 'currentColor');
        p.setAttribute('stroke-width', '2.2');
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(p);
        return svg;
    }

    /**
     * Screen 4 (Synchronise Lines) table view.
     * Uses delegated tbody event listeners (zero per-row click closures) and targeted
     * O(1) row patching (`patchRows`) for single-row edits/nudges/syncs.
     */
    function createSyncTableView(deps) {
        const tbody = deps.tbody;
        const modesBanner = deps.modesBanner;
        const progressTextEl = deps.progressTextEl;
        const jumpUnsyncedBtn = deps.jumpUnsyncedBtn;
        const jumpFlaggedBtn = deps.jumpFlaggedBtn;
        const jumpOutOfOrderBtn = deps.jumpOutOfOrderBtn;
        const autoFollowBtn = deps.autoFollowBtn;
        const undoBtn = deps.undoBtn;
        const redoBtn = deps.redoBtn;
        const store = deps.store;
        const audio = deps.audio;
        const lrc = deps.lrc;
        const notifications = deps.notifications;
        const onRemoveLine = deps.onRemoveLine;

        let playingIndices = [];
        let playingIndicesKey = '';
        let playingWordKey = '';
        let editingWordKey = null;
        let flashAlertTimer = null;

        function clearFlaggedAlert() {
            if (flashAlertTimer) {
                clearTimeout(flashAlertTimer);
                flashAlertTimer = null;
            }
            if (jumpFlaggedBtn) jumpFlaggedBtn.classList.remove('is-flagged-alert');
            if (tbody) tbody.classList.remove('is-flagged-alert');
        }

        function flashFlaggedAlert() {
            clearFlaggedAlert();
            if (jumpFlaggedBtn) {
                void jumpFlaggedBtn.offsetWidth;
                jumpFlaggedBtn.classList.add('is-flagged-alert');
            }
            if (tbody) {
                void tbody.offsetWidth;
                tbody.classList.add('is-flagged-alert');
            }
            flashAlertTimer = setTimeout(clearFlaggedAlert, 5000);
        }

        function scrollToRow(index) {
            const row = tbody.querySelector('tr[data-index="' + index + '"]');
            if (row && typeof row.scrollIntoView === 'function') {
                row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }

        function jumpToNextInList(indices) {
            if (!indices || indices.length === 0) return;
            const cur = store.getState().selectedIndex;
            let next = indices.find(function (idx) { return idx > cur; });
            if (next === undefined) next = indices[0];
            store.selectLine(next, { scroll: true });
            const line = store.getState().lines[next];
            if (line && typeof line.time === 'number' && Number.isFinite(line.time)) {
                audio.seekTo(line.time);
            }
        }

        function updateStatusBar(state) {
            if (
                !progressTextEl &&
                !jumpUnsyncedBtn &&
                !jumpFlaggedBtn &&
                !jumpOutOfOrderBtn &&
                !autoFollowBtn &&
                !undoBtn &&
                !redoBtn
            ) {
                return;
            }
            const v = store.getValidation();
            if (progressTextEl) {
                progressTextEl.textContent = 'Synced: ' + v.syncedCount + ' / ' + v.totalCount;
            }
            if (jumpUnsyncedBtn) {
                jumpUnsyncedBtn.classList.toggle('hidden', v.unsyncedCount === 0);
                jumpUnsyncedBtn.textContent = 'Next Unsynced (' + v.unsyncedCount + ')';
            }
            const flagCount = Array.isArray(state.flaggedIndices) ? state.flaggedIndices.length : 0;
            if (flagCount === 0) clearFlaggedAlert();
            if (jumpFlaggedBtn) {
                jumpFlaggedBtn.classList.toggle('hidden', flagCount === 0);
                jumpFlaggedBtn.textContent = '⚑ ' + flagCount + ' Flagged';
            }
            const oooCount = v.outOfOrderIndices.length;
            if (jumpOutOfOrderBtn) {
                jumpOutOfOrderBtn.classList.toggle('hidden', oooCount === 0);
                jumpOutOfOrderBtn.textContent = '⚠ ' + oooCount + ' Out of Order';
            }
            if (autoFollowBtn) {
                const followOn = Boolean(state.options.autoFollowPlayback);
                autoFollowBtn.classList.toggle('is-active', followOn);
                autoFollowBtn.setAttribute('aria-pressed', followOn ? 'true' : 'false');
            }
            if (undoBtn) undoBtn.disabled = !store.canUndo();
            if (redoBtn) redoBtn.disabled = !store.canRedo();
        }

        if (jumpUnsyncedBtn) {
            jumpUnsyncedBtn.addEventListener('click', function () {
                const lines = store.getState().lines;
                const unsynced = [];
                for (let i = 0; i < lines.length; i++) {
                    if (typeof lines[i].time !== 'number') unsynced.push(i);
                }
                jumpToNextInList(unsynced);
            });
        }
        if (jumpFlaggedBtn) {
            jumpFlaggedBtn.addEventListener('click', function () {
                const sorted = (store.getState().flaggedIndices || []).slice().sort(function (a, b) { return a - b; });
                jumpToNextInList(sorted);
            });
        }
        if (jumpOutOfOrderBtn) {
            jumpOutOfOrderBtn.addEventListener('click', function () {
                jumpToNextInList(store.getValidation().outOfOrderIndices);
            });
        }
        if (autoFollowBtn) {
            autoFollowBtn.addEventListener('click', function () {
                store.setOption('autoFollowPlayback', !store.getState().options.autoFollowPlayback);
            });
        }
        if (undoBtn) {
            undoBtn.addEventListener('click', function () {
                commitActiveInputs();
                if (store.undo() && notifications) notifications.info('Undid last action.', 1800);
            });
        }
        if (redoBtn) {
            redoBtn.addEventListener('click', function () {
                commitActiveInputs();
                if (store.redo() && notifications) notifications.info('Redid action.', 1800);
            });
        }

        function commitTimeValue(rawValue) {
            const res = store.commitEditTime(rawValue, audio.getDuration());
            if (!res.ok && res.reason === 'invalid_format' && notifications) {
                notifications.warn('Invalid timestamp format. Use mm:ss.xx (e.g. 01:23.45).', 3200);
            }
            return res;
        }

        function commitActiveInputs() {
            const state = store.getState();
            if (state.editingIndex !== -1) {
                const input = tbody.querySelector('.tableLyricsColumnInput');
                store.commitEdit(input ? input.value : undefined);
            }
            if (state.editingTimeIndex !== -1) {
                const timeInput = tbody.querySelector('.tableTimeInput');
                if (timeInput) {
                    commitTimeValue(timeInput.value);
                } else {
                    store.cancelEditTime();
                }
            }
        }

        function updateActiveModesBanner(state) {
            if (!modesBanner) return;
            const activeItems = [];
            if (state.options.wordByWord) {
                activeItems.push({ label: 'Word-by-Word (Enhanced LRC)', badge: 'ALPHA', badgeClass: 'alphaTag' });
            }
            if (state.options.dualLanguage) {
                activeItems.push({ label: 'Dual-Language Paired Sync', badge: 'ALPHA', badgeClass: 'alphaTag' });
            }
            if (state.options.holdToSync) {
                activeItems.push({ label: 'Hold-to-Sync (Start & End)' });
            }
            if (!state.options.autoClearLaterOnResync) {
                activeItems.push({ label: 'Safe Single-Line Re-Sync' });
            }

            modesBanner.textContent = '';
            if (activeItems.length === 0) {
                modesBanner.classList.add('hidden');
            } else {
                modesBanner.appendChild(document.createTextNode('Active Modes: '));
                activeItems.forEach(function (item, idx) {
                    if (idx > 0) modesBanner.appendChild(document.createTextNode(' • '));
                    modesBanner.appendChild(document.createTextNode(item.label));
                    if (item.badge) {
                        modesBanner.appendChild(document.createTextNode(' '));
                        const b = document.createElement('span');
                        b.className = item.badgeClass;
                        b.textContent = item.badge;
                        modesBanner.appendChild(b);
                    }
                });
                modesBanner.classList.remove('hidden');
            }
        }

        function buildRenderContext(state, overrideTime) {
            const validation = store.getValidation();
            const currentTime =
                typeof overrideTime === 'number' && Number.isFinite(overrideTime)
                    ? overrideTime
                    : audio.getCurrentTime();
            const activeIndices = lrc.findActiveLineIndices(state.lines, currentTime);
            playingIndices = activeIndices;
            playingIndicesKey = activeIndices.join(',');
            return {
                state: state,
                currentTime: currentTime,
                outOfOrderSet: new Set(validation.outOfOrderIndices),
                flaggedSet: new Set(state.flaggedIndices || []),
                activeSet: new Set(activeIndices),
            };
        }

        function createActionCell(action, title, ariaLabel, iconPath) {
            const td = document.createElement('td');
            td.className = 'tableEditButtonColumnClass tableColumns';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tableActionBtn';
            btn.dataset.action = action;
            btn.title = title;
            btn.setAttribute('aria-label', ariaLabel);
            btn.appendChild(createSvgIcon(iconPath));
            td.appendChild(btn);
            return td;
        }

        function buildRowElement(line, idx, ctx) {
            const state = ctx.state;
            const isSynced = typeof line.time === 'number' && Number.isFinite(line.time);
            const tr = document.createElement('tr');
            tr.className = 'tableLine tableRowBackgroundColour' + (idx % 2);
            tr.id = 'tableLineIndex' + idx;
            tr.dataset.index = String(idx);

            if (isSynced) tr.classList.add('is-synced');
            if (idx === state.selectedIndex) tr.classList.add('is-selected');
            if (ctx.activeSet.has(idx)) tr.classList.add('is-playing');
            if (idx === state.holdingLineIndex) tr.classList.add('is-holding');
            if (ctx.outOfOrderSet.has(idx)) tr.classList.add('is-out-of-order');

            if (state.options.dualLanguage) {
                tr.classList.add(idx % 2 === 0 ? 'is-dual-first' : 'is-dual-second');
            }

            // 1. Timestamp cell
            const tdTime = document.createElement('td');
            tdTime.id = 'tableTimeColumn' + idx;
            tdTime.className = 'tableColumns tableTimeColumns';

            if (idx === state.editingTimeIndex) {
                const timeInput = document.createElement('input');
                timeInput.type = 'text';
                timeInput.className = 'tableTimeInput';
                timeInput.value = isSynced ? lrc.formatLrcTime(line.time) : '';
                timeInput.placeholder = '00:00.00';
                timeInput.setAttribute('aria-label', 'Edit timestamp for line ' + (idx + 1));

                let settled = false;
                timeInput.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (settled) return;
                        settled = true;
                        commitTimeValue(timeInput.value);
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        if (settled) return;
                        settled = true;
                        store.cancelEditTime();
                    }
                });
                timeInput.addEventListener('blur', function () {
                    if (settled) return;
                    settled = true;
                    commitTimeValue(timeInput.value);
                });
                tdTime.appendChild(timeInput);
                setTimeout(function () {
                    timeInput.focus();
                    timeInput.select();
                }, 0);
            } else {
                const formattedTime = isSynced ? lrc.formatLrcTime(line.time) : '00:00.00';
                tdTime.textContent = formattedTime;
                if (typeof line.endTime === 'number' && Number.isFinite(line.endTime)) {
                    const sub = document.createElement('span');
                    sub.className = 'endTimeSub';
                    sub.textContent = '→ ' + lrc.formatLrcTime(line.endTime);
                    tdTime.appendChild(sub);
                }
                tdTime.title = isSynced
                    ? 'Click to seek to ' + formattedTime + ' • Double-click to edit timestamp'
                    : 'Double-click to type a timestamp (mm:ss.xx)';
            }
            tr.appendChild(tdTime);

            // 2–4. Edit, Add, Remove action cells (handled via tbody delegation)
            tr.appendChild(
                createActionCell(
                    'edit',
                    'Edit line',
                    'Edit line ' + (idx + 1),
                    'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z'
                )
            );
            tr.appendChild(createActionCell('add', 'Add line below', 'Add line after line ' + (idx + 1), 'M12 5v14M5 12h14'));
            tr.appendChild(createActionCell('remove', 'Remove line', 'Remove line ' + (idx + 1), 'M5 12h14'));

            // 5. Lyrics text cell
            const tdLyrics = document.createElement('td');
            tdLyrics.id = 'tableLyricsColumn' + idx;
            tdLyrics.className = 'tableColumns tableLyricsColumns';

            if (idx === state.editingIndex) {
                const editWrap = document.createElement('div');
                editWrap.className = 'tableInlineEditWrap';
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'tableLyricsColumnInput';
                input.value = line.text;
                input.setAttribute('aria-label', 'Edit lyric line ' + (idx + 1));

                let settled = false;
                input.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (settled) return;
                        settled = true;
                        store.commitEdit(input.value);
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        if (settled) return;
                        settled = true;
                        store.cancelEdit();
                    }
                });
                input.addEventListener('blur', function () {
                    if (settled) return;
                    settled = true;
                    store.commitEdit(input.value);
                });

                const editTimeBtn = document.createElement('button');
                editTimeBtn.type = 'button';
                editTimeBtn.className = 'editTimeQuickBtn';
                editTimeBtn.textContent = 'Edit Time';
                editTimeBtn.title = 'Edit timestamp for this line';
                editTimeBtn.addEventListener('pointerdown', function (e) {
                    e.preventDefault();
                    if (settled) return;
                    settled = true;
                    store.commitEdit(input.value);
                    store.startEditingTime(idx);
                });
                editTimeBtn.addEventListener('click', function (e) {
                    e.preventDefault();
                    if (!settled) {
                        settled = true;
                        store.commitEdit(input.value);
                        store.startEditingTime(idx);
                    }
                });

                editWrap.appendChild(input);
                editWrap.appendChild(editTimeBtn);
                tdLyrics.appendChild(editWrap);
                setTimeout(function () {
                    input.focus();
                    input.select();
                }, 0);
            } else if (
                state.options.wordByWord &&
                idx === state.selectedIndex &&
                Array.isArray(line.words) &&
                line.words.length > 0
            ) {
                const chipsWrap = document.createElement('div');
                chipsWrap.className = 'wordChipsWrap';
                if (ctx.flaggedSet.has(idx)) {
                    const flag = document.createElement('span');
                    flag.className = 'flagBadge';
                    flag.textContent = '⚑';
                    flag.title = 'Flagged for review';
                    chipsWrap.appendChild(flag);
                }
                const playingWordIdx =
                    ctx.activeSet.has(idx) ? lrc.findActiveWordIndex(line, ctx.currentTime) : -1;
                line.words.forEach(function (w, wIdx) {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = 'wordChip';
                    chip.dataset.wordIndex = String(wIdx);
                    const hasWordTime = typeof w.time === 'number' && Number.isFinite(w.time);
                    if (hasWordTime) chip.classList.add('is-word-synced');
                    if (wIdx === state.selectedWordIndex) chip.classList.add('is-word-active');
                    if (playingWordIdx >= 0) {
                        if (wIdx < playingWordIdx) chip.classList.add('is-word-sung');
                        else if (wIdx === playingWordIdx) chip.classList.add('is-word-playing');
                    }

                    const textSpan = document.createElement('span');
                    textSpan.className = 'wordChipText';
                    textSpan.textContent = w.text;
                    chip.appendChild(textSpan);

                    if (editingWordKey === idx + ':' + wIdx) {
                        const wInp = document.createElement('input');
                        wInp.type = 'text';
                        wInp.className = 'wordTimeInput';
                        wInp.value = hasWordTime ? lrc.formatLrcTime(w.time) : '';
                        wInp.placeholder = '00:00.00';
                        wInp.setAttribute('aria-label', 'Edit timestamp for word ' + w.text);
                        let wSettled = false;
                        function finishWordEdit(save) {
                            if (wSettled) return;
                            wSettled = true;
                            editingWordKey = null;
                            if (save) {
                                const trimmed = wInp.value.trim();
                                if (!trimmed) {
                                    store.clearWordTime(idx, wIdx);
                                } else {
                                    const parsed = lrc.parseLrcTime(trimmed);
                                    if (parsed === null) {
                                        if (notifications) {
                                            notifications.warn('Invalid timestamp format. Use mm:ss.xx.', 3000);
                                        }
                                        patchRows([idx]);
                                    } else {
                                        store.setWordTime(idx, wIdx, parsed, audio.getDuration());
                                    }
                                }
                            } else {
                                patchRows([idx]);
                            }
                        }
                        wInp.addEventListener('keydown', function (ev) {
                            if (ev.key === 'Enter') {
                                ev.preventDefault();
                                ev.stopPropagation();
                                finishWordEdit(true);
                            } else if (ev.key === 'Escape') {
                                ev.preventDefault();
                                ev.stopPropagation();
                                finishWordEdit(false);
                            }
                        });
                        wInp.addEventListener('blur', function () {
                            finishWordEdit(true);
                        });
                        chip.appendChild(wInp);
                        setTimeout(function () {
                            wInp.focus();
                            wInp.select();
                        }, 0);
                    } else {
                        const timeSpan = document.createElement('span');
                        timeSpan.className = 'wordChipTime';
                        timeSpan.textContent = hasWordTime ? lrc.formatLrcTime(w.time) : '--:--.--';
                        chip.appendChild(timeSpan);
                    }

                    chip.title = hasWordTime
                        ? lrc.formatLrcTime(w.time) + ' (click to select • double-click to edit time)'
                        : 'Unsynced - click to select • double-click to type time';
                    chipsWrap.appendChild(chip);
                });
                tdLyrics.appendChild(chipsWrap);
            } else if (
                state.options.wordByWord &&
                ctx.activeSet.has(idx) &&
                Array.isArray(line.words) &&
                line.words.length > 0 &&
                lrc.hasWordTimings([line])
            ) {
                if (ctx.flaggedSet.has(idx)) {
                    const flag = document.createElement('span');
                    flag.className = 'flagBadge';
                    flag.textContent = '⚑';
                    flag.title = 'Flagged for review';
                    tdLyrics.appendChild(flag);
                }
                const playingWordIdx = lrc.findActiveWordIndex(line, ctx.currentTime);
                const wordsSpanWrap = document.createElement('span');
                wordsSpanWrap.className = 'tablePlayingWords';
                line.words.forEach(function (w, wIdx) {
                    const wSpan = document.createElement('span');
                    wSpan.className = 'tableWordSpan';
                    wSpan.dataset.wordIndex = String(wIdx);
                    if (playingWordIdx >= 0) {
                        if (wIdx < playingWordIdx) wSpan.classList.add('is-word-sung');
                        else if (wIdx === playingWordIdx) wSpan.classList.add('is-word-playing');
                    }
                    wSpan.textContent = w.text + (wIdx < line.words.length - 1 ? ' ' : '');
                    wordsSpanWrap.appendChild(wSpan);
                });
                tdLyrics.appendChild(wordsSpanWrap);
            } else {
                if (ctx.flaggedSet.has(idx)) {
                    const flag = document.createElement('span');
                    flag.className = 'flagBadge';
                    flag.textContent = '⚑';
                    flag.title = 'Flagged for review';
                    tdLyrics.appendChild(flag);
                }
                if (line.text === '') {
                    const inst = document.createElement('span');
                    inst.className = 'instrumentalPlaceholder';
                    inst.textContent = '(instrumental)';
                    tdLyrics.appendChild(inst);
                } else {
                    tdLyrics.appendChild(document.createTextNode(line.text));
                }
            }

            tr.appendChild(tdLyrics);
            return tr;
        }

        function resolveRowIndex(target) {
            if (!target || typeof target.closest !== 'function') return -1;
            const tr = target.closest('tr[data-index]');
            if (!tr || !tbody.contains(tr)) return -1;
            const idx = parseInt(tr.dataset.index, 10);
            return Number.isFinite(idx) ? idx : -1;
        }

        function onTableClick(e) {
            const target = e.target;
            if (!target || target.tagName === 'INPUT') return;

            const idx = resolveRowIndex(target);
            if (idx === -1) return;

            const actionBtn = target.closest('button[data-action]');
            if (actionBtn) {
                e.stopPropagation();
                commitActiveInputs();
                const action = actionBtn.dataset.action;
                if (action === 'edit') {
                    store.startEditing(idx);
                } else if (action === 'add') {
                    store.insertLineAfter(idx, '', true);
                } else if (action === 'remove') {
                    if (typeof onRemoveLine === 'function') onRemoveLine(idx);
                    else store.removeLineAt(idx);
                }
                return;
            }

            const wordChip = target.closest('.wordChip[data-word-index]');
            if (wordChip) {
                e.stopPropagation();
                const wIdx = parseInt(wordChip.dataset.wordIndex, 10);
                if (Number.isFinite(wIdx)) store.selectWord(idx, wIdx);
                return;
            }

            const tdTime = target.closest('.tableTimeColumns');
            if (tdTime) {
                commitActiveInputs();
                store.selectLine(idx, { scroll: false });
                const line = store.getState().lines[idx];
                if (line && typeof line.time === 'number' && Number.isFinite(line.time)) {
                    audio.seekTo(line.time);
                }
                return;
            }

            const tdLyrics = target.closest('.tableLyricsColumns');
            if (tdLyrics) {
                commitActiveInputs();
                store.selectLine(idx, { scroll: false });
            }
        }

        function onTableDblClick(e) {
            const target = e.target;
            if (!target || target.tagName === 'INPUT') return;

            const idx = resolveRowIndex(target);
            if (idx === -1) return;

            const wordChip = target.closest('.wordChip[data-word-index]');
            if (wordChip) {
                e.stopPropagation();
                commitActiveInputs();
                const wIdx = parseInt(wordChip.dataset.wordIndex, 10);
                if (Number.isFinite(wIdx)) {
                    editingWordKey = idx + ':' + wIdx;
                    store.selectWord(idx, wIdx);
                    patchRows([idx]);
                }
                return;
            }

            if (target.closest('.tableTimeColumns')) {
                e.stopPropagation();
                commitActiveInputs();
                store.startEditingTime(idx);
                return;
            }

            if (target.closest('.tableLyricsColumns')) {
                commitActiveInputs();
                store.startEditing(idx);
            }
        }

        tbody.addEventListener('click', onTableClick);
        tbody.addEventListener('dblclick', onTableDblClick);

        function renderFull() {
            const state = store.getState();
            updateActiveModesBanner(state);
            updateStatusBar(state);
            const ctx = buildRenderContext(state);
            const fragment = document.createDocumentFragment();

            for (let idx = 0; idx < state.lines.length; idx++) {
                fragment.appendChild(buildRowElement(state.lines[idx], idx, ctx));
            }

            tbody.textContent = '';
            tbody.appendChild(fragment);
        }

        /**
         * Targeted O(1) patch: replaces only the specified <tr> indices when table row count matches.
         */
        function patchRows(indices, overrideTime) {
            const state = store.getState();
            updateStatusBar(state);
            if (tbody.children.length !== state.lines.length) {
                renderFull();
                return false;
            }
            const ctx = buildRenderContext(state, overrideTime);
            const seen = new Set();
            for (let i = 0; i < indices.length; i++) {
                const idx = indices[i];
                if (idx < 0 || idx >= state.lines.length || seen.has(idx)) continue;
                seen.add(idx);
                const oldRow = tbody.children[idx];
                if (oldRow) {
                    tbody.replaceChild(buildRowElement(state.lines[idx], idx, ctx), oldRow);
                }
            }
            return true;
        }

        function updateSelectionClass(prevIndex, nextIndex, shouldScroll) {
            const state = store.getState();
            if (state.options.wordByWord && prevIndex !== nextIndex) {
                patchRows([prevIndex, nextIndex]);
                if (shouldScroll) scrollToRow(nextIndex);
                return;
            }
            const prevRow = tbody.querySelector('tr.is-selected');
            if (prevRow) prevRow.classList.remove('is-selected');
            const nextRow = tbody.querySelector('tr[data-index="' + nextIndex + '"]');
            if (nextRow) nextRow.classList.add('is-selected');
            if (shouldScroll) scrollToRow(nextIndex);
        }

        function updatePlayingHighlight(currentTime) {
            const state = store.getState();
            if (state.step !== 4 || state.lines.length === 0) return;

            const activeIndices = lrc.findActiveLineIndices(state.lines, currentTime);
            const nextKey = activeIndices.join(',');
            const linesChanged = nextKey !== playingIndicesKey;

            if (linesChanged) {
                const prevActive = playingIndices;
                playingIndices = activeIndices;
                playingIndicesKey = nextKey;

                if (state.options.wordByWord) {
                    // Patch rows leaving and entering playback so non-selected playing rows
                    // render live word-by-word spans and cleanly restore plain text afterward.
                    const toPatch = prevActive.concat(activeIndices);
                    if (toPatch.length > 0) {
                        patchRows(toPatch, currentTime);
                    }
                    playingWordKey = '';
                } else {
                    tbody.querySelectorAll('tr.is-playing').forEach(function (el) {
                        el.classList.remove('is-playing');
                    });
                    for (let i = 0; i < activeIndices.length; i++) {
                        const row = tbody.querySelector('tr[data-index="' + activeIndices[i] + '"]');
                        if (row) row.classList.add('is-playing');
                    }
                }
                if (
                    state.options.autoFollowPlayback &&
                    activeIndices.length > 0 &&
                    state.editingIndex === -1 &&
                    state.editingTimeIndex === -1
                ) {
                    scrollToRow(activeIndices[0]);
                }
            }

            if (state.options.wordByWord) {
                const wordParts = [];
                for (let i = 0; i < activeIndices.length; i++) {
                    const rowIdx = activeIndices[i];
                    const rowLine = state.lines[rowIdx];
                    const wIdx = rowLine ? lrc.findActiveWordIndex(rowLine, currentTime) : -1;
                    wordParts.push(rowIdx + ':' + wIdx);
                }
                const nextWordKey = wordParts.join(',');
                if (nextWordKey !== playingWordKey) {
                    playingWordKey = nextWordKey;
                    for (let i = 0; i < activeIndices.length; i++) {
                        const rowIdx = activeIndices[i];
                        const rowLine = state.lines[rowIdx];
                        const activeWordIdx = rowLine ? lrc.findActiveWordIndex(rowLine, currentTime) : -1;
                        const rowEl = tbody.querySelector('tr[data-index="' + rowIdx + '"]');
                        if (!rowEl) continue;
                        const wordEls = rowEl.querySelectorAll('[data-word-index]');
                        for (let k = 0; k < wordEls.length; k++) {
                            const wEl = wordEls[k];
                            const idxNum = parseInt(wEl.dataset.wordIndex, 10);
                            wEl.classList.toggle('is-word-sung', activeWordIdx >= 0 && idxNum < activeWordIdx);
                            wEl.classList.toggle('is-word-playing', activeWordIdx >= 0 && idxNum === activeWordIdx);
                        }
                    }
                }
            } else if (playingWordKey !== '') {
                playingWordKey = '';
                tbody.querySelectorAll('.is-word-playing, .is-word-sung').forEach(function (el) {
                    el.classList.remove('is-word-playing');
                    el.classList.remove('is-word-sung');
                });
            }
        }

        const unsubStore = store.subscribe(function (state, changeType, payload) {
            if (changeType === 'step' && state.step === 4) {
                renderFull();
            } else if (
                changeType === 'lines' ||
                changeType === 'editing' ||
                changeType === 'editingTime' ||
                changeType === 'options'
            ) {
                if (state.step !== 4) return;
                if (
                    changeType !== 'options' &&
                    payload &&
                    !payload.fullRender &&
                    Array.isArray(payload.patchedIndices) &&
                    payload.patchedIndices.length > 0
                ) {
                    patchRows(payload.patchedIndices);
                } else {
                    renderFull();
                }
                if (payload && payload.scroll) {
                    scrollToRow(state.selectedIndex);
                }
            } else if (changeType === 'selection' && state.step === 4) {
                updateSelectionClass(payload.prev, payload.index, payload.scroll);
            }
        });

        const unsubAudio = audio.on('tick', function (snap) {
            updatePlayingHighlight(snap.currentTime);
        });

        return {
            commitActiveInput: commitActiveInputs,
            scrollToRow: scrollToRow,
            renderFull: renderFull,
            patchRows: patchRows,
            flashFlaggedAlert: flashFlaggedAlert,
            clearFlaggedAlert: clearFlaggedAlert,
            destroy: function () {
                clearFlaggedAlert();
                unsubStore();
                unsubAudio();
                tbody.removeEventListener('click', onTableClick);
                tbody.removeEventListener('dblclick', onTableDblClick);
            },
        };
    }

    Lyricsync.UI.createSyncTableView = createSyncTableView;
})(window);
