# Subtitle matching experiments

## Repeat the comparison

Run from the repository root with Node 24 and the project's npm dependencies installed.

```sh
npm run test:matching
npm run bench:matching
```

The first command runs the offline regression tests. The second scores 12 timing scenarios on four deterministic synthetic tracks. To compare the current code against a trusted local commit on the OpenSubtitles sample, use the following commands.

```sh
npm run fetch:matching
mkdir -p test/output
git show 0e7cd5f:src/subtitleMatching.ts > test/output/checkpoint.ts
npm run bench:matching -- --compare=./test/output/checkpoint.ts --check --details --cpu test/input/matching
```

Use `6c0871c` for the original merger or substitute a more recent local checkpoint. The comparison imports and executes the indicated TypeScript file. Keep it in `test/output`, which Git ignores. For a future change, save the last accepted revision before editing. Keep the test data fixed during the comparison.

- `fetch:matching` checks the SHA-256 digest of each cached file and downloads only missing tracks. In a proxied Node 24 environment, set `NODE_USE_ENV_PROXY=1` first. The two hosts are `opensubtitles-v3.strem.io` and `subs5.strem.io`. No Buta or optional providers are queried.
- The [sample list](../test/matching-samples.csv) pins 66 files by video ID, subtitle ID and digest. Text stays in the ignored directory. If a release disappears or changes, the fetch fails and identifies the affected release. Use a separate folder for new samples. Each folder needs `Title.eng0.srt` and one or more translations such as `Title.tur0.srt`.
- `--check` fails if **any title in any controlled scenario** loses exact pairs or any real pair loses shared word matches. Inspect the affected timestamps before accepting a trade-off. `--details` reports individual pairs. Rerun the CPU comparison in isolation because host load varies.
- In a shallow clone without the earlier commits, the current benchmark and offline tests still run. Comparing versions requires a local copy of the earlier module.

## Results across 16 titles

This sample covers eight films and eight episodes. The first round used 26 pairs. The next 24 pairs included Whiplash, Knives Out, Interstellar, The Grand Budapest Hotel, Dark, Sherlock, Breaking Bad and The Office. Both rounds informed the final changes. There are 22 Turkish pairs. Two tracks contain only 10 or 11 cues and are retained to expose incomplete releases.

| Measure | Original 6c0871c | First rewrite 0e7cd5f | Cut and cue refinement |
| --- | ---: | ---: | ---: |
| Exact controlled pairs out of 185,124 | 168,731 | 184,722 | 185,066 |
| Missed controlled pairs | 16,393 | 402 | 58 |
| Shared words paired out of 1,270 | 1,109 | 1,159 | 1,169 |
| Main-only rows | 4,005 | 4,165 | 4,143 |
| Translation-only rows | 1,214 | 642 | 626 |
| Consecutive identical translations | 1,592 | 486 | 485 |

For the 22 English–Turkish pairs, shared word matches rose from 507 to 515 out of 560 compared with the first rewrite. Main-only rows fell from 851 to 835, translation-only rows from 293 to 286 and consecutive repeats from 192 to 191.

### What these measures mean

**Controlled pairs.** Each English track supplies real timestamps. After the first 50 seconds, cues get distinct labels such as A42 and B42. Drop every eleventh translation, add deterministic timing jitter of up to 90 ms and apply each scenario. Only a row containing the exact expected pair counts. The original dialogue and translation are absent from this measurement. A cue label containing letters and digits does not qualify for the name or number tie-breaker.

| Scenario | Misses at 0e7cd5f | Misses after refinement |
| --- | ---: | ---: |
| 9 s edit halfway through, initial delay −30 s | 63 | 0 |
| 0.95904 speed ratio, 8 s backward jump | 113 | 55 |
| 1.0035 speed ratio | 4 | 1 |
| 15 s edit at 6.5% | 73 | 0 |
| 12 s edit at 94% | 57 | 0 |
| 4.8 s edit at 37.1% | 92 | 2 |
| Other six scenarios | 0 | 0 |

The backward jump can place later translated dialogue on top of earlier lines. It accounts for 55 of the 58 remaining misses. Future work should distinguish overlapping releases from real missing scenes.

**Real pairs.** Count words of four or more letters and numbers of two or more digits that occur in exactly one cue on each side. Check whether they appear together in the output. Names and numbers now also help break close timing ties, so this is a diagnostic partly related to the algorithm. It cannot measure semantic accuracy. Repeats and unpaired lines can be legitimate. For example, the second Turkish release of Inception gained two shared matches and one repeated translation. Don't optimize for fewer single-language rows by forcing dialogue together.

### Implementation decisions

- Locate a cut by comparing nearby starts and durations on each side of the proposed switch. A first attempt fit the synthetic edits but lost five shared matches across the French and Turkish Breaking Bad tracks. Require evidence for a jump over gradual drift and a minimum amount of supporting dialogue.
- Use exact whole names or numbers only when the timing is close. This moved a Turkish name in Whiplash onto the matching English line. Test both complete and partial matches.
- Parse fixed-width timestamps and clean plain multiline text with less allocation. Comparing both timestamps and cleaned strings across 63,971 parsed cues found no differences. The output uses the merger's sequential IDs directly and keeps numeric times in sync with joined or shifted cues.

### CPU and runtime checks

On Node 24.22.3 in the cloud checkout, median process CPU per merge fell from **10.00 ms** at `0e7cd5f` to **7.12 ms** after refinement. The benchmark alternates version order, warms up twice and takes the median of nine batches of 50 real pairs. Each batch divides user plus system CPU by its pair count. It excludes parsing the SRT files, network requests and serializing output. Cloudflare production CPU and wall time may differ.

To evaluate a new change, run the offline suite, the pinned comparison, the TypeScript build and the live checks with a fresh storage directory. Reusing cached output can hide a changed merger. The local Workers checks use the Wrangler bundle under Miniflare with provider requests routed through the cloud proxy.

### Verification after refinement

- The build and offline matching tests passed. No title lost controlled matches in any scenario and no real pair lost shared word matches. Running the synthetic comparison in reverse correctly flagged the older code and returned a failing exit status.
- Local Workers checks passed for live English–Turkish output on Whiplash, Sherlock, Inception and Breaking Bad. Separate fixtures verified signed links and cache hits in both SRT and ASS.
- The fresh OpenSubtitles end-to-end run passed 128 checks, including all Turkish checks. Three Chinese checks still failed. Avatar and The Matrix lacked expected strings and Return of the Jedi had no matching track.
