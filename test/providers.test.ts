// Exercise the install and direct-serving routes with offline provider fixtures.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import app from '../src/index';

const origin = 'https://addon.example';
const env = {
    ENABLE_DIRECT_SERVING: 'true', EXTERNAL_URL: origin,
    SUBTITLE_PAYLOAD_SECRET: randomBytes(32).toString('hex')
};
const languages = { mainLang: 'eng', transLang: 'tur' };
const legacy = {
    ...languages, wyzieApiKey: 'retired%key', wyzieSources: 'opensubtitles,subdl',
    optionalProviderMode: 'Parallel (always query) [parallel]'
};
const mixed = { ...legacy, subsourceApiKey: 'active-key' };
const request = (config: object, path: string) =>
    app.request(origin + '/' + encodeURIComponent(JSON.stringify(config)) + '/' + path, {}, env);

const english = { id: 'en', lang: 'eng', url: 'https://subs5.strem.io/en' };
const turkish = { id: 'tr', lang: 'tur', url: 'https://subs5.strem.io/tr' };
let defaults = [english, turkish];
let failLookup = false;
const calls: string[] = [];
const originalFetch = globalThis.fetch;
const srt = (text: string) => '1\n00:00:01,000 --> 00:00:03,000\n' + text + '\n\n';

async function search(config: object, expected: string[]) {
    calls.length = 0;
    const response = await request(config, 'subtitles/movie/tt0111161.json');
    assert.equal(response.status, 200);
    assert.deepEqual(calls, expected);
    assert.match(response.headers.get('Cache-Control')!, /private/);
    const { subtitles } = await response.json() as { subtitles: { url: string }[] };
    return subtitles;
}

try {
    globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const key = new Headers(init?.headers).get('X-API-Key');
        calls.push(url.hostname === 'opensubtitles-v3.strem.io'
            ? 'defaults'
            : url.hostname + url.pathname + (url.searchParams.has('language') ? '?' + url.searchParams.get('language') : ''));
        if (url.hostname === 'opensubtitles-v3.strem.io') {
            assert.equal(key, null);
            return Response.json({ subtitles: defaults });
        }
        if (url.href === english.url) {
            assert.equal(key, null);
            return new Response(srt('Good morning, I am glad you are here. How are you today? We should go to the park before the sun goes down.'));
        }
        assert.equal(url.hostname, 'api.subsource.net');
        assert.equal(key, mixed.subsourceApiKey);
        if (url.pathname === '/api/v1/movies/search') {
            if (failLookup) return new Response(null, { status: 503 });
            return Response.json({ data: [{ movieId: 42 }] });
        }
        if (url.pathname === '/api/v1/subtitles') {
            const data = url.searchParams.get('language') === 'turkish' ? [{ subtitleId: 123 }] : [];
            return Response.json({ data });
        }
        assert.equal(url.pathname, '/api/v1/subtitles/123/download');
        const track = srt('Günaydın, bugün İstanbul’da çok güzel bir gün. Türkiye’nin en büyük şehirlerinden biri olan İstanbul, aynı zamanda dünyanın en kalabalık şehirlerinden biridir.');
        return new Response(zipSync({ 'tr.srt': strToU8(track) }));
    };

    const redirect = await app.request(origin + '/' + encodeURIComponent(JSON.stringify(legacy)), {}, env);
    assert.equal(redirect.headers.get('Cache-Control'), 'no-store');
    for (const path of ['manifest.json', 'configure']) {
        const response = await request(mixed, path);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        const body = await response.text();
        assert.doesNotMatch(body, /wyzie|retired%key|subdl|multiselect/i);
        assert.match(body, /subsourceApiKey/);
        assert.match(body, /active-key/);
        assert.match(body, /Parallel \(always query\)/);
    }
    assert.equal((await search(legacy, ['defaults'])).length, 1);
    const fallback = { ...mixed, optionalProviderMode: 'Fallback (only if defaults empty) [fallback]' };
    assert.equal((await search(fallback, ['defaults'])).length, 1);
    const lookup = 'api.subsource.net/api/v1/movies/search';
    const list = 'api.subsource.net/api/v1/subtitles?';
    assert.equal((await search(mixed, ['defaults', lookup, list + 'english', list + 'turkish'])).length, 2);
    failLookup = true;
    assert.equal((await search(mixed, ['defaults', lookup])).length, 1);
    failLookup = false;

    defaults = [english];
    assert.equal((await search(legacy, ['defaults'])).length, 0);
    const tracks = await search(fallback, ['defaults', lookup, list + 'turkish']);
    assert.equal(tracks.length, 1);
    const download = await app.request(tracks[0].url, {}, env);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('Cache-Control')!, /private/);
    const body = await download.text();
    assert.match(body, /Good morning/);
    assert.match(body, /Günaydın/);
    console.log('Legacy installs, SubSource modes and private downloads passed');
} finally {
    globalThis.fetch = originalFetch;
}
