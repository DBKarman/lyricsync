(function (global) {
    'use strict';

    const TF = (global._TFInternal = global._TFInternal || {});

    function SkipSignal(reason) {
        this.isSkip = true;
        this.message = reason || 'Skipped';
    }

    function fail(message) {
        throw new Error(message || 'Assertion failed');
    }

    function formatValue(val) {
        if (val === undefined) return 'undefined';
        if (typeof val === 'number' && Number.isNaN(val)) return 'NaN';
        if (val instanceof RegExp) return String(val);
        if (ArrayBuffer.isView(val)) {
            const arr = Array.prototype.slice.call(val, 0, 8);
            return val.constructor.name + '[' + arr.join(', ') + (val.length > 8 ? ', ...(' + val.length + ')' : '') + ']';
        }
        try {
            return JSON.stringify(val);
        } catch (_e) {
            return String(val);
        }
    }

    /**
     * Structural recursive deep equality supporting TypedArrays, Map, Set, Date, RegExp, NaN, and undefined.
     * Returns null when equal, or a concise diff path description string on mismatch.
     */
    function findDiff(a, b, path, seen) {
        const loc = path || 'root';
        if (Object.is(a, b)) return null;
        if (a === 0 && b === 0) return null; // treat +0 and -0 equal for numeric assertions

        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
            return loc + ': expected ' + formatValue(b) + ' but got ' + formatValue(a);
        }

        if (a instanceof Date && b instanceof Date) {
            return a.getTime() === b.getTime() ? null : loc + ': expected Date(' + b.toISOString() + ') but got Date(' + a.toISOString() + ')';
        }
        if (a instanceof RegExp && b instanceof RegExp) {
            return a.source === b.source && a.flags === b.flags ? null : loc + ': expected ' + b + ' but got ' + a;
        }

        if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
            if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) {
                return loc + ': TypedArray vs non-TypedArray (' + formatValue(a) + ' vs ' + formatValue(b) + ')';
            }
            if (a.constructor !== b.constructor || a.length !== b.length) {
                return loc + ': expected ' + formatValue(b) + ' but got ' + formatValue(a);
            }
            for (let i = 0; i < a.length; i++) {
                if (!Object.is(a[i], b[i]) && !(a[i] === 0 && b[i] === 0)) {
                    return loc + '[' + i + ']: expected ' + b[i] + ' but got ' + a[i];
                }
            }
            return null;
        }

        if (a instanceof Set || b instanceof Set) {
            if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) {
                return loc + ': Set mismatch';
            }
            for (const item of b) {
                if (!a.has(item)) return loc + ': Set missing ' + formatValue(item);
            }
            return null;
        }

        if (a instanceof Map || b instanceof Map) {
            if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) {
                return loc + ': Map mismatch';
            }
            for (const [k, v] of b.entries()) {
                if (!a.has(k)) return loc + ': Map missing key ' + formatValue(k);
                const d = findDiff(a.get(k), v, loc + '.get(' + formatValue(k) + ')', seen);
                if (d) return d;
            }
            return null;
        }

        if (Array.isArray(a) !== Array.isArray(b)) {
            return loc + ': expected ' + formatValue(b) + ' but got ' + formatValue(a);
        }

        if (!seen) seen = new Map();
        if (seen.get(a) === b) return null;
        seen.set(a, b);

        if (Array.isArray(a)) {
            if (a.length !== b.length) {
                return loc + '.length: expected ' + b.length + ' but got ' + a.length + ' (' + formatValue(a) + ' vs ' + formatValue(b) + ')';
            }
            for (let i = 0; i < a.length; i++) {
                const d = findDiff(a[i], b[i], loc + '[' + i + ']', seen);
                if (d) return d;
            }
            return null;
        }

        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length) {
            return loc + ' keys: expected [' + keysB.join(', ') + '] but got [' + keysA.join(', ') + ']';
        }
        for (let i = 0; i < keysB.length; i++) {
            const k = keysB[i];
            if (!Object.prototype.hasOwnProperty.call(a, k)) {
                return loc + '.' + k + ': missing property';
            }
            const d = findDiff(a[k], b[k], loc + '.' + k, seen);
            if (d) return d;
        }
        return null;
    }

    const assert = {
        ok: function (val, msg) {
            if (!val) fail(msg || 'Expected truthy value, got ' + formatValue(val));
        },
        notOk: function (val, msg) {
            if (val) fail(msg || 'Expected falsy value, got ' + formatValue(val));
        },
        equal: function (actual, expected, msg) {
            if (actual !== expected) {
                fail((msg ? msg + ' - ' : '') + 'Expected ' + formatValue(expected) + ' but got ' + formatValue(actual));
            }
        },
        notEqual: function (actual, unexpected, msg) {
            if (actual === unexpected) {
                fail((msg ? msg + ' - ' : '') + 'Expected value not equal to ' + formatValue(unexpected));
            }
        },
        deepEqual: function (actual, expected, msg) {
            const diff = findDiff(actual, expected, '', null);
            if (diff) {
                fail((msg ? msg + ' - ' : '') + diff);
            }
        },
        approx: function (actual, expected, epsilon, msg) {
            const eps = typeof epsilon === 'number' ? epsilon : 1e-4;
            if (typeof actual !== 'number' || !Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
                fail((msg ? msg + ' - ' : '') + 'Expected ' + expected + ' (+/-' + eps + ') but got ' + actual);
            }
        },
        approxArray: function (actual, expected, epsilon, msg) {
            const eps = typeof epsilon === 'number' ? epsilon : 1e-3;
            if (!actual || !expected || actual.length !== expected.length) {
                fail((msg ? msg + ' - ' : '') + 'Array length mismatch');
            }
            for (let i = 0; i < expected.length; i++) {
                if (Math.abs(actual[i] - expected[i]) > eps) {
                    fail((msg ? msg + ' - ' : '') + 'Index ' + i + ': expected ' + expected[i] + ' (+/-' + eps + ') got ' + actual[i]);
                }
            }
        },
        hexColor: function (actual, expected, msg) {
            const a = String(actual || '').toUpperCase();
            const e = String(expected || '').toUpperCase();
            if (a !== e) {
                fail((msg ? msg + ' - ' : '') + 'Expected color ' + e + ' but got ' + a);
            }
        },
        includes: function (haystack, needle, msg) {
            const ok =
                typeof haystack === 'string'
                    ? haystack.indexOf(needle) !== -1
                    : Array.isArray(haystack) && haystack.indexOf(needle) !== -1;
            if (!ok) {
                fail((msg ? msg + ' - ' : '') + 'Expected ' + formatValue(haystack) + ' to include ' + formatValue(needle));
            }
        },
        notIncludes: function (haystack, needle, msg) {
            const found =
                typeof haystack === 'string'
                    ? haystack.indexOf(needle) !== -1
                    : Array.isArray(haystack) && haystack.indexOf(needle) !== -1;
            if (found) {
                fail((msg ? msg + ' - ' : '') + 'Expected ' + formatValue(haystack) + ' NOT to include ' + formatValue(needle));
            }
        },
        matches: function (str, regex, msg) {
            if (typeof str !== 'string' || !regex.test(str)) {
                fail((msg ? msg + ' - ' : '') + 'Expected ' + formatValue(str) + ' to match ' + regex);
            }
        },
        throws: function (fn, expected, msg) {
            let threw = false;
            let err = null;
            try {
                fn();
            } catch (e) {
                threw = true;
                err = e;
            }
            if (!threw) fail(msg || 'Expected function to throw');
            if (expected instanceof RegExp && !expected.test(String(err && err.message))) {
                fail('Expected error matching ' + expected + ', got "' + (err && err.message) + '"');
            }
            return err;
        },
        rejects: function (promiseOrFn, expected, msg) {
            const p =
                typeof promiseOrFn === 'function'
                    ? Promise.resolve().then(promiseOrFn)
                    : Promise.resolve(promiseOrFn);
            return p.then(
                function () {
                    fail(msg || 'Expected promise to reject');
                },
                function (err) {
                    if (expected instanceof RegExp && !expected.test(String(err && err.message))) {
                        fail('Expected rejection matching ' + expected + ', got "' + (err && err.message) + '"');
                    }
                    return err;
                }
            );
        },
        withinMs: function (label, maxMs, fn) {
            const t0 = performance.now();
            const result = fn();
            const elapsed = performance.now() - t0;
            if (elapsed > maxMs) {
                fail(label + ' exceeded performance budget: ' + Math.round(elapsed * 10) / 10 + 'ms > ' + maxMs + 'ms');
            }
            return { result: result, elapsedMs: elapsed };
        },
    };

    TF.SkipSignal = SkipSignal;
    TF.fail = fail;
    TF.assert = assert;
})(window);
