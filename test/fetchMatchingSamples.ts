// Optional one-time download. Keep the text out of version control and
// refuse substitutions when a provider changes or removes a release.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dir = fileURLToPath(new URL('./input/matching/', import.meta.url));
mkdirSync(dir, { recursive: true });
const rows = readFileSync(new URL('./matching-samples.csv', import.meta.url), 'utf8').trim().split(/\r?\n/).slice(1);
assert(rows.length > 0);
const listings = new Map<string, { id: number | string; url: string }[]>();

async function request(url: string) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    assert(response.ok, `${new URL(url).hostname} returned HTTP ${response.status}`);
    return response;
}

for (const row of rows) {
    const [file, video, id, digest] = row.split(',');
    assert(/^[a-zA-Z]+\.[a-z]{3}\d+\.srt$/.test(file));
    const path = join(dir, file);
    let bytes: Buffer;
    const cached = existsSync(path);
    if (cached) {
        bytes = readFileSync(path);
    } else {
        let entries = listings.get(video);
        if (!entries) {
            const type = video.includes(':') ? 'series' : 'movie';
            const response = await request(`https://opensubtitles-v3.strem.io/subtitles/${type}/${video}.json`);
            const data = await response.json() as { subtitles: { id: string | number; url: string }[] };
            entries = data.subtitles;
            listings.set(video, entries);
        }
        const entry = entries.find(sub => String(sub.id) === id);
        assert(entry, `${file}: OpenSubtitles release ${id} unavailable`);
        assert.equal(new URL(entry.url).origin, 'https://subs5.strem.io');
        bytes = Buffer.from(await (await request(entry.url)).arrayBuffer());
    }
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, `${file} changed`);
    if (!cached) writeFileSync(path, bytes, { flag: 'wx' });
}
console.log(`Verified ${rows.length} tracks in ${dir}`);
