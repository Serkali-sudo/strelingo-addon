# Strelingo 0.3.0 upgrade checks

On 2026-12-31, the comparison used `bc653b6` as the 0.2.1 baseline. The Worker [compatibility date](https://developers.cloudflare.com/workers/configuration/compatibility-dates/) moved from 2025-03-07 to 2026-12-31. The [process.env opt-out](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#enable-auto-populating-processenv) preserves the old isolation of Worker secrets. Blob reads and writes now receive the Worker token explicitly. Node deployments can still use the SDK's environment lookup.

## Dependency checks

Use Node 22.19.0 or newer and run these commands from a fresh checkout.

```sh
npm ci
npm outdated
npm audit
npm audit --omit=dev
npm audit signatures
npm ls ws
npm run build
```

Wrangler 4.177.0 pulls in Miniflare 5.20261217.1, which pins `ws` 8.23.1. The scoped override selects 8.23.4 to address four denial-of-service advisories involving [memory exhaustion](https://github.com/advisories/GHSA-rx28-c24h-x234), [frame handling](https://github.com/advisories/GHSA-w7p6-25gg-jppr), [decompression](https://github.com/advisories/GHSA-8862-65x6-997w) and [event loop blocking](https://github.com/advisories/GHSA-25qv-j4h4-x525). Recheck the override when upgrading Wrangler. Remove it once Miniflare resolves a patched release on its own.

All 16 direct packages matched the npm latest tag. Both npm audits were clean. npm verified 128 registry signatures and 42 provenance attestations on Linux. A separate check of all 203 lockfile entries, including optional binaries, matched npm registry URLs, SHA-512 integrity values and signed metadata. OSV reported no known issues for those package versions. These are point-in-time checks. Signatures verify origin and integrity but cannot rule out malicious code in a published release.

## Installed source review

The Linux install contained 81 production and 47 development package instances. All 8,380 package files matched the contents of npm archives verified against the lockfile. All 11 command links pointed to declared binaries. Miniflare created an additional local cache at `node_modules/.mf/cf.json`.

Automated checks scanned 3,704 implementation files and the bundled Worker for sensitive file access, subprocesses, dynamic code, concealed strings and network activity. Manual review focused on flagged code paths.

- The esbuild and workerd installers can fetch missing binaries. The project disables install scripts and uses the locked optional binaries.
- The AWS SDK supports external credential commands and Vercel's Node SDK can invoke its CLI to refresh credentials for linked projects. The Worker bundle excluded both command paths. Wrangler can send CLI usage metrics separately. The review ran with `WRANGLER_SEND_METRICS=false`.
- Node startup, manifest and cache tests ran with a clean environment and outbound connections blocked. System call traces showed local tsx socket attempts and esbuild launches. No external connections were attempted.
- With simulated OpenSubtitles responses and synthetic secrets, the local Worker made six GET requests for English–Turkish SRT and ASS. Only the two expected OpenSubtitles hosts were contacted through the simulator. Repeat downloads used the cache. No test secret appeared in the captured requests or responses.

This review did not inspect every line manually, rebuild the six native or WebAssembly files from source, or execute the 75 optional lockfile entries absent on Linux.

## Local comparison

| Check | Result |
| --- | --- |
| Matching benchmark | Identical results for 50 release pairs, including 1,169 of 1,270 shared words aligned |
| English–Turkish direct serving | Filename-only and hash searches produced four unique links. The first SRT and ASS tracks were byte-identical across releases. Repeated downloads reused the merge. |
| OpenSubtitles encoding | Identical classifications for 844 downloads across eight titles. 801 passed, 29 mislabeled, 8 known bad, 5 skipped. One failed Catalan file already contained U+FFFD in the source. One other download returned HTTP 406 and was unavailable for comparison. |
| Live end-to-end | Both runs passed 128 checks and failed the same three Chinese checks. Two selected translations lacked the expected phrases and one search returned no matching pair. |
| Worker bundle | Wrangler dry runs for deployment and version upload passed. Gzip size fell from 870.14 to 749.70 KiB. |
| Hosting | Local Wrangler, Node and Docker smoke tests passed. Blob and S3 tests used simulated services for lookup, upload and reuse. |

The local checks used Wrangler's bundled workerd (2026-12-17) and a separate 2026-12-29 workerd build. A hosted Worker with the exact new date still needs verification before production rollout.
