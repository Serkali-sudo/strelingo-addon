import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import app from '../src/index';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const config = encodeURIComponent(JSON.stringify({ mainLang: 'eng', transLang: 'tur' }));
for (const [host, label] of [
    ['dev-strelingo-addon.diyobey.workers.dev', 'dev'],
    ['2bf9de03-strelingo-addon.diyobey.workers.dev', '2bf9de03'],
    ['strelingo-addon.diyobey.workers.dev', ''],
    ['dev-strelingo-addon.example.com', ''],
    ['localhost', '']
]) {
    for (const prefix of ['', '/' + config]) {
        const base = 'https://' + host + prefix;
        const html = await (await app.request(base + '/configure')).text();
        assert.equal(html.includes('class="preview-badge"'), !!label);
        if (label) assert.ok(html.includes('PREVIEW · ' + label));
        const manifest = await (await app.request(base + '/manifest.json')).json();
        assert.equal(manifest.version, version);
        assert.ok(html.includes(`<span class="badge">v${version}</span>`));
        assert.equal(manifest.id, 'com.serhat.strelingo');
        assert.equal(manifest.name.startsWith('[Preview'), !!label);
        if (label) assert.ok(manifest.name.startsWith('[Preview · ' + label + ']'));
    }
}
console.log('Preview and production labels passed');
