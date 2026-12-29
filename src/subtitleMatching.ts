export interface SubtitleCue {
    id: string;
    startTime: string;
    endTime: string;
    // Numeric timestamps supplied by srt-parser-2.
    startSeconds?: number;
    endSeconds?: number;
    text: string;
    // Retain the language boundary for styled output without changing SRT text.
    mainText?: string;
    transText?: string;
}

export interface SubtitleCandidate {
    id: string | number;
    url: string;
    lang: string;
    format: string;
    langName: string;
    releaseName: string;
    rating: number;
    g: number;
}

interface TimedCue<T extends SubtitleCue> {
    cue: T;
    startMs: number;
    endMs: number;
    midMs: number;
    durationMs: number;
    text: string;
}

export interface RankedSubtitleCandidate<T extends SubtitleCandidate> {
    sub: T;
    score: number;
    filename: string | null;
    filenameScore: number;
    weakVariantPenalty: number;
    providerScore: number;
    originalIndex: number;
}

interface RankSubtitleOptions {
    videoFilename?: string;
    fetchSubtitleFilename?: (url: string) => Promise<string | null>;
}

const WEAK_VARIANT_TOKENS = new Set([
    'forced',
    'sdh',
    'commentary',
    'commentaries',
    'commentator',
    'director',
    'directors',
    'lyrics',
    'lyric',
    'sign',
    'signs',
    'song',
    'songs'
]);

const LOW_VALUE_TOKENS = new Set([
    'the',
    'and',
    'for',
    'with',
    'from',
    'movie',
    'film',
    'proper',
    'repack',
    'internal',
    'complete'
]);

const RELEASE_TOKENS = new Set([
    'bluray',
    'blu',
    'ray',
    'brrip',
    'bdrip',
    'bdremux',
    'remux',
    'web',
    'dl',
    'webdl',
    'webrip',
    'hdtv',
    'hdrip',
    'dvdrip',
    'x264',
    'x265',
    'h264',
    'h265',
    'hevc',
    'hdr',
    'dv',
    'dolby',
    'vision',
    'aac',
    'dts'
]);

// A translation cue owned by a neighbouring main cue is repeated here only
// when it also covers at least this fraction of this main cue.
const SPANNING_COVERAGE_RATIO = 0.4;
// Consecutive main cues that share the same single translation cue are
// combined into one entry (instead of repeating the translation), as long as
// the joined main text stays short and the cues are adjacent on screen.
const MERGED_MAIN_MAX_CHARS = 90;
const MERGED_MAIN_MAX_GAP_MS = 1500;
const MERGED_MAIN_MAX_DURATION_MS = 8000;

const STANDALONE_SDH_LINE_PATTERN = /^\s*(?:-\s*)?[\[(][^\])]+[\])]\s*$/;
const ANNOTATION_PATTERN = /[\[(][^\])]*[\])]/g;
const SPEAKER_LABEL_PATTERN = /^\s*(?:-\s*)?(?:[A-Z][A-Z0-9'._-]*)(?:\s+[A-Z][A-Z0-9'._-]*){0,4}\s*:\s*/;
const MUSIC_NOTE_LINE_PATTERN = /^\s*(?:-\s*)?[♪♫♬]/;
const HASH_MUSIC_LINE_PATTERN = /^\s*(?:-\s*)?#.*#\s*$/;
const MUSIC_NOTE_CHARS_PATTERN = /[♪♫♬]/g;
const PUNCTUATION_ONLY_LINE_PATTERN = /^[\s\-–—.,;:!?'"“”‘’#~*]*$/;

export function sanitizeSubtitleText(text: string): string {
    if (!text) return '';
    // Plain dialogue only needs whitespace cleanup. Keep line-level
    // filtering for standalone dashes, punctuation and speaker labels.
    if (!/[<{&\[(♪♫♬#:]/.test(text)) {
        let plain = text.trim();
        if (!/[\r\n]/.test(plain)) {
            if (PUNCTUATION_ONLY_LINE_PATTERN.test(plain)) return '';
            if (!/\s[\s.,!?;:]|[^\S ]/.test(plain)) return plain;
        } else {
            plain = plain.split(/\r\n?|\n/).filter(line => !PUNCTUATION_ONLY_LINE_PATTERN.test(line)).join(' ').trim();
        }
        return plain.replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1');
    }
    return text
        .replace(/<[^>]+>/g, '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        // Strip bracketed/parenthetical annotations before splitting into lines:
        // SDH cues often wrap a single [...] sound description across two lines
        // (e.g. "[♪ soft music" / "continues]"), and the per-line check below
        // would never see either half as a complete annotation.
        .replace(ANNOTATION_PATTERN, ' ')
        .split(/\r?\n|\r/g)
        .map(line => {
            if (STANDALONE_SDH_LINE_PATTERN.test(line)) return '';
            if (MUSIC_NOTE_LINE_PATTERN.test(line) || HASH_MUSIC_LINE_PATTERN.test(line)) return '';
            return line
                .replace(SPEAKER_LABEL_PATTERN, '')
                .replace(MUSIC_NOTE_CHARS_PATTERN, ' ')
                .trim();
        })
        .filter(line => line && !PUNCTUATION_ONLY_LINE_PATTERN.test(line))
        .join(' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+([.,!?;:])/g, '$1')
        .trim();
}

export function parseSrtTimeToMs(timeString: string): number | null {
    // Validate once and read the fixed SRT fields without allocating
    // capture strings for both endpoints of every cue.
    if (!/^\d{2}:\d{2}:\d{2}[,.]\d{3}$/.test(timeString)) return null;
    const hours = twoDigits(timeString, 0);
    const minutes = twoDigits(timeString, 3);
    const seconds = twoDigits(timeString, 6);
    const milliseconds = twoDigits(timeString, 9) * 10 + timeString.charCodeAt(11) - 48;
    return (hours * 3600 + minutes * 60 + seconds) * 1000 + milliseconds;
}

function twoDigits(value: string, index: number): number {
    return (value.charCodeAt(index) - 48) * 10 + value.charCodeAt(index + 1) - 48;
}

function formatMsToSrtTime(ms: number): string {
    const nonNegativeMs = Math.max(0, ms);
    const hours = Math.floor(nonNegativeMs / 3600000);
    const minutes = Math.floor((nonNegativeMs % 3600000) / 60000);
    const seconds = Math.floor((nonNegativeMs % 60000) / 1000);
    const milliseconds = Math.floor(nonNegativeMs % 1000);

    const pad = (num: number, len: number) => String(num).padStart(len, '0');
    return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(milliseconds, 3)}`;
}

// For a translation straddling a boundary, an unchanged name or number
// can break a near tie. Require whole words, including across scripts.
function sharesMarker(a: string, b: string): boolean {
    const words = /[\p{L}\p{M}\p{N}]+/gu;
    const markers = a.match(words);
    const translated = b.match(words);
    return !!markers && !!translated && markers.some(word =>
        /^(?:\p{Lu}\p{L}{3,}|\d{2,})$/u.test(word) && translated.includes(word));
}

export function mergeSubtitlesByTime<T extends SubtitleCue>(
    mainSubs: T[],
    transSubs: T[],
    mergeThresholdMs = 500
): T[] {
    const mainTimed = buildTimedCues(mainSubs);
    if (!mainTimed.length) return [];
    const translations = alignTranslations(mainTimed, buildTimedCues(transSubs));
    const picked: TimedCue<T>[][] = Array.from({ length: mainTimed.length }, () => []);
    const shared = new Int32Array(mainTimed.length).fill(-1);
    const fallback = new Int32Array(mainTimed.length).fill(-1);
    const used = new Uint8Array(translations.length);

    // Assign from the translation side. A gap match is only a last resort
    // for two unclaimed cues, never a reason to borrow the next line.
    let first = 0;
    for (let ti = 0; ti < translations.length; ti++) {
        const trans = translations[ti];
        while (first < mainTimed.length && mainTimed[first].endMs < trans.startMs - mergeThresholdMs) first++;
        let owner = -1;
        let best = -Infinity;
        let runnerUp = -1;
        for (let mi = first; mi < mainTimed.length; mi++) {
            const main = mainTimed[mi];
            if (main.startMs > trans.endMs + mergeThresholdMs) break;
            const overlap = overlapMs(main, trans);
            if (overlap < -mergeThresholdMs) continue;
            if (overlap > best || (overlap === best &&
                Math.abs(main.midMs - trans.midMs) < Math.abs(mainTimed[owner].midMs - trans.midMs))) {
                runnerUp = owner;
                best = overlap;
                owner = mi;
            } else if (runnerUp < 0 || overlap > overlapMs(mainTimed[runnerUp], trans)) {
                runnerUp = mi;
            }
            if (overlap >= SPANNING_COVERAGE_RATIO * main.durationMs &&
                (shared[mi] < 0 || overlap > overlapMs(main, translations[shared[mi]]))) {
                shared[mi] = ti;
            }
        }
        if (owner < 0) continue;
        if (runnerUp >= 0) {
            const other = mainTimed[runnerUp];
            const overlap = overlapMs(other, trans);
            if (overlap >= Math.max(best * 0.65, trans.durationMs * 0.3) &&
                sharesMarker(other.text, trans.text) && !sharesMarker(mainTimed[owner].text, trans.text)) {
                owner = runnerUp;
                best = overlap;
            }
        }
        const main = mainTimed[owner];
        if (best >= 250 || best >= 0.35 * Math.min(main.durationMs, trans.durationMs)) {
            picked[owner].push(trans);
            used[ti] = 1;
        } else if (fallback[owner] < 0 || best > overlapMs(main, translations[fallback[owner]])) {
            fallback[owner] = ti;
        }
    }

    // A split sentence may need the same translation across two main lines.
    // Only fill gaps this way, so a slight overlap won't append a second
    // translation to a line that already has its own.
    for (let mi = 0; mi < mainTimed.length; mi++) {
        if (picked[mi].length) continue;
        const ti = shared[mi] >= 0 ? shared[mi] : fallback[mi];
        if (ti >= 0) {
            picked[mi].push(translations[ti]);
            used[ti] = 1;
        }
    }

    // Interleave translation-only dialogue in time order without reparsing
    // timestamps in a final sort. Discard cues entirely before the video.
    const merged: T[] = [];
    let next = 0;
    function emitUnmatchedBefore(time: number) {
        while (next < translations.length && translations[next].startMs < time) {
            const trans = translations[next];
            if (used[next++] || trans.endMs <= 0) continue;
            const row = {
                ...trans.cue, id: String(merged.length + 1),
                startTime: formatMsToSrtTime(trans.startMs),
                endTime: formatMsToSrtTime(trans.endMs),
                text: `<i>> ${trans.text}</i>`, mainText: '', transText: trans.text
            };
            if ('startSeconds' in row) row.startSeconds = Math.max(0, trans.startMs) / 1000;
            if ('endSeconds' in row) row.endSeconds = trans.endMs / 1000;
            merged.push(row);
        }
    }

    for (let mi = 0; mi < mainTimed.length; mi++) {
        const main = mainTimed[mi];
        emitUnmatchedBefore(main.startMs);
        const matches = picked[mi];
        let mainText = main.text;
        let end = main;
        // Join short adjacent lines only if they share a single translation.
        while (matches.length === 1 && mi + 1 < mainTimed.length) {
            const following = picked[mi + 1];
            if (following.length !== 1 || following[0] !== matches[0]) break;
            const candidate = mainTimed[mi + 1];
            if (candidate.startMs - end.endMs > MERGED_MAIN_MAX_GAP_MS ||
                candidate.endMs - main.startMs > MERGED_MAIN_MAX_DURATION_MS ||
                mainText.length + 1 + candidate.text.length > MERGED_MAIN_MAX_CHARS) break;
            mainText += ' ' + candidate.text;
            if (candidate.endMs > end.endMs) end = candidate;
            mi++;
        }
        let transText = '';
        for (let i = 0; i < matches.length; i++) {
            if (i && matches[i].text === matches[i - 1].text) continue;
            transText += (transText ? ' ' : '') + matches[i].text;
        }
        const row = {
            ...main.cue, id: String(merged.length + 1), endTime: end.cue.endTime,
            text: transText ? `<b>${mainText}</b>\n<i>> ${transText}</i>` : mainText,
            mainText, transText
        };
        if (end !== main && 'endSeconds' in row) row.endSeconds = end.endMs / 1000;
        merged.push(row);
    }
    emitUnmatchedBefore(Infinity);
    return merged;
}

// Negative overlap is the gap between disjoint cues.
function overlapMs(a: TimedCue<SubtitleCue>, b: TimedCue<SubtitleCue>): number {
    return Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);
}

// A cinema/TV frame-rate conversion changes every timestamp by the same
// ratio. Test these clocks across the whole file before looking for local
// edits, so a bad opening scene can't steer the rest of the movie.
const ALTERNATE_RATES = [1.001, 1 / 1.001, 25 / 24, 24 / 25, 25 * 1.001 / 24, 24 / (25 * 1.001)];
const BIN_MS = 250;
const SEARCH_MS = 120_000;
const CENTER = SEARCH_MS / BIN_MS + 1;

interface OffsetPeak {
    offset: number;
    support: number;
}

type Timeline = TimedCue<SubtitleCue>[];

function firstAtOrAfter(track: Timeline, minStart: number): number {
    let cursor = 0;
    let hi = track.length;
    while (cursor < hi) {
        const mid = (cursor + hi) >> 1;
        if (track[mid].startMs < minStart) cursor = mid + 1;
        else hi = mid;
    }
    return cursor;
}

// Matching starts vote for a delay. Similar durations carry more weight.
// Smooth over adjacent bins so that rounding on a boundary can't split a
// good match. Reuse one fixed-size histogram, without sorting cue pairs.
function findDelay(main: Timeline, trans: Timeline, rate: number, from: number, to: number,
                   bins: Float64Array, preferred = 0): OffsetPeak {
    bins.fill(0);
    const samples = Math.min(160, to - from);
    const radius = to - from === main.length ? SEARCH_MS : SEARCH_MS / 2;
    // Start each block at its first possible match, even late in a long film.
    const minStart = main[from].startMs * rate + preferred - radius;
    let cursor = firstAtOrAfter(trans, minStart);
    for (let i = 0; i < samples; i++) {
        const cue = main[from + Math.floor(i * (to - from) / samples)];
        const start = cue.startMs * rate + preferred;
        const duration = cue.durationMs * rate;
        while (cursor < trans.length && trans[cursor].startMs < start - radius) cursor++;
        for (let j = cursor; j < trans.length; j++) {
            const delta = trans[j].startMs - start;
            if (delta > radius) break;
            const other = trans[j].durationMs;
            const ratio = Math.min(duration, other) / Math.max(duration, other);
            bins[CENTER + Math.round(delta / BIN_MS)] += ratio * ratio;
        }
    }

    const width = radius / BIN_MS;
    // Periodic dialogue can produce nearly tied peaks several lines apart.
    // Keep the predicted delay unless the alternative has clear support.
    let best = CENTER;
    const centerWeight = bins[CENTER] + (bins[CENTER - 1] + bins[CENTER + 1]) / 2;
    let peak = centerWeight;
    for (let i = CENTER - width; i <= CENTER + width; i++) {
        const weight = bins[i] + (bins[i - 1] + bins[i + 1]) / 2;
        if (weight > peak || (weight === peak && Math.abs(i - CENTER) < Math.abs(best - CENTER))) {
            best = i;
            peak = weight;
        }
    }
    if (peak <= centerWeight * 1.1) {
        best = CENTER;
        peak = centerWeight;
    }
    const fraction = (bins[best + 1] - bins[best - 1]) / (bins[best - 1] + bins[best] + bins[best + 1] || 1);
    return { offset: preferred + (best - CENTER + fraction) * BIN_MS, support: peak / samples };
}

// A strong delay change in successive blocks usually means a different
// cut. Avoid stretching dialogue over the cut or extrapolating a noisy
// local correction beyond either end of the file.
function alignTranslations<T extends SubtitleCue>(main: TimedCue<T>[], trans: TimedCue<T>[]): TimedCue<T>[] {
    const count = Math.min(main.length, trans.length);
    if (count < 3) return trans;

    const bins = new Float64Array(2 * CENTER + 1);
    let rate = 1;
    let peak = findDelay(main, trans, rate, 0, main.length, bins);
    if (count >= 12 && peak.support < 0.35) {
        // Also try the measured span ratio for nonstandard conversions.
        // Credits and cuts often skew it, so require the same evidence
        // from dialogue throughout the track as for a standard rate.
        const span = (track: Timeline, trim = 0) => track[track.length - 1 - trim].startMs - track[0].startMs;
        const rates = [...ALTERNATE_RATES, span(trans) / span(main)];
        // A final credit may appear on only one track.
        if (peak.support < 0.1) rates.push(span(trans, 1) / span(main), span(trans) / span(main, 1));
        for (const candidate of rates) {
            if (!(candidate >= 0.9 && candidate <= 1.1)) continue;
            const trial = findDelay(main, trans, candidate, 0, main.length, bins);
            if (trial.support > peak.support + 0.015) {
                rate = candidate;
                peak = trial;
            }
        }
    }
    // Short clips and unrelated files produce accidental peaks.
    if (peak.support < 2.5 / count) return trans;
    // A track can have no single convincing delay when edits or an
    // uncommon playback rate split the votes across several blocks.
    const weakGlobal = peak.support < 0.1;

    // Tight timing supports shorter blocks to locate edits more precisely.
    const strongPeak = peak.support > 0.35;
    const blockSize = strongPeak ? 20 : 48;
    const blocks = Math.max(1, Math.floor(main.length / blockSize));
    const anchors: Anchor[] = [];
    if (blocks > 1 && peak.support < 0.98) {
        for (let i = 0; i < blocks; i++) {
            const from = Math.floor(i * main.length / blocks);
            const to = Math.floor((i + 1) * main.length / blocks);
            const local = findDelay(main, trans, rate, from, to, bins, peak.offset);
            if (local.support < (strongPeak ? 0.32 : 0.16)) continue;
            const offset = Math.abs(local.offset - peak.offset) < 350 ? peak.offset : local.offset;
            const at = main[(from + to) >> 1].startMs * rate + offset;
            if (!anchors.length || at > anchors[anchors.length - 1].at) anchors.push({ at, offset });
        }
    }
    if (weakGlobal && anchors.length < Math.max(2, blocks / 2)) return trans;
    const aligned = applyClock(main, trans, rate, anchors.length >= 2 ? anchors : [{ at: 0, offset: peak.offset }]);
    // Noisy clusters should not pull an already well-aligned track away
    // from the main dialogue. Compare overlap relative to cue length.
    if (aligned === trans) return trans;
    return timingFit(main, aligned) > timingFit(main, trans) * 1.01 ? aligned : trans;
}

function timingFit(main: Timeline, trans: Timeline): number {
    let total = 0;
    let first = 0;
    for (const cue of main) {
        while (first < trans.length && trans[first].endMs <= cue.startMs) first++;
        let best = 0;
        for (let i = first; i < trans.length && trans[i].startMs < cue.endMs; i++) {
            const overlap = overlapMs(cue, trans[i]);
            best = Math.max(best, overlap / (cue.durationMs + trans[i].durationMs - overlap));
        }
        total += best;
    }
    return total;
}

interface Anchor {
    at: number;
    offset: number;
}

// For a discontinuity, choose one switch between the two clocks. Moving
// the switch past a cue gains its score on the old clock and loses its
// score on the new one. The best prefix gives the cut in a single scan.
function locateCut(main: Timeline, trans: Timeline, rate: number, a: Anchor, b: Anchor): number | null {
    function evidence(cue: TimedCue<SubtitleCue>, offset: number): number {
        const start = (cue.startMs - offset) / rate;
        const duration = cue.durationMs / rate;
        let best = 0;
        for (let i = firstAtOrAfter(main, start - 600); i < main.length && main[i].startMs < start + 600; i++) {
            const proximity = 1 - Math.abs(start - main[i].startMs) / 600;
            best = Math.max(best, proximity * Math.min(duration, main[i].durationMs) / Math.max(duration, main[i].durationMs));
        }
        return best;
    }

    let cut = a.at;
    let score = 0;
    let best = 0;
    let after = 0;
    let gradual = 0;
    const from = firstAtOrAfter(trans, a.at);
    const to = firstAtOrAfter(trans, b.at);
    for (let i = from; i < to; i++) {
        const right = evidence(trans[i], b.offset);
        const fraction = (trans[i].startMs - a.at) / (b.at - a.at);
        gradual += evidence(trans[i], a.offset + fraction * (b.offset - a.offset));
        after += right;
        score += evidence(trans[i], a.offset) - right;
        if (score > best) {
            best = score;
            cut = trans[i].startMs + 1;
        }
    }
    // Prefer gradual drift if neither model has many nearby starts.
    const step = best + after;
    return step > Math.max(gradual * 1.1, (to - from) / 4) ? cut : null;
}

function applyClock<T extends SubtitleCue>(
    main: Timeline, trans: TimedCue<T>[], rate: number, anchors: Anchor[]
): TimedCue<T>[] {
    if (rate === 1 && anchors.every(a => Math.abs(a.offset) < 150)) return trans;

    const cuts = anchors.map((a, i) => {
        const b = anchors[i + 1];
        if (!b || Math.abs(b.offset - a.offset) <= 1500) return null;
        return locateCut(main, trans, rate, a, b);
    });
    let index = 0;
    const aligned = trans.map(cue => {
        while (index + 1 < anchors.length && anchors[index + 1].at <= cue.startMs) index++;
        const a = anchors[index];
        const b = anchors[index + 1];
        let offset = a.offset;
        const cut = cuts[index];
        if (cut !== null) {
            if (cue.startMs >= cut) offset = b.offset;
        } else if (b && cue.startMs > a.at) {
            offset += (b.offset - a.offset) * (cue.startMs - a.at) / (b.at - a.at);
        }
        const startMs = Math.round((cue.startMs - offset) / rate);
        const durationMs = Math.round(cue.durationMs / rate);
        return { ...cue, startMs, endMs: startMs + durationMs, durationMs, midMs: startMs + durationMs / 2 };
    });
    aligned.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    return aligned;
}

export async function rankSubtitleCandidates<T extends SubtitleCandidate>(
    subList: T[],
    options: RankSubtitleOptions = {}
): Promise<Array<RankedSubtitleCandidate<T>>> {
    const uniqueSubs = dedupeByUrl(subList);
    const videoTokens = options.videoFilename ? tokenizeFilename(options.videoFilename) : [];
    const shouldFetchFilenames = videoTokens.length > 0 && Boolean(options.fetchSubtitleFilename);

    const ranked = await Promise.all(uniqueSubs.map(async ({ sub, originalIndex }) => {
        const filename = shouldFetchFilenames && options.fetchSubtitleFilename
            ? await options.fetchSubtitleFilename(sub.url)
            : null;
        const candidateText = filename || sub.url || '';
        const candidateTokens = tokenizeFilename(candidateText);
        const filenameScore = videoTokens.length > 0
            ? scoreFilenameMatch(candidateTokens, videoTokens)
            : 0;
        const weakVariantPenalty = scoreWeakVariant(candidateTokens);
        const providerScore = Math.max(0, Math.min(Number(sub.g) || 0, 100000));
        const score = filenameScore * 10000 - weakVariantPenalty * 1000 + providerScore;

        return {
            sub,
            score,
            filename,
            filenameScore,
            weakVariantPenalty,
            providerScore,
            originalIndex
        };
    }));

    if (videoTokens.length === 0) {
        const normal: Array<RankedSubtitleCandidate<T>> = [];
        const weak: Array<RankedSubtitleCandidate<T>> = [];
        for (const candidate of ranked) {
            if (candidate.weakVariantPenalty > 0) {
                weak.push(candidate);
            } else {
                normal.push(candidate);
            }
        }
        return normal.concat(weak);
    }

    ranked.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.originalIndex - b.originalIndex;
    });

    return ranked;
}

export function tokenizeFilename(filename: string): string[] {
    return filename
        .replace(/\.[^.]+$/, '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(token => token.length > 1);
}

export function scoreFilenameMatch(candidateTokens: string[], videoTokens: string[]): number {
    if (candidateTokens.length === 0 || videoTokens.length === 0) return 0;

    const videoSet = new Set(videoTokens);
    let score = 0;
    for (const token of candidateTokens) {
        if (!videoSet.has(token)) continue;
        score += filenameTokenWeight(token);
    }
    return score;
}

function buildTimedCues<T extends SubtitleCue>(subs: T[]): Array<TimedCue<T>> {
    const timed: Array<TimedCue<T>> = [];

    for (const cue of subs) {
        if (!cue || !cue.startTime || !cue.endTime) continue;

        const startMs = parseSrtTimeToMs(cue.startTime);
        const endMs = parseSrtTimeToMs(cue.endTime);
        if (startMs === null || endMs === null || endMs <= startMs) continue;

        const text = sanitizeSubtitleText(cue.text);
        if (!text) continue;

        const durationMs = endMs - startMs;
        timed.push({
            cue,
            startMs,
            endMs,
            midMs: startMs + durationMs / 2,
            durationMs,
            text
        });
    }

    // Matching and alignment both assume start-time order; real files almost
    // always are sorted, so this is a cheap safety net for the ones that aren't.
    for (let i = 1; i < timed.length; i++) {
        if (timed[i].startMs < timed[i - 1].startMs) {
            timed.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
            break;
        }
    }

    return timed;
}

function dedupeByUrl<T extends SubtitleCandidate>(subList: T[]): Array<{ sub: T; originalIndex: number }> {
    const seenUrls = new Set<string>();
    const uniqueSubs: Array<{ sub: T; originalIndex: number }> = [];

    for (let i = 0; i < subList.length; i++) {
        const sub = subList[i];
        const key = (sub.url || '').trim();
        if (!key || seenUrls.has(key)) continue;
        seenUrls.add(key);
        uniqueSubs.push({ sub, originalIndex: i });
    }

    return uniqueSubs;
}

function filenameTokenWeight(token: string): number {
    if (RELEASE_TOKENS.has(token)) return 40;
    if (/^s\d{1,2}e\d{1,2}$/.test(token)) return 24;
    if (/^(480|576|720|1080|1440|2160)p$/.test(token)) return 16;
    if (/^\d{4}$/.test(token)) return 6;
    if (/^\d+$/.test(token)) return 4;
    if (LOW_VALUE_TOKENS.has(token)) return 1;
    return token.length >= 5 ? 3 : 2;
}

function scoreWeakVariant(tokens: string[]): number {
    const tokenSet = new Set(tokens);
    let penalty = 0;

    for (const token of tokenSet) {
        if (WEAK_VARIANT_TOKENS.has(token)) penalty += 2;
    }

    if (tokenSet.has('hearing') || tokenSet.has('impaired')) penalty += 4;
    if (tokenSet.has('hearing') && tokenSet.has('impaired')) penalty += 3;
    if (tokenSet.has('closed') && (tokenSet.has('caption') || tokenSet.has('captions') || tokenSet.has('cc'))) penalty += 4;
    if (tokenSet.has('full') || tokenSet.has('normal')) penalty -= 1;

    return Math.max(0, penalty);
}
