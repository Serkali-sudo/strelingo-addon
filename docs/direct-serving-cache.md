# Direct serving on Cloudflare Workers

A search lists up to four choices. Only downloading a choice fetches and merges its source subtitles. A normal download fetches two source files. An attempted repair can fetch one more.

## Release selection in v0.3.1

Searches use the filenames and release names already supplied by OpenSubtitles. For movies, prefer ordinary releases over numbered discs, trailers, samples, forced subtitles and releases marked "no sync". Retain provider order within the preferred group. A video filename with an explicit disc number requests that disc. A title like "Part 2" alone is insufficient evidence of a split release.

During playback the parser discards blank cues, ads and nonpositive durations. For movies without an explicit disc number, a signed link can include a backup URL for each language. Only one backup can be downloaded per merge. A backup must be a credential-free SRT in the same language. Prefer a release outside the advertised choices. When none is available, two choices may resolve to the same file. Existing signed links without backups remain valid.

- Compare cue end times 98% of the way through each file to reduce the impact of stray final timestamps. Try a backup if one track ends at least ten minutes early and covers less than 70% of the other track's timeline, with at least 100 cues in the longer track.
- An unusable file, including a wrong-language download, can also trigger recovery. Network failures and rate limits do not trigger retries.
- Accept a backup only when its estimated endpoint is within 12% of the other track. Keep the original usable track if no better option is available. This cannot reliably detect two similarly truncated files or different cuts of similar length.
- Stored movies include a fingerprint of the source and backup URLs in the filename. This avoids serving a previous release when a different one takes its slot. Old stored objects are left intact.

### Regression checks

A local Wrangler bundle replay used the same OpenSubtitles responses for v0.3.0 and v0.3.1. The sample included eight movies, four series premieres, English–Turkish for all titles and English–Spanish for the episodes, in SRT and ASS. Every advertised choice was downloaded.

| Measure | v0.3.0 | v0.3.1 |
| --- | ---: | ---: |
| Choices returned across 32 searches | 128 | 124 |
| Successful downloads | 118 | 124 |
| HTTP 500 responses | 10 | 0 |
| Source files downloaded during search | 0 | 0 |
| Source downloads across all cold merges | 256 | 250 |

The Godfather supplied only two suitable Turkish releases per format. The only two additional fetches were for a mislabeled Return of the Jedi file, once per format. All 102 previously successful outputs that retained their source IDs had identical content hashes. Separate live OpenSubtitles checks through the local Worker passed for all 16 Game of Thrones S01E01 and Shawshank Redemption choices, including cached replays.

Local Node CPU measurements with recorded inputs were similar across versions. Median CPU time per search went from 1.42 to 1.41 ms across eight titles. For seven unchanged first choices, cold downloads went from 42.88 to 42.39 ms. These are medians over seven measured rounds and do not establish a speedup or predict Cloudflare billing.

## Repeat playback test

We replayed two Stremio searches for *It's a Wonderful Life* (tt0038650), English and Turkish, in local Miniflare using Wrangler bundles. The first search supplied a filename and the second added the video hash and size 1.15 seconds later. Both returned the same releases. We downloaded the first choice from each list and repeated the second download. Both builds used the same OpenSubtitles responses.

| Per format, tested separately with ASS and SRT | Before (364943c) | With cache changes |
| --- | ---: | ---: |
| OpenSubtitles searches | 2 | 2 |
| Distinct signed links across both lists | 8 | 4 |
| Source downloads during listing | 0 | 0 |
| Source downloads during playback | 4 | 2 |
| Merges during playback | 2 | 1 |

Both formats matched their previous output byte for byte. Counts measure calls from the Worker during a sequential replay. They do not predict production hit rates or CPU time. Run `npm run test:cache` for the offline regression cases with synthetic subtitles and a simulated clock.

## Cache behavior

- **Searches** use [Workers Caching](https://developers.cloudflare.com/workers/cache/) with `cache.enabled` in Wrangler. The complete path preserves the filename, size and hash because they can affect release selection. Responses vary by host and, for automatic language selection, by `Accept-Language`. Without Workers Caching, each search reaching the app runs the handler.
- **Successful public lists** stay fresh for six hours. For up to another day Cloudflare can return the previous result while refreshing or on a refresh error. [Cloudflare disables both behaviors with s-maxage](https://developers.cloudflare.com/workers/cache/configuration/#use-stale-while-revalidate-for-low-latency-refreshes). Lists using configured provider keys are private.
- **Empty results** from a successful provider search are cached for one minute. If the lookup fails and fallback cannot provide the pair, the Worker returns an uncached 503 with a 60-second retry hint. On a cold cache, the client sees that failure.
- **Signed links** for identical inputs and list positions share an expiry within a UTC day. They last 29–30 days. Previously issued links retain their original expiry.
- **Downloads** can hit Workers Caching directly. When the handler runs, it verifies the signature and expiry first. It can then reuse a merge across expiry dates and list positions using the [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/). The key includes the host, Worker version, source URLs, formats, languages, episode and rendering options. Links with provider credentials or storage targets skip this layer. File responses expire within 24 hours of the merge and by the signed deadline.
- **Eviction and deployment** can cause early misses. The extra merge cache is local to one data center and concurrent misses can each do work. A new [Worker version](https://developers.cloudflare.com/workers/cache/cache-keys/) starts cold. Cache failures fall back to normal merging.

Inspect `Cf-Cache-Status` on the deployed Worker for the outer cache. A `MISS` can still reuse a merge. Check for `[serve] cached merge` or `[serve] merging subtitles` in Worker logs. Keep signed URLs and configuration paths private.
