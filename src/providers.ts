const PROVIDER_TIMEOUT_MS = 12000;
const MAX_RESULTS_PER_LANGUAGE = 20;

// Flat subtitle shape that merges into the same `allSubtitles` array the
// built-in OpenSubtitles fetch produces. `lang` is always a 3-letter addon code
// so the existing filterSubtitlesByLanguage() matches it. The optional
// provider/apiKey/season/episode fields are carried through to download time so
// fetchSubtitleContent() can add auth headers and extract the right zip entry.
interface ProviderSub {
    id: string;
    url: string;
    lang: string;
    g: number;
    format?: string;
    releaseName?: string;
    provider?: string;
    apiKey?: string;
    season?: string;
    episode?: string;
}

interface ProviderSearchParams {
    imdbId: string;            // 'tt0111161'
    type: string;             // 'movie' | 'series'
    season?: string;
    episode?: string;
    langs: { code3: string; name: string }[];
}

// Keep the install form and the lookup in sync, including existing install URLs.
export const SUBSOURCE = {
    apiKey: {
        key: 'subsourceApiKey',
        title: 'SubSource API key',
        help: 'Optional. Limits: 60 requests/min, 1,800/hour, 7,200/day. Generate a key from your SubSource profile.',
        getKeyUrl: 'https://subsource.net/'
    },
    mode: {
        key: 'optionalProviderMode',
        title: 'SubSource mode',
        options: ['Fallback (only if defaults empty) [fallback]', 'Parallel (always query) [parallel]'],
        help: 'Fallback asks SubSource only for languages missing from the built-in results. Parallel includes SubSource in every search and uses more API credit.'
    }
} as const;

export function parseSubsourceConfig(config: Record<string, unknown>) {
    return {
        apiKey: String(config[SUBSOURCE.apiKey.key] || '').trim(),
        parallel: String(config[SUBSOURCE.mode.key] || '').toLowerCase().includes('parallel')
    };
}

async function fetchJson(url: string, apiKey: string, emptyStatuses: number[] = []): Promise<any> {
    const endpoint = new URL(url).pathname;
    console.log(`[subsource] GET ${endpoint}`);
    const res = await fetch(url, {
        headers: { 'Accept': 'application/json', 'X-API-Key': apiKey },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
    });
    if (!res.ok) {
        if (emptyStatuses.includes(res.status)) return null;
        throw new Error(`${endpoint} responded with ${res.status}`);
    }
    return await res.json();
}

// ---------------------------------------------------------------------------
// SubSource (https://api.subsource.net) — X-API-Key header; downloads are always
// a ZIP, extracted by fetchSubtitleContent() at download time (no proxy route).
// Series are modeled as season-level listings. The listing already carries
// episode-identifying text (commentary/releaseInfo), so candidates are matched
// against the requested episode BEFORE download (subsourceMatchesEpisode); the
// season/episode hint is still carried through as a fallback in case a chosen
// zip turns out to be a real multi-episode season pack (see pickZipSubtitleEntry).
// ---------------------------------------------------------------------------
async function subsourceMovieId(params: ProviderSearchParams, apiKey: string): Promise<number | null> {
    const qs = new URLSearchParams();
    qs.set('searchType', 'imdb');
    qs.set('imdb', params.imdbId);
    qs.set('type', params.type === 'series' ? 'series' : 'movie');
    if (params.type === 'series' && params.season) qs.set('season', params.season);

    const movieSearchUrl = `https://api.subsource.net/api/v1/movies/search?${qs.toString()}`;
    // 404 = title not on SubSource; treat as "no match" rather than a failure.
    const data = await fetchJson(movieSearchUrl, apiKey, [400, 404]);
    const list: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    if (list.length === 0) return null;

    if (params.type === 'series' && params.season) {
        // A specific season was requested — only use an exact season match.
        // Falling back to "whatever came back first" risks pulling a different
        // season's movieId, which then makes every subtitle/episode lookup below
        // silently mismatched.
        const wanted = parseInt(params.season, 10);
        const bySeason = list.find(m => Number(m.season) === wanted);
        return bySeason?.movieId != null ? Number(bySeason.movieId) : null;
    }
    const first = list.find(m => m?.movieId != null);
    return first ? Number(first.movieId) : null;
}

// The /subtitles listing already carries episode-identifying text for free —
// `commentary` (uploader's note, e.g. "S36E14") and `releaseInfo` (the release
// name, which for single-episode uploads is often the episode's own filename).
// Matching against that text lets us tell which season-pack-listing entries
// are actually for the requested episode WITHOUT downloading and unzipping
// every candidate first.
function subsourceEpisodeText(item: any): string {
    const commentary = String(item?.commentary || '');
    const releaseInfo = Array.isArray(item?.releaseInfo) ? item.releaseInfo.join(' ') : String(item?.releaseInfo || '');
    return `${commentary} ${releaseInfo}`;
}

function subsourceMatchesEpisode(item: any, season: string, episode: string): boolean {
    const s = parseInt(season, 10);
    const ep = parseInt(episode, 10);
    const text = subsourceEpisodeText(item);
    const patterns = [
        new RegExp(`s0*${s}\\s*[._ -]?\\s*e0*${ep}(?!\\d)`, 'i'),
        new RegExp(`(?:^|[^0-9])0*${s}\\s*x\\s*0*${ep}(?!\\d)`, 'i'),
        new RegExp(`\\bepisode\\W{0,3}0*${ep}(?!\\d)`, 'i'),
        new RegExp(`\\bep\\W{0,3}0*${ep}(?!\\d)`, 'i'),
        new RegExp(`\\be0*${ep}(?!\\d)`, 'i')
    ];
    return patterns.some(re => re.test(text));
}

export async function fetchSubsource(params: ProviderSearchParams, apiKey: string): Promise<ProviderSub[]> {
    if (!apiKey || !params.langs.length) return [];

    // Keep the built-in results available if the optional provider fails.
    try {
        return await lookupSubsource(params, apiKey);
    } catch {
        console.warn('[subsource] lookup failed');
        return [];
    }
}

async function lookupSubsource(params: ProviderSearchParams, apiKey: string): Promise<ProviderSub[]> {
    const movieId = await subsourceMovieId(params, apiKey);
    if (movieId == null) return [];

    const out: ProviderSub[] = [];
    // The API has no per-episode filter — a series movieId is a whole season,
    // so subtitles for it are season-level listings. Fetch the max page size
    // for series so the episode-text filter below has enough listing entries
    // to search through instead of getting starved by a handful of "popular"
    // results that happen not to mention the requested episode.
    const isEpisodeLookup = params.type === 'series' && Boolean(params.season && params.episode);
    const perLangLimit = isEpisodeLookup ? 100 : 30;

    // SubSource's subtitles endpoint takes a single language, so query per lang.
    // Cap results per-language (not on the combined list) so a language with
    // lots of hits can't crowd out a second language's results entirely.
    for (const lang of params.langs) {
        const qs = new URLSearchParams();
        qs.set('movieId', String(movieId));
        qs.set('language', lang.name);
        qs.set('limit', String(perLangLimit));
        qs.set('sort', 'popular');

        const subtitlesUrl = `https://api.subsource.net/api/v1/subtitles?${qs.toString()}`;

        let data: any;
        try {
            data = await fetchJson(subtitlesUrl, apiKey);
        } catch {
            continue;
        }

        let items: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
        if (isEpisodeLookup) {
            // Episode-confirmed listings (commentary/releaseInfo text names the
            // requested episode) go first — those get served straight from their
            // zip's single file, no filename check needed at download time.
            //
            // A single-file listing that ISN'T confirmed as the requested episode
            // is dropped outright: index.ts trusts a lone zip entry unconditionally
            // (nothing to disambiguate), so an unconfirmed single-file listing
            // would otherwise get served as the requested episode even when that
            // episode was never actually in it (e.g. only E10/E14 exist and E4
            // was asked for). Multi-file listings (real season packs) are kept as
            // a fallback since the download-time filename check can still verify
            // — and reject — those.
            const matched = items.filter(it => subsourceMatchesEpisode(it, params.season!, params.episode!));
            const unmatchedMultiFile = items.filter(it =>
                !subsourceMatchesEpisode(it, params.season!, params.episode!) && Number(it?.files) > 1);
            items = [...matched, ...unmatchedMultiFile];
        }
        const langOut: ProviderSub[] = [];
        for (const item of items) {
            const subtitleId = item?.subtitleId ?? item?.id;
            if (subtitleId == null) continue;
            const release = Array.isArray(item.releaseInfo) ? item.releaseInfo.join(' ') : (item.releaseInfo || 'SubSource');
            langOut.push({
                id: `subsource-${subtitleId}`,
                url: `https://api.subsource.net/api/v1/subtitles/${encodeURIComponent(String(subtitleId))}/download`,
                lang: lang.code3,
                g: Number(item.downloads) || 0,
                format: 'srt',
                releaseName: `SubSource: ${release}`,
                provider: 'subsource',
                apiKey,
                season: params.season,
                episode: params.episode
            });
        }
        out.push(...langOut.slice(0, MAX_RESULTS_PER_LANGUAGE));
    }
    return out;
}
