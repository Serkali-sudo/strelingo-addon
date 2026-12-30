import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import app from '../src/index';

// Use only fixture values, even when a developer has a production .env.
for (const name of ['EXTERNAL_URL', 'WORKER_NAME', 'STREMIO_ADDONS_SIGNATURE']) delete process.env[name];

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const config = encodeURIComponent(JSON.stringify({ mainLang: 'eng', transLang: 'tur' }));
const publicBase = 'https://media.example.org:8443/addons/strelingo';
const proxy = { EXTERNAL_URL: publicBase + '/', STREMIO_ADDONS_SIGNATURE: 'fixture' };
for (const [host, label, worker] of [
    ['dev-strelingo-addon.example.workers.dev', 'dev'],
    ['1234abcd-strelingo-addon.example.workers.dev', '1234abcd'],
    ['strelingo-addon.example.workers.dev', ''],
    ['dev-strelingo-addon.example.com', ''],
    ['localhost', ''],
    ['my-strelingo-addon.example.workers.dev', '', 'my-strelingo-addon'],
    ['test-branch-my-strelingo-addon.example.workers.dev', 'test-branch', 'my-strelingo-addon']
]) {
    const origin = 'https://' + host;
    const env = { WORKER_NAME: worker, ...(label ? proxy : {}) };
    for (const prefix of ['', '/' + config]) {
        const base = origin + prefix;
        const html = await (await app.request(base + '/configure', {}, env)).text();
        assert.equal(html.includes('class="preview-badge"'), !!label);
        if (label) assert.ok(html.includes('PREVIEW · ' + label));
        const manifest = await (await app.request(base + '/manifest.json', {}, env)).json();
        assert.equal(manifest.version, version);
        assert.ok(html.includes(`<span class="badge">v${version}</span>`));
        assert.equal(manifest.id, 'com.serhat.strelingo');
        assert.equal(manifest.name.startsWith('[Preview'), !!label);
        if (label) assert.ok(manifest.name.startsWith('[Preview · ' + label + ']'));
        assert.equal(manifest.stremioAddonsConfig, undefined);
        assert.equal(manifest.logo, origin + '/strelingo_icon.jpg');
        assert.equal(manifest.background, origin + '/strelingo_back.jpg');
        assert.ok(html.includes(`data-public-base="${origin}"`));
        assert.ok(html.includes(`src="${manifest.logo}"`));
        assert.doesNotMatch(html, /fonts\.googleapis\.com|raw\.githubusercontent\.com/);
    }
}

const internal = 'http://localhost:7000';
for (const prefix of ['', '/' + config]) {
    const request = (path: string) => app.request(internal + prefix + path, {}, proxy);
    const redirect = await request(prefix ? '' : '/');
    assert.equal(redirect.headers.get('Location'), publicBase + prefix + '/configure');
    const html = await (await request('/configure')).text();
    assert.ok(html.includes(`data-public-base="${publicBase}"`));
    const manifest = await (await request('/manifest.json')).json();
    assert.deepEqual(manifest.stremioAddonsConfig, { issuer: 'https://stremio-addons.net', signature: 'fixture' });
    assert.equal(manifest.logo, publicBase + '/strelingo_icon.jpg');
    assert.equal(manifest.background, publicBase + '/strelingo_back.jpg');
}

for (const file of ['strelingo_icon.jpg', 'strelingo_back.jpg']) {
    const image = await app.request(internal + '/' + file);
    assert.equal(image.headers.get('Content-Type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), readFileSync(new URL('../assets/' + file, import.meta.url)));
}
console.log('Preview labels, public URLs, directory metadata and packaged images passed');
