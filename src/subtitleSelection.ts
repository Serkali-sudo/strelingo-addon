import type { Line } from 'srt-parser-2';

// OpenSubtitles already supplies the original filenames with its search results.
// "CD1" is one disc of a release, while "1 CD" describes a complete release.
export function discNumber(name: string): number | undefined {
    const disc = /(?:^|[^a-z0-9])(?:cd|disc|disk)[ ._-]*0?([1-9])(?=$|[^a-z0-9])/i.exec(name);
    if (disc) return Number(disc[1]);

    // "Part 2" can be part of the movie title. Only treat it as a split
    // after a release marker, e.g. "Movie.1080p.x264.Part.2.srt".
    const part = /(?:^|[^a-z0-9])(?:part|pt)[ ._-]*0?([1-9])(?=$|[^a-z0-9])/i.exec(name);
    if (part && /(?:\d{3,4}p|[hx]26[45]|xvid|divx|b[dr]rip|dvdrip|bluray|web-dl)/i.test(name.slice(0, part.index))) {
        return Number(part[1]);
    }
}

const weakRelease = /(?:^|[^a-z0-9])(?:trailer|teaser|fragman|sample|forced|no[ ._-]?sync)(?=$|[^a-z0-9])/i;

export function selectMovieReleases<T extends { subtitleFileName?: string; movieReleaseName?: string }>(
    candidates: T[], videoFilename = ''
): T[] {
    const requested = discNumber(videoFilename);
    if (!requested && candidates.length < 2) return candidates;
    const full: T[] = [];
    const matching: T[] = [];
    for (const sub of candidates) {
        const name = typeof sub.subtitleFileName === 'string' ? sub.subtitleFileName : '';
        const release = typeof sub.movieReleaseName === 'string' ? sub.movieReleaseName : '';
        // A numeric suffix alone is ambiguous (a sequel, or a release number).
        // Require a matching part marker in the release description as well.
        const suffix = /[-_.]([1-9])\.[a-z]{2,4}$/i.exec(name);
        const part = suffix && /(?:^|[^a-z0-9])part[ ._-]*0?([1-9])(?:$|[^a-z0-9])/i.exec(release);
        const disc = discNumber(name) ?? discNumber(release) ??
            (part && part[1] === suffix?.[1] ? Number(part[1]) : undefined);
        if (disc && disc === requested) matching.push(sub);
        if (!disc && !weakRelease.test(name) && !weakRelease.test(release)) full.push(sub);
    }
    // Keep provider ordering within each group and retain the only available
    // releases when there is no evidence of a better alternative.
    if (matching.length) return matching;
    if (full.length || requested) return full;
    return candidates;
}

// A stray end-credit cue (or a broken final timestamp) should not decide the
// duration of the entire track. Sample near the end of the dialogue instead.
function dialogueEnd(track: Line[]): number {
    return track[Math.floor((track.length - 1) * 0.98)].endSeconds;
}

export function isPartial(track: Line[], reference: Line[]): boolean {
    const end = dialogueEnd(track);
    const target = dialogueEnd(reference);
    return reference.length >= 100 && target - end >= 600 && end < target * 0.70;
}

export function fitsDuration(track: Line[], reference: Line[]): boolean {
    const target = dialogueEnd(reference);
    return Math.abs(dialogueEnd(track) - target) <= target * 0.12;
}
