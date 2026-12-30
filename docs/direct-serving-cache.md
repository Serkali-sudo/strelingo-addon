# Direct serving on Cloudflare Workers

A search lists up to four choices. Only downloading a choice fetches and merges its source subtitles. If the player only downloads a track once, the first merge costs the same as before.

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
