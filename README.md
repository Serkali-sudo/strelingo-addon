# Strelingo Stremio Addon

This Stremio addon fetches subtitles for movies and series from OpenSubtitles and merges two language tracks into a single subtitle file. This is particularly useful for language learners who want to see subtitles in both their native language and the language they are learning simultaneously.

![Ekran görüntüsü 2025-04-18 142351](https://github.com/user-attachments/assets/d2441e6c-82b7-4115-876d-1af0e419f6df)

## Deployment

### Cloudflare Workers
Deploy to Cloudflare Workers in one click:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Serkali-sudo/strelingo-addon)

Strelingo enables the public [`workers.dev` address](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) by default. You can self-host without a custom domain. For direct serving, set a random `SUBTITLE_PAYLOAD_SECRET` as a Worker secret.

Use Node 22.19.0 or newer for Workers Builds. The Worker reads secrets from request bindings. Keep `nodejs_compat_do_not_populate_process_env` enabled so the runtime does not copy them into `process.env`.

A custom domain can serve the same Worker alongside `workers.dev`. Rules scoped to your own domain do not cover the additional address. To disable the public `workers.dev` address, set `"workers_dev": false` in `wrangler.jsonc` before deploying. The separate `preview_urls` setting controls legacy version previews.

If you rename the Worker, set `vars.WORKER_NAME` in `wrangler.jsonc` to the same value as `name`. This lets Strelingo recognize legacy branch and version preview URLs. Recognized previews keep their own origin and omit directory registration even when they inherit production settings.

### Vercel
You can easily deploy this addon and host it yourself on Vercel by clicking the button below. The free hobby plan is more than enough for personal use. You may need to set up Vercel Blob storage.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/import/project?template=https://github.com/Serkali-sudo/strelingo-addon)

### Docker
```bash
docker compose up -d
```

### Public URLs and directory registration

By default, Strelingo uses the incoming request origin. If you run behind a reverse proxy, set `EXTERNAL_URL` to the public HTTP(S) base URL in your deployment environment. This controls redirects, Stremio install links, artwork and direct or local subtitle links. For example, with `EXTERNAL_URL=https://media.example.org/strelingo`, forward `/strelingo/configure` to `/configure` and strip the same prefix from all other requests. Preserve percent-encoded paths. Keep the bundled `assets/` directory with the server.

Only instances registered with [Stremio Addons](https://stremio-addons.net) need `STREMIO_ADDONS_SIGNATURE`. Set it to the public signature issued for your own listing. If you maintain an existing listing, save `stremioAddonsConfig.signature` from your current `/manifest.json` before upgrading. Leave this variable unset on unregistered hosts. Its value is published in the manifest, so **never use your private subtitle signing secret here**.

## Demo Live Addon Url
You can either add the Stremio addon by copying this and use add addon in stremio:
 ```bash 
 https://strelingo.pronouncetube.com/manifest.json
 ```
or visit the addon page here:  
[https://strelingo.pronouncetube.com](https://strelingo.pronouncetube.com).

## Providers

### Default (no setup required)
* OpenSubtitles.
* [Buta no subs Stremio addon](https://github.com/Pigamer37/buta-no-subs-stremio-addon) for better japanese subtitles (Implemented by @Pigamer37).

### Optional (bring your own API key)
Extra subtitle sources you can enable on the addon install page. They live in a collapsed **"Optional Providers"** section and stay **disabled unless you paste in their API key** — your two defaults above are never affected. Each field on the config page shows the provider's free usage limits and a **"Get key"** link.

* **[Wyzie Subs](https://sub.wyzie.io)** — an aggregator that itself pulls from many upstream sources (OpenSubtitles, SubDL, Subf2m, Podnapisi, Gestdown, YIFY, and several anime sources, plus on-demand AI translation). A set of checkboxes lets you choose exactly which of these sources to query. A free key covers the free sources; a Pro key unlocks the rest. Get a free key at [store.wyzie.io/redeem](https://store.wyzie.io/redeem).
* **[SubSource](https://subsource.net)** — large community subtitle catalog (successor to the Subscene archive). Downloads arrive as ZIP archives and are extracted automatically. Limits: 60 requests/min, 1,800/hour, 7,200/day.

**Providers mode.** A toggle controls when the optional providers are queried:
* **Fallback** *(default)* — only query your provider keys when OpenSubtitles + Buta-no-subs return nothing for your chosen main/translation language. This conserves your API credit.
* **Parallel** — always query enabled providers alongside the defaults and pool all results, for the widest coverage (uses more API credit).

## Features

*   Fetches subtitles from OpenSubtitles, plus optional API-key providers (Wyzie Subs, SubSource).
*   Lists up to four subtitle choices. For movies, Strelingo uses release names to avoid partial discs, trailers and forced-only subtitles when regular tracks are available. A filename marked CD1 or CD2 gives priority to the matching disc.
*   Handles multiple subtitle formats (SRT, ASS/SSA, VTT, SUB, SBV, SMI, LRC, TTML) and auto-extracts ZIP-archived downloads from providers.
*   **Robust encoding detection:** Handles UTF-16 LE/BE (with BOM), double-encoded BOMs, legacy encodings (Windows-1251, ISO-8859-x), and repairs double-encoded UTF-8 text (Implemented by @ravisorg).
*   Merges the main language and translation language subtitles into a single `.srt` file by default, with optional styled `.ass` output.
*   ASS output anchors each subtitle pair at the configured position and ends overlapping cues when the next pair starts, preventing rapid dialogue from stacking upward. Cues with the same start are combined into one display event.
*   SRT keeps the existing bold main line and italic translation line. ASS lets you set each language's color, font and text style separately (default: white bold main text and yellow italic translation). ASS styling requires a compatible player and can still be affected by player overrides. Fonts depend on availability on the playback device.
*   **Auto-detects your browser language** and sets it as the default translation language on first use!
*   Configurable via Stremio addon settings for:
    *   Main Language (Audio Language)
    *   Translation Language (Your Language)
    *   Optional ASS output with separate colors, fonts, sizes and regular/bold/italic/bold italic text styles for both languages, plus a shared distance from the bottom (0–80%) to move the pair vertically
    *   Optional provider API keys (Wyzie, SubSource), Wyzie source selection, and fallback/parallel provider mode

## Requirements

*   [Node.js](https://nodejs.org/) 22.19.0 or newer. Node 26 LTS is used in Docker.
*   [npm](https://www.npmjs.com/)
*   Storage modes reuse existing generated subtitles by filename. Starting with v0.3.1, stored movie filenames also identify the selected source URLs and backups. Older movie files remain on disk or in your bucket, and new requests generate fresh copies. ASS filenames also include the appearance settings so changing styles produces a separate file. Both formats work with direct serving, lazy storage generation, Vercel Blob, S3-compatible storage and local storage.
*   **Storage / Serving Configuration** - Configure your choice via the `.env` file (see [`.env.example`](.env.example) for all options):
    *   **Option 1: Vercel Blob** (cloud) - Create a Vercel Blob in [Vercel Dashboard](https://vercel.com/dashboard/stores), copy the token, and put it in your `.env` as `BLOB_READ_WRITE_TOKEN`
    *   **Option 2: S3-Compatible Storage** (cloud / self-hosted) - Configure `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_PUBLIC_BASE_URL`. Works with AWS S3, Cloudflare R2, Supabase Storage S3, Backblaze B2, DigitalOcean Spaces, Wasabi, MinIO, and similar providers.
    *   **Option 3: Local File Storage** (self-hosted) - Set `LOCAL_STORAGE_DIR=./subtitles` in your `.env`. Useful for running on your home network or private server.
    *   **Option 4: Direct Serving** (self-hosted / Cloudflare Workers) - Set `ENABLE_DIRECT_SERVING=true` in your `.env`. Serves merged subtitles directly from the addon instance using signed lazy URLs. Best for self-hosted setups or Cloudflare Workers.
*   For S3-compatible storage, `S3_ENDPOINT` is required for providers like Cloudflare R2, Supabase Storage S3, Spaces, B2, Wasabi, and MinIO, but can usually be omitted for regular AWS S3. `S3_PUBLIC_BASE_URL` is app-specific: it is the public-read URL base returned to Stremio, not an AWS SDK setting.
*   Set `ENABLE_STORAGE_LAZY_SERVING=true` if storage modes should merge only when Stremio clicks a subtitle. Leave it unset to check storage first, then process missing subtitles during the listing request.
*   Set `SUBTITLE_PAYLOAD_SECRET` for direct-serving installs. Vercel Blob and S3 secret keys can be used for signing automatically when present.

## Local Setup

1.  **Clone the repository:**
    ```bash
    git clone https://github.com/Serkali-sudo/strelingo-addon
    cd strelingo-addon
    ```
2.  **Install dependencies:**
    ```bash
    npm ci
    ```
    Keep optional packages enabled. TypeScript, esbuild and workerd use platform-specific binaries. The project pins dependencies in `package-lock.json` and disables install scripts in `.npmrc`.
3.  **Configure storage** (create `.env` file):
    ```bash
    # Copy the example configuration
    cp .env.example .env

    # Edit .env and configure your preferred storage option
    ```
    See [`.env.example`](.env.example) for all available options and detailed configuration examples.

## Running the Addon Locally

Start the addon server locally:
```bash
npm start
```

Or run in development mode with auto-reload:
```bash
npm run dev:node
```

The addon will be available at `http://localhost:7000/manifest.json`.

## Installing and Configuring in Stremio

1.  Ensure the addon server is running locally (see "Running the Addon Locally").
2.  Open your web browser and navigate to the addon's local address (usually `http://localhost:7000/` or the address shown in the console when you start it).
3.  On the addon configuration page that loads:
    *   Select your desired **Main Language** (typically the language the audio is in).
    *   Select your desired **Translation Language** (typically your native language or the one you want for comparison).
    *   **Note:** The Translation Language field is automatically pre-filled with your browser's language if not previously configured!
    *   *(Optional)* Expand **"Subtitle Appearance"**, choose **ASS (styled subtitles)**, and set colors, fonts, sizes and text styles for each language. Set **"Distance from bottom (%)"** to move both lines up or down together. These controls appear only when ASS is selected. Leave **SRT** selected for the existing output. Reinstall with the updated configuration to apply changes.
    *   *(Optional)* Expand the **"Optional Providers"** section to add Wyzie / SubSource API keys, pick which Wyzie sources to query, and set the provider mode. Leave it collapsed/empty to use only the default sources.
4.  Click the "Install Addon" button or link displayed on the page (it might be at the bottom).
5.  Your browser might ask for permission to open the link with Stremio. Allow it.
6.  Stremio should open and prompt you to confirm the installation **with your selected configuration**. Click "Install".

The addon is now installed and configured with your chosen languages.

## Testing

See the [matching benchmark and results](docs/subtitle-matching.md) to compare two revisions on the same subtitle releases.

Run `npm run test:releases` offline to check [release selection and recovery](docs/direct-serving-cache.md#release-selection-in-v031), empty cues and storage reuse.

Run `npm run test:cache` offline to check [direct serving, cache expiry and failure handling](docs/direct-serving-cache.md).

Run `npm run test:matching` offline to check alignment and cue grouping. The merger keeps the main track as the timing reference. It checks for a shared delay and playback speed, then looks for local timing changes around edits. It only adjusts the translation when the overlap score improves. Different cuts or missing dialogue can still leave lines unpaired.

The live end-to-end tests use OpenSubtitles, including English–Turkish pairs. They require a local storage directory and network access to the search and download hosts. Results depend on which releases are available. The encoding tests check decoding across 40+ languages.

```bash
npm test                                # Run all tests
npx tsx test/encoding.test.ts --output  # Save decoded files to test/output/
npx tsx test/download-inputs.ts         # Re-download all test inputs
npx tsx test/download-inputs.ts tt123456 # Download specific movie
```

Tests validate that decoded subtitles contain expected native-language strings (not just English). To add a new test movie, edit `test/movies.ts`.

## Technical Details

*   **Backend:** Node.js + TypeScript
*   **Framework:** Hono (works on Vercel, Cloudflare Workers, and Node.js)
*   **Subtitle Sources:** OpenSubtitles API, [Buta no Subs Stremio addon](https://github.com/Pigamer37/buta-no-subs-stremio-addon), and optional key-based providers ([Wyzie Subs](https://sub.wyzie.io), [SubSource](https://subsource.net))
*   **HTTP Requests:** Native fetch
*   **Subtitle Parsing:** `srt-parser-2` + built-in multi-format converter
*   **ZIP Extraction:** `fflate` (for zipped provider downloads)
*   **Character Encoding Detection:** `chardet`
*   **Character Encoding Decoding:** `iconv-lite` 
