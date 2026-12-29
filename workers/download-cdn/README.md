# AOEhub download CDN (Cloudflare Worker)

When a signed-in member presses Download, AOEhub checks their access as before, counts the
download, and sends them here with a pass that lasts 5 minutes and fits one file only.
The buckets stay private.

## How it works
- Front door (`src/core.mjs`): checks the HMAC-SHA256 pass, then streams the file as a download.
- Both backends are read through an inner entrypoint behind Workers Cache (tiered automatically).
  The inner address holds only the tier and the storage key, never the pass. Caching is switched
  **off** on the front door so that every pass is checked. Never switch `exports.default.cache` on.
- **Backblaze B2:** `CachedB2` reads B2's S3 API with an AWS SigV4 header signature and sets its own
  `Cache-Control`. Errors are not stored. Caching the signed subrequest directly with `cf.cacheTtl`
  answered `BYPASS` in testing, because Cloudflare will not cache a response to a request with an
  `Authorization` header unless the origin allows it. Set `B2_CACHE = "off"` to read B2 directly.
- **Cloudflare R2:** `CachedR2` reads through the `R2_FILES` binding. Set `R2_CACHE = "off"` to read R2
  directly without this cache.
- The Workers Cache API (`caches.default`) is not used, because it skips tiered cache.
- Cache time: 7 days normally, 30 days for AOE Curriculum (`CDN_TTL_SECONDS`, `CDN_CURRICULUM_TTL_SECONDS`).
  Browsers get `private, no-store`.
- Single `Range` requests and `HEAD` are supported. In live testing, range requests came back whole
  from the inner reader, so they are answered by the direct fallback (correct `206`, but not from cache).

## What is deployed
Deployed on 29 Dec 2026 through the Cloudflare API (no Wrangler). `src/index.mjs` was bundled with
esbuild into one ES module (`cloudflare:workers` left external), compatibility date 2026-12-28.

- Worker script: `aoe-hub-download-cdn`. Only address: the custom domain `files.aoe.name` on the
  `aoe.name` zone. `workers.dev` and preview URLs are off.
- R2 binding: `R2_FILES` to `aoe-hub-file`.
- Variables: `CDN_TTL_SECONDS=604800`, `CDN_CURRICULUM_TTL_SECONDS=2592000`, `R2_CACHE=on`, `B2_CACHE=on`.
- Secrets (`secret_text`): `CDN_PASS_SECRET`, `B2_FILES_KEY_ID`, `B2_FILES_APPLICATION_KEY`,
  `B2_FILES_BUCKET_NAME`, `B2_FILES_ENDPOINT`, `B2_FILES_REGION`. The B2 key is read-only for one bucket.
- Cache: `cache_options.enabled=true`; `exports.default.cache.enabled=false`;
  `exports.CachedR2` and `exports.CachedB2` have `cache.enabled=true`.
- Logs sampled at 20% and traces at 5%, with query strings (which carry passes) redacted.
- Smoke test: no pass, an expired pass and a tampered pass all got 403. Valid passes got 200 with
  `cf-cache-status: MISS` then `HIT` for both R2 and B2. The same address without its pass still got 403.

When redeploying through the API, send the same `cache_options` and `exports` and keep
`secret_text` bindings (`keep_bindings`).

## Setup
Wrangler is only needed for later redeploys. Per-entrypoint caching needs Wrangler 4.107 or newer.

1. In the Cloudflare dashboard for the zone: **Caching > Tiered Cache > Smart Tiered Caching on**.
   Leave Cache Reserve off.
2. `wrangler.toml` already names the main R2 bucket `aoe-hub-file`, the Worker `aoe-hub-download-cdn`
   and the custom domain `files.aoe.name`.
3. From this folder: `npx wrangler deploy`.
4. Add the secrets, one by one, with `npx wrangler secret put <NAME>`:
   - `CDN_PASS_SECRET` (at least 32 random characters, e.g. `openssl rand -hex 32`; same value on the website)
   - `B2_FILES_KEY_ID` and `B2_FILES_APPLICATION_KEY` (best: a separate **read-only** key for this one bucket)
   - `B2_FILES_BUCKET_NAME`, `B2_FILES_ENDPOINT` (e.g. `s3.us-east-005.backblazeb2.com`), `B2_FILES_REGION`
5. Check: opening `https://files.aoe.name/` with no pass must answer 403. To prove the front door is
   not cached, download a file through AOEhub, then open the same address without `?...`. It must be 403.
   A second download of the same file should show `cf-cache-status: HIT`.
6. On the website set `CDN_DOWNLOAD_BASE_URL=https://files.aoe.name` and `CDN_PASS_SECRET`, then restart.
   Put the same `CDN_DOWNLOAD_BASE_URL` in the scanner's settings and redeploy the scanner
   (without `SKIP_SETUP=1`) so re-checks use the CDN.

## Backblaze B2
- A new **private** bucket, separate from the database backups.
- Lifecycle: **Keep only the last version of the file**.
- Application keys limited to this one bucket: read and write for the website and the scanner,
  read-only for this Worker.
- Set a daily cap in B2 Caps & Alerts. Caps cover the whole B2 account, including backups.

## Things to know
- While `CDN_DOWNLOAD_BASE_URL` or `CDN_PASS_SECRET` is missing on the website, downloads use direct
  signed links as before. Removing one of them is the quick way back.
- Every upload gets a fresh storage key, so a replaced file is never mixed up with an old cached one.
- A deleted file cannot be reached any more once the last pass runs out, even if a cached copy lingers.
- The re-check scanner and the text preview read files from a server. Make sure no bot-blocking rule on the zone stops `files.aoe.name`.
- Workers requests count toward Cloudflare's limits; each download counts twice (front door + cached reader).

## Tests
From the repository root: `node --test scripts/tests/b2-storage.test.mjs`.
