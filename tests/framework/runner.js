(function (global) {
    'use strict';

    const TF = global._TFInternal;

    const rootSuite = {
        name: 'root',
        tests: [],
        suites: [],
        beforeEach: [],
        afterEach: [],
        beforeAll: [],
        afterAll: [],
        parent: null,
        tag: null,
    };
    let currentSuite = rootSuite;

    function describe(name, fn, tag) {
        const suite = {
            name: name,
            tests: [],
            suites: [],
            beforeEach: [],
            afterEach: [],
            beforeAll: [],
            afterAll: [],
            parent: currentSuite,
            tag: tag || currentSuite.tag || 'unit',
        };
        currentSuite.suites.push(suite);
        const prev = currentSuite;
        currentSuite = suite;
        try {
            fn();
        } finally {
            currentSuite = prev;
        }
    }

    function describeUnit(name, fn) { return describe(name, fn, 'unit'); }
    function describeMatrix(name, fn) { return describe(name, fn, 'matrix'); }
    function describeDsp(name, fn) { return describe(name, fn, 'dsp'); }
    function describeAccuracy(name, fn) { return describe(name, fn, 'accuracy'); }
    function describeIntegration(name, fn) { return describe(name, fn, 'integration'); }
    function describeE2E(name, fn) { return describe(name, fn, 'e2e'); }
    function describeSecurity(name, fn) { return describe(name, fn, 'security'); }
    function describeLeaks(name, fn) { return describe(name, fn, 'leaks'); }
    function describeFuzz(name, fn) { return describe(name, fn, 'fuzz'); }
    function describePerf(name, fn) { return describe(name, fn, 'perf'); }

    function it(name, fn, timeoutMs) {
        currentSuite.tests.push({
            name: name,
            fn: fn,
            timeoutMs: timeoutMs || 15000,
        });
    }

    function beforeEach(fn) { currentSuite.beforeEach.push(fn); }
    function afterEach(fn) { currentSuite.afterEach.push(fn); }
    function beforeAll(fn) { currentSuite.beforeAll.push(fn); }
    function afterAll(fn) { currentSuite.afterAll.push(fn); }
    function skip(reason) { throw new TF.SkipSignal(reason); }

    function runWithTimeout(fn, timeoutMs) {
        return new Promise(function (resolve, reject) {
            let settled = false;
            const timer = setTimeout(function () {
                if (!settled) {
                    settled = true;
                    reject(new Error('Test timed out after ' + timeoutMs + 'ms'));
                }
            }, timeoutMs);

            Promise.resolve()
                .then(function () { return fn(); })
                .then(
                    function (val) {
                        if (!settled) {
                            settled = true;
                            clearTimeout(timer);
                            resolve(val);
                        }
                    },
                    function (err) {
                        if (!settled) {
                            settled = true;
                            clearTimeout(timer);
                            reject(err);
                        }
                    }
                );
        });
    }

    function collectHooks(suite, hookName) {
        const chain = [];
        let node = suite;
        while (node) {
            chain.unshift(node[hookName]);
            node = node.parent;
        }
        const flat = [];
        chain.forEach(function (arr) {
            arr.forEach(function (fn) { flat.push(fn); });
        });
        return flat;
    }

    async function runSuite(suite, filters, report, rng) {
        const shouldIncludeSuite =
            !filters.mode || filters.mode === 'all' || suite.name === 'root' || suite.tag === filters.mode;
        if (!shouldIncludeSuite) return;

        for (let i = 0; i < suite.beforeAll.length; i++) {
            await runWithTimeout(suite.beforeAll[i], 5000);
        }

        const beforeEachHooks = collectHooks(suite, 'beforeEach');
        const afterEachHooks = collectHooks(suite, 'afterEach').reverse();

        const testList = rng ? rng.shuffle(suite.tests) : suite.tests;

        for (let i = 0; i < testList.length; i++) {
            const t = testList[i];
            const fullName = suite.name === 'root' ? t.name : suite.name + ' › ' + t.name;

            if (filters.grep && fullName.toLowerCase().indexOf(filters.grep) === -1) {
                continue;
            }

            const started = performance.now();
            let status = 'passed';
            let errorMessage = '';
            let stack = '';

            try {
                TF.sandbox.reset();
                for (let b = 0; b < beforeEachHooks.length; b++) {
                    await runWithTimeout(beforeEachHooks[b], 5000);
                }
                await runWithTimeout(t.fn, t.timeoutMs);
            } catch (err) {
                if (err && err.isSkip) {
                    status = 'skipped';
                    errorMessage = err.message;
                } else {
                    status = 'failed';
                    errorMessage = err && err.message ? err.message : String(err);
                    stack = err && err.stack ? err.stack : '';
                }
            } finally {
                // Always restore FakeClock before running async teardown or timers
                TF.clock.restoreIfInstalled();

                for (let a = 0; a < afterEachHooks.length; a++) {
                    try {
                        await runWithTimeout(afterEachHooks[a], 5000);
                    } catch (afterErr) {
                        if (status === 'passed') {
                            status = 'failed';
                            errorMessage = afterErr && afterErr.message ? afterErr.message : String(afterErr);
                        }
                    }
                }

                // Reap any mounted iframes left behind by a test so errors/DOM never leak between tests
                Array.from(TF.activeMounts).forEach(function (m) {
                    try {
                        m.destroy();
                    } catch (reapErr) {
                        if (status === 'passed') {
                            status = 'failed';
                            errorMessage = reapErr && reapErr.message ? reapErr.message : String(reapErr);
                        }
                    }
                });
                TF.sandbox.reset();
            }

            const durationMs = Math.round((performance.now() - started) * 10) / 10;
            const entry = {
                suite: suite.name,
                tag: suite.tag,
                name: t.name,
                fullName: fullName,
                status: status,
                durationMs: durationMs,
                error: errorMessage,
                stack: stack,
            };
            report.results.push(entry);
            if (status === 'passed') report.passed++;
            else if (status === 'failed') report.failed++;
            else report.skipped++;
            report.total++;

            if (typeof report.onTestComplete === 'function') {
                report.onTestComplete(entry);
            }
        }

        const subSuites = rng ? rng.shuffle(suite.suites) : suite.suites;
        for (let s = 0; s < subSuites.length; s++) {
            await runSuite(subSuites[s], filters, report, rng);
        }

        for (let i = 0; i < suite.afterAll.length; i++) {
            await runWithTimeout(suite.afterAll[i], 5000);
        }
    }

    async function runAll(options) {
        const opts = options || {};
        const params = new URLSearchParams(global.location ? global.location.search : '');
        const shuffle = Boolean(opts.shuffle || params.get('shuffle') === '1');
        const rawSeed = opts.seed || parseInt(params.get('seed') || '0', 10);
        const seed = rawSeed > 0 ? rawSeed : (Date.now() & 0x7fffffff) || 1337;
        const rng = shuffle ? TF.fuzz.createRng(seed) : null;

        const filters = {
            mode: opts.mode || params.get('mode') || 'all',
            grep: (opts.grep || params.get('grep') || '').toLowerCase(),
        };

        const startAll = performance.now();
        const report = {
            total: 0,
            passed: 0,
            failed: 0,
            skipped: 0,
            durationMs: 0,
            shuffled: shuffle,
            seed: shuffle ? seed : null,
            results: [],
            onTestComplete: opts.onTestComplete || null,
        };

        await runSuite(rootSuite, filters, report, rng);
        report.durationMs = Math.round(performance.now() - startAll);
        return report;
    }

    global.TestFramework = {
        describe: describe,
        describeUnit: describeUnit,
        describeMatrix: describeMatrix,
        describeDsp: describeDsp,
        describeAccuracy: describeAccuracy,
        describeIntegration: describeIntegration,
        describeE2E: describeE2E,
        describeSecurity: describeSecurity,
        describeLeaks: describeLeaks,
        describeFuzz: describeFuzz,
        describePerf: describePerf,
        it: it,
        beforeEach: beforeEach,
        afterEach: afterEach,
        beforeAll: beforeAll,
        afterAll: afterAll,
        skip: skip,
        assert: TF.assert,
        assertNoGlobalLeaks: TF.assertNoGlobalLeaks,
        clock: TF.clock,
        sandbox: TF.sandbox,
        leaks: TF.leaks,
        a11y: TF.a11y,
        layout: TF.layout,
        fuzz: TF.fuzz,
        utils: TF.utils,
        runAll: runAll,
    };
})(window);
