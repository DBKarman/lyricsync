(function (global) {
    'use strict';

    const Lyricsync = (global.Lyricsync = global.Lyricsync || {});
    Lyricsync.Domain = Lyricsync.Domain || {};

    const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
    const LATIN_WORD_REGEX = /^[a-z]{3,}$/;

    // Unambiguous sung English contractions mapped symmetrically on lyrics & ASR tokens
    const CONTRACTION_EXPANSIONS = Object.assign(Object.create(null), {
        im: ['i', 'am'],
        ive: ['i', 'have'],
        youre: ['you', 'are'],
        youve: ['you', 'have'],
        youll: ['you', 'will'],
        theyre: ['they', 'are'],
        theyve: ['they', 'have'],
        theyll: ['they', 'will'],
        dont: ['do', 'not'],
        doesnt: ['does', 'not'],
        didnt: ['did', 'not'],
        wont: ['will', 'not'],
        wouldnt: ['would', 'not'],
        couldnt: ['could', 'not'],
        shouldnt: ['should', 'not'],
        cant: ['can', 'not'],
        cannot: ['can', 'not'],
        isnt: ['is', 'not'],
        arent: ['are', 'not'],
        wasnt: ['was', 'not'],
        werent: ['were', 'not'],
        havent: ['have', 'not'],
        hasnt: ['has', 'not'],
        gonna: ['going', 'to'],
        wanna: ['want', 'to'],
        gotta: ['got', 'to'],
        tryna: ['trying', 'to'],
        kinda: ['kind', 'of'],
        sorta: ['sort', 'of'],
        outta: ['out', 'of'],
        lemme: ['let', 'me'],
        gimme: ['give', 'me'],
        ya: ['you'],
        cause: ['because'],
        cuz: ['because'],
        cos: ['because'],
        til: ['until'],
        em: ['them'],
    });

    // High-frequency lyric stop-words / vocalizations that should not single-handedly anchor long lines
    const STOP_WORDS = new Set([
        'a', 'i', 'an', 'in', 'on', 'to', 'of', 'is', 'it', 'be', 'by', 'at', 'or', 'as', 'so', 'no', 'my', 'me', 'we',
        'he', 'us', 'up', 'do', 'go', 'if', 'oh', 'ah', 'uh', 'oo', 'ooh', 'la', 'na', 'da', 'ya', 'yo', 'the', 'and',
        'you', 'for', 'are', 'but', 'not', 'all', 'can', 'had', 'her', 'was', 'one', 'our', 'out', 'get', 'has', 'him',
        'his', 'how', 'now', 'see', 'who', 'did', 'its', 'let', 'say', 'she', 'too', 'yeah', 'yea', 'hey', 'whoa',
    ]);

    /**
     * Normalize a word/character token for fuzzy lyric-to-ASR matching.
     */
    function normalizeToken(str) {
        if (!str) return '';
        let s = String(str).toLowerCase();
        if (typeof s.normalize === 'function') {
            s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
        }
        s = s.replace(/[^\p{L}\p{N}]/gu, '');
        return s;
    }

    /**
     * Lightweight phonetic skeleton for Latin words (handles vowel stretches & sung homophones).
     */
    function phoneticKey(norm) {
        if (!norm || !LATIN_WORD_REGEX.test(norm)) return '';
        let s = norm
            .replace(/([a-z])\1+/g, '$1')
            .replace(/^kn/, 'n')
            .replace(/^wr/, 'r')
            .replace(/^wh/, 'w')
            .replace(/ph/g, 'f')
            .replace(/ck/g, 'k')
            .replace(/ing$/, 'in')
            .replace(/[cq]/g, 'k')
            .replace(/z/g, 's')
            .replace(/v/g, 'f')
            .replace(/d/g, 't')
            .replace(/b/g, 'p')
            .replace(/g/g, 'k');
        if (s.length > 3 && s.endsWith('e')) {
            s = s.slice(0, -1);
        }
        s = s.replace(/([a-z])\1+/g, '$1');
        return s;
    }

    function pushExpandedToken(tokens, raw, norm, wordIndex) {
        if (!norm) return;
        const expanded = CONTRACTION_EXPANSIONS[norm];
        if (expanded) {
            for (let e = 0; e < expanded.length; e++) {
                tokens.push({ raw: raw, norm: expanded[e], wordIndex: wordIndex });
            }
        } else {
            tokens.push({ raw: raw, norm: norm, wordIndex: wordIndex });
        }
    }

    /**
     * Tokenize a string into alignment tokens (splitting CJK into individual characters
     * when unspaced, expanding sung contractions, and mapping back to original wordIndex).
     */
    function tokenizeForAlignment(text) {
        const trimmed = String(text || '').trim();
        if (!trimmed) return [];
        const rawWords = trimmed.split(/\s+/);
        const tokens = [];

        for (let w = 0; w < rawWords.length; w++) {
            const raw = rawWords[w];
            if (CJK_REGEX.test(raw)) {
                const chars = Array.from(raw);
                let latinBuf = '';
                for (let c = 0; c < chars.length; c++) {
                    const ch = chars[c];
                    if (CJK_REGEX.test(ch)) {
                        if (latinBuf) {
                            pushExpandedToken(tokens, latinBuf, normalizeToken(latinBuf), w);
                            latinBuf = '';
                        }
                        const normCh = normalizeToken(ch);
                        if (normCh) tokens.push({ raw: ch, norm: normCh, wordIndex: w });
                    } else {
                        latinBuf += ch;
                    }
                }
                if (latinBuf) {
                    pushExpandedToken(tokens, latinBuf, normalizeToken(latinBuf), w);
                }
            } else {
                pushExpandedToken(tokens, raw, normalizeToken(raw), w);
            }
        }
        return tokens;
    }

    // Reusable scratch rows for Levenshtein to avoid heap churn inside O(N*M) alignment DP
    let levPrevBuf = new Uint16Array(64);
    let levCurrBuf = new Uint16Array(64);

    /**
     * Compute Levenshtein edit distance between two short strings.
     */
    function levenshtein(a, b) {
        if (a === b) return 0;
        const m = a.length;
        const n = b.length;
        if (m === 0) return n;
        if (n === 0) return m;

        if (n + 1 > levPrevBuf.length) {
            levPrevBuf = new Uint16Array(n + 1);
            levCurrBuf = new Uint16Array(n + 1);
        }
        let prev = levPrevBuf;
        let curr = levCurrBuf;
        for (let j = 0; j <= n; j++) prev[j] = j;

        for (let i = 1; i <= m; i++) {
            curr[0] = i;
            const ca = a.charCodeAt(i - 1);
            for (let j = 1; j <= n; j++) {
                const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
                const del = prev[j] + 1;
                const ins = curr[j - 1] + 1;
                const sub = prev[j - 1] + cost;
                curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
            }
            const tmp = prev;
            prev = curr;
            curr = tmp;
        }
        return prev[n];
    }

    /**
     * Normalized similarity score in [0, 1] between two normalized tokens,
     * combining exact, prefix/contraction, Levenshtein, and phonetic skeleton matching.
     */
    function tokenSimilarity(a, b) {
        if (!a || !b) return 0;
        if (a === b) return 1.0;
        const lenA = a.length;
        const lenB = b.length;
        const maxLen = lenA > lenB ? lenA : lenB;
        if (maxLen <= 1) return 0;

        // Common sung contractions / suffixes ("wishin" vs "wishing")
        if ((lenA >= 3 && b.startsWith(a)) || (lenB >= 3 && a.startsWith(b))) {
            return (lenA < lenB ? lenA : lenB) / maxLen;
        }

        let bestSim = 0;
        if (Math.abs(lenA - lenB) <= maxLen * 0.5) {
            const dist = levenshtein(a, b);
            const sim = 1 - dist / maxLen;
            if (sim >= 0.5) bestSim = sim;
        }

        // Phonetic homophone / vowel-stretch fallback for singing ("knight"/"night", "loooove"/"love").
        // Requires 4+ letters so short unrelated words ("bad"/"pat") never collide.
        if (bestSim < 0.78 && lenA >= 4 && lenB >= 4) {
            const pa = phoneticKey(a);
            const pb = phoneticKey(b);
            if (pa.length >= 3 && pa === pb) {
                bestSim = 0.78;
            }
        }

        return bestSim;
    }

    /**
     * Compute IDF-like distinctiveness weights for lyric tokens so distinctive content words
     * anchor lines strongly while repetitive short stop-words ("the", "oh", "you") don't hijack lines.
     */
    function computeTokenWeights(lyricTokens) {
        const N = lyricTokens.length;
        const weights = new Float32Array(N);
        const freq = Object.create(null);
        for (let i = 0; i < N; i++) {
            const k = lyricTokens[i].norm;
            freq[k] = (freq[k] || 0) + 1;
        }
        for (let i = 0; i < N; i++) {
            const norm = lyricTokens[i].norm;
            const isStop = norm.length <= 2 || STOP_WORDS.has(norm);
            const f = freq[norm] || 1;
            if (isStop) {
                weights[i] = 0.58;
            } else if (norm.length >= 5 && f <= 3) {
                weights[i] = 1.38;
            } else if (f <= 2) {
                weights[i] = 1.18;
            } else {
                weights[i] = 0.95;
            }
        }
        return weights;
    }

    /**
     * Flatten Whisper output chunks (`{ text, timestamp: [start, end] }`) into timed tokens.
     * Splits multi-word segment chunks proportionally across [start, end].
     */
    function flattenWhisperChunks(chunks, duration) {
        if (!Array.isArray(chunks)) return [];
        const tokens = [];

        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            if (!chunk || !chunk.text || !Array.isArray(chunk.timestamp)) continue;

            const rawStart = chunk.timestamp[0];
            let rawEnd = chunk.timestamp[1];
            if (typeof rawStart !== 'number' || !Number.isFinite(rawStart) || rawStart < 0) continue;

            if (typeof rawEnd !== 'number' || !Number.isFinite(rawEnd) || rawEnd < rawStart) {
                const next = chunks[i + 1];
                const nextStart = next && Array.isArray(next.timestamp) ? next.timestamp[0] : null;
                if (typeof nextStart === 'number' && nextStart > rawStart) {
                    rawEnd = Math.min(nextStart, rawStart + 2.0);
                } else {
                    rawEnd = Math.min(duration > 0 ? duration : rawStart + 0.5, rawStart + 0.5);
                }
            }

            const subTokens = tokenizeForAlignment(chunk.text);
            if (subTokens.length === 0) continue;

            const span = Math.max(0.05, rawEnd - rawStart);
            const step = span / subTokens.length;
            for (let s = 0; s < subTokens.length; s++) {
                tokens.push({
                    norm: subTokens[s].norm,
                    raw: subTokens[s].raw,
                    start: rawStart + s * step,
                    end: rawStart + (s + 1) * step,
                });
            }
        }

        return tokens;
    }

    /**
     * Sequence-align lyric tokens L[0..N-1] against Whisper recognized tokens W[0..M-1]
     * using semi-global Needleman-Wunsch DP with:
     *   - IDF-weighted phonetic + Levenshtein fuzzy matching
     *   - 1-to-2 and 2-to-1 compound/split word transitions ("everybody" <-> "every"+"body")
     *   - Gentle leading-skip tie-breaker favoring earliest chorus occurrence
     */
    function alignTokenSequences(lyricTokens, whisperTokens, options) {
        const N = lyricTokens.length;
        const M = whisperTokens.length;
        const matches = new Int32Array(N);
        matches.fill(-1);
        if (N === 0 || M === 0) return matches;

        if (N * M > 8000000) {
            return greedyFallbackAlign(lyricTokens, whisperTokens);
        }

        const opts = options || {};
        const minSim = typeof opts.minSim === 'number' ? opts.minSim : 0.55;
        const GAP_WHISPER = -0.22;
        const GAP_LYRIC = -0.45;
        const MISMATCH = -1.1;
        const LEADING_SKIP = typeof opts.leadingSkip === 'number' ? opts.leadingSkip : -0.015;

        const weights = computeTokenWeights(lyricTokens);
        const cols = M + 1;
        let prev2Row = new Float32Array(cols);
        let prevRow = new Float32Array(cols);
        let currRow = new Float32Array(cols);
        // Backpointers:
        // 1 = diag (1:1), 2 = up (skip lyric), 3 = left (skip whisper),
        // 4 = 1 lyric <-> 2 whisper ("everybody" <-> "every"+"body"),
        // 5 = 2 lyric <-> 1 whisper ("in"+"to" <-> "into")
        const back = new Uint8Array((N + 1) * cols);

        for (let j = 1; j <= M; j++) {
            prevRow[j] = j * LEADING_SKIP;
            back[j] = 3;
        }

        const lIdMap = new Map();
        const lUnique = [];
        const lIds = new Int32Array(N);
        for (let i = 0; i < N; i++) {
            const norm = lyricTokens[i].norm;
            let id = lIdMap.get(norm);
            if (id === undefined) {
                id = lUnique.length;
                lIdMap.set(norm, id);
                lUnique.push(norm);
            }
            lIds[i] = id;
        }

        const wIdMap = new Map();
        const wUnique = [];
        const wIds = new Int32Array(M);
        for (let j = 0; j < M; j++) {
            const norm = whisperTokens[j].norm;
            let id = wIdMap.get(norm);
            if (id === undefined) {
                id = wUnique.length;
                wIdMap.set(norm, id);
                wUnique.push(norm);
            }
            wIds[j] = id;
        }

        const uL = lUnique.length;
        const uW = wUnique.length;
        const simMatrix = new Float32Array(uL * uW);
        for (let a = 0; a < uL; a++) {
            const normA = lUnique[a];
            const scoreOff = a * uW;
            for (let b = 0; b < uW; b++) {
                simMatrix[scoreOff + b] = tokenSimilarity(normA, wUnique[b]);
            }
        }

        // Precompute adjacent compound token pairs (only when close in time / same line)
        const wPairConcat = new Array(M);
        const wPairLen = new Uint16Array(M);
        for (let j = 1; j < M; j++) {
            const gap = whisperTokens[j].start - whisperTokens[j - 1].end;
            if (gap <= 0.45 && gap >= -0.2) {
                const c = whisperTokens[j - 1].norm + whisperTokens[j].norm;
                if (c.length >= 4 && c.length <= 24) {
                    wPairConcat[j] = c;
                    wPairLen[j] = c.length;
                }
            }
        }

        const lPairConcat = new Array(N);
        const lPairLen = new Uint16Array(N);
        for (let i = 1; i < N; i++) {
            if (lyricTokens[i].lineIndex === lyricTokens[i - 1].lineIndex) {
                const c = lyricTokens[i - 1].norm + lyricTokens[i].norm;
                if (c.length >= 4 && c.length <= 24) {
                    lPairConcat[i] = c;
                    lPairLen[i] = c.length;
                }
            }
        }

        for (let i = 1; i <= N; i++) {
            const rowOffset = i * cols;
            currRow[0] = i * GAP_LYRIC;
            back[rowOffset] = 2;

            const lNorm = lyricTokens[i - 1].norm;
            const lLen = lNorm.length;
            const scoreRowOff = lIds[i - 1] * uW;
            const wScale = 3.2 * weights[i - 1];
            const lCompound = i >= 2 ? lPairConcat[i - 1] : null;
            const lCompLen = i >= 2 ? lPairLen[i - 1] : 0;
            const lCompScale = i >= 2 ? 3.0 * (weights[i - 2] + weights[i - 1]) : 0;

            for (let j = 1; j <= M; j++) {
                const sim = simMatrix[scoreRowOff + wIds[j - 1]];
                const subScore = sim >= minSim ? wScale * sim : MISMATCH;

                let best = prevRow[j - 1] + subScore;
                let dir = 1;

                const up = prevRow[j] + GAP_LYRIC;
                if (up > best) {
                    best = up;
                    dir = 2;
                }
                const left = currRow[j - 1] + GAP_WHISPER;
                if (left > best) {
                    best = left;
                    dir = 3;
                }

                // 1 Lyric <-> 2 Whisper compound match ("everybody" <-> "every" + "body")
                if (j >= 2 && lLen >= 4 && wPairLen[j - 1] > 0) {
                    const diff12 = Math.abs(lLen - wPairLen[j - 1]);
                    if (diff12 <= Math.max(2, Math.floor(lLen * 0.35))) {
                        const sim12 = tokenSimilarity(lNorm, wPairConcat[j - 1]);
                        if (sim12 >= 0.72) {
                            const cand12 = prevRow[j - 2] + wScale * 1.12 * sim12;
                            if (cand12 > best) {
                                best = cand12;
                                dir = 4;
                            }
                        }
                    }
                }

                // 2 Lyric <-> 1 Whisper compound match ("in" + "to" <-> "into")
                if (lCompound && i >= 2) {
                    const wNorm = whisperTokens[j - 1].norm;
                    const wLen = wNorm.length;
                    if (wLen >= 4 && Math.abs(wLen - lCompLen) <= Math.max(2, Math.floor(wLen * 0.35))) {
                        const sim21 = tokenSimilarity(lCompound, wNorm);
                        if (sim21 >= 0.72) {
                            const cand21 = prev2Row[j - 1] + lCompScale * sim21;
                            if (cand21 > best) {
                                best = cand21;
                                dir = 5;
                            }
                        }
                    }
                }

                currRow[j] = best;
                back[rowOffset + j] = dir;
            }

            const recycle = prev2Row;
            prev2Row = prevRow;
            prevRow = currRow;
            currRow = recycle;
        }

        // Semi-global end: pick best column in final row (free trailing Whisper words / outro)
        let bestJ = M;
        let bestScore = prevRow[M];
        for (let j = 0; j < M; j++) {
            if (prevRow[j] > bestScore) {
                bestScore = prevRow[j];
                bestJ = j;
            }
        }

        // Traceback
        let i = N;
        let j = bestJ;
        while (i > 0 && j > 0) {
            const dir = back[i * cols + j];
            if (dir === 1) {
                const sim = simMatrix[lIds[i - 1] * uW + wIds[j - 1]];
                if (sim >= minSim) {
                    matches[i - 1] = j - 1;
                }
                i--;
                j--;
            } else if (dir === 4) {
                matches[i - 1] = j - 2;
                i--;
                j -= 2;
            } else if (dir === 5) {
                matches[i - 1] = j - 1;
                matches[i - 2] = j - 1;
                i -= 2;
                j--;
            } else if (dir === 2) {
                i--;
            } else {
                j--;
            }
        }

        return matches;
    }

    function greedyFallbackAlign(lyricTokens, whisperTokens) {
        const matches = new Int32Array(lyricTokens.length);
        matches.fill(-1);
        let wCursor = 0;
        for (let i = 0; i < lyricTokens.length && wCursor < whisperTokens.length; i++) {
            const limit = Math.min(whisperTokens.length, wCursor + 25);
            for (let j = wCursor; j < limit; j++) {
                if (tokenSimilarity(lyricTokens[i].norm, whisperTokens[j].norm) >= 0.65) {
                    matches[i] = j;
                    wCursor = j + 1;
                    break;
                }
            }
        }
        return matches;
    }

    /**
     * Select the densest temporally coherent cluster of token hits within a single line,
     * rejecting both leading AND trailing outlier hits that jump unrealistically in time.
     */
    function selectCoherentCluster(hits) {
        if (!hits || hits.length <= 1) return hits || [];

        const clusters = [];
        let current = [hits[0]];
        for (let i = 1; i < hits.length; i++) {
            const prev = hits[i - 1];
            const curr = hits[i];
            const dt = curr.start - prev.start;
            const prevEnd = typeof prev.end === 'number' ? prev.end : prev.start;
            const silenceGap = curr.start - prevEnd;
            const dw = Math.max(1, curr.wordIndex - prev.wordIndex);
            const maxSilenceGap = Math.max(2.6, dw * 1.25);

            if (dt >= -0.05 && silenceGap <= maxSilenceGap) {
                current.push(curr);
            } else {
                clusters.push(current);
                current = [curr];
            }
        }
        clusters.push(current);

        let best = clusters[0];
        let bestWeight = -1;
        for (let c = 0; c < clusters.length; c++) {
            let w = 0;
            for (let k = 0; k < clusters[c].length; k++) w += clusters[c][k].weight;
            if (w > bestWeight + 1e-6 || (Math.abs(w - bestWeight) <= 1e-6 && clusters[c].length > best.length)) {
                bestWeight = w;
                best = clusters[c];
            }
        }
        return best;
    }

    function estimateWordDuration(norm, avgWordDur) {
        const len = norm ? norm.length : 4;
        const scale = 0.65 + 0.085 * Math.min(12, len);
        return Math.max(0.22, Math.min(0.85, avgWordDur * scale));
    }

    function estimateSyllableWeight(word) {
        const norm = normalizeToken(word);
        if (!norm) return 1;
        if (CJK_REGEX.test(norm)) return Math.max(1, norm.length);
        const groups = norm.match(/[aeiouy]+/g);
        const count = groups ? groups.length : 1;
        return Math.max(1, Math.min(6, count));
    }

    /**
     * Repair Whisper's cross-attention DTW pause-absorption artifact where the first word
     * after an instrumental intro or musical pause has its `start` stretched backward to 0.0s
     * or the previous line's `end`, while its `end` remains sharply anchored to the real word.
     */
    function refineLeadingHitStart(hit, whisperTokens, avgWordDur, vocalEnvelope) {
        if (!hit || typeof hit.start !== 'number' || typeof hit.end !== 'number') {
            return hit ? hit.start : 0;
        }
        const span = hit.end - hit.start;
        const estDur = estimateWordDuration(hit.norm, avgWordDur);
        const stretchThreshold = Math.max(1.15, estDur * 2.6);
        if (span <= stretchThreshold) {
            return hit.start;
        }

        const wIdx = typeof hit.wIdx === 'number' ? hit.wIdx : -1;
        const isAtStart = hit.start <= 0.15 || wIdx === 0;
        const prevEnd =
            wIdx > 0 && whisperTokens && whisperTokens[wIdx - 1] ? whisperTokens[wIdx - 1].end : -1;
        const isGluedToPrev = prevEnd >= 0 && Math.abs(hit.start - prevEnd) <= 0.15;
        const isExtreme = span >= Math.max(2.2, estDur * 4.5);

        if (!isAtStart && !isGluedToPrev && !isExtreme) {
            return hit.start;
        }

        const defaultTrimmed = Math.max(hit.start, hit.end - Math.min(0.75, estDur * 1.25));

        if (
            vocalEnvelope &&
            vocalEnvelope.rms &&
            vocalEnvelope.rms.length > 0 &&
            typeof vocalEnvelope.frameSec === 'number' &&
            vocalEnvelope.frameSec > 0
        ) {
            const rms = vocalEnvelope.rms;
            const fSec = vocalEnvelope.frameSec;
            const startF = Math.max(0, Math.floor(hit.start / fSec));
            const endF = Math.min(rms.length - 1, Math.ceil(hit.end / fSec));
            const tailStartSec = Math.max(hit.start, hit.end - Math.min(0.35, estDur));
            const tailStartF = Math.max(startF, Math.floor(tailStartSec / fSec));
            const walkStartF = Math.max(startF, Math.min(endF, Math.floor((hit.end - 0.12) / fSec)));
            const minAllowedSec = Math.max(hit.start, hit.end - 3.0);
            const walkMinF = Math.max(startF, Math.floor(minAllowedSec / fSec));

            let tailPeak = 0;
            for (let f = tailStartF; f <= endF; f++) {
                if (rms[f] > tailPeak) tailPeak = rms[f];
            }

            if (tailPeak > 0.015) {
                const quietThresh = tailPeak * 0.28;
                let quietRun = 0;
                for (let f = walkStartF; f >= walkMinF; f--) {
                    if (rms[f] < quietThresh) {
                        quietRun++;
                        if (quietRun >= 2) {
                            const rawOnset = (f + 2) * fSec - 0.05;
                            const maxOnset = hit.end - Math.min(0.2, estDur * 0.6);
                            const clamped = Math.max(hit.start, Math.min(maxOnset, rawOnset));
                            if (clamped > hit.start + 0.15) {
                                return clamped;
                            }
                            break;
                        }
                    } else {
                        quietRun = 0;
                    }
                }
            }
        }

        return defaultTrimmed;
    }

    /**
     * Snap a matched line's start time onto an immediately adjacent crisp vocal onset
     * (within [-0.35s, +0.20s]) when a clear quiet->vocal transition exists in vocalActivity.
     */
    function snapToVocalOnset(estStart, minBound, maxBound, vocalActivity) {
        if (
            !vocalActivity ||
            !vocalActivity.vocalProb ||
            vocalActivity.vocalProb.length < 4 ||
            typeof vocalActivity.frameSec !== 'number' ||
            vocalActivity.frameSec <= 0
        ) {
            return estStart;
        }
        const prob = vocalActivity.vocalProb;
        const flux = vocalActivity.flux;
        const fSec = vocalActivity.frameSec;

        const loSec = Math.max(minBound, estStart - 0.35);
        const hiSec = Math.min(maxBound, estStart + 0.22);
        if (hiSec <= loSec + fSec) return estStart;

        const loF = Math.max(2, Math.floor(loSec / fSec));
        const hiF = Math.min(prob.length - 2, Math.ceil(hiSec / fSec));

        // Only snap if there is an actual quiet pause before the onset
        let bestFrame = -1;
        let bestScore = 0;
        for (let f = loF; f <= hiF; f++) {
            const preQuiet = 0.5 * (prob[f - 2] + prob[f - 1]);
            const postActive = 0.5 * (prob[f] + prob[f + 1]);
            if (preQuiet <= 0.24 && postActive >= 0.42) {
                const rise = postActive - preQuiet;
                const fluxBoost = flux && flux.length > f ? Math.min(0.4, flux[f] * 3.0) : 0;
                const score = rise + fluxBoost;
                if (score > bestScore) {
                    bestScore = score;
                    bestFrame = f;
                }
            }
        }
        if (bestFrame !== -1) {
            const snapped = Math.max(minBound, Math.min(maxBound, bestFrame * fSec - 0.03));
            return snapped;
        }
        return estStart;
    }

    /**
     * Distribute unmatched lines across [spanStart, spanEnd] weighted by both line word count
     * and the vocalActivity curve so instrumental solos / breaks are skipped automatically!
     */
    function interpolateLinesAlongVocals(spanStart, spanEnd, wordCounts, vocalActivity) {
        const kCount = wordCounts.length;
        const out = new Array(kCount);
        const totalDur = Math.max(0, spanEnd - spanStart);
        let totalWords = 0;
        for (let k = 0; k < kCount; k++) totalWords += Math.max(1, wordCounts[k]);

        const hasAct =
            vocalActivity &&
            vocalActivity.vocalProb &&
            vocalActivity.vocalProb.length > 0 &&
            typeof vocalActivity.frameSec === 'number' &&
            vocalActivity.frameSec > 0 &&
            totalDur >= 1.0;

        if (hasAct) {
            const prob = vocalActivity.vocalProb;
            const fSec = vocalActivity.frameSec;
            const fStart = Math.max(0, Math.floor(spanStart / fSec));
            const fEnd = Math.min(prob.length - 1, Math.ceil(spanEnd / fSec));
            const nFrames = fEnd - fStart + 1;

            if (nFrames >= 4) {
                // Trim a brief trailing vocal/reverb tail (< 0.8s) at the very start of the span
                // when it is immediately followed by a long (>= 2.0s) instrumental solo/gap
                let skipLeadingTail = 0;
                const maxTailFrames = Math.min(nFrames, Math.ceil(0.8 / fSec));
                const minSoloFrames = Math.ceil(2.0 / fSec);
                if (prob[fStart] >= 0.3) {
                    let tailEnd = 0;
                    while (tailEnd < maxTailFrames && prob[fStart + tailEnd] >= 0.3) tailEnd++;
                    if (tailEnd > 0 && tailEnd < maxTailFrames) {
                        let quietRun = 0;
                        while (tailEnd + quietRun < nFrames && prob[fStart + tailEnd + quietRun] < 0.3) {
                            quietRun++;
                        }
                        if (quietRun >= minSoloFrames) {
                            skipLeadingTail = tailEnd;
                        }
                    }
                }

                let activeFrames = 0;
                let quietFrames = 0;
                const cum = new Float64Array(nFrames + 1);
                for (let f = 0; f < nFrames; f++) {
                    const p = f < skipLeadingTail ? 0 : prob[fStart + f];
                    if (p >= 0.35) activeFrames++;
                    else if (p <= 0.2) quietFrames++;
                    const w = p >= 0.3 ? 0.15 + p * p : 0;
                    cum[f + 1] = cum[f] + w;
                }
                const totalMass = cum[nFrames];
                // Use vocal-weighted mapping when span genuinely mixes singing & instrumental/silence
                if (activeFrames >= 2 && quietFrames >= 2 && totalMass > 0.1) {
                    let wordAcc = 0;
                    for (let k = 0; k < kCount; k++) {
                        const targetStart = (wordAcc / totalWords) * totalMass;
                        const targetEnd = ((wordAcc + Math.max(1, wordCounts[k])) / totalWords) * totalMass;
                        wordAcc += Math.max(1, wordCounts[k]);

                        let sF = 0;
                        while (sF < nFrames - 1 && cum[sF + 1] <= targetStart) sF++;
                        let eF = sF;
                        while (eF < nFrames - 1 && cum[eF + 1] < targetEnd) eF++;

                        const sSec = Math.max(spanStart, Math.min(spanEnd, (fStart + sF) * fSec));
                        const eSec = Math.max(sSec + 0.2, Math.min(spanEnd, (fStart + eF + 1) * fSec));
                        out[k] = { start: sSec, end: eSec };
                    }
                    return out;
                }
            }
        }

        // Uniform word-count-weighted linear fallback
        let acc = 0;
        for (let k = 0; k < kCount; k++) {
            const w = Math.max(1, wordCounts[k]);
            const sSec = spanStart + (acc / totalWords) * totalDur;
            acc += w;
            const eSec = spanStart + (acc / totalWords) * totalDur;
            out[k] = { start: sSec, end: Math.max(sSec + 0.2, eSec) };
        }
        return out;
    }

    function buildAnchorFromHits(range, rawHits, whisperTokens, avgWordDur, vocalEnvelope, totalLineWeight) {
        const cluster = selectCoherentCluster(rawHits);
        const isWeakSingleHit = range.wordCount >= 4 && cluster.length === 1 && cluster[0].weight < 0.75;
        if (cluster.length === 0 || isWeakSingleHit) return null;

        let matchedWeight = 0;
        for (let k = 0; k < cluster.length; k++) matchedWeight += cluster[k].weight;
        const weightRatio = totalLineWeight > 0 ? matchedWeight / totalLineWeight : 1;

        const first = cluster[0];
        const last = cluster[cluster.length - 1];
        const refinedFirstStart = refineLeadingHitStart(first, whisperTokens, avgWordDur, vocalEnvelope);
        if (refinedFirstStart !== first.start) {
            cluster[0] = Object.assign({}, first, { start: refinedFirstStart });
        }
        const backShift = Math.min(4.0, first.wordIndex * avgWordDur);
        const estStart = Math.max(0, refinedFirstStart - backShift);
        const estEnd = Math.max(estStart + 0.2, last.end);

        const isStrong =
            (cluster.length >= 2 && weightRatio >= 0.34) ||
            (range.wordCount <= 2 && cluster.length >= 1 && weightRatio >= 0.5);

        return {
            start: estStart,
            end: estEnd,
            hits: cluster,
            matched: true,
            isStrong: isStrong,
            weightRatio: weightRatio,
            matchedTokens: cluster.length,
        };
    }

    function roundCentis(sec) {
        return Math.round(Math.max(0, sec) * 100) / 100;
    }

    /**
     * Identify contiguous unmatched gaps suitable for Pass 2 targeted gap re-transcription.
     * Returns at most `maxGaps` time ranges `[{ startSec, endSec, lineCount }]`.
     */
    function findUnmatchedGaps(alignment, duration, options) {
        const opts = options || {};
        const maxGaps = opts.maxGaps || 4;
        const minLines = opts.minLines || 2;
        if (!alignment || !Array.isArray(alignment.lines) || !Array.isArray(alignment.estimatedLineIndices)) {
            return [];
        }
        const estSet = new Set(alignment.estimatedLineIndices);
        if (estSet.size === 0) return [];

        const lines = alignment.lines;
        const dur = duration > 0 ? duration : 0;
        const gaps = [];
        let i = 0;

        while (i < lines.length) {
            if (!estSet.has(i)) {
                i++;
                continue;
            }
            const startIdx = i;
            let count = 0;
            while (i < lines.length && (estSet.has(i) || !(lines[i].text || '').trim())) {
                if (estSet.has(i)) count++;
                i++;
            }
            const endIdx = i - 1;
            // Include opening unmatched section even if 1 line, or any interior/trailing gap >= minLines
            if (startIdx === 0 || count >= minLines) {
                let prevTime = 0;
                for (let p = startIdx - 1; p >= 0; p--) {
                    if (!estSet.has(p) && typeof lines[p].time === 'number') {
                        prevTime = typeof lines[p].endTime === 'number' ? lines[p].endTime : lines[p].time;
                        break;
                    }
                }
                let nextTime = dur > 0 ? dur : prevTime + count * 4 + 4;
                for (let n = endIdx + 1; n < lines.length; n++) {
                    if (!estSet.has(n) && typeof lines[n].time === 'number') {
                        nextTime = lines[n].time;
                        break;
                    }
                }
                const s = Math.max(0, prevTime - 1.0);
                const e = dur > 0 ? Math.min(dur, nextTime + 1.0) : nextTime + 1.0;
                if (e - s >= 1.5 && e - s <= 45) {
                    gaps.push({
                        startSec: s,
                        endSec: e,
                        spliceStartSec: prevTime,
                        spliceEndSec: nextTime,
                        lineCount: count,
                        startIdx: startIdx,
                    });
                }
            }
        }

        gaps.sort(function (a, b) {
            return b.lineCount - a.lineCount || a.startSec - b.startSec;
        });
        return gaps.slice(0, maxGaps).sort(function (a, b) {
            return a.startSec - b.startSec;
        });
    }

    /**
     * Align user lyric lines against Whisper timestamped chunks using:
     *   1. Compound-aware IDF phonetic Needleman-Wunsch DP
     *   2. Line confidence scoring + temporal outlier anchor pruning
     *   3. Hierarchical constrained local re-alignment inside anchor-bounded gaps
     *   4. Crisp vocal-onset snapping + vocal-activity-weighted solo-skipping interpolation
     *   5. Syllable-weighted piecewise-linear Enhanced LRC word interpolation
     */
    function alignLyricsToChunks(params) {
        const inputLines = params.lines || [];
        const duration =
            typeof params.duration === 'number' && Number.isFinite(params.duration) && params.duration > 0
                ? params.duration
                : 0;
        const dualLanguage = Boolean(params.dualLanguage);
        const includeWords = Boolean(params.includeWords);
        const firstVocalHint =
            typeof params.firstVocalSec === 'number' && Number.isFinite(params.firstVocalSec) && params.firstVocalSec > 0
                ? params.firstVocalSec
                : 0;
        const vocalEnvelope = params.vocalEnvelope || null;
        const vocalActivity = params.vocalActivity || null;

        const whisperTokens = flattenWhisperChunks(params.chunks || [], duration);

        const activeLineIndices = [];
        const lyricTokens = [];
        const lineTokenRanges = new Map();

        for (let i = 0; i < inputLines.length; i++) {
            const text = (inputLines[i].text || '').trim();
            if (!text) continue;
            if (dualLanguage && i % 2 === 1 && i > 0 && (inputLines[i - 1].text || '').trim() !== '') {
                continue;
            }
            const tokens = tokenizeForAlignment(text);
            if (tokens.length === 0) continue;

            activeLineIndices.push(i);
            const startTokIdx = lyricTokens.length;
            const rawWordCount = text.split(/\s+/).length;
            for (let t = 0; t < tokens.length; t++) {
                lyricTokens.push({
                    lineIndex: i,
                    wordIndex: tokens[t].wordIndex,
                    raw: tokens[t].raw,
                    norm: tokens[t].norm,
                });
            }
            lineTokenRanges.set(i, {
                start: startTokIdx,
                end: lyricTokens.length,
                wordCount: rawWordCount,
            });
        }

        const tokenWeights = computeTokenWeights(lyricTokens);
        const lineTotalWeights = new Map();
        for (let a = 0; a < activeLineIndices.length; a++) {
            const li = activeLineIndices[a];
            const r = lineTokenRanges.get(li);
            let sumW = 0;
            for (let t = r.start; t < r.end; t++) sumW += tokenWeights[t];
            lineTotalWeights.set(li, sumW);
        }

        const tokenMatches = alignTokenSequences(lyricTokens, whisperTokens);

        // Estimate robust median word duration from matched tokens
        const matchedSpans = [];
        for (let t = 0; t < tokenMatches.length; t++) {
            const wIdx = tokenMatches[t];
            if (wIdx !== -1) {
                const span = whisperTokens[wIdx].end - whisperTokens[wIdx].start;
                if (span > 0.05 && span < 1.4) matchedSpans.push(span);
            }
        }
        let avgWordDur = 0.35;
        if (matchedSpans.length > 0) {
            matchedSpans.sort(function (a, b) { return a - b; });
            avgWordDur = Math.max(0.2, Math.min(0.65, matchedSpans[Math.floor(matchedSpans.length / 2)]));
        }

        // Pass 1: derive line anchors from global DP
        const lineAnchors = new Map();
        for (let a = 0; a < activeLineIndices.length; a++) {
            const lineIdx = activeLineIndices[a];
            const range = lineTokenRanges.get(lineIdx);
            const rawHits = [];
            for (let t = range.start; t < range.end; t++) {
                const wIdx = tokenMatches[t];
                if (wIdx !== -1) {
                    rawHits.push({
                        wordIndex: lyricTokens[t].wordIndex,
                        wIdx: wIdx,
                        norm: lyricTokens[t].norm,
                        start: whisperTokens[wIdx].start,
                        end: whisperTokens[wIdx].end,
                        weight: tokenWeights[t],
                    });
                }
            }
            const anchor = buildAnchorFromHits(
                range,
                rawHits,
                whisperTokens,
                avgWordDur,
                vocalEnvelope,
                lineTotalWeights.get(lineIdx)
            );
            if (anchor) lineAnchors.set(lineIdx, anchor);
        }

        // Compute average inter-line duration from strong anchors
        let lineDurSum = 0;
        let lineDurCount = 0;
        let lastMatchedPos = -1;
        let lastMatchedStart = 0;
        for (let a = 0; a < activeLineIndices.length; a++) {
            const anchor = lineAnchors.get(activeLineIndices[a]);
            if (anchor && anchor.matched) {
                if (lastMatchedPos !== -1) {
                    const lineSpan = a - lastMatchedPos;
                    const dt = (anchor.start - lastMatchedStart) / lineSpan;
                    if (dt >= 0.8 && dt <= 10.0) {
                        lineDurSum += dt;
                        lineDurCount++;
                    }
                }
                lastMatchedPos = a;
                lastMatchedStart = anchor.start;
            }
        }
        const avgLineDur =
            lineDurCount > 0 ? Math.max(1.8, Math.min(6.0, lineDurSum / lineDurCount)) : 3.2;

        // Pass 1b: Temporal Outlier Pruning — demote isolated weak 1-word matches that jump implausibly
        const strongPositions = [];
        for (let a = 0; a < activeLineIndices.length; a++) {
            const anc = lineAnchors.get(activeLineIndices[a]);
            if (anc && anc.isStrong) strongPositions.push(a);
        }
        function isWeakTemporalOutlier(aPos, anc) {
            if (!anc || anc.isStrong || anc.matchedTokens > 1 || strongPositions.length < 2) return false;
            let prevS = -1;
            let nextS = -1;
            for (let k = 0; k < strongPositions.length; k++) {
                if (strongPositions[k] < aPos) prevS = strongPositions[k];
                else if (strongPositions[k] > aPos && nextS === -1) nextS = strongPositions[k];
            }
            if (prevS !== -1 && nextS !== -1) {
                const pAnc = lineAnchors.get(activeLineIndices[prevS]);
                const nAnc = lineAnchors.get(activeLineIndices[nextS]);
                const spanSec = Math.max(0.5, nAnc.start - pAnc.start);
                const linesBefore = aPos - prevS;
                const linesAfter = nextS - aPos;
                const expected = pAnc.start + (linesBefore / (linesBefore + linesAfter)) * spanSec;
                const dev = Math.abs(anc.start - expected);
                const maxAllowedDev = Math.max(4.5, spanSec * 0.35);
                return dev > maxAllowedDev;
            }
            if (prevS !== -1) {
                const pAnc = lineAnchors.get(activeLineIndices[prevS]);
                const maxJump = (aPos - prevS) * Math.max(avgLineDur * 3.0, 9.0);
                return anc.start - pAnc.end > maxJump;
            }
            if (nextS !== -1) {
                const nAnc = lineAnchors.get(activeLineIndices[nextS]);
                const maxJump = (nextS - aPos) * Math.max(avgLineDur * 3.0, 9.0);
                return nAnc.start - anc.start > maxJump;
            }
            return false;
        }
        if (strongPositions.length >= 2) {
            for (let a = 0; a < activeLineIndices.length; a++) {
                const li = activeLineIndices[a];
                if (isWeakTemporalOutlier(a, lineAnchors.get(li))) {
                    lineAnchors.delete(li);
                }
            }
        }

        // Pass 1c: Hierarchical Constrained Local Re-Alignment inside gaps bounded by strong anchors!
        if (strongPositions.length >= 1 && whisperTokens.length > 0) {
            const segments = [];
            if (strongPositions[0] > 0) {
                segments.push({ aStart: 0, aEnd: strongPositions[0] - 1, prevStrong: -1, nextStrong: strongPositions[0] });
            }
            for (let s = 0; s < strongPositions.length - 1; s++) {
                if (strongPositions[s + 1] - strongPositions[s] > 1) {
                    segments.push({
                        aStart: strongPositions[s] + 1,
                        aEnd: strongPositions[s + 1] - 1,
                        prevStrong: strongPositions[s],
                        nextStrong: strongPositions[s + 1],
                    });
                }
            }
            const lastS = strongPositions[strongPositions.length - 1];
            if (lastS < activeLineIndices.length - 1) {
                segments.push({ aStart: lastS + 1, aEnd: activeLineIndices.length - 1, prevStrong: lastS, nextStrong: -1 });
            }

            for (let sg = 0; sg < segments.length; sg++) {
                const seg = segments[sg];
                let hasUnmatched = false;
                for (let a = seg.aStart; a <= seg.aEnd; a++) {
                    if (!lineAnchors.has(activeLineIndices[a])) {
                        hasUnmatched = true;
                        break;
                    }
                }
                if (!hasUnmatched) continue;

                let minWIdx = 0;
                let maxWIdx = whisperTokens.length - 1;
                if (seg.prevStrong !== -1) {
                    const pAnc = lineAnchors.get(activeLineIndices[seg.prevStrong]);
                    if (pAnc && pAnc.hits && pAnc.hits.length > 0) {
                        minWIdx = pAnc.hits[pAnc.hits.length - 1].wIdx + 1;
                    }
                }
                if (seg.nextStrong !== -1) {
                    const nAnc = lineAnchors.get(activeLineIndices[seg.nextStrong]);
                    if (nAnc && nAnc.hits && nAnc.hits.length > 0) {
                        maxWIdx = nAnc.hits[0].wIdx - 1;
                    }
                }
                const localWhisper = [];
                const localWOrigIdx = [];
                for (let w = minWIdx; w <= maxWIdx; w++) {
                    localWhisper.push(whisperTokens[w]);
                    localWOrigIdx.push(w);
                }
                if (localWhisper.length === 0) continue;

                const segLyricTokens = [];
                const segRanges = new Map();
                for (let a = seg.aStart; a <= seg.aEnd; a++) {
                    const li = activeLineIndices[a];
                    const r = lineTokenRanges.get(li);
                    const sOff = segLyricTokens.length;
                    for (let t = r.start; t < r.end; t++) segLyricTokens.push(lyricTokens[t]);
                    segRanges.set(li, { start: sOff, end: segLyricTokens.length, wordCount: r.wordCount });
                }

                const localMatches = alignTokenSequences(segLyricTokens, localWhisper, {
                    minSim: 0.48,
                    leadingSkip: -0.005,
                });
                const localWeights = computeTokenWeights(segLyricTokens);

                for (let a = seg.aStart; a <= seg.aEnd; a++) {
                    const li = activeLineIndices[a];
                    if (lineAnchors.has(li)) continue;
                    const r = segRanges.get(li);
                    const rawHits = [];
                    for (let t = r.start; t < r.end; t++) {
                        const lwIdx = localMatches[t];
                        if (lwIdx !== -1) {
                            const origW = localWOrigIdx[lwIdx];
                            rawHits.push({
                                wordIndex: segLyricTokens[t].wordIndex,
                                wIdx: origW,
                                norm: segLyricTokens[t].norm,
                                start: whisperTokens[origW].start,
                                end: whisperTokens[origW].end,
                                weight: localWeights[t],
                            });
                        }
                    }
                    const anchor = buildAnchorFromHits(
                        r,
                        rawHits,
                        whisperTokens,
                        avgWordDur,
                        vocalEnvelope,
                        lineTotalWeights.get(li)
                    );
                    if (anchor && !isWeakTemporalOutlier(a, anchor)) {
                        lineAnchors.set(li, anchor);
                    }
                }
            }
        }

        // Crisp vocal-onset snapping for matched anchors (never crosses neighbors)
        if (vocalActivity) {
            for (let a = 0; a < activeLineIndices.length; a++) {
                const li = activeLineIndices[a];
                const anc = lineAnchors.get(li);
                if (!anc || !anc.matched || !anc.hits || anc.hits.length === 0) continue;
                // Only snap when word 0 matched directly (so back-projected missed openings aren't double-shifted)
                if (anc.hits[0].wordIndex !== 0) continue;
                let prevEndBound = 0;
                for (let p = a - 1; p >= 0; p--) {
                    const pa = lineAnchors.get(activeLineIndices[p]);
                    if (pa && pa.matched) {
                        prevEndBound = pa.end;
                        break;
                    }
                }
                const maxBound = anc.hits[0].end - 0.1;
                if (maxBound > prevEndBound) {
                    const snapped = snapToVocalOnset(anc.start, prevEndBound, maxBound, vocalActivity);
                    if (snapped !== anc.start) {
                        anc.start = snapped;
                        anc.hits[0] = Object.assign({}, anc.hits[0], { start: snapped });
                    }
                }
            }
        }

        // Count final matched & estimated active lines
        let matchedLineCount = 0;
        const estimatedLineIndices = [];
        for (let a = 0; a < activeLineIndices.length; a++) {
            const li = activeLineIndices[a];
            if (lineAnchors.has(li) && lineAnchors.get(li).matched) {
                matchedLineCount++;
            } else {
                estimatedLineIndices.push(li);
            }
        }

        // Pass 2: Interpolate remaining unmatched active lines along the vocalActivity curve
        // (skips instrumental solos/drops instead of dropping lines in the middle of guitar solos!)
        let aIdx = 0;
        while (aIdx < activeLineIndices.length) {
            if (lineAnchors.has(activeLineIndices[aIdx])) {
                aIdx++;
                continue;
            }
            const gapStartPos = aIdx;
            while (aIdx < activeLineIndices.length && !lineAnchors.has(activeLineIndices[aIdx])) {
                aIdx++;
            }
            const gapEndPos = aIdx - 1;
            const gapCount = gapEndPos - gapStartPos + 1;

            const prevAnchor = gapStartPos > 0 ? lineAnchors.get(activeLineIndices[gapStartPos - 1]) : null;
            const nextAnchor =
                gapEndPos + 1 < activeLineIndices.length ? lineAnchors.get(activeLineIndices[gapEndPos + 1]) : null;

            let spanStart;
            let spanEnd;
            if (!prevAnchor && nextAnchor) {
                let whisperFloor = 0;
                if (whisperTokens.length > 0 && whisperTokens[0].start < nextAnchor.start) {
                    const firstTokStart = refineLeadingHitStart(
                        {
                            wIdx: 0,
                            norm: whisperTokens[0].norm,
                            start: whisperTokens[0].start,
                            end: whisperTokens[0].end,
                        },
                        whisperTokens,
                        avgWordDur,
                        vocalEnvelope
                    );
                    if (firstTokStart < nextAnchor.start) whisperFloor = Math.max(0, firstTokStart - 0.1);
                }
                const vocalFloor =
                    firstVocalHint > 0 && firstVocalHint < nextAnchor.start
                        ? Math.max(firstVocalHint, whisperFloor)
                        : whisperFloor;
                spanStart = Math.max(vocalFloor, nextAnchor.start - gapCount * avgLineDur);
                spanEnd = Math.max(spanStart, nextAnchor.start);
            } else if (prevAnchor && !nextAnchor) {
                spanStart = prevAnchor.end;
                const projectedEnd = spanStart + gapCount * avgLineDur;
                spanEnd = duration > spanStart ? Math.min(duration, projectedEnd) : projectedEnd;
            } else if (prevAnchor && nextAnchor) {
                spanStart = prevAnchor.end;
                spanEnd = Math.max(spanStart, nextAnchor.start);
            } else {
                spanStart = firstVocalHint > 0 && (duration === 0 || firstVocalHint < duration) ? firstVocalHint : 0;
                spanEnd = duration > spanStart ? duration : spanStart + gapCount * avgLineDur;
            }

            const gapWordCounts = [];
            for (let g = gapStartPos; g <= gapEndPos; g++) {
                gapWordCounts.push(lineTokenRanges.get(activeLineIndices[g]).wordCount);
            }
            const placements = interpolateLinesAlongVocals(spanStart, spanEnd, gapWordCounts, vocalActivity);
            for (let g = 0; g < gapCount; g++) {
                const li = activeLineIndices[gapStartPos + g];
                lineAnchors.set(li, {
                    start: placements[g].start,
                    end: placements[g].end,
                    hits: [],
                    matched: false,
                });
            }
        }

        // Pass 3: Build final monotonic output lines (with syllable-weighted piecewise Enhanced LRC word timings)
        const resultLines = new Array(inputLines.length);
        let runningMinTime = 0;
        const maxTime = duration > 0 ? duration : Infinity;

        for (let i = 0; i < inputLines.length; i++) {
            const rawText = inputLines[i].text || '';
            const trimmed = rawText.trim();

            if (!trimmed) {
                const prevEnd =
                    i > 0 && resultLines[i - 1] && typeof resultLines[i - 1].endTime === 'number'
                        ? resultLines[i - 1].endTime
                        : runningMinTime;
                const t = roundCentis(Math.min(maxTime, Math.max(runningMinTime, prevEnd)));
                runningMinTime = t;
                resultLines[i] = { text: rawText, time: t, endTime: null, words: null };
                continue;
            }

            if (
                dualLanguage &&
                i % 2 === 1 &&
                i > 0 &&
                resultLines[i - 1] &&
                (inputLines[i - 1].text || '').trim() !== ''
            ) {
                resultLines[i] = {
                    text: rawText,
                    time: resultLines[i - 1].time,
                    endTime: resultLines[i - 1].endTime,
                    words: null,
                };
                continue;
            }

            const anchor = lineAnchors.get(i);
            const startSec = roundCentis(
                Math.min(maxTime, Math.max(runningMinTime, anchor ? anchor.start : runningMinTime))
            );
            runningMinTime = startSec;

            const endSec = anchor
                ? roundCentis(Math.min(maxTime, Math.max(startSec + 0.15, anchor.end)))
                : null;

            let wordsOut = null;
            if (includeWords) {
                const rawWords = trimmed.split(/\s+/);
                const wCount = rawWords.length;
                const hitByWord = new Map();
                if (anchor && anchor.hits) {
                    for (let h = 0; h < anchor.hits.length; h++) {
                        if (!hitByWord.has(anchor.hits[h].wordIndex)) {
                            hitByWord.set(anchor.hits[h].wordIndex, Math.max(startSec, anchor.hits[h].start));
                        }
                    }
                }
                if (!hitByWord.has(0)) hitByWord.set(0, startSec);

                const lineEndForInterp =
                    endSec && endSec > startSec ? endSec : startSec + wCount * avgWordDur;

                // Syllable-weighted piecewise-linear interpolation between matched word anchors
                const syllWeights = rawWords.map(estimateSyllableWeight);
                const anchorWordIndices = Array.from(hitByWord.keys()).sort(function (a, b) { return a - b; });
                const wordTimes = new Array(wCount);

                for (let a = 0; a < anchorWordIndices.length; a++) {
                    const leftIdx = anchorWordIndices[a];
                    const leftT = hitByWord.get(leftIdx);
                    wordTimes[leftIdx] = leftT;

                    const hasRight = a + 1 < anchorWordIndices.length;
                    const rightIdx = hasRight ? anchorWordIndices[a + 1] : wCount;
                    const rightT = hasRight ? Math.max(leftT, hitByWord.get(rightIdx)) : Math.max(leftT + 0.1, lineEndForInterp);

                    if (rightIdx > leftIdx + 1) {
                        let spanW = 0;
                        for (let k = leftIdx; k < rightIdx; k++) spanW += syllWeights[k];
                        let accW = syllWeights[leftIdx];
                        for (let k = leftIdx + 1; k < rightIdx; k++) {
                            wordTimes[k] = leftT + (accW / Math.max(1, spanW)) * (rightT - leftT);
                            accW += syllWeights[k];
                        }
                    }
                }

                let wordRunning = startSec;
                wordsOut = rawWords.map(function (wText, wIdx) {
                    const wt = roundCentis(Math.min(maxTime, Math.max(wordRunning, wordTimes[wIdx] || wordRunning)));
                    wordRunning = wt;
                    return { text: wText, time: wt };
                });
            }

            resultLines[i] = {
                text: rawText,
                time: startSec,
                endTime: endSec,
                words: wordsOut,
            };
        }

        return {
            lines: resultLines,
            matchedLineCount: matchedLineCount,
            totalActiveLines: activeLineIndices.length,
            estimatedLineIndices: estimatedLineIndices,
            recognizedTokenCount: whisperTokens.length,
        };
    }

    Lyricsync.Domain.Aligner = {
        normalizeToken: normalizeToken,
        phoneticKey: phoneticKey,
        tokenizeForAlignment: tokenizeForAlignment,
        levenshtein: levenshtein,
        tokenSimilarity: tokenSimilarity,
        flattenWhisperChunks: flattenWhisperChunks,
        alignTokenSequences: alignTokenSequences,
        selectCoherentCluster: selectCoherentCluster,
        refineLeadingHitStart: refineLeadingHitStart,
        snapToVocalOnset: snapToVocalOnset,
        interpolateLinesAlongVocals: interpolateLinesAlongVocals,
        findUnmatchedGaps: findUnmatchedGaps,
        alignLyricsToChunks: alignLyricsToChunks,
    };
})(window);
