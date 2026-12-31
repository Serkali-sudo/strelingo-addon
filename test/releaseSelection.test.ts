// Exercise real routes and parsing without depending on a particular live release.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import app from '../src/index';
import { selectMovieReleases } from '../src/subtitleSelection';

const full = { subtitleFileName: 'Movie - 1 CD - TR - 23,976 FPS.srt' };
const sequel = { subtitleFileName: 'Movie.Part.2.1080p.mkv' };
const first = { subtitleFileName: 'Movie_(CD1).srt' };
const second = { subtitleFileName: 'Movie.Disc_02.srt' };
const split = { subtitleFileName: 'Movie.BDRip.XviD.Part.1.srt' };
const candidates = [
    first, full, second, split, sequel,
    { subtitleFileName: 'Movie-1.srt', movieReleaseName: 'Movie Part1' },
    { subtitleFileName: 'Movie.Official.Trailer.srt' },
    { subtitleFileName: 'Movie_Fragman_TR.srt' },
    { subtitleFileName: 'Movie.srt', movieReleaseName: 'Movie.FORCED' },
    { subtitleFileName: 'Movie.NO-SYNC.srt' }
];
assert.deepEqual(selectMovieReleases(candidates), [full, sequel]);
assert.deepEqual(selectMovieReleases(candidates, 'Movie.CD2.mkv'), [second]);
assert.deepEqual(selectMovieReleases([first]), [first]);
assert.deepEqual(selectMovieReleases([first], 'Movie.CD2.mkv'), []);

const originalFetch = globalThis.fetch;
const origin = 'https://addon.example';
const direct = {
    ENABLE_DIRECT_SERVING: 'true', EXTERNAL_URL: origin,
    SUBTITLE_PAYLOAD_SECRET: randomBytes(32).toString('hex')
};
const source = (id: string, lang = 'tur', subtitleFileName = 'Movie.srt') =>
    ({ id, lang, subtitleFileName, url: 'https://subs5.strem.io/' + id });
const main = source('main', 'eng');
const translation = source('translation');
const english = 'Good morning, I am glad you are here. How are you today? We should go to the park before the sun goes down.';
const turkish = 'Günaydın, bugün İstanbul’da çok güzel bir gün. Türkiye’nin en büyük şehirlerinden biri olan İstanbul, aynı zamanda dünyanın en kalabalık şehirlerinden biridir.';
const track = (line: string, count = 1) => Array.from({ length: count }, (_, i) => {
    const time = new Date(i * 60000).toISOString().slice(11, 17);
    return `${i + 10}\n${time}01,000 --> ${time}03,000\n${line} ${i}\n\n`;
}).join('');
const opening = Array.from({ length: 5 }, (_, i) =>
    `${i + 1}\r\n00:00:00,000 --> 00:00:00,900\r\n   \r\n\r\n`).join('');
let results = [main, translation];
const files = new Map([['main', track(english)], ['translation', track(turkish)]]);
const downloads: string[] = [];
async function list(env: Record<string, string> = direct, format = 'srt', path = 'movie/tt0111161', lang = 'tur') {
    downloads.length = 0;
    const config = encodeURIComponent(JSON.stringify({ mainLang: 'eng', transLang: lang, subtitleFormat: format }));
    const res = await app.request(`${origin}/${config}/subtitles/${path}.json`, {}, env);
    assert.equal(res.status, 200);
    if (env.ENABLE_DIRECT_SERVING === 'true' || env.ENABLE_STORAGE_LAZY_SERVING === 'true') assert.equal(downloads.length, 0);
    return ((await res.json()) as { subtitles: { id: string; url: string }[] }).subtitles;
}
async function download(url: string, env: Record<string, string> = direct, expected = 200) {
    const res = await app.request(url, {}, env);
    assert.equal(res.status, expected);
    if (expected !== 200) assert.equal(res.headers.get('Cache-Control'), 'no-store');
    return res.text();
}

const temp = await mkdtemp(join(tmpdir(), 'strelingo-releases-'));
try {
    globalThis.fetch = async input => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.hostname === 'opensubtitles-v3.strem.io') return Response.json({ subtitles: results });
        assert.equal(url.hostname, 'subs5.strem.io');
        const id = url.pathname.slice(1);
        downloads.push(id);
        return files.has(id) ? new Response(files.get(id)) : new Response(null, { status: 429 });
    };

    // Blank opening, advertising and invalid-duration cues on both sides.
    files.set('main', opening + track(english));
    files.set('translation', opening + '6\n00:00:00,000 --> 00:00:00,900\nOpenSubtitles.org\n\n'
        + '7\n00:00:06,000 --> 00:00:04,000\nBackwards\n\n' + track(turkish));
    for (const format of ['srt', 'ass']) {
        const [sub] = await list(direct, format, 'series/tt0944947:1:1');
        const content = await download(sub.url);
        assert.match(content, /Good morning/);
        assert.match(content, /Günaydın/);
        assert.doesNotMatch(content, /Backwards|OpenSubtitles/);
        assert.deepEqual(downloads, ['main', 'translation']);
    }
    files.set('translation', '1\n00:00:01,000 --> 00:00:03,000\n[' + turkish + ']\n');
    await download((await list())[0].url, direct, 500);

    results = [source('splitMain', 'eng', 'Movie.CD1.srt'), main, source('split', 'tur', 'Movie.CD1.srt'),
        translation, source('b'), source('c'), source('d'), source('reserve')];
    const selected = await list();
    assert.deepEqual(selected.map(s => s.id), ['translation', 'b', 'c', 'd'].map(id => 'merged-main-' + id + '-direct'));
    assert.equal((await list(direct, 'srt', 'movie/tt0111161/filename=Movie.CD1.mkv'))[0].id, 'merged-splitMain-split-direct');

    files.set('main', track(english, 120));
    files.set('translation', track(turkish, 52));
    files.set('reserve', track(turkish, 118));
    const fixed = await download(selected[0].url);
    assert.match(fixed, /biridir\. 117/);
    assert.deepEqual(downloads, ['main', 'translation', 'reserve']);

    files.set('reserve', track(turkish, 55));
    assert.doesNotMatch(await download(selected[0].url), /biridir\. 54/);
    files.set('translation', track(english, 120));
    files.set('reserve', track(turkish, 120));
    assert.match(await download(selected[0].url), /Günaydın/);
    files.delete('translation');
    downloads.length = 0;
    await download(selected[0].url, direct, 500);
    assert.deepEqual(downloads, ['main', 'translation']);

    // A partial main file can also be replaced. A healthy pair needs no reserve.
    results = [main, source('alt', 'eng'), translation];
    files.set('main', track(english, 48));
    files.set('alt', track(english, 120));
    files.set('translation', track(turkish, 120));
    assert.match(await download((await list())[0].url), /goes down\. 119/);
    assert.deepEqual(downloads, ['main', 'translation', 'alt']);
    files.set('main', track(english, 115));
    await download((await list())[0].url);
    assert.deepEqual(downloads, ['main', 'translation']);

    results = [main, source('chs', 'zht', 'Movie.CN Simplified.srt'), source('cht', 'zht')];
    assert.deepEqual((await list(direct, 'srt', 'movie/tt1630029', 'zht')).map(s => s.id), ['merged-main-cht-direct']);

    // A reused slot must never return the previous release from persistent storage.
    delete process.env.S3_BUCKET;
    const storage = { ...direct, ENABLE_DIRECT_SERVING: 'false', SKIP_VERCEL_BLOB: 'true',
        ENABLE_STORAGE_LAZY_SERVING: 'false', LOCAL_STORAGE_DIR: temp };
    results = [main, translation];
    const [stored] = await list(storage);
    assert.match(await readFile(join(temp, basename(stored.url)), 'utf8'), /Günaydın/);
    results = [main, source('new')];
    files.set('new', track(turkish + ' Yeni', 120));
    const lazy = { ...storage, ENABLE_STORAGE_LAZY_SERVING: 'true' };
    const response = await app.request((await list(lazy))[0].url, {}, lazy);
    assert.equal(response.status, 302);
    const location = response.headers.get('Location')!;
    assert.notEqual(location, stored.url);
    assert.match(await readFile(join(temp, basename(location)), 'utf8'), /Yeni/);
    assert.equal((await list(storage))[0].url, location);
    console.log('Subtitle release selection tests passed');
} finally {
    globalThis.fetch = originalFetch;
    await rm(temp, { recursive: true, force: true });
}
