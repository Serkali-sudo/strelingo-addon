// Offline replay of Stremio's filename-only search followed by a hash search.
// app.request bypasses Workers Cache, so every download exercises the Worker.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import app from '../src/index';

const env = {
    ENABLE_DIRECT_SERVING: 'true',
    SUBTITLE_PAYLOAD_SECRET: randomBytes(32).toString('hex'),
    CF_VERSION_METADATA: { id: 'build1' }
};
const origin = 'https://worker.example';
const entries = new Map<string, Response>();
let reads = 0, downloads = 0, searches = 0;
const cache = {
    async match(key: Request) {
        reads++;
        return entries.get(key.url)?.clone();
    },
    async put(key: Request, response: Response) {
        entries.set(key.url, response);
    }
};
const oldCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
const oldFetch = globalThis.fetch;
const oldNow = Date.now;
let now = Date.UTC(2026, 0, 1, 23, 58);
const day = 86400000;
const main = { id: 'eng', lang: 'eng', url: 'https://subs5.strem.io/eng' };
const translations = [1, 2, 3, 4, 5].map(id => ({
    id: String(id), lang: 'tur', url: 'https://subs5.strem.io/tur' + id
}));

async function search(extra = '', config: Record<string, string> = {}) {
    const params = encodeURIComponent(JSON.stringify({ mainLang: 'eng', transLang: 'tur', ...config }));
    const response = await app.request(origin + '/' + params + '/subtitles/movie/tt0038650/filename=movie.mkv' + extra + '.json', {}, env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Vary'), 'Host');
    const policy = response.headers.get('Cache-Control')!;
    assert.match(policy, /stale-while-revalidate=86400/);
    assert.doesNotMatch(policy, /s-maxage/);
    const { subtitles } = await response.json() as { subtitles: { url: string }[] };
    assert.equal(subtitles.length, 4);
    return subtitles.map(s => s.url);
}

async function download(url: string) {
    const response = await app.request(url, {}, env);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /Good morning/);
    assert.match(text, /Günaydın/);
    return { text, policy: response.headers.get('Cache-Control') };
}

try {
    Date.now = () => now;
    Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => cache } });
    globalThis.fetch = async input => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.hostname === 'opensubtitles-v3.strem.io') {
            searches++;
            const selected = url.pathname.includes('videoHash=changed') ? { ...main, id: 'alt', url: main.url + '2' } : main;
            return Response.json({ subtitles: [selected, ...translations] });
        }
        assert.equal(url.hostname, 'subs5.strem.io');
        downloads++;
        const text = url.pathname.startsWith('/eng')
            ? 'Good morning, I am glad you are here. How are you today? We should go to the park before the sun goes down.'
            : "Günaydın, bugün İstanbul'da çok güzel bir gün. Türkiye'nin en büyük şehirlerinden biri olan İstanbul, "
                + 'aynı zamanda dünyanın en kalabalık şehirlerinden biridir. Şehrin tarihini öğrenmek için bir araya geldik.';
        return new Response('1\n00:00:01,000 --> 00:00:03,000\n' + text + '\n\n');
    };

    const config = encodeURIComponent(JSON.stringify({ mainLang: 'eng', transLang: 'tur' }));
    const route = '/' + config + '/subtitles/movie/tt0038650.json';
    const proxy = { ...env, EXTERNAL_URL: 'https://media.example.org/strelingo/' };
    for (const [host, base] of [
        [origin, proxy.EXTERNAL_URL],
        ['https://dev-strelingo-addon.example.workers.dev', 'https://dev-strelingo-addon.example.workers.dev/']
    ]) {
        const response = await app.request(host + route, {}, { ...proxy, WORKER_NAME: 'strelingo-addon' });
        const { subtitles } = await response.json() as { subtitles: { url: string }[] };
        assert.equal(subtitles.length, 4);
        assert.ok(subtitles.every(s => s.url.startsWith(base + 'serve-subtitles/')));
    }
    searches = 0;
    const first = await search();
    now += 2000;
    const second = await search('&videoSize=1000&videoHash=same');
    assert.equal(searches, 2);
    assert.deepEqual(first, second);
    assert.equal(downloads, 0, 'listing four options should not merge any of them');
    const original = await download(first[0]);
    assert.equal(original.policy, 'public, max-age=86400, must-revalidate');
    assert.equal((await download(second[0])).text, original.text);
    assert.equal(downloads, 2);
    const moved = first[0].replace('_v1.srt', '_v3.srt');
    assert.notEqual(moved, first[0]);
    assert.equal((await download(moved)).text, original.text);
    assert.equal(downloads, 2, 'a change in list position alone should reuse the merge');
    assert.equal(entries.size, 1);
    assert.ok([...entries.keys()].every(k => !k.includes('serve-subtitles') && !k.includes('strem.io')));

    now += 120000; // across UTC midnight, same validated inputs, fresh signature
    const next = await search();
    assert.notEqual(first[0], next[0]);
    const warm = await download(next[0]);
    assert.equal(warm.text, original.text);
    assert.equal(warm.policy, 'public, max-age=86280, must-revalidate');
    assert.equal(downloads, 2);
    const before = reads;
    const invalid = first[0].replace(/\.([A-Za-z0-9_-]{43})\//, '.invalid/');
    assert.equal((await app.request(invalid, {}, env)).status, 403);
    assert.equal(reads, before);

    await download(next[1]);
    await download((await search('&videoHash=changed'))[0]);
    const ass = await download((await search('', { subtitleFormat: 'ass' }))[0]);
    const styled = await download((await search('', { subtitleFormat: 'ass', mainFontSize: '55' }))[0]);
    assert.notEqual(ass.text, styled.text);
    assert.equal(downloads, 10);
    env.CF_VERSION_METADATA.id = 'build2';
    await download(next[0]);
    assert.equal(downloads, 12);

    now = Date.UTC(2026, 0, 1) + 30 * day - 5000;
    await download(next[0]); // seed a valid merge with the newer token
    assert.equal(downloads, 14, 'old cache entry must expire');
    assert.equal((await download(first[0])).policy, 'public, max-age=5, must-revalidate');
    now += 5000;
    const expired = await app.request(first[0], {}, env);
    assert.equal(expired.status, 403);
    assert.equal(expired.headers.get('Cache-Control'), 'no-store');
    await download(next[0]);
    assert.equal(downloads, 14);

    const auto = await app.request(origin + '/subtitles/movie/tt0038650.json', { headers: { 'Accept-Language': 'tr' } }, env);
    assert.match(auto.headers.get('Vary')!, /Accept-Language/i);
    assert.equal((await auto.json() as { subtitles: unknown[] }).subtitles.length, 4);
    Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
        open: async () => { throw new Error('unavailable'); }
    } });
    assert.equal((await download(next[0])).text, original.text);
    assert.equal(downloads, 16, 'cache errors should fall back to a fresh merge');
    Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => cache } });

    const path = origin + '/subtitles/movie/tt0038650.json';
    const headers = { 'Accept-Language': 'tr' };
    globalThis.fetch = async () => Response.json({ subtitles: [] });
    const empty = await app.request(path, { headers }, env);
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('Cache-Control'), 'public, max-age=60, must-revalidate');
    assert.deepEqual(await empty.json(), { subtitles: [], cacheMaxAge: 60 });

    globalThis.fetch = async () => new Response(null, { status: 429 });
    const outage = await app.request(path, { headers }, env);
    assert.equal(outage.status, 503);
    assert.equal(outage.headers.get('Cache-Control'), 'no-store');
    assert.equal(outage.headers.get('Retry-After'), '60');

    const beforeFailure = entries.size;
    const failed = await app.request(next[2], {}, env);
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.get('Cache-Control'), 'no-store');
    assert.equal(entries.size, beforeFailure);
    console.log('Direct subtitle cache tests passed');
} finally {
    globalThis.fetch = oldFetch;
    Date.now = oldNow;
    if (oldCaches) Object.defineProperty(globalThis, 'caches', oldCaches);
    else Reflect.deleteProperty(globalThis, 'caches');
}
