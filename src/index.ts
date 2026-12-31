import 'dotenv/config';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { head, put } from '@vercel/blob';

import SRTParser2, { type Line as SRTLine } from 'srt-parser-2';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import { unzipSync } from 'fflate';

import landingTemplate, { Manifest } from './landingTemplate';
import { decodeSubtitleBuffer, getLanguageAliases } from './encoding';
import { resolveKitsuToImdb } from './kitsuMapping';
import {
    formatAss,
    getSubtitleOutputOptions,
    subtitleContentType,
    subtitleFileExtension,
    subtitleOutputConfig,
    type SubtitleOutputOptions
} from './subtitleOutput';
import {
    OPTIONAL_PROVIDERS,
    WYZIE_SOURCES,
    fetchOptionalProviderSubtitles,
    hasAnyOptionalProvider,
    parseOptionalProviderConfig,
    resolveRequestedLangs,
    type ProviderSub
} from './providers';
import {
    mergeSubtitlesByTime,
    sanitizeSubtitleText,
    type SubtitleCandidate
} from './subtitleMatching';
import { selectMovieReleases, isPartial, fitsDuration, discNumber } from './subtitleSelection';

// Cache for dynamically resolved languages map
const languageMap = {
    'abk': 'Abkhazian', 'afr': 'Afrikaans', 'alb': 'Albanian', 'amh': 'Amharic', 'ara': 'Arabic',
    'arg': 'Aragonese', 'arm': 'Armenian', 'asm': 'Assamese', 'ast': 'Asturian', 'azb': 'South Azerbaijani',
    'aze': 'Azerbaijani', 'baq': 'Basque', 'bel': 'Belarusian', 'ben': 'Bengali', 'bos': 'Bosnian',
    'bre': 'Breton', 'bul': 'Bulgarian', 'bur': 'Burmese', 'cat': 'Catalan', 'chi': 'Chinese (simplified)',
    'cze': 'Czech', 'dan': 'Danish', 'dut': 'Dutch', 'ell': 'Greek', 'eng': 'English', 'epo': 'Esperanto',
    'est': 'Estonian', 'ext': 'Extremaduran', 'fin': 'Finnish', 'fre': 'French', 'geo': 'Georgian',
    'ger': 'German', 'gla': 'Gaelic', 'gle': 'Irish', 'glg': 'Galician', 'heb': 'Hebrew', 'hin': 'Hindi',
    'hrv': 'Croatian', 'hat': 'Haitian Creole', 'hun': 'Hungarian', 'ibo': 'Igbo', 'ice': 'Icelandic', 'ina': 'Interlingua',
    'ind': 'Indonesian', 'ita': 'Italian', 'jpn': 'Japanese', 'kan': 'Kannada', 'kaz': 'Kazakh',
    'khm': 'Khmer', 'kir': 'Kyrgyz', 'kor': 'Korean', 'kur': 'Kurdish', 'lav': 'Latvian',
    'lit': 'Lithuanian', 'ltz': 'Luxembourgish', 'mac': 'Macedonian', 'mal': 'Malayalam', 'mar': 'Marathi',
    'may': 'Malay', 'mne': 'Montenegrin', 'mni': 'Manipuri', 'mon': 'Mongolian', 'nav': 'Navajo',
    'nep': 'Nepali', 'nor': 'Norwegian', 'oci': 'Occitan', 'ori': 'Odia', 'per': 'Persian',
    'pob': 'Portuguese (BR)', 'pol': 'Polish', 'pom': 'Portuguese (MZ)', 'por': 'Portuguese',
    'prs': 'Dari', 'pus': 'Pushto', 'rum': 'Romanian', 'rus': 'Russian', 'sat': 'Santali', 'scc': 'Serbian',
    'sin': 'Sinhalese', 'slo': 'Slovak', 'slv': 'Slovenian', 'sme': 'Northern Sami', 'snd': 'Sindhi',
    'som': 'Somali', 'spa': 'Spanish', 'spl': 'Spanish (LA)', 'spn': 'Spanish (EU)', 'swa': 'Swahili',
    'swe': 'Swedish', 'syr': 'Syriac', 'tam': 'Tamil', 'tat': 'Tatar', 'tel': 'Telugu', 'tet': 'Tetum',
    'tgl': 'Tagalog', 'tha': 'Thai', 'tok': 'Toki Pona', 'tur': 'Turkish', 'tuk': 'Turkmen', 'ukr': 'Ukrainian',
    'urd': 'Urdu', 'uzb': 'Uzbek', 'vie': 'Vietnamese', 'wel': 'Welsh', 'wen': 'Sorbian languages',
    'zhc': 'Chinese (Cantonese)', 'zht': 'Chinese (traditional)'
};

const browserLanguageMap: Record<string, string> = {
    'en': 'eng', 'es': 'spa', 'fr': 'fre', 'de': 'ger', 'it': 'ita',
    'pt': 'por', 'pt-br': 'pob', 'ru': 'rus', 'ja': 'jpn', 'ko': 'kor',
    'zh': 'chi', 'zh-cn': 'chi', 'zh-tw': 'zht', 'ar': 'ara', 'hi': 'hin',
    'bn': 'ben', 'pa': 'pan', 'te': 'tel', 'mr': 'mar', 'ta': 'tam',
    'gu': 'guj', 'kn': 'kan', 'ml': 'mal', 'or': 'ori', 'pl': 'pol',
    'uk': 'ukr', 'tr': 'tur', 'hu': 'hun', 'cs': 'cze', 'ro': 'rum',
    'nl': 'dut', 'sv': 'swe', 'da': 'dan', 'no': 'nor', 'fi': 'fin',
    'el': 'ell', 'th': 'tha', 'vi': 'vie', 'id': 'ind', 'ms': 'may',
    'fil': 'tgl', 'he': 'heb', 'fa': 'per', 'ur': 'urd', 'sq': 'alb',
    'ht': 'hat', 'hr': 'hrv', 'sr': 'scc', 'bg': 'bul', 'sk': 'slo', 'sl': 'slv',
    'et': 'est', 'lv': 'lav', 'lt': 'lit', 'ca': 'cat', 'eu': 'baq',
    'gl': 'glg', 'mk': 'mac', 'is': 'ice', 'cy': 'wel', 'ga': 'gle'
};

const languageOptions = Object.entries(languageMap).map(([code, name]) => `${name} [${code}]`);

interface SubtitleInfo extends SubtitleCandidate {
    // Optional metadata for the API-key providers (see src/providers.ts),
    // carried through to download time. Built-in OpenSubtitles subs leave these unset.
    provider?: string;
    apiKey?: string;
    season?: string;
    episode?: string;
}

// Extra download-time hints for a subtitle source: auth headers (SubSource) and
// the season/episode used to pick the right file out of a zipped season pack.
interface SubtitleFetchOptions {
    headers?: Record<string, string>;
    season?: string;
    episode?: string;
}

interface LazySubtitlePayload {
    v: 1;
    exp: number;
    mainUrl: string;
    mainFormat: string;
    mainLang: string;
    transUrl: string;
    transFormat: string;
    transLang: string;
    // Optional OpenSubtitles reserves, covered by the same signature as the primary pair.
    mainReserve?: string;
    transReserve?: string;
    // Optional so previously issued SRT URLs remain valid.
    outputOptions?: SubtitleOutputOptions;
    storageFileName?: string;
    s3Key?: string;
    // Optional download-time hints for API-key providers (SubSource zips).
    mainApiKey?: string;
    transApiKey?: string;
    season?: string;
    episode?: string;
}

interface S3StorageConfig {
    client: S3Client;
    bucket: string;
    publicBaseUrl: string;
    prefix: string;
}

const SubtitleConverter = {
    toTimeString(ms: number): string {
        const hh = Math.floor(ms / 1000 / 3600);
        const mm = Math.floor(ms / 1000 / 60 % 60);
        const ss = Math.floor(ms / 1000 % 60);
        const ff = Math.floor(ms % 1000);
        return (hh < 10 ? "0" : "") + hh + ":" +
            (mm < 10 ? "0" : "") + mm + ":" +
            (ss < 10 ? "0" : "") + ss + "," +
            (ff < 100 ? "0" : "") + (ff < 10 ? "0" : "") + ff;
    },
    htmlDecode(html: string): string {
        return html.replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
    },
    buildSrt(captions: any[]): string {
        let srt = "";
        for (let i = 0; i < captions.length; i++) {
            const caption = captions[i];
            if (!caption.text) continue;
            srt += (i + 1).toString() + "\n";
            srt += this.toTimeString(caption.start) + " --> " + this.toTimeString(caption.end) + "\n";
            srt += caption.text + "\n\n";
        }
        return srt;
    },
    parseVttToMs(s: string): number {
        const match = /^\s*(\d{1,2}:)?(\d{1,2}):(\d{1,2})([.,](\d{1,3}))?\s*$/.exec(s);
        if (!match) return 0;
        const hh = match[1] ? parseInt(match[1].replace(":", "")) : 0;
        const mm = parseInt(match[2]);
        const ss = parseInt(match[3]);
        const ff = match[5] ? parseInt(match[5]) : 0;
        return hh * 3600 * 1000 + mm * 60 * 1000 + ss * 1000 + ff;
    },
    parseVtt(content: string): any[] {
        const captions = [];
        const parts = content.split(/\r?\n\s+\r?\n/);
        for (let i = 0; i < parts.length; i++) {
            const regex = /^([^\r\n]+\r?\n)?((\d{1,2}:)?\d{1,2}:\d{1,2}([.,]\d{1,3})?)\s*\-\-\>\s*((\d{1,2}:)?\d{1,2}:\d{1,2}([.,]\d{1,3})?)\r?\n([\s\S]*)(\r?\n)*$/gi;
            const match = regex.exec(parts[i]);
            if (match) {
                const text = match[8].split(/\r?\n/).join("\n").replace(/\<[^\>]+\>/g, "").replace(/\{[^\}]+\}/g, "");
                captions.push({ start: this.parseVttToMs(match[2]), end: this.parseVttToMs(match[5]), text });
            }
        }
        return captions;
    },
    parseSsaToMs(s: string): number {
        const match = /^\s*(\d+:)?(\d{1,2}):(\d{1,2})([.,](\d{1,3}))?\s*$/.exec(s);
        if (!match) return 0;
        const hh = match[1] ? parseInt(match[1].replace(":", "")) : 0;
        const mm = parseInt(match[2]);
        const ss = parseInt(match[3]);
        const ff = match[5] ? parseInt(match[5]) : 0;
        return hh * 3600 * 1000 + mm * 60 * 1000 + ss * 1000 + ff * 10;
    },
    parseSsa(content: string): any[] {
        const captions = [];
        let columns: string[] = [];
        const parts = content.split(/\r?\n\s*\r?\n/);
        for (let i = 0; i < parts.length; i++) {
            const match = /^\s*\[([^\]]+)\]\r?\n([\s\S]*)(\r?\n)*$/gi.exec(parts[i]);
            if (match) {
                const tag = match[1];
                const lines = match[2].split(/\r?\n/);
                for (let l = 0; l < lines.length; l++) {
                    const line = lines[l];
                    if (/^\s*;/.test(line)) continue;
                    const m = /^\s*([^:]+):\s*(.*)(\r?\n)?$/.exec(line);
                    if (m && (tag === "V4 Styles" || tag === "V4+ Styles" || tag === "Events")) {
                        const name = m[1].trim();
                        const value = m[2].trim();
                        if (name === "Format") {
                            columns = value.split(/\s*,\s*/g);
                        } else if (name === "Dialogue" && columns.length > 0) {
                            const values = value.split(/\s*,\s*/g);
                            const data: any = {};
                            for (let c = 0; c < columns.length - 1 && c < values.length; c++) {
                                data[columns[c]] = values[c];
                            }
                            const getPosition = (s: string, search: string, index: number) => s.split(search, index).join(search).length;
                            const indexOfText = getPosition(value, ',', columns.length - 1) + 1;
                            let textContent = value.substring(indexOfText);
                            textContent = textContent.replace(/\\N/gi, "\n").replace(/\{[^\}]+\}/g, "");
                            captions.push({
                                start: this.parseSsaToMs(data["Start"]),
                                end: this.parseSsaToMs(data["End"]),
                                text: textContent
                            });
                        }
                    }
                }
            }
        }
        return captions;
    },
    parseSbvToMs(s: string): number {
        const match = /^\s*(\d{1,2}):(\d{1,2}):(\d{1,2})([.,](\d{1,3}))?\s*$/.exec(s);
        if (!match) return 0;
        const hh = parseInt(match[1]);
        const mm = parseInt(match[2]);
        const ss = parseInt(match[3]);
        const ff = match[5] ? parseInt(match[5]) : 0;
        return hh * 3600 * 1000 + mm * 60 * 1000 + ss * 1000 + ff;
    },
    parseSbv(content: string): any[] {
        const captions = [];
        const parts = content.split(/\r?\n\s+\r?\n/);
        for (let i = 0; i < parts.length; i++) {
            const regex = /^(\d{1,2}:\d{1,2}:\d{1,2}([.,]\d{1,3})?)\s*[,;]\s*(\d{1,2}:\d{1,2}:\d{1,2}([.,]\d{1,3})?)\r?\n([\s\S]*)(\r?\n)*$/gi;
            const match = regex.exec(parts[i]);
            if (match) {
                const text = match[5].split(/\[br\]|\r?\n/gi).join("\n").replace(/\>\>\s*[^:]+:\s*/g, "");
                captions.push({ start: this.parseSbvToMs(match[1]), end: this.parseSbvToMs(match[3]), text });
            }
        }
        return captions;
    },
    parseSmi(content: string): any[] {
        const captions = [];
        const sami = content.replace(/^[\s\S]*\<BODY[^\>]*\>/gi, "").replace(/\<\/BODY[^\>]*\>[\s\S]*$/gi, "");
        let prev = null;
        const parts = sami.split(/\<SYNC/gi);
        for (let i = 0; i < parts.length; i++) {
            if (!parts[i] || parts[i].trim().length == 0) continue;
            const match = /^\<SYNC[^\>]+Start\s*=\s*["']?(\d+)["']?[^\>]*\>([\s\S]*)/gi.exec('<SYNC' + parts[i]);
            if (match) {
                const start = parseInt(match[1]);
                let contentText = match[2].replace(/^\<\/SYNC[^\>]*>/gi, "");
                let p = /^\<P[^\>]+Class\s*=\s*["']?([\w\d\-_]+)["']?[^\>]*\>([\s\S]*)/gi.exec(contentText);
                if (!p) p = /^\<P([^\>]*)\>([\s\S]*)/gi.exec(contentText);
                let html = p ? p[2] : contentText;
                html = html.replace(/\<P[\s\S]+$/gi, "");
                html = html.replace(/\<BR\s*\/?\>[\s\r\n]+/gi, "\n").replace(/\<BR\s*\/?\>/gi, "\n").replace(/\<[^\>]+\>/g, "");
                html = html.replace(/^[\s\r\n]+/g, "").replace(/[\s\r\n]+$/g, "");
                const blank = (html.replace(/&nbsp;/gi, " ").replace(/[\s\r\n]+/g, "").length == 0);
                html = this.htmlDecode(html);
                const caption = { start, end: start + 2000, text: html };
                if (prev) prev.end = caption.start;
                if (!blank) captions.push(caption);
                prev = blank ? null : caption;
            }
        }
        return captions;
    },
    parseSub(content: string, fps = 23.976): any[] {
        const captions = [];
        const parts = content.split(/\r?\n/g);
        for (let i = 0; i < parts.length; i++) {
            const match = /^\{(\d+)\}\{(\d+)\}(.*)$/gi.exec(parts[i]);
            if (match) {
                const text = match[3].split(/\|/g).join("\n").replace(/\{[^\}]+\}/g, "");
                captions.push({
                    start: Math.round((parseInt(match[1]) / fps) * 1000),
                    end: Math.round((parseInt(match[2]) / fps) * 1000),
                    text
                });
            }
        }
        return captions;
    },
    parseLrcToMs(s: string): number {
        const match = /^\s*(\d+):(\d{1,2})([.,](\d{1,3}))?\s*$/.exec(s);
        if (!match) return 0;
        const mm = parseInt(match[1]);
        const ss = parseInt(match[2]);
        const ff = match[4] ? parseInt(match[4]) : 0;
        return mm * 60 * 1000 + ss * 1000 + ff * 10;
    },
    parseLrc(content: string): any[] {
        const captions = [];
        let prev = null;
        const parts = content.split(/\r?\n/);
        for (let i = 0; i < parts.length; i++) {
            if (!parts[i] || parts[i].trim().length == 0) continue;
            const match = /^\[(\d{1,2}:\d{1,2}([.,]\d{1,3})?)\](.*)(\r?\n)*$/gi.exec(parts[i]);
            if (match) {
                const start = this.parseLrcToMs(match[1]);
                const caption = { start, end: start + 2000, text: match[3] };
                if (prev) prev.end = caption.start;
                captions.push(caption);
                prev = caption;
            }
        }
        return captions;
    },
    parseTtmlToMs(s: string): number {
        const match = /^\s*(\d{1,2}):(\d{1,2}):(\d{1,2})([.,](\d{1,3}))?\s*$/.exec(s);
        if (match) {
            const hh = parseInt(match[1]);
            const mm = parseInt(match[2]);
            const ss = parseInt(match[3]);
            const ff = match[5] ? parseInt(match[5]) : 0;
            return hh * 3600 * 1000 + mm * 60 * 1000 + ss * 1000 + ff;
        }
        return 0;
    },
    parseTtml(content: string): any[] {
        const captions = [];
        const pRegex = /\<p\s+[^>]*begin="([^"]+)"[^>]*end="([^"]+)"[^>]*\>([\s\S]*?)\<\/p\>/gi;
        let match;
        while ((match = pRegex.exec(content)) !== null) {
            const start = this.parseTtmlToMs(match[1]);
            const end = this.parseTtmlToMs(match[2]);
            let text = match[3].replace(/\<br\s*\/?\>/gi, "\n").replace(/\<[^\>]+\>/g, "");
            text = this.htmlDecode(text).trim();
            captions.push({ start, end, text });
        }
        return captions;
    },
    convert(text: string, format: string): string | null {
        const f = format.toLowerCase().trim();
        if (f === 'srt') return text;
        try {
            let captions: any[] = [];
            if (f === 'sub') captions = this.parseSub(text);
            else if (f === 'vtt') captions = this.parseVtt(text);
            else if (f === 'ssa' || f === 'ass') captions = this.parseSsa(text);
            else if (f === 'sbv') captions = this.parseSbv(text);
            else if (f === 'smi') captions = this.parseSmi(text);
            else if (f === 'lrc') captions = this.parseLrc(text);
            else if (f === 'dfxp' || f === 'ttml') captions = this.parseTtml(text);

            if (captions.length > 0) return this.buildSrt(captions);
        } catch (e: any) {
            console.error(`[convert] ${format} failed:`, e.message);
        }
        return null;
    }
};

// Helpers for cross-runtime environment support
function getEnvVar(c: any, key: string): string | undefined {
    return c.env?.[key] || (typeof process !== 'undefined' && process.env ? process.env[key] : undefined);
}

function getOptionalExecutionCtx(c: any): any | undefined {
    try {
        return c.executionCtx;
    } catch {
        return undefined;
    }
}

function extractBrowserLanguageFromHeader(acceptLanguageHeader: string | null): string {
    if (!acceptLanguageHeader) {
        return 'eng';
    }
    const languages = acceptLanguageHeader
        .split(',')
        .map(lang => lang.trim().split(';')[0])
        .map(lang => lang.split('-')[0].toLowerCase())
        .filter(lang => lang.length > 0);

    if (languages.length === 0) {
        return 'eng';
    }

    for (const lang of languages) {
        const iso639_3Code = browserLanguageMap[lang];
        if (iso639_3Code) {
            return iso639_3Code;
        }
    }
    return 'eng';
}

function parseLangCode(lang: string | undefined): string | undefined {
    if (!lang) return lang;
    const match = lang.match(/\[([^\]]+)\]$/);
    return match ? match[1] : lang;
}

function stripJsonExtension(str: string | undefined): string {
    if (!str) return '';
    if (str.endsWith('.json')) {
        return str.substring(0, str.length - 5);
    }
    return str;
}

interface ResolvedVideoId {
    imdbid?: string;
    season?: string;
    episode?: string;
    butaId?: string;
}

// Parses a Stremio Kitsu ID ("kitsu:1" for a movie, "kitsu:1:6" for a series episode) and resolves
// it to the IMDb id/season/episode OpenSubtitles needs, plus the original ID for buta-no-subs.
// Uses a bundled static mapping (see ./kitsuMapping) so there is no runtime dependency on a
// third-party Kitsu metadata server.
function resolveKitsuId(id: string): ResolvedVideoId | null {
    const parts = id.split(':');
    const kitsuNumericId = parts[1];
    if (!kitsuNumericId) return null;

    // buta-no-subs (Japanese subtitles) accepts the original Kitsu ID as-is.
    const resolved: ResolvedVideoId = { butaId: id };

    const kitsuEpisode = parts[2] !== undefined ? parseInt(parts[2], 10) : undefined;
    const imdb = resolveKitsuToImdb(kitsuNumericId, Number.isInteger(kitsuEpisode) ? kitsuEpisode : undefined);
    if (imdb) {
        resolved.imdbid = imdb.imdbid;
        resolved.season = imdb.season;
        resolved.episode = imdb.episode;
    }

    return resolved;
}

// Fetch all subtitles using standard web fetch (axios-free)
async function fetchAllSubtitles(
    baseSearchParams: { imdbid?: string; season?: string; episode?: string; butaId?: string },
    type: string,
    videoParams: { filename?: string; videoSize?: string; videoHash?: string } = {},
    needsJapanese = false
): Promise<any[] | null> {
    const promises: Array<Promise<any>> = [];

    if (baseSearchParams.imdbid) {
        const imdbId = `tt${baseSearchParams.imdbid}`;
        let apiUrl = `https://opensubtitles-v3.strem.io/subtitles/${type}/${imdbId}`;

        if (type === 'series' && baseSearchParams.season && baseSearchParams.episode) {
            apiUrl += `:${baseSearchParams.season}:${baseSearchParams.episode}`;
        }

        const queryParams: string[] = [];
        if (videoParams.filename) {
            queryParams.push(`filename=${encodeURIComponent(videoParams.filename)}`);
        }
        if (videoParams.videoSize) {
            queryParams.push(`videoSize=${videoParams.videoSize}`);
        }
        if (videoParams.videoHash) {
            queryParams.push(`videoHash=${videoParams.videoHash}`);
        }

        if (queryParams.length > 0) {
            apiUrl += `/${queryParams.join('&')}`;
        }

        apiUrl += '.json';

        promises.push(
            fetch(apiUrl, {
                signal: AbortSignal.timeout(23000)
            }).then(async res => {
                if (res.status === 404) return { subtitles: [] };
                if (!res.ok) throw new Error(`OpenSubtitles API responded with ${res.status}`);
                const data = await res.json() as any;
                if (!Array.isArray(data?.subtitles)) throw new Error('Invalid OpenSubtitles response');
                return data;
            })
        );
    } else {
        console.log('No IMDb ID available; skipping OpenSubtitles lookup.');
        promises.push(Promise.resolve({ subtitles: [] }));
    }

    try {
        if (needsJapanese) {
            const butaIdSegment = baseSearchParams.butaId
                || `tt${baseSearchParams.imdbid}${(baseSearchParams.season) ? ":" + baseSearchParams.season + ":" + baseSearchParams.episode : ""}`;
            const butaNoSubsUrl = `https://buta-no-subs-stremio-addon.onrender.com/subtitles/${type}/${butaIdSegment}.json`;

            const butaNoSubsPromise = fetch(butaNoSubsUrl, {
                signal: AbortSignal.timeout(10000)
            }).then(async (res) => {
                if (!res.ok) return { subtitles: [] };
                const data = await res.json() as any;
                if (!data || !Array.isArray(data.subtitles)) {
                    return { subtitles: [] };
                }
                const subtitles = data.subtitles.map((sub: any) => ({
                    id: sub.id,
                    url: sub.url,
                    lang: sub.lang || 'jpn',
                    g: sub.g || '0'
                }));
                return { subtitles };
            }).catch(() => {
                return { subtitles: [] };
            });

            promises.push(butaNoSubsPromise);
        }

        const results = await Promise.allSettled(promises);

        if (results.every(result => result.status === 'rejected')) {
            throw (results[0] as PromiseRejectedResult).reason;
        }

        let allSubtitles: any[] = [];
        let osCount = 0;
        let butaCount = 0;

        if (results[0].status === 'fulfilled' && results[0].value && results[0].value.subtitles) {
            osCount = results[0].value.subtitles.length;
            allSubtitles = allSubtitles.concat(results[0].value.subtitles);
        }

        if (needsJapanese && results[1] && results[1].status === 'fulfilled' && results[1].value?.subtitles) {
            butaCount = results[1].value.subtitles.length;
            allSubtitles = allSubtitles.concat(results[1].value.subtitles);
        }

        const parts = [`OpenSubtitles: ${osCount}`];
        if (needsJapanese) parts.push(`Buta-no-subs: ${butaCount}`);
        console.log(`[sources] ${parts.join(', ')}`);

        // Reserve null for a failed lookup so a genuine empty list can be cached briefly.
        return allSubtitles;

    } catch (error: any) {
        console.error('[sources] fetch failed:', error.message);
        return null;
    }
}

function filterSubtitlesByLanguage(allSubtitles: any[] | null, languageId: string, movieFilename?: string): SubtitleInfo[] | null {
    if (!allSubtitles) return null;

    const codesToMatch = getLanguageAliases(languageId);
    let langSubs = allSubtitles.filter(sub => codesToMatch.includes(sub?.lang) && isSafeSubtitleUrl(sub.url));
    // Some results marked as traditional Chinese have explicitly simplified filenames.
    if (languageId === 'zht') {
        langSubs = langSubs.filter(sub => !/(?:^|[^a-z])(?:chs|zh[-_.]cn|simplified)(?:$|[^a-z])/i.test(sub.subtitleFileName));
    }
    if (movieFilename !== undefined) langSubs = selectMovieReleases(langSubs, movieFilename);

    if (langSubs.length === 0) {
        return null;
    }

    const subtitleList: SubtitleInfo[] = langSubs.map((sub) => {
        return {
            id: sub.id,
            url: sub.url,
            lang: sub.lang,
            // Provider subs carry their own format/release; OpenSubtitles subs keep the defaults.
            format: sub.format || 'srt',
            langName: languageMap[sub.lang as keyof typeof languageMap] || sub.lang,
            releaseName: sub.releaseName || 'OpenSubtitles',
            rating: 0,
            g: parseInt(sub.g) || 0,
            ...(sub.provider ? { provider: sub.provider } : {}),
            ...(sub.apiKey ? { apiKey: sub.apiKey } : {}),
            ...(sub.season ? { season: sub.season } : {}),
            ...(sub.episode ? { episode: sub.episode } : {})
        };
    });

    return subtitleList;
}

const SUBTITLE_EXT_PRIORITY = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'sbv', 'smi', 'lrc', 'ttml', 'dfxp'];

function isZipBuffer(buffer: Buffer): boolean {
    // ZIP local-file / central-dir / end-of-central-dir magic: 'PK' + (03 04 | 05 06 | 07 08)
    return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4B
        && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
        && (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08);
}

function pickZipSubtitleEntry(names: string[], season?: string, episode?: string): string | null {
    const subs = names.filter(n => {
        const ext = n.split('.').pop()?.toLowerCase();
        return ext ? SUBTITLE_EXT_PRIORITY.includes(ext) : false;
    });
    if (subs.length === 0) return null;

    // A single-file archive has nothing to disambiguate — the episode match
    // (if any was required) already happened before download, using the
    // provider's own listing metadata (see SubSource's commentary/releaseInfo
    // filtering in providers.ts). The filename itself is often just a release
    // title with no "SxxExx" in it, so don't reject a lone file for failing a
    // pattern match against its name.
    if (subs.length === 1) return subs[0];

    if (season && episode) {
        const s = parseInt(season, 10);
        const ep = parseInt(episode, 10);
        const patterns = [
            new RegExp(`s0*${s}\\s*[._ -]?\\s*e0*${ep}(?!\\d)`, 'i'),
            new RegExp(`(?:^|[^0-9])0*${s}\\s*x\\s*0*${ep}(?!\\d)`, 'i'),
            new RegExp(`\\bepisode\\W{0,3}0*${ep}(?!\\d)`, 'i'),
            new RegExp(`\\bep\\W{0,3}0*${ep}(?!\\d)`, 'i'),
            new RegExp(`\\be0*${ep}(?!\\d)`, 'i'),
            // Last resort: bare episode number immediately before the extension
            // (e.g. season-pack entries named "05.srt", "Show - 5.srt").
            new RegExp(`(?:^|[^0-9])0*${ep}\\.[a-z0-9]{2,4}$`, 'i')
        ];
        for (const re of patterns) {
            const hit = subs.find(n => re.test(n));
            if (hit) return hit;
        }
        // This archive is a season pack (or similar) that doesn't contain the
        // requested episode — don't guess a wrong episode's file. Returning null
        // lets the caller fall back to the next subtitle candidate instead of
        // silently serving mismatched content.
        return null;
    }

    // No episode filter requested (movies, or providers that don't zip season
    // packs): prefer the highest-priority extension, then the shortest name.
    subs.sort((a, b) => {
        const ea = SUBTITLE_EXT_PRIORITY.indexOf(a.split('.').pop()!.toLowerCase());
        const eb = SUBTITLE_EXT_PRIORITY.indexOf(b.split('.').pop()!.toLowerCase());
        if (ea !== eb) return ea - eb;
        return a.length - b.length;
    });
    return subs[0];
}

// Extract a single subtitle file (and its format) from a zip archive. Used for
// providers that deliver zipped subtitles (SubSource).
function extractSubtitleFromZip(buffer: Buffer, season?: string, episode?: string): { buffer: Buffer; format: string } | null {
    let entries: Record<string, Uint8Array>;
    try {
        entries = unzipSync(new Uint8Array(buffer));
    } catch (e: any) {
        console.warn('[zip] unzip failed:', e.message);
        return null;
    }
    const names = Object.keys(entries).filter(name => !name.endsWith('/'));
    const chosen = pickZipSubtitleEntry(names, season, episode);
    if (!chosen) {
        console.warn(season && episode
            ? `[zip] no entry for S${season}E${episode} in archive (${names.length} files)`
            : '[zip] no subtitle file in archive');
        return null;
    }
    console.log(`[zip] picked "${chosen}" of ${names.length}`);
    const ext = chosen.split('.').pop()?.toLowerCase() || 'srt';
    return { buffer: Buffer.from(entries[chosen]), format: ext };
}

async function fetchSubtitleContent(
    url: string,
    sourceFormat = 'srt',
    languageCode: string | null = null,
    options: SubtitleFetchOptions = {}
): Promise<string | null> {
    if (!isSafeSubtitleUrl(url)) {
        console.error(`[content] rejected unsafe URL: ${url}`);
        return null;
    }

    try {
        const response = await fetch(url, {
            headers: options.headers,
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error(`fetch responded with ${response.status}`);

        const arrayBuffer = await response.arrayBuffer();
        let buffer: Buffer = Buffer.from(arrayBuffer);

        // Some providers deliver zipped subtitles; extract the right file before decoding.
        if (isZipBuffer(buffer)) {
            const extracted = extractSubtitleFromZip(buffer, options.season, options.episode);
            if (!extracted) return null;
            buffer = extracted.buffer;
            sourceFormat = extracted.format;
        }

        let subtitleText = await decodeSubtitleBuffer(buffer, languageCode);
        if (!subtitleText) {
            console.warn(`[content] decode/validation failed (wrong language or encoding)`);
            // Empty content can use a different release. Keep network failures
            // distinct so a rate limit does not trigger another download.
            return '';
        }

        if (sourceFormat.toLowerCase() !== 'srt') {
            const convertedSrt = SubtitleConverter.convert(subtitleText, sourceFormat);
            if (convertedSrt) {
                subtitleText = convertedSrt;
            } else {
                console.warn(`[content] converter returned empty for ${sourceFormat}; using as-is`);
            }
        }

        return subtitleText;
    } catch (error: any) {
        console.warn(`[content] fetch failed (${url}): ${error.message}`);
        return null;
    }
}

// Build download-time options (auth header + zip episode hint) from a provider
// subtitle's metadata. Returns an empty object for the key-less default sources.
function subtitleFetchOptions(meta: { apiKey?: string; season?: string; episode?: string }): SubtitleFetchOptions {
    const options: SubtitleFetchOptions = {};
    if (meta.apiKey) options.headers = { 'X-API-Key': meta.apiKey };
    if (meta.season) options.season = meta.season;
    if (meta.episode) options.episode = meta.episode;
    return options;
}

// Formats an array of subtitle objects back into SRT text
function formatSrt(subtitleArray: SRTLine[]): string | null {
    if (!Array.isArray(subtitleArray)) {
        console.error("Invalid input to formatSrt: not an array.");
        return null;
    }
    try {
        // mergeSubtitlesByTime already emits sequential IDs in display order.
        return new SRTParser2().toSrt(subtitleArray);
    } catch (error: any) {
        console.error('Error formatting SRT:', error.message);
        console.error('Problematic data for formatSrt:', JSON.stringify(subtitleArray.slice(0, 5)));
        return null;
    }
}

// Parses SRT text into an array of objects
function parseSrt(srtText: string): SRTLine[] | null {
    if (!srtText) return null;
    try {
        // The parser trims each cue and normalizes BOM and line endings.
        // Some releases start with blank placeholders for untranslated dialogue.
        const subtitles = new SRTParser2().fromSrt(srtText).filter(cue =>
            cue.text && cue.endSeconds > cue.startSeconds &&
            !/opensubtitles\.(?:org|com)|osdb\.link/i.test(cue.text)
        );
        // A track containing only annotations would silently yield a monolingual merge.
        return subtitles.some(cue => sanitizeSubtitleText(cue.text)) ? subtitles : null;
    } catch (error: any) {
        console.error('Error parsing SRT:', error.message);
        return null;
    }
}

function getManifest(c: Context, addonName: string): Manifest {
    const base = publicBaseUrl(c);
    const signature = previewLabel(c) ? undefined : getEnvVar(c, 'STREMIO_ADDONS_SIGNATURE')?.trim();
    return {
        id: 'com.serhat.strelingo',
        version: '0.3.1',
        name: addonName,
        description: 'Provides dual subtitles (main + translation) from OpenSubtitles for language learning.',
        githubUrl: 'https://github.com/Serkali-sudo/strelingo-addon',
        resources: ['subtitles'],
        subtitleExtra: ['videoHash', 'videoSize', 'filename'],
        types: ['movie', 'series'],
        idPrefixes: ['tt', 'kitsu'],
        logo: `${base}/strelingo_icon.jpg`,
        background: `${base}/strelingo_back.jpg`,
        catalogs: [],
        behaviorHints: {
            configurable: true,
            configurationRequired: true
        },
        ...(signature && { stremioAddonsConfig: { issuer: 'https://stremio-addons.net', signature } }),
        config: [
            {
                key: 'mainLang',
                type: 'select',
                title: 'Main Language (Audio Language)',
                options: languageOptions,
                required: true,
                default: 'English [eng]'
            },
            {
                key: 'transLang',
                type: 'select',
                title: 'Translation Language (Your Language)',
                options: languageOptions,
                required: true,
                default: 'English [eng]'
            },
            ...subtitleOutputConfig,
            // Optional, API-key subtitle providers. All optional — leave a field
            // blank to keep that provider disabled. The two sources above are the
            // built-in defaults and are unaffected by these.
            {
                key: OPTIONAL_PROVIDERS.wyzie.key,
                type: 'password',
                title: OPTIONAL_PROVIDERS.wyzie.title,
                description: OPTIONAL_PROVIDERS.wyzie.help,
                section: 'Optional Providers (API key required)',
                link: { label: 'Get key', url: OPTIONAL_PROVIDERS.wyzie.getKeyUrl }
            },
            {
                key: OPTIONAL_PROVIDERS.wyzie.sourcesKey,
                type: 'multiselect',
                title: OPTIONAL_PROVIDERS.wyzie.sourcesTitle,
                description: OPTIONAL_PROVIDERS.wyzie.sourcesHelp,
                options: WYZIE_SOURCES.map(s => ({ ...s }))
            },
            {
                key: OPTIONAL_PROVIDERS.subsource.key,
                type: 'password',
                title: OPTIONAL_PROVIDERS.subsource.title,
                description: OPTIONAL_PROVIDERS.subsource.help,
                link: { label: 'Get key', url: OPTIONAL_PROVIDERS.subsource.getKeyUrl }
            },
            {
                key: OPTIONAL_PROVIDERS.mode.key,
                type: 'select',
                title: OPTIONAL_PROVIDERS.mode.title,
                options: [...OPTIONAL_PROVIDERS.mode.options],
                description: OPTIONAL_PROVIDERS.mode.help,
                default: OPTIONAL_PROVIDERS.mode.options[0]
            }
        ]
    };
}

// Stremio's manifest config schema only knows text/number/password/checkbox/select.
// Map our custom multiselect/color to text and drop the page-only `description`/`section`
// fields so the served manifest.json stays valid; the /configure HTML page renders
// the full rich config separately.
function toStremioSafeConfig(config?: Manifest['config']): Manifest['config'] {
    if (!config) return config;
    return config.map(item => {
        const { description, section, link, min, max, step, ...rest } = item as any;
        const safe: any = { ...rest };
        if (safe.type === 'multiselect') {
            safe.type = 'text';
            delete safe.options;
        } else if (safe.type === 'color') {
            safe.type = 'text';
        } else if (Array.isArray(safe.options)) {
            safe.options = safe.options.map((o: any) => (typeof o === 'string' ? o : o.value));
        }
        return safe;
    });
}

const app = new Hono();

app.use('*', cors());
// Workers Cache omits the host by default. The preview badge, manifest
// name and absolute download URLs depend on the incoming host.
app.use('*', async (c, next) => {
    c.header('Vary', 'Host');
    await next();
});

// Legacy Cloudflare previews prefix the Worker name with a branch or version.
function previewLabel(c: Context): string | undefined {
    const host = new URL(c.req.url).hostname;
    const worker = (getEnvVar(c, 'WORKER_NAME') || 'strelingo-addon').toLowerCase();
    const name = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/.exec(host)?.[1];
    if (!name?.endsWith('-' + worker)) return;
    return name.slice(0, -(worker.length + 1)) || undefined;
}

// A reverse proxy can expose a different origin and strip a path prefix.
// Legacy previews inherit production variables but must keep their own links.
function publicBaseUrl(c: Context): string {
    const external = getEnvVar(c, 'EXTERNAL_URL')?.trim();
    if (!external || previewLabel(c)) return new URL(c.req.url).origin;
    const url = new URL(external);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('EXTERNAL_URL must be an HTTP(S) base URL without credentials, query or fragment');
    }
    return url.origin + url.pathname.replace(/\/+$/, '');
}

// Wrangler serves these two files as static assets. Node and Vercel use
// the same public paths and read only the packaged images.
for (const file of ['strelingo_icon.jpg', 'strelingo_back.jpg']) {
    app.get('/' + file, async (c) => {
        const image = await fs.readFile(path.join(process.cwd(), 'assets', file));
        return c.body(new Uint8Array(image), 200, {
            'Content-Type': 'image/jpeg',
            'Cache-Control': 'public, max-age=86400'
        });
    });
}

function stremioManifest(c: Context): Manifest {
    const label = previewLabel(c);
    const name = getEnvVar(c, 'ADDON_NAME') || 'Strelingo - Dual Language Subtitles';
    return getManifest(c, label ? `[Preview · ${label}] ${name}` : name);
}

// Manifest route handlers
app.get('/manifest.json', (c) => {
    const manifest = stremioManifest(c);
    manifest.config = toStremioSafeConfig(manifest.config);
    return c.json(manifest);
});

app.get('/:config/manifest.json', (c) => {
    const configParam = c.req.param('config');
    const manifest = stremioManifest(c);

    let configObj: any = {};
    if (configParam) {
        try {
            configObj = JSON.parse(decodeURIComponent(configParam));
        } catch (e) {
            console.error("Failed to parse config from manifest URL:", e);
        }
    }

    if (manifest.config) {
        manifest.config = manifest.config.map(item => {
            if (configObj[item.key]) {
                return {
                    ...item,
                    default: configObj[item.key]
                };
            }
            return item;
        });
    }

    if (manifest.behaviorHints) {
        manifest.behaviorHints.configurationRequired = false;
    }

    const mainLangCode = parseLangCode(configObj.mainLang)?.toUpperCase() || '';
    const transLangCode = parseLangCode(configObj.transLang)?.toUpperCase() || '';
    if (mainLangCode && transLangCode) {
        manifest.name = `${manifest.name} (${mainLangCode}+${transLangCode})`;
    }

    manifest.config = toStremioSafeConfig(manifest.config);
    return c.json(manifest);
});

// The translation-language default used to be picked server-side from the
// Accept-Language request header, which made these HTML responses vary per
// visitor and therefore unsafe to cache at the edge (one visitor's detected
// language would get served to everyone else hitting the same cached URL).
// Detection now happens client-side instead (landingTemplate embeds
// browserLanguageMap and matches it against navigator.languages), so the
// rendered HTML is identical for everyone and safe for the "cache" setting
// in wrangler.jsonc to cache normally.

app.get('/', (c) => c.redirect(`${publicBaseUrl(c)}/configure`));

function configurationPage(c: Context, manifest: Manifest) {
    return c.html(landingTemplate(manifest, {
        browserLangMap: browserLanguageMap,
        preview: previewLabel(c),
        publicBaseUrl: publicBaseUrl(c)
    }));
}

app.get('/configure', (c) => {
    const addonName = getEnvVar(c, 'ADDON_NAME') || 'Strelingo - Dual Language Subtitles';
    const manifest = getManifest(c, addonName);
    if (manifest.config) {
        manifest.config = manifest.config.map(item => {
            if (item.key === 'transLang') {
                return { ...item, browserDetect: true };
            }
            return item;
        });
    }
    return configurationPage(c, manifest);
});

app.get('/:config/configure', (c) => {
    const configParam = c.req.param('config');
    const addonName = getEnvVar(c, 'ADDON_NAME') || 'Strelingo - Dual Language Subtitles';
    const manifest = getManifest(c, addonName);

    let configObj: any = {};
    if (configParam) {
        try {
            configObj = JSON.parse(decodeURIComponent(configParam));
        } catch (e) {
            console.error("Failed to parse config from configure URL:", e);
        }
    }

    if (manifest.config) {
        manifest.config = manifest.config.map(item => {
            if (configObj[item.key]) {
                return {
                    ...item,
                    default: configObj[item.key]
                };
            }
            // No explicit transLang in the URL config — let the client detect it.
            if (item.key === 'transLang') {
                return { ...item, browserDetect: true };
            }
            return item;
        });
    }

    const mainLangCode = parseLangCode(configObj.mainLang)?.toUpperCase() || '';
    const transLangCode = parseLangCode(configObj.transLang)?.toUpperCase() || '';
    if (mainLangCode && transLangCode) {
        manifest.name = `${manifest.name} (${mainLangCode}+${transLangCode})`;
    }

    return configurationPage(c, manifest);
});

app.get('/:config', (c) => {
    const configParam = c.req.param('config');
    if (configParam.endsWith('.json') || configParam === 'configure' || configParam === 'subtitles') {
        return c.notFound();
    }
    return c.redirect(`${publicBaseUrl(c)}/${encodeURIComponent(configParam)}/configure`);
});

app.get('/subtitles/:filename', async (c) => {
    const filename = c.req.param('filename');
    const localStorageDir = getEnvVar(c, 'LOCAL_STORAGE_DIR');
    if (!localStorageDir) {
        return c.text('Local storage is not configured', 400);
    }

    try {
        const filePath = path.join(localStorageDir, filename);
        const content = await fs.readFile(filePath);
        return c.body(content, 200, {
            'Content-Type': subtitleContentType(filename),
            'Access-Control-Allow-Origin': '*'
        });
    } catch (e) {
        return c.text('Subtitle not found', 404);
    }
});

const DAY_SECONDS = 86400;
const PAYLOAD_TTL_SECONDS = 30 * DAY_SECONDS;
const MAX_SIGNED_PAYLOAD_LENGTH = 4096;
const MAX_CHOICES = 4;
const SUPPORTED_SUBTITLE_FORMATS = new Set(['srt', 'sub', 'vtt', 'ssa', 'ass', 'sbv', 'smi', 'lrc', 'dfxp', 'ttml']);

function encodeBase64UrlSafe(str: string): string {
    return Buffer.from(str, 'utf-8').toString('base64url');
}

function decodeBase64UrlSafe(safeBase64: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(safeBase64)) {
        throw new Error('Invalid base64url payload');
    }
    return Buffer.from(safeBase64, 'base64url').toString('utf-8');
}

function encodeBytesBase64Url(bytes: ArrayBuffer): string {
    return Buffer.from(bytes).toString('base64url');
}

function getPayloadSigningSecret(c: any): string | undefined {
    return getEnvVar(c, 'SUBTITLE_PAYLOAD_SECRET')
        || getEnvVar(c, 'BLOB_READ_WRITE_TOKEN')
        || getEnvVar(c, 'S3_SECRET_ACCESS_KEY');
}

async function hmacSha256Base64Url(secret: string, data: string): Promise<string> {
    const key = await globalThis.crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const signature = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
    return encodeBytesBase64Url(signature);
}

function timingSafeEqualString(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

async function createSignedSubtitlePayload(c: any, exp: number, payload: Omit<LazySubtitlePayload, 'v' | 'exp'>): Promise<string | null> {
    const secret = getPayloadSigningSecret(c);
    if (!secret || secret.length < 16) {
        console.warn('No sufficiently strong subtitle payload signing secret configured. Set SUBTITLE_PAYLOAD_SECRET to enable lazy subtitle serving.');
        return null;
    }

    const fullPayload: LazySubtitlePayload = {
        v: 1,
        exp,
        ...payload
    };
    try {
        validateLazySubtitlePayload(fullPayload);
    } catch (e: any) {
        console.warn(`Refusing to sign unsafe subtitle payload: ${e.message}`);
        return null;
    }

    let encodedPayload = encodeBase64UrlSafe(JSON.stringify(fullPayload));
    // The separator and base64url SHA-256 signature use 44 characters.
    if (encodedPayload.length + 44 > MAX_SIGNED_PAYLOAD_LENGTH) {
        delete fullPayload.mainReserve;
        delete fullPayload.transReserve;
        encodedPayload = encodeBase64UrlSafe(JSON.stringify(fullPayload));
        if (encodedPayload.length + 44 > MAX_SIGNED_PAYLOAD_LENGTH) return null;
    }
    const signature = await hmacSha256Base64Url(secret, encodedPayload);
    return `${encodedPayload}.${signature}`;
}

async function verifySignedSubtitlePayload(c: any, token: string): Promise<LazySubtitlePayload> {
    if (!token || token.length > MAX_SIGNED_PAYLOAD_LENGTH) {
        throw Object.assign(new Error('Invalid subtitle payload'), { status: 400 });
    }

    const [encodedPayload, signature, extra] = token.split('.');
    if (!encodedPayload || !signature || extra || !/^[A-Za-z0-9_-]+$/.test(signature)) {
        throw Object.assign(new Error('Invalid signed subtitle payload'), { status: 400 });
    }

    const secret = getPayloadSigningSecret(c);
    if (!secret || secret.length < 16) {
        throw Object.assign(new Error('Subtitle payload signing is not configured'), { status: 403 });
    }

    const expectedSignature = await hmacSha256Base64Url(secret, encodedPayload);
    if (!timingSafeEqualString(signature, expectedSignature)) {
        throw Object.assign(new Error('Invalid subtitle payload signature'), { status: 403 });
    }

    const decodedStr = decodeBase64UrlSafe(encodedPayload);
    if (decodedStr.length > MAX_SIGNED_PAYLOAD_LENGTH) {
        throw Object.assign(new Error('Subtitle payload is too large'), { status: 400 });
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(decodedStr);
    } catch {
        throw Object.assign(new Error('Invalid subtitle payload JSON'), { status: 400 });
    }

    return validateLazySubtitlePayload(parsed);
}

function validateLazySubtitlePayload(payload: any): LazySubtitlePayload {
    const now = Math.floor(Date.now() / 1000);
    if (!payload || payload.v !== 1 || typeof payload.exp !== 'number' || payload.exp <= now) {
        throw Object.assign(new Error('Expired or invalid subtitle payload'), { status: 403 });
    }

    const mainFormat = normalizeSubtitleFormat(payload.mainFormat);
    const transFormat = normalizeSubtitleFormat(payload.transFormat);
    const mainLang = normalizeSubtitleLang(payload.mainLang);
    const transLang = normalizeSubtitleLang(payload.transLang);
    const mainUrl = normalizeSubtitleUrl(payload.mainUrl);
    const transUrl = normalizeSubtitleUrl(payload.transUrl);
    const storageFileName = payload.storageFileName === undefined
        ? undefined
        : normalizeStorageFileName(payload.storageFileName);
    const s3Key = payload.s3Key === undefined
        ? undefined
        : normalizeStorageKey(payload.s3Key);
    const mainApiKey = payload.mainApiKey === undefined ? undefined : normalizeProviderApiKey(payload.mainApiKey);
    const transApiKey = payload.transApiKey === undefined ? undefined : normalizeProviderApiKey(payload.transApiKey);
    const season = payload.season === undefined ? undefined : normalizeSeasonEpisode(payload.season);
    const episode = payload.episode === undefined ? undefined : normalizeSeasonEpisode(payload.episode);

    return {
        v: 1,
        exp: payload.exp,
        mainUrl,
        mainFormat,
        mainLang,
        transUrl,
        transFormat,
        transLang,
        mainReserve: payload.mainReserve === undefined ? undefined : normalizeSubtitleUrl(payload.mainReserve),
        transReserve: payload.transReserve === undefined ? undefined : normalizeSubtitleUrl(payload.transReserve),
        outputOptions: payload.outputOptions === undefined ? undefined : getSubtitleOutputOptions(payload.outputOptions),
        storageFileName,
        s3Key,
        mainApiKey,
        transApiKey,
        season,
        episode
    };
}

function normalizeProviderApiKey(key: unknown): string {
    const value = String(key || '').trim();
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(value)) {
        throw Object.assign(new Error('Invalid provider API key in payload'), { status: 400 });
    }
    return value;
}

function normalizeSeasonEpisode(value: unknown): string {
    const str = String(value || '').trim();
    if (!/^\d{1,4}$/.test(str)) {
        throw Object.assign(new Error('Invalid season/episode in payload'), { status: 400 });
    }
    return str;
}

function normalizeSubtitleFormat(format: unknown): string {
    const value = String(format || 'srt').toLowerCase().trim();
    if (!SUPPORTED_SUBTITLE_FORMATS.has(value)) {
        throw Object.assign(new Error('Unsupported subtitle format'), { status: 400 });
    }
    return value;
}

function normalizeSubtitleLang(lang: unknown): string {
    const value = String(lang || 'eng').toLowerCase().trim();
    if (!/^[a-z0-9_-]{2,12}$/.test(value)) {
        throw Object.assign(new Error('Invalid subtitle language'), { status: 400 });
    }
    return value;
}

function normalizeSubtitleUrl(url: unknown): string {
    const value = String(url || '').trim();
    if (!isSafeSubtitleUrl(value)) {
        throw Object.assign(new Error('Unsafe subtitle URL'), { status: 400 });
    }
    return value;
}

function normalizeStorageFileName(fileName: unknown): string {
    const value = String(fileName || '').trim();
    if (!/^[A-Za-z0-9._-]+\.(?:srt|ass)$/.test(value)) {
        throw Object.assign(new Error('Invalid storage filename'), { status: 400 });
    }
    return value;
}

function normalizeStorageKey(key: unknown): string {
    const value = String(key || '').trim();
    if (!/^[A-Za-z0-9._/-]+\.(?:srt|ass)$/.test(value) || value.includes('..') || value.startsWith('/') || value.endsWith('/')) {
        throw Object.assign(new Error('Invalid storage key'), { status: 400 });
    }
    return value;
}

function isSafeSubtitleUrl(urlString: string): boolean {
    if (typeof urlString !== 'string' || !urlString || urlString.length > 2048) return false;

    let parsed: URL;
    try {
        parsed = new URL(urlString);
    } catch {
        return false;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;

    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    if (isBlockedIpv4Host(host) || isBlockedIpv6Host(host)) return false;

    return true;
}

function isBlockedIpv4Host(host: string): boolean {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return false;

    const parts = match.slice(1).map(Number);
    if (parts.some(part => part < 0 || part > 255)) return true;

    const [a, b] = parts;
    return a === 0
        || a === 10
        || a === 127
        || (a === 100 && b >= 64 && b <= 127)
        || (a === 169 && b === 254)
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || a >= 224;
}

function isBlockedIpv6Host(host: string): boolean {
    if (!host.includes(':')) return false;
    const normalized = host.replace(/^\[|\]$/g, '').toLowerCase();
    return normalized === '::'
        || normalized === '::1'
        || normalized.startsWith('fc')
        || normalized.startsWith('fd')
        || normalized.startsWith('fe80:')
        || normalized.startsWith('0:');
}

function buildSubtitleFileName(
    type: string,
    imdbId: string,
    season: string | undefined,
    episode: string | undefined,
    mainLang: string | undefined,
    transLang: string | undefined,
    version: string,
    outputOptions: SubtitleOutputOptions
): string {
    const safeMainLang = mainLang || 'eng';
    const safeTransLang = transLang || 'eng';
    const extension = subtitleFileExtension(outputOptions);
    return type === 'series' && season && episode
        ? `${imdbId}_S${season}E${episode}_${safeMainLang}_${safeTransLang}_v${version}${extension}`
        : `${imdbId}_${safeMainLang}_${safeTransLang}_v${version}${extension}`;
}

function buildSubtitleStoragePath(
    type: string,
    imdbId: string,
    season: string | undefined,
    episode: string | undefined,
    mainLang: string | undefined,
    transLang: string | undefined,
    version: string,
    outputOptions: SubtitleOutputOptions
): string {
    const safeMainLang = mainLang || 'eng';
    const safeTransLang = transLang || 'eng';
    const extension = subtitleFileExtension(outputOptions);
    return type === 'series' && season && episode
        ? `${imdbId}/S${season}E${episode}_${safeMainLang}_${safeTransLang}_v${version}${extension}`
        : `${imdbId}/${safeMainLang}_${safeTransLang}_v${version}${extension}`;
}

function buildS3SubtitleKey(prefix: string, filePath: string): string {
    const normalizedPrefix = prefix
        .trim()
        .replace(/^\/+|\/+$/g, '');

    return normalizedPrefix ? `${normalizedPrefix}/${filePath}` : filePath;
}

function getS3StorageConfig(c: any): S3StorageConfig | null {
    const bucket = getEnvVar(c, 'S3_BUCKET');
    const accessKeyId = getEnvVar(c, 'S3_ACCESS_KEY_ID');
    const secretAccessKey = getEnvVar(c, 'S3_SECRET_ACCESS_KEY');
    const publicBaseUrl = getEnvVar(c, 'S3_PUBLIC_BASE_URL');

    if (!bucket || !accessKeyId || !secretAccessKey || !publicBaseUrl) {
        return null;
    }

    const endpoint = getEnvVar(c, 'S3_ENDPOINT');
    const region = getEnvVar(c, 'S3_REGION') || 'auto';
    const forcePathStyle = getEnvVar(c, 'S3_FORCE_PATH_STYLE') !== 'false';
    const prefix = getEnvVar(c, 'S3_PREFIX') || '';

    return {
        client: new S3Client({
            region,
            endpoint,
            forcePathStyle,
            credentials: {
                accessKeyId,
                secretAccessKey
            }
        }),
        bucket,
        publicBaseUrl: publicBaseUrl.replace(/\/+$/g, ''),
        prefix
    };
}

function getS3PublicSubtitleUrl(config: S3StorageConfig, key: string): string {
    return `${config.publicBaseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

async function getExistingVercelBlobUrl(pathname: string, token?: string): Promise<string | null> {
    try {
        const blob = await head(pathname, { token });
        return blob?.url || null;
    } catch {
        return null;
    }
}

async function getExistingS3SubtitleUrl(config: S3StorageConfig, key: string): Promise<string | null> {
    try {
        await config.client.send(new HeadObjectCommand({
            Bucket: config.bucket,
            Key: key
        }));
        return getS3PublicSubtitleUrl(config, key);
    } catch {
        return null;
    }
}

async function putS3Subtitle(config: S3StorageConfig, key: string, content: string): Promise<string | null> {
    try {
        await config.client.send(new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: content,
            ContentType: subtitleContentType(key),
            CacheControl: 'public, max-age=3600',
            IfNoneMatch: '*'
        }));
        return getS3PublicSubtitleUrl(config, key);
    } catch {
        return await getExistingS3SubtitleUrl(config, key);
    }
}

async function getExistingLocalSubtitleUrl(localStorageDir: string, fileName: string, externalUrl: string): Promise<string | null> {
    try {
        const filePath = path.join(localStorageDir, fileName);
        await fs.access(filePath);
        return `${externalUrl}/subtitles/${fileName}`;
    } catch {
        return null;
    }
}

async function findExistingStoredSubtitleUrl(
    c: any,
    fileName: string,
    s3Key: string
): Promise<{ url: string; suffix: string } | null> {
    const skipVercelBlob = getEnvVar(c, 'SKIP_VERCEL_BLOB') === 'true';
    if (!skipVercelBlob) {
        const existingBlobUrl = await getExistingVercelBlobUrl(fileName, c.env?.BLOB_READ_WRITE_TOKEN);
        if (existingBlobUrl) return { url: existingBlobUrl, suffix: '-vercel' };
    }

    const s3Storage = getS3StorageConfig(c);
    if (s3Storage) {
        const existingS3Url = await getExistingS3SubtitleUrl(s3Storage, s3Key);
        if (existingS3Url) return { url: existingS3Url, suffix: '-s3' };
    }

    const localStorageDir = getEnvVar(c, 'LOCAL_STORAGE_DIR');
    if (localStorageDir) {
        const externalUrl = publicBaseUrl(c);
        const existingLocalUrl = await getExistingLocalSubtitleUrl(localStorageDir, fileName, externalUrl);
        if (existingLocalUrl) return { url: existingLocalUrl, suffix: '-local' };
    }

    return null;
}

async function storeMergedSubtitle(
    c: any,
    fileName: string,
    s3Key: string,
    subtitleContent: string
): Promise<{ url: string; suffix: string } | null> {
    const skipVercelBlob = getEnvVar(c, 'SKIP_VERCEL_BLOB') === 'true';
    if (!skipVercelBlob) {
        try {
            const { url } = await put(
                fileName,
                subtitleContent,
                {
                    token: c.env?.BLOB_READ_WRITE_TOKEN,
                    access: 'public',
                    addRandomSuffix: false,
                    contentType: subtitleContentType(fileName)
                }
            );
            return { url, suffix: '-vercel' };
        } catch {
            const existingBlobUrl = await getExistingVercelBlobUrl(fileName, c.env?.BLOB_READ_WRITE_TOKEN);
            if (existingBlobUrl) return { url: existingBlobUrl, suffix: '-vercel' };
        }
    }

    const s3Storage = getS3StorageConfig(c);
    if (s3Storage) {
        const s3Url = await putS3Subtitle(s3Storage, s3Key, subtitleContent);
        if (s3Url) return { url: s3Url, suffix: '-s3' };
    }

    const localStorageDir = getEnvVar(c, 'LOCAL_STORAGE_DIR');
    if (localStorageDir) {
        const externalUrl = publicBaseUrl(c);
        try {
            await fs.mkdir(localStorageDir, { recursive: true });

            const localFilePath = path.join(localStorageDir, fileName);
            await fs.writeFile(localFilePath, subtitleContent, { encoding: 'utf-8', flag: 'wx' });

            return { url: `${externalUrl}/subtitles/${fileName}`, suffix: '-local' };
        } catch {
            const existingLocalUrl = await getExistingLocalSubtitleUrl(localStorageDir, fileName, externalUrl);
            if (existingLocalUrl) return { url: existingLocalUrl, suffix: '-local' };
        }
    }

    return null;
}

function formatMergedSubtitle(cues: SRTLine[], options: SubtitleOutputOptions): string | null {
    return options.subtitleFormat === 'ass' ? formatAss(cues, options) : formatSrt(cues);
}

// Never forward provider credentials to a reserve. Prefer a release outside
// the four advertised choices, preserving the source order for the primary.
function reserveUrl(chosen: SubtitleInfo, choices: SubtitleInfo[], visible: number): string | undefined {
    if (chosen.provider || chosen.apiKey || chosen.lang === 'jpn' || chosen.format !== 'srt') return;
    const usable = (other: SubtitleInfo) => other.url !== chosen.url && other.lang === chosen.lang &&
        !other.provider && !other.apiKey && other.format === 'srt' && other.url.length <= 256;
    const spare = choices.find((other, index) => index >= visible && usable(other));
    return (spare ?? choices.find(usable))?.url;
}

type PairSources = Pick<LazySubtitlePayload, 'mainLang' | 'transLang' | 'mainReserve' | 'transReserve'>;

async function mergePair(main: SRTLine[] | null, trans: SRTLine[] | null, sources: PairSources): Promise<SRTLine[]> {
    // Compare before alignment. One cold merge can try at most one additional file.
    async function replacement(url: string, lang: string, reference: SRTLine[]) {
        const text = await fetchSubtitleContent(url, 'srt', lang);
        const candidate = text && parseSrt(text);
        return candidate && fitsDuration(candidate, reference) ? candidate : null;
    }
    if (sources.mainReserve && trans && (!main || isPartial(main, trans))) {
        main = await replacement(sources.mainReserve, sources.mainLang, trans) ?? main;
    } else if (sources.transReserve && main && (!trans || isPartial(trans, main))) {
        trans = await replacement(sources.transReserve, sources.transLang, main) ?? trans;
    }
    return main && trans ? mergeSubtitlesByTime(main, trans) : [];
}

async function buildMergedSubtitle(params: LazySubtitlePayload): Promise<string> {
    const mainOptions = subtitleFetchOptions({ apiKey: params.mainApiKey, season: params.season, episode: params.episode });
    const transOptions = subtitleFetchOptions({ apiKey: params.transApiKey, season: params.season, episode: params.episode });

    const mainSubContent = await fetchSubtitleContent(params.mainUrl, params.mainFormat, params.mainLang, mainOptions);
    if (mainSubContent === null) throw new Error("Failed to fetch main subtitle");

    const mainParsed = parseSrt(mainSubContent);
    if (!mainParsed && !params.mainReserve) throw new Error("Failed to parse main subtitle");

    const transSubContent = await fetchSubtitleContent(params.transUrl, params.transFormat, params.transLang, transOptions);
    if (transSubContent === null) throw new Error("Failed to fetch translation subtitle");

    const transParsed = parseSrt(transSubContent);
    if (!transParsed && !params.transReserve) throw new Error("Failed to parse translation subtitle");

    console.log('[serve] merging subtitles');

    const mergedParsed = await mergePair(mainParsed, transParsed, params);
    if (!mergedParsed || mergedParsed.length === 0) throw new Error("Failed to merge subtitles");

    const subtitleContent = formatMergedSubtitle(mergedParsed, getSubtitleOutputOptions(params.outputOptions));
    if (!subtitleContent) throw new Error("Failed to format merged subtitles");

    return subtitleContent;
}

function emptySearch(c: Context) {
    return c.json({ subtitles: [], cacheMaxAge: 60 }, 200, { 'Cache-Control': 'public, max-age=60, must-revalidate' });
}

// A 200 with an empty list would replace the last good response on refresh.
// A 503 lets Workers Cache apply stale-if-error if a good response exists.
function unavailableSearch(c: Context) {
    return c.json({ subtitles: [], cacheMaxAge: 0 }, 503, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
}

async function handleSubtitlesRequest(c: any) {
    const configParam = c.req.param('config');
    const type = c.req.param('type');

    const id = stripJsonExtension(c.req.param('idAndMaybeJson') || c.req.param('id'));
    const extraParam = stripJsonExtension(c.req.param('extraAndMaybeJson') || c.req.param('extra'));

    let configObj: any = {};
    if (configParam) {
        try {
            configObj = JSON.parse(decodeURIComponent(configParam));
        } catch (e) {
            console.error("[request] failed to parse config:", e);
        }
    }

    const outputOptions = getSubtitleOutputOptions(configObj);
    // Only negotiate (and split cache entries by) language when the user
    // hasn't explicitly chosen a translation language.
    if (!configObj.transLang) c.header('Vary', 'Accept-Language', { append: true });
    const mainLang = parseLangCode(configObj.mainLang || 'English [eng]');
    const transLang = configObj.transLang
        ? parseLangCode(configObj.transLang)
        : extractBrowserLanguageFromHeader(c.req.header('accept-language'));

    console.log(`[request] ${type} ${id} — main=${mainLang}, trans=${transLang}`);

    if (mainLang === transLang) {
        console.log(`[request] aborted: main and translation language are the same (${mainLang})`);
        return c.json({ subtitles: [], cacheMaxAge: 3600 }, 200, { 'Cache-Control': 'public, max-age=3600' });
    }

    let imdbId = id;
    let season: string | undefined;
    let episode: string | undefined;
    let butaId: string | undefined;

    if (id.startsWith('kitsu:')) {
        const resolved = resolveKitsuId(id);
        if (!resolved) {
            console.log(`[request] could not resolve Kitsu id ${id}`);
            return emptySearch(c);
        }
        // buta-no-subs queries by the native Kitsu ID; OpenSubtitles needs the mapped IMDb ID.
        butaId = resolved.butaId;
        season = resolved.season;
        episode = resolved.episode;
        imdbId = resolved.imdbid ? `tt${resolved.imdbid}` : '';
        console.log(`[request] resolved ${id} -> imdb=${imdbId || 'none'} s=${season} e=${episode}`);
    } else if (imdbId.includes(':')) {
        const parts = imdbId.split(':');
        imdbId = parts[0];
        if (parts.length >= 3) {
            season = parts[1];
            episode = parts[2];
        }
    }

    if (!imdbId || !imdbId.startsWith('tt')) {
        console.log(`[request] no valid IMDb id (${id})`);
        return emptySearch(c);
    }

    const baseSearchParams: any = {
        imdbid: imdbId.replace('tt', '')
    };
    if (butaId) {
        baseSearchParams.butaId = butaId;
    }
    if (type === 'series' && season && episode) {
        baseSearchParams.season = season;
        baseSearchParams.episode = episode;
    }

    const videoParams: any = {};
    if (extraParam) {
        const pairs = extraParam.split('&');
        for (const pair of pairs) {
            const [key, value] = pair.split('=');
            if (key && value) {
                videoParams[key] = decodeURIComponent(value);
            }
        }
    }

    try {
        const needsJapanese = mainLang === 'jpn' || transLang === 'jpn';

        // Give fallback providers a chance even when the default lookup fails.
        const defaults = await fetchAllSubtitles(baseSearchParams, type, videoParams, needsJapanese);
        let allSubtitles = defaults ?? [];

        // Optional, API-key providers (Wyzie / SubSource). Query only the specific
        // languages passed in (so we never waste API credit on a language the
        // defaults already covered).
        const optionalCfg = parseOptionalProviderConfig(configObj);
        const optionalEnabled = hasAnyOptionalProvider(optionalCfg);
        const langNameOf = (code3: string) => languageMap[code3 as keyof typeof languageMap] || code3;
        const fetchProviderSubs = async (langCodes: string[]): Promise<ProviderSub[]> => {
            const uniqueCodes = [...new Set(langCodes.filter(Boolean))] as string[];
            if (!optionalEnabled || uniqueCodes.length === 0) return [];
            const langs = await resolveRequestedLangs(uniqueCodes, langNameOf);
            return fetchOptionalProviderSubtitles({ imdbId, type, season, episode, langs }, optionalCfg);
        };

        // Parallel mode: query providers for both languages up front and pool the
        // results with the defaults for the widest coverage.
        if (optionalEnabled && optionalCfg.mode === 'parallel') {
            const providerSubs = await fetchProviderSubs([mainLang, transLang].filter((l): l is string => Boolean(l)));
            if (providerSubs.length > 0) allSubtitles = allSubtitles.concat(providerSubs);
        }

        const movieFilename = type === 'movie' ? (videoParams.filename || '') : undefined;
        let mainSubInfoList = filterSubtitlesByLanguage(allSubtitles, mainLang || 'eng', movieFilename);
        let transSubInfoList = filterSubtitlesByLanguage(allSubtitles, transLang || 'eng', movieFilename);

        // Fallback mode: query providers ONLY for the language(s) the defaults are
        // missing — e.g. if English is already covered but Turkish isn't, ask the
        // providers for Turkish only.
        if (optionalEnabled && optionalCfg.mode === 'fallback') {
            const missingLangs: string[] = [];
            if ((mainSubInfoList?.length ?? 0) === 0 && mainLang) missingLangs.push(mainLang);
            if ((transSubInfoList?.length ?? 0) === 0 && transLang) missingLangs.push(transLang);

            if (missingLangs.length > 0) {
                console.log(`[optional] fallback — querying providers for missing: ${missingLangs.join(', ')}`);
                const providerSubs = await fetchProviderSubs(missingLangs);
                if (providerSubs.length > 0) {
                    allSubtitles = allSubtitles.concat(providerSubs);
                    mainSubInfoList = filterSubtitlesByLanguage(allSubtitles, mainLang || 'eng', movieFilename);
                    transSubInfoList = filterSubtitlesByLanguage(allSubtitles, transLang || 'eng', movieFilename);
                }
            }
        }

        console.log(`[filter] main ${mainLang}: ${mainSubInfoList?.length ?? 0}, trans ${transLang}: ${transSubInfoList?.length ?? 0}`);

        if (!mainSubInfoList?.length || !transSubInfoList?.length) {
            console.log('[result] missing one or both subtitle languages');
            return defaults === null ? unavailableSearch(c) : emptySearch(c);
        }

        // A deliberately split video can legitimately end much earlier.
        const allowReserves = movieFilename !== undefined && !discNumber(movieFilename);

        const directServingEnabled = getEnvVar(c, 'ENABLE_DIRECT_SERVING') === 'true';
        const storageLazyRequested = getEnvVar(c, 'ENABLE_STORAGE_LAZY_SERVING') === 'true';
        const hasPayloadSigningSecret = Boolean(getPayloadSigningSecret(c));
        const storageLazyServingEnabled = !directServingEnabled && storageLazyRequested && hasPayloadSigningSecret;
        const lazyServingEnabled = (directServingEnabled || storageLazyServingEnabled) && hasPayloadSigningSecret;
        if ((directServingEnabled || storageLazyRequested) && !hasPayloadSigningSecret) {
            console.warn('[serve] lazy serving enabled but SUBTITLE_PAYLOAD_SECRET is not set');
        }
        let selectedMainSubInfo: SubtitleInfo | null = null;
        let mainParsed: SRTLine[] | null = null;

        if (lazyServingEnabled) {
            selectedMainSubInfo = mainSubInfoList[0];
        } else {
            for (const mainSubInfo of mainSubInfoList) {
                const mainSubContent = await fetchSubtitleContent(mainSubInfo.url, mainSubInfo.format, mainSubInfo.lang, subtitleFetchOptions(mainSubInfo));
                if (!mainSubContent) continue;

                const parsed = parseSrt(mainSubContent);
                if (!parsed) continue;

                mainParsed = parsed;
                selectedMainSubInfo = mainSubInfo;
                break;
            }
        }

        if (!selectedMainSubInfo || (!lazyServingEnabled && !mainParsed)) {
            console.log('[result] no usable main subtitle — returning empty');
            return emptySearch(c);
        }

        console.log(`[main] selected ${selectedMainSubInfo.releaseName} (id=${selectedMainSubInfo.id})`);

        // Identical direct links share a Workers Cache entry throughout a UTC day.
        // Round down so the original 30-day lifetime is never extended.
        const now = Math.floor(Date.now() / 1000);
        const exp = now + PAYLOAD_TTL_SECONDS - (directServingEnabled ? now % DAY_SECONDS : 0);
        const workerUrl = lazyServingEnabled ? publicBaseUrl(c) : undefined;
        const finalSubtitles = [];
        const usedTransUrls = new Set<string>();
        const mainReserve = allowReserves ? reserveUrl(selectedMainSubInfo, mainSubInfoList, 1) : undefined;

        for (const transSubInfo of transSubInfoList) {
            if (finalSubtitles.length >= MAX_CHOICES) break;
            if (usedTransUrls.has(transSubInfo.url)) continue;
            usedTransUrls.add(transSubInfo.url);

            const version = finalSubtitles.length + 1;
            const transReserve = allowReserves ? reserveUrl(transSubInfo, transSubInfoList, MAX_CHOICES) : undefined;
            // A new selection can move a different release into an existing storage slot.
            // Include its identity so old partial files cannot shadow the replacement.
            let slot = String(version);
            if (type === 'movie' && (!workerUrl || storageLazyServingEnabled)) {
                const pair = JSON.stringify([selectedMainSubInfo.url, transSubInfo.url, mainReserve, transReserve]);
                const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pair));
                slot += '_' + encodeBytesBase64Url(digest).slice(0, 16);
            }

            let uploadUrl: string | null = null;
            let subtitleEntryId = `merged-${selectedMainSubInfo.id}-${transSubInfo.id}`;
            if (outputOptions.subtitleFormat === 'ass') subtitleEntryId += subtitleFileExtension(outputOptions);
            const subtitleFileName = buildSubtitleFileName(type, imdbId, season, episode, mainLang, transLang, slot, outputOptions);
            const storagePath = buildSubtitleStoragePath(type, imdbId, season, episode, mainLang, transLang, slot, outputOptions);
            const s3Key = buildS3SubtitleKey(getEnvVar(c, 'S3_PREFIX') || '', storagePath);

            if (workerUrl) {
                const paramsObj = {
                    mainUrl: selectedMainSubInfo.url,
                    mainFormat: selectedMainSubInfo.format || 'srt',
                    mainLang: selectedMainSubInfo.lang || mainLang || 'eng',
                    transUrl: transSubInfo.url,
                    transFormat: transSubInfo.format || 'srt',
                    transLang: transSubInfo.lang || transLang || 'eng',
                    mainReserve,
                    transReserve,
                    outputOptions: outputOptions.subtitleFormat === 'ass' ? outputOptions : undefined,
                    storageFileName: storageLazyServingEnabled ? subtitleFileName : undefined,
                    s3Key: storageLazyServingEnabled ? s3Key : undefined,
                    // Provider auth + zip hints so the signed serve endpoint can re-fetch.
                    mainApiKey: selectedMainSubInfo.apiKey,
                    transApiKey: transSubInfo.apiKey,
                    season: (selectedMainSubInfo.season || transSubInfo.season || (type === 'series' ? season : undefined)),
                    episode: (selectedMainSubInfo.episode || transSubInfo.episode || (type === 'series' ? episode : undefined))
                };

                const signedToken = await createSignedSubtitlePayload(c, exp, paramsObj);
                if (!signedToken) {
                    console.warn(`[serve] failed to sign lazy payload v${version}, skipping`);
                    continue;
                }
                uploadUrl = `${workerUrl}/serve-subtitles/${signedToken}/${subtitleFileName}`;
                subtitleEntryId += directServingEnabled ? '-direct' : '-lazy';
            } else {
                const existingStoredSubtitle = await findExistingStoredSubtitleUrl(c, subtitleFileName, s3Key);
                if (existingStoredSubtitle) {
                    uploadUrl = existingStoredSubtitle.url;
                    subtitleEntryId += existingStoredSubtitle.suffix;
                }

                if (!uploadUrl) {
                    const transSubContent = await fetchSubtitleContent(transSubInfo.url, transSubInfo.format, transSubInfo.lang, subtitleFetchOptions(transSubInfo));
                    if (!transSubContent) continue;

                    const transParsed = parseSrt(transSubContent);
                    if (!mainParsed || !transParsed) continue;

                    const mergedParsed = await mergePair(mainParsed, transParsed, {
                        mainLang: selectedMainSubInfo.lang, transLang: transSubInfo.lang, mainReserve, transReserve
                    });
                    if (!mergedParsed || mergedParsed.length === 0) continue;

                    const subtitleContent = formatMergedSubtitle(mergedParsed, outputOptions);
                    if (!subtitleContent) continue;

                    const storedSubtitle = await storeMergedSubtitle(c, subtitleFileName, s3Key, subtitleContent);
                    if (storedSubtitle) {
                        uploadUrl = storedSubtitle.url;
                        subtitleEntryId += storedSubtitle.suffix;
                    }
                }
            }

            if (uploadUrl) {
                const readableLang = `${languageMap[mainLang as keyof typeof languageMap] || mainLang}+${languageMap[transLang as keyof typeof languageMap] || transLang}`;
                finalSubtitles.push({
                    id: subtitleEntryId,
                    url: uploadUrl,
                    lang: readableLang,
                    label: readableLang
                });
            }
        }

        console.log(`[result] returning ${finalSubtitles.length} merged subtitle(s)`);

        if (!finalSubtitles.length) {
            return emptySearch(c);
        }
        // Workers Cache already keys by the full path, including video metadata.
        // s-maxage disables stale-while-revalidate on Cloudflare.
        return c.json({
            subtitles: finalSubtitles,
            cacheMaxAge: 6 * 3600,
            staleRevalidate: 24 * 3600
        }, 200, {
            'Cache-Control': optionalEnabled
                ? 'private, max-age=21600, must-revalidate'
                : 'public, max-age=21600, stale-while-revalidate=86400, stale-if-error=86400',
        });

    } catch (e: any) {
        console.error('[error] subtitle handler:', e.message);
        return unavailableSearch(c);
    }
}

// The outer Workers Cache handles identical URLs. On a miss a verified
// direct link can reuse the same merge across different expiry dates or
// list positions. Never put signed tokens or provider credentials in keys.
async function directMergeCache(c: Context, params: LazySubtitlePayload) {
    if (typeof caches === 'undefined' || params.storageFileName || params.s3Key ||
        params.mainApiKey || params.transApiKey) return;
    try {
        const inputs = JSON.stringify({ ...params, exp: undefined });
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(inputs));
        const version = c.env?.CF_VERSION_METADATA?.id ?? 'local';
        const key = new Request(new URL(`/_merged/${version}/${encodeBytesBase64Url(digest)}`, c.req.url));
        const cache = await caches.open('strelingo-merged');
        const hit = await cache.match(key);
        const until = Date.parse(hit?.headers.get('Expires') ?? '');
        if (hit?.body && until > Date.now()) return { body: hit.body, until };
        return { cache, key };
    } catch {
        console.warn('[serve] cache unavailable');
    }
}

async function saveMerge(cache: Cache, key: Request, text: string, until: number) {
    try {
        await cache.put(key, new Response(text, {
            headers: { 'Cache-Control': `public, max-age=${DAY_SECONDS}`, 'Expires': new Date(until).toUTCString() }
        }));
    } catch {
        console.warn('[serve] cache write failed');
    }
}

// Each caller must present a valid token. A newly signed link cannot
// extend the cached file's lifetime, or vice versa.
function subtitleResponse(c: Context, params: LazySubtitlePayload, body: string | ReadableStream, until: number) {
    const seconds = Math.floor((Math.min(params.exp * 1000, until) - Date.now()) / 1000);
    const format = params.outputOptions?.subtitleFormat ?? 'srt';
    const scope = params.mainApiKey || params.transApiKey ? 'private' : 'public';
    return c.body(body, 200, {
        'Content-Type': subtitleContentType('subtitle.' + format),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': seconds > 0 ? `${scope}, max-age=${seconds}, must-revalidate` : 'no-store'
    });
}

app.get('/serve-subtitles/:token/:filename', async (c) => {
    const token = c.req.param('token');
    if (!token) {
        return c.text('Missing signed subtitle payload', 400);
    }

    try {
        const params = await verifySignedSubtitlePayload(c, token);
        const { storageFileName, s3Key } = params;

        if (storageFileName && s3Key) {
            const existingStoredSubtitle = await findExistingStoredSubtitleUrl(c, storageFileName, s3Key);
            if (existingStoredSubtitle) {
                return c.redirect(existingStoredSubtitle.url, 302);
            }
        }

        const entry = await directMergeCache(c, params);
        if (entry?.body) {
            console.log('[serve] cached merge');
            return subtitleResponse(c, params, entry.body, entry.until);
        }
        const subtitleContent = await buildMergedSubtitle(params);

        if (storageFileName && s3Key) {
            const storedSubtitle = await storeMergedSubtitle(c, storageFileName, s3Key, subtitleContent);
            if (storedSubtitle) {
                return c.redirect(storedSubtitle.url, 302);
            }
        }

        const until = Date.now() + DAY_SECONDS * 1000;
        if (entry) {
            const write = saveMerge(entry.cache, entry.key, subtitleContent, until);
            getOptionalExecutionCtx(c)?.waitUntil?.(write);
        }
        return subtitleResponse(c, params, subtitleContent, until);

    } catch (e: any) {
        console.error(`[serve] failed: ${e.message}`);
        return c.text(`Subtitle serving failed: ${e.message}`, e.status || 500, { 'Cache-Control': 'no-store' });
    }
});

app.get('/serve-subtitles.srt', async (c) => {
    return c.text('Unsigned subtitle query URLs are disabled. Use signed /serve-subtitles/:token/:filename URLs.', 410);
});

app.get('/subtitles/:type/:idAndMaybeJson', handleSubtitlesRequest);
app.get('/subtitles/:type/:id/:extraAndMaybeJson', handleSubtitlesRequest);
app.get('/:config/subtitles/:type/:idAndMaybeJson', handleSubtitlesRequest);
app.get('/:config/subtitles/:type/:id/:extraAndMaybeJson', handleSubtitlesRequest);

export default app;

if (typeof process !== 'undefined' && process.argv[1]?.includes('src/index')) {
    import('@hono/node-server').then(({ serve }) => {
        const port = parseInt(getEnvVar({}, 'PORT') || '7000', 10);
        serve({ fetch: app.fetch, port }, (info) => {
            console.log(`Strelingo addon running at http://127.0.0.1:${info.port}/manifest.json`);
            const localStorageDir = getEnvVar({}, 'LOCAL_STORAGE_DIR');
            if (localStorageDir) {
                const externalUrl = getEnvVar({}, 'EXTERNAL_URL') || `http://127.0.0.1:${info.port}`;
                console.log(`Local storage enabled at: ${localStorageDir}`);
                console.log(`Subtitle files served at: ${externalUrl}/subtitles/`);
            }
        });
    }).catch((err) => {
        console.error('Failed to start Node.js server. Make sure @hono/node-server is installed.', err);
        process.exit(1);
    });
}
