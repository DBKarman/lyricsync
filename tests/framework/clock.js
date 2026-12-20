(function (global) {
    'use strict';

    const TF = (global._TFInternal = global._TFInternal || {});

    let installedClock = null;

    /**
     * Deterministic FakeClock controlling setTimeout, clearTimeout, setInterval, clearInterval,
     * requestAnimationFrame, cancelAnimationFrame, Date.now, and performance.now.
     */
    function createFakeClock(targetWin) {
        const win = targetWin || global;
        let active = false;
        let currentMs = 10000;
        let nextId = 1;
        const tasks = new Map();

        let origSetTimeout = null;
        let origClearTimeout = null;
        let origSetInterval = null;
        let origClearInterval = null;
        let origRaf = null;
        let origCancelRaf = null;
        let origDateNow = null;
        let origPerfNow = null;

        function schedule(fn, delay, interval, isRaf) {
            const id = nextId++;
            const ms = Math.max(0, Number(delay) || 0);
            tasks.set(id, {
                id: id,
                fn: fn,
                runAt: currentMs + ms,
                interval: interval,
                isRaf: Boolean(isRaf),
            });
            return id;
        }

        function cancel(id) {
            tasks.delete(id);
        }

        function install() {
            if (active) return clock;
            active = true;
            currentMs = 10000;
            nextId = 1;
            tasks.clear();

            origSetTimeout = win.setTimeout;
            origClearTimeout = win.clearTimeout;
            origSetInterval = win.setInterval;
            origClearInterval = win.clearInterval;
            origRaf = win.requestAnimationFrame;
            origCancelRaf = win.cancelAnimationFrame;
            origDateNow = win.Date.now;
            origPerfNow = win.performance ? win.performance.now : null;

            win.setTimeout = function (fn, delay) {
                const args = Array.prototype.slice.call(arguments, 2);
                const cb = typeof fn === 'function' ? function () { fn.apply(win, args); } : function () {};
                return schedule(cb, delay, null, false);
            };
            win.clearTimeout = cancel;
            win.setInterval = function (fn, delay) {
                const args = Array.prototype.slice.call(arguments, 2);
                const ms = Math.max(1, Number(delay) || 1);
                const cb = typeof fn === 'function' ? function () { fn.apply(win, args); } : function () {};
                return schedule(cb, ms, ms, false);
            };
            win.clearInterval = cancel;
            win.requestAnimationFrame = function (fn) {
                return schedule(function () { fn(currentMs); }, 16, null, true);
            };
            win.cancelAnimationFrame = cancel;
            win.Date.now = function () { return currentMs; };
            if (win.performance && origPerfNow) {
                win.performance.now = function () { return currentMs; };
            }

            if (win === global) installedClock = clock;
            return clock;
        }

        function nextDueTask(limitMs) {
            let best = null;
            for (const task of tasks.values()) {
                if (task.runAt <= limitMs) {
                    if (!best || task.runAt < best.runAt || (task.runAt === best.runAt && task.id < best.id)) {
                        best = task;
                    }
                }
            }
            return best;
        }

        function tick(ms) {
            const target = currentMs + Math.max(0, Number(ms) || 0);
            let safety = 0;
            while (safety++ < 10000) {
                const task = nextDueTask(target);
                if (!task) break;
                currentMs = task.runAt;
                if (task.interval !== null) {
                    task.runAt = currentMs + task.interval;
                } else {
                    tasks.delete(task.id);
                }
                task.fn();
            }
            currentMs = target;
        }

        function runAll(maxSteps) {
            const limit = maxSteps || 500;
            let steps = 0;
            while (steps++ < limit && tasks.size > 0) {
                const task = nextDueTask(Infinity);
                if (!task) break;
                currentMs = task.runAt;
                tasks.delete(task.id);
                task.fn();
            }
        }

        function restore() {
            if (!active) return;
            active = false;
            tasks.clear();
            win.setTimeout = origSetTimeout;
            win.clearTimeout = origClearTimeout;
            win.setInterval = origSetInterval;
            win.clearInterval = origClearInterval;
            win.requestAnimationFrame = origRaf;
            win.cancelAnimationFrame = origCancelRaf;
            win.Date.now = origDateNow;
            if (win.performance && origPerfNow) {
                win.performance.now = origPerfNow;
            }
            if (installedClock === clock) installedClock = null;
        }

        const clock = {
            install: install,
            tick: tick,
            runAll: runAll,
            restore: restore,
            now: function () { return currentMs; },
            pendingCount: function () { return tasks.size; },
            isInstalled: function () { return active; },
        };
        return clock;
    }

    TF.clock = {
        create: createFakeClock,
        install: function (win) {
            if (installedClock) installedClock.restore();
            return createFakeClock(win || global).install();
        },
        restoreIfInstalled: function () {
            if (installedClock) installedClock.restore();
        },
    };
})(window);
