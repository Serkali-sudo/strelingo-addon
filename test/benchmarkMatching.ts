// Offline benchmark. See docs/subtitle-matching.md for the scoring rules.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import SrtParser from 'srt-parser-2';
import { mergeSubtitlesByTime, parseSrtTimeToMs, sanitizeSubtitleText, type SubtitleCue } from '../src/subtitleMatching';

type Pair = { name: string; main: SubtitleCue[]; translation: SubtitleCue[] };
type Merger = typeof mergeSubtitlesByTime;
const args = process.argv.slice(2);
const versions: { label: string; merge: Merger }[] = [];
for (const arg of args.filter(x => x.startsWith('--compare='))) {
    const file = arg.slice('--compare='.length);
    const mod = await import(pathToFileURL(resolve(file)).href);
    versions.push({ label: file, merge: mod.mergeSubtitlesByTime });
}
versions.push({ label: 'current', merge: mergeSubtitlesByTime });

function timestamp(ms: number): string {
    return new Date(Math.round(ms)).toISOString().slice(11, 23).replace('.', ',');
}

function synthetic(seed: number, length: number): SubtitleCue[] {
    let start = 60000;
    return Array.from({ length }, (_, i) => {
        seed = seed * 16807 % 2147483647;
        const end = start + 800 + seed % 2600;
        const cue = { id: String(i), startTime: timestamp(start), endTime: timestamp(end), text: `Line ${i}` };
        start = end + 100 + seed % 6000;
        return cue;
    });
}

function readTrack(path: string): SubtitleCue[] {
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const cues = new SrtParser().fromSrt(text).filter(c => !/OpenSubtitles\.(org|com)|osdb\.link/.test(c.text));
    assert(cues.length, `No cues in ${path}`);
    return cues;
}

const tracks: { title: string; cues: SubtitleCue[] }[] = [];
const pairs: Pair[] = [];
for (const dir of args.filter(x => !x.startsWith('--'))) {
    const files = readdirSync(dir).sort();
    const mains = files.filter(f => f.endsWith('.eng0.srt'));
    assert(mains.length, `Expected TITLE.eng0.srt in ${dir}`);
    for (const file of mains) {
        const title = file.slice(0, -'.eng0.srt'.length);
        const main = readTrack(join(dir, file));
        tracks.push({ title, cues: main });
        for (const name of files) {
            if (name !== file && name.startsWith(title + '.') && name.endsWith('.srt')) {
                pairs.push({ name, main, translation: readTrack(join(dir, name)) });
            }
        }
    }
}
if (!tracks.length) {
    for (const seed of [19, 53, 701, 2017]) tracks.push({ title: String(seed), cues: synthetic(seed, 1200) });
}

// Inject known correspondences into the original timing. Missing translations
// and jitter are present in every case. Test jumps away from the midpoint too.
const scenarios: [string, number, number, number, number?][] = [
    ['jitter', 1, 0, 0], ['delay', 1, 20000, 0], ['edit', 1, -30000, 9000],
    ['slow', 1.0427083, 60000, 0], ['fast', 0.95904, -7000, 0],
    ['fast+edit', 0.95904, 5000, -8000], ['film', 1.001, 7400, 0],
    ['drift', 1.0035, -2800, 0], ['custom', 1.02, 5010, 0],
    ['early edit', 1, 0, 15000, 0.065], ['late edit', 1, 0, 12000, 0.94],
    ['off-center edit', 1, 6000, 4800, 0.371]
];
const cases = scenarios.map(([name, rate, shift, jump, cut = 0.5]) => ({
    name,
    inputs: tracks.map(({ title, cues: track }) => {
        const main = track.filter(c => parseSrtTimeToMs(c.startTime)! > 50000)
            .map((c, i) => ({ ...c, text: 'A' + i }));
        const translation = main.flatMap((cue, i) => {
            if (i % 11 === 3) return [];
            const delay = shift + (i * 67 % 180 - 90) + (i >= main.length * cut ? jump : 0);
            const time = (t: string) => timestamp(parseSrtTimeToMs(t)! * rate + delay);
            return [{ ...cue, text: 'B' + i, startTime: time(cue.startTime), endTime: time(cue.endTime) }];
        });
        assert(translation.length, 'Use tracks with dialogue after 50 seconds');
        return { title, main, translation };
    })
}));

function tokens(text: string) {
    return new Set(text.toLowerCase().match(/[\p{L}]{4,}|\d{2,}/gu) ?? []);
}

function uniqueWords(track: SubtitleCue[]) {
    const counts = new Map<string, number>();
    for (const cue of track) {
        for (const word of tokens(sanitizeSubtitleText(cue.text))) {
            counts.set(word, (counts.get(word) ?? 0) + 1);
        }
    }
    return new Set([...counts.keys()].filter(word => counts.get(word) === 1));
}

function measurePair(merge: Merger, pair: Pair) {
    const a = uniqueWords(pair.main);
    const b = uniqueWords(pair.translation);
    const shared = new Set([...a].filter(word => b.has(word)));
    const hits = new Set<string>();
    let mainOnly = 0, transOnly = 0, repeated = 0;
    let previous = '';
    for (const row of merge(pair.main, pair.translation)) {
        const main = row.mainText ?? '';
        const trans = row.transText ?? '';
        if (!main) transOnly++;
        if (!trans) mainOnly++;
        if (trans && trans === previous) repeated++;
        previous = trans;
        const translation = tokens(trans);
        for (const word of tokens(main)) {
            if (shared.has(word) && translation.has(word)) hits.add(word);
        }
    }
    return { name: pair.name, mainOnly, transOnly, repeated, hits: hits.size, possible: shared.size };
}

// Compare each track independently. A gain on a long film must not
// mask a regression on a short episode. CPU times are informational.
const reference = new Map<string, number>();
const check = args.includes('--check');
if (check) assert.equal(versions.length, 2, 'Use --check with exactly one --compare=path');
function record(label: string, key: string, value: number) {
    if (!check) return;
    if (label !== 'current') {
        reference.set(key, value);
    } else if (value < reference.get(key)!) {
        console.error('Review', key, reference.get(key), '->', value);
        process.exitCode = 1;
    }
}

for (const { label, merge } of versions) {
    console.log(label);
    for (const { name, inputs } of cases) {
        let correct = 0, total = 0;
        for (const { title, main, translation } of inputs) {
            const rows = merge(main, translation);
            const matches = rows.filter(r => r.mainText && r.mainText.replace('A', 'B') === r.transText).length;
            record(label, name + ' ' + title, matches);
            correct += matches;
            total += translation.length;
        }
        console.log(name, correct, '/', total);
    }
    if (pairs.length) {
        const results = pairs.map(pair => measurePair(merge, pair));
        for (const row of results) record(label, 'shared words ' + row.name, row.hits);
        if (args.includes('--details')) console.table(results);
        console.log('Pairs', results.length);
        for (const key of ['mainOnly', 'transOnly', 'repeated', 'hits', 'possible'] as const) {
            console.log(key, results.reduce((sum, result) => sum + result[key], 0));
        }
    }
}

if (args.includes('--cpu')) {
    const batch = pairs.length ? pairs : cases.flatMap(c => c.inputs);
    const measurements = versions.map(() => [] as number[]);
    for (let round = -2; round < 9; round++) {
        for (let j = 0; j < versions.length; j++) {
            const i = (j + round + 2) % versions.length;
            const { merge } = versions[i];
            const start = process.cpuUsage();
            for (const { main, translation } of batch) merge(main, translation);
            const { user, system } = process.cpuUsage(start);
            if (round >= 0) measurements[i].push((user + system) / 1000 / batch.length);
        }
    }
    measurements.forEach((values, i) => {
        values.sort((a, b) => a - b);
        console.log(versions[i].label, 'median CPU ms/merge', values[4].toFixed(2));
    });
}
