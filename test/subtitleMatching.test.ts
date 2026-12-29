import assert from 'node:assert/strict';
import {
    mergeSubtitlesByTime,
    parseSrtTimeToMs,
    rankSubtitleCandidates,
    sanitizeSubtitleText
} from '../src/subtitleMatching.ts';

const cue = (id, startTime, endTime, text) => ({ id, startTime, endTime, text });

const toSrtTime = (ms) => {
    const hh = String(Math.floor(ms / 3600000)).padStart(2, '0');
    const mm = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
    const ss = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    const mmm = String(ms % 1000).padStart(3, '0');
    return `${hh}:${mm}:${ss},${mmm}`;
};

{
    const merged = mergeSubtitlesByTime(
        [cue('1', '00:00:10,000', '00:00:14,000', '<b>Hello</b>\nworld')],
        [
            cue('1', '00:00:10,500', '00:00:11,500', 'Hola'),
            cue('2', '00:00:12,000', '00:00:13,500', 'mundo')
        ]
    );

    assert.equal(merged.length, 1);
    assert.equal(merged[0].text, '<b>Hello world</b>\n<i>> Hola mundo</i>');
}

{
    const merged = mergeSubtitlesByTime(
        [cue('1', '00:00:10,000', '00:00:12,000', 'Main')],
        [
            cue('1', '00:00:07,000', '00:00:08,000', 'too early'),
            cue('2', '00:00:10,100', '00:00:12,100', 'best overlap')
        ]
    );

    assert.equal(merged.length, 2);
    assert.equal(merged[0].text, '<i>> too early</i>');
    assert.equal(merged[1].text, '<b>Main</b>\n<i>> best overlap</i>');
}

{
    const ranked = await rankSubtitleCandidates([
        { id: 1, url: 'https://subs.example/full.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 1 },
        { id: 2, url: 'https://subs.example/forced.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 999 }
    ]);

    assert.equal(ranked[0].sub.id, 1);
}

{
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:10,000', '00:00:12,000', 'First'),
            cue('2', '00:00:20,000', '00:00:22,000', 'Second'),
            cue('3', '00:00:30,000', '00:00:32,000', 'Third')
        ],
        [
            cue('1', '00:00:12,500', '00:00:14,500', 'Uno'),
            cue('2', '00:00:22,500', '00:00:24,500', 'Dos'),
            cue('3', '00:00:32,500', '00:00:34,500', 'Tres')
        ]
    );

    assert.equal(merged[0].text, '<b>First</b>\n<i>> Uno</i>');
    assert.equal(merged[1].text, '<b>Second</b>\n<i>> Dos</i>');
    assert.equal(merged[2].text, '<b>Third</b>\n<i>> Tres</i>');
}

{
    const ranked = await rankSubtitleCandidates([
        { id: 1, url: 'https://subs.example/one.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 0 },
        { id: 2, url: 'https://subs.example/two.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 0 }
    ], {
        videoFilename: 'Movie.Name.2024.1080p.WEB-DL.x265.mkv',
        fetchSubtitleFilename: async url => url.includes('two')
            ? 'Movie.Name.2024.1080p.WEB-DL.x265.srt'
            : 'Movie.Name.2024.DVDRip.srt'
    });

    assert.equal(ranked[0].sub.id, 2);
}

{
    const ranked = await rankSubtitleCandidates([
        { id: 1, url: 'https://subs.example/popular.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 100000 },
        { id: 2, url: 'https://subs.example/matching.srt', lang: 'eng', format: 'srt', langName: 'English', releaseName: '', rating: 0, g: 0 }
    ], {
        videoFilename: 'Movie.Name.2024.1080p.WEB-DL.x265.mkv',
        fetchSubtitleFilename: async url => url.includes('matching')
            ? 'Movie.Name.2024.WEB-DL.x265.srt'
            : 'Movie.Name.2024.1080p.BluRay.x264.srt'
    });

    assert.equal(ranked[0].sub.id, 2);
}

{
    assert.equal(
        sanitizeSubtitleText('[laughing]\nMATT: You saw that?\n(laughing)\nMATT SMITH: Yeah.'),
        'You saw that? Yeah.'
    );
    assert.equal(
        sanitizeSubtitleText('(laughs) I did. This one stays (for now). [music]'),
        'I did. This one stays.'
    );
}

{
    const merged = mergeSubtitlesByTime(
        [cue('1', '00:00:10,000', '00:00:12,000', '[laughing]\nMATT: (laughs) Hello')],
        [cue('1', '00:00:10,000', '00:00:12,000', '(laughing)\nMATT SMITH: Hola')]
    );

    assert.equal(merged[0].text, '<b>Hello</b>\n<i>> Hola</i>');
}

// Boundary jitter: a translation cue that mostly covers one main cue must not
// be duplicated onto the neighbouring main cue it only brushes.
{
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:10,000', '00:00:13,000', 'First main'),
            cue('2', '00:00:13,200', '00:00:16,000', 'Second main')
        ],
        [
            cue('1', '00:00:10,100', '00:00:13,600', 'Primera'),
            cue('2', '00:00:13,700', '00:00:15,900', 'Segunda')
        ]
    );

    assert.equal(merged[0].text, '<b>First main</b>\n<i>> Primera</i>');
    assert.equal(merged[1].text, '<b>Second main</b>\n<i>> Segunda</i>');
}

// A translation cue that genuinely spans two short main cues combines them
// into a single entry covering both, instead of repeating the translation.
{
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:10,000', '00:00:12,000', 'One'),
            cue('2', '00:00:12,100', '00:00:14,000', 'Two')
        ],
        [cue('1', '00:00:10,000', '00:00:14,000', 'Ambos')]
    );

    assert.equal(merged.length, 1);
    assert.equal(merged[0].text, '<b>One Two</b>\n<i>> Ambos</i>');
    assert.equal(merged[0].startTime, '00:00:10,000');
    assert.equal(merged[0].endTime, '00:00:14,000');
}

// An untranslated line must not borrow a translation from the next cue.
{
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:10,000', '00:00:12,000', 'La la la'),
            cue('2', '00:00:12,500', '00:00:14,500', 'Real line')
        ],
        [cue('1', '00:00:12,400', '00:00:14,600', 'Ceviri')]
    );

    assert.equal(merged.length, 2);
    assert.equal(merged[0].text, 'La la la');
    assert.equal(merged[1].text, '<b>Real line</b>\n<i>> Ceviri</i>');
}

// Same, with realistic split dialogue: the two halves of the main sentence
// are joined and the shared translation appears once.
{
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:02,319', '00:00:03,796', '-Yeah, exactly. -I asked you guys not to come'),
            cue('2', '00:00:03,820', '00:00:05,222', 'to trivia for one night.'),
            cue('3', '00:00:05,256', '00:00:06,991', 'You can\'t ask her out at trivia, Bear.')
        ],
        [
            cue('1', '00:00:02,300', '00:00:05,200', '- Kesinlikle. - Bir kez olsun gelmeyin dedim.'),
            cue('2', '00:00:05,300', '00:00:06,900', 'Çıkma teklif edemezsin Bear.')
        ]
    );

    assert.equal(merged.length, 2);
    assert.equal(
        merged[0].text,
        '<b>-Yeah, exactly. -I asked you guys not to come to trivia for one night.</b>\n<i>> - Kesinlikle. - Bir kez olsun gelmeyin dedim.</i>'
    );
    assert.equal(merged[0].endTime, '00:00:05,222');
    assert.equal(merged[1].text, '<b>You can\'t ask her out at trivia, Bear.</b>\n<i>> Çıkma teklif edemezsin Bear.</i>');
}

// When the joined main text would get too long, the cues stay separate and
// the translation is repeated instead.
{
    const longA = 'This is a very long first main subtitle line that just keeps going on and on';
    const longB = 'and this second line also has quite a lot of text in it as well, truly';
    const merged = mergeSubtitlesByTime(
        [
            cue('1', '00:00:10,000', '00:00:12,000', longA),
            cue('2', '00:00:12,100', '00:00:14,000', longB)
        ],
        [cue('1', '00:00:10,000', '00:00:14,000', 'Uzun bir çeviri')]
    );

    assert.equal(merged.length, 2);
    assert.equal(merged[0].text, `<b>${longA}</b>\n<i>> Uzun bir çeviri</i>`);
    assert.equal(merged[1].text, `<b>${longB}</b>\n<i>> Uzun bir çeviri</i>`);
}

// Consecutive identical translation lines are collapsed within one entry.
{
    const merged = mergeSubtitlesByTime(
        [cue('1', '00:00:10,000', '00:00:14,000', 'Main')],
        [
            cue('1', '00:00:10,000', '00:00:11,800', 'Same line'),
            cue('2', '00:00:12,000', '00:00:13,800', 'Same line')
        ]
    );

    assert.equal(merged[0].text, '<b>Main</b>\n<i>> Same line</i>');
}

// Linear drift (23.976 vs 25 fps style) plus a constant lag: the piecewise
// alignment should recover essentially every pairing.
{
    const mains = [];
    const trans = [];
    const scale = 1.0427;
    let startMs = 10000;
    for (let i = 0; i < 120; i++) {
        const endMs = startMs + 2000;
        mains.push(cue(String(i + 1), toSrtTime(startMs), toSrtTime(endMs), `Main ${i + 1}`));
        trans.push(cue(
            String(i + 1),
            toSrtTime(Math.round(startMs * scale) + 500),
            toSrtTime(Math.round(endMs * scale) + 500),
            `Trans ${i + 1}`
        ));
        startMs = endMs + 2000 + ((i * 937) % 2500);
    }

    const merged = mergeSubtitlesByTime(mains, trans);
    assert.equal(merged.length, 120);

    let matched = 0;
    for (let i = 0; i < merged.length; i++) {
        if (merged[i].text === `<b>Main ${i + 1}</b>\n<i>> Trans ${i + 1}</i>`) matched++;
    }
    assert.ok(matched >= 110, `expected at least 110 drift-corrected matches, got ${matched}`);
}

// PAL-style speedup (25 vs 23.976 fps, scale 0.9592) plus a constant shift:
// the translation starts ~34s early and drifts minutes apart by the end.
// The initial lock must find the offset far outside the base search window,
// and the head of the file must be aligned as well as the tail.
{
    const mains = [];
    const trans = [];
    const scale = 0.9592;
    const shiftMs = -31500;
    let startMs = 60000;
    for (let i = 0; i < 200; i++) {
        const endMs = startMs + 2000;
        mains.push(cue(String(i + 1), toSrtTime(startMs), toSrtTime(endMs), `Main ${i + 1}`));
        trans.push(cue(
            String(i + 1),
            toSrtTime(Math.round(startMs * scale) + shiftMs),
            toSrtTime(Math.round(endMs * scale) + shiftMs),
            `Trans ${i + 1}`
        ));
        startMs = endMs + 1500 + ((i * 683) % 2200);
    }

    const merged = mergeSubtitlesByTime(mains, trans);
    assert.equal(merged.length, 200);

    let matched = 0;
    let headMatched = 0;
    for (let i = 0; i < merged.length; i++) {
        if (merged[i].text === `<b>Main ${i + 1}</b>\n<i>> Trans ${i + 1}</i>`) {
            matched++;
            if (i < 30) headMatched++;
        }
    }
    assert.ok(matched >= 190, `expected at least 190 PAL-drift matches, got ${matched}`);
    assert.ok(headMatched >= 27, `expected the head of the file to align, got ${headMatched}/30`);
}

// Already-synced files must pass through the aligner untouched: every main
// cue keeps exactly its own translation.
{
    const mains = [];
    const trans = [];
    let startMs = 5000;
    for (let i = 0; i < 40; i++) {
        const endMs = startMs + 1500 + ((i * 631) % 900);
        mains.push(cue(String(i + 1), toSrtTime(startMs), toSrtTime(endMs), `M${i + 1}`));
        trans.push(cue(String(i + 1), toSrtTime(startMs), toSrtTime(endMs), `T${i + 1}`));
        startMs = endMs + 1500 + ((i * 811) % 1200);
    }

    const merged = mergeSubtitlesByTime(mains, trans);
    assert.equal(merged.length, 40);
    for (let i = 0; i < merged.length; i++) {
        assert.equal(merged[i].text, `<b>M${i + 1}</b>\n<i>> T${i + 1}</i>`);
    }
}

// Music/lyric lines and punctuation-only leftovers are stripped.
{
    assert.equal(sanitizeSubtitleText('♪ dramatic music ♪\nRun!'), 'Run!');
    assert.equal(sanitizeSubtitleText('- [groans]\n- What?'), '- What?');
    assert.equal(sanitizeSubtitleText('[thunder]\n-'), '');
    assert.equal(sanitizeSubtitleText('# happy birthday to you #\nBlow the candles.'), 'Blow the candles.');
}

// A bracketed sound/music annotation that wraps across two physical lines of
// one cue (a common SDH convention) must be stripped entirely, not leaked as
// literal "[..." / "...]" fragments.
{
    assert.equal(sanitizeSubtitleText('[♪ soft, dramatic music\ncontinues]'), '');
    assert.equal(sanitizeSubtitleText('[♪ somber music\ncontinues playing]'), '');
    assert.equal(
        sanitizeSubtitleText('(muttering something\nunder his breath)\nHello there.'),
        'Hello there.'
    );
}

// A missing reply should stay untranslated even though the following
// line is inside the gap tolerance. The orphaned translation stays timed.
{
    const mains = [
        cue('2', '00:00:12,100', '00:00:13,900', 'Good morning.'),
        cue('1', '00:00:10,000', '00:00:12,000', 'Oh!')
    ];
    const translations = [
        cue('1', '00:00:12,100', '00:00:13,900', 'Günaydın.'),
        cue('2', '00:00:16,000', '00:00:17,000', 'Sonra.')
    ];
    const merged = mergeSubtitlesByTime(mains, translations);
    assert.deepEqual(merged.map(c => [c.id, c.mainText, c.transText]), [
        ['1', 'Oh!', ''], ['2', 'Good morning.', 'Günaydın.'], ['3', '', 'Sonra.']
    ]);
    assert.equal(merged[2].startTime, translations[1].startTime);
    assert.equal(mains[0].id, '2');
}

// Keep split dialogue together, but don't append it to a neighbour that
// already owns a translation.
{
    const merged = mergeSubtitlesByTime([
        cue('1', '00:00:01,000', '00:00:03,000', 'Ready?'),
        cue('2', '00:00:03,000', '00:00:05,000', 'Yes.')
    ], [
        cue('1', '00:00:01,000', '00:00:04,000', 'Hazır mısın?'),
        cue('2', '00:00:04,000', '00:00:05,000', 'Evet.')
    ]);
    assert.deepEqual(merged.map(c => c.transText), ['Hazır mısın?', 'Evet.']);
}

// Long releases with a different clock, intermittent omissions, timing
// jitter and an edit. Count exact line identities, not just time overlaps.
for (const [scale, shift, edit] of [[25 * 1.001 / 24, 1000, 0], [0.95904, -9000, -7000], [1.02, 5300, 0]]) {
    const mains = [];
    const translations = [];
    let start = 60000;
    let seed = 19;
    for (let i = 0; i < 900; i++) {
        seed = (seed * 16807) % 2147483647;
        const end = start + 1000 + seed % 2000;
        mains.push(cue(String(i), toSrtTime(start), toSrtTime(end), `Line ${i}`));
        if (i % 11 !== 3) {
            const delay = shift + (i >= 450 ? edit : 0) + seed % 121 - 60;
            const time = ms => toSrtTime(Math.round(ms * scale + delay));
            translations.push(cue(String(i), time(start), time(end), `Çeviri ${i}`));
        }
        start = end + 1200 + seed % 9000;
    }
    const merged = mergeSubtitlesByTime(mains, translations);
    const paired = merged.filter(c => c.mainText && c.transText === c.mainText.replace('Line', 'Çeviri'));
    assert.ok(paired.length >= translations.length * 0.97, `${scale}: ${paired.length}/${translations.length} correct pairs`);
    assert.equal(paired[0].startTime, mains[0].startTime);
    assert.equal(paired.at(-1).endTime, mains.at(-1).endTime);
}

// A translated phrase spans a sentence boundary. The next line mentions
// the same name or number, despite a slightly smaller overlap.
for (const [phrase, expected] of [
    ['Meral geliyor.', 'right'],
    ['Tren 42 kalkıyor.', 'right'],
    ['Tren 142 kalkıyor.', 'left'],
    ['Meralden haber var.', 'left'],
    ['Tren geliyor.', 'left']
]) {
    const rows = mergeSubtitlesByTime([
        cue('1', '00:00:01,000', '00:00:05,000', 'Here it comes.'),
        cue('2', '00:00:05,000', '00:00:09,000', 'Meral is on train 42.')
    ], [
        cue('1', '00:00:01,000', '00:00:03,000', 'Bak!'),
        cue('2', '00:00:03,000', '00:00:06,800', phrase),
        cue('3', '00:00:06,800', '00:00:09,000', 'Acele et!')
    ]);
    assert.deepEqual(rows.map(row => row.transText), expected === 'right'
        ? ['Bak!', phrase + ' Acele et!']
        : ['Bak! ' + phrase, 'Acele et!']);
}

// A single edit should change the delay at the actual dialogue boundary,
// even when most of the running time is already in sync.
for (const cut of [27, 149, 375]) {
    const main = [];
    const trans = [];
    let start = 10000;
    for (let i = 0; i < 400; i++) {
        const end = start + 900 + (i * 379 % 1500);
        const offset = i >= cut ? 10300 : 0;
        main.push(cue(String(i), toSrtTime(start), toSrtTime(end), 'A' + i));
        trans.push(cue(String(i), toSrtTime(start + offset), toSrtTime(end + offset), 'B' + i));
        start = end + 800 + (i * 569 % 3100);
    }
    const merged = mergeSubtitlesByTime(main, trans);
    assert.equal(merged.length, main.length);
    for (const [i, row] of merged.entries()) {
        assert.equal(row.transText, 'B' + i, `edit at ${cut}, line ${i}`);
        assert.equal(row.startTime, main[i].startTime);
        assert.equal(row.endTime, main[i].endTime);
    }
}

assert.equal(sanitizeSubtitleText('  Merhaba  !\r\n-\r\nNasılsın ?'), 'Merhaba! Nasılsın?');
assert.equal(parseSrtTimeToMs('01:23:45.678'), 5025678);
assert.equal(parseSrtTimeToMs('01:23:45,678'), 5025678);
assert.equal(parseSrtTimeToMs('01:23:45,67x'), null);
assert.equal(parseSrtTimeToMs('1:23:45,678'), null);

// Keep the parser's numeric and string timestamps consistent on both
// joined dialogue and translation-only lines moved by the clock fit.
{
    const line = (i, start, end, text) => Object.freeze({
        ...cue(String(i), toSrtTime(start), toSrtTime(end), text),
        startSeconds: start / 1000, endSeconds: end / 1000
    });
    const joined = mergeSubtitlesByTime(
        [line(1, 5000, 6000, 'Come'), line(2, 6100, 7000, 'here')],
        [line(1, 5000, 7000, 'Buraya gel')]
    );
    assert.equal(joined.length, 1);
    assert.equal(joined[0].endSeconds, 7);

    const main = [10000, 23000, 31000, 50000].map((t, i) => line(i, t, t + 2000, 'Main'));
    const translation = [13000, 26000, 34000, 53000, 63000].map((t, i) => line(i, t, t + 2000, 'Translation'));
    const rows = mergeSubtitlesByTime(main, translation);
    assert.equal(rows.length, 5);
    assert.equal(rows[4].startSeconds, 60);
    assert.equal(rows[4].endSeconds, 62);
    assert.equal(rows[4].startTime, '00:01:00,000');
    assert.equal(translation[4].startSeconds, 63);
}

console.log('subtitleMatching tests passed');
