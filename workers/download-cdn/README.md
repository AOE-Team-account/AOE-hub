# AOEhub download CDN (Cloudflare Worker)

When a signed-in member presses Download, AOEhub checks their access as before, counts the
download, and sends them here with a pass that lasts 5 minutes and fits one file only.
The buckets stay private.

## How it works
- Front door (`src/core.mjs`): checks the HMAC-SHA256 pass, then streams the file as a download.
- **Backblaze B2:** `fetch()` to B2's S3 API with an AWS SigV4 header signature and
  `cf.cacheEverything` + `cf.cacheTtl`. The inner address is just `https://<bucket>.<endpoint>/<key>`,
  so the cache key never contains the pass.
- **Cloudflare R2:** read through the `R2_FILES` binding behind an inner `CachedR2` entrypoint that
  uses Workers Cache (tiered automatically). Caching is switched **off** on the front door so that
  every pass is checked. Never switch `exports.default.cache` on. Set `R2_CACHE = "off"` to read R2
  directly without this cache.
- The Workers Cache API (`caches.default`) is not used, because it skips tiered cache.
- Cache time: 7 days normally, 30 days for AOE Curriculum (`CDN_TTL_SECONDS`, `CDN_CURRICULUM_TTL_SECONDS`).
  Browsers get `private, no-store`.
- Single `Range` requests and `HEAD` are supported.

## Setup
Needs Wrangler 4.69 or newer.

1. In the Cloudflare dashboard for the zone: **Caching > Tiered Cache > Smart Tiered Caching on**.
   Leave Cache Reserve off.
2. In `wrangler.toml` put the main R2 bucket name (the value of `R2_BUCKET_NAME`) in place of
   `REPLACE_WITH_R2_BUCKET_NAME`. The route is the custom domain `files.aoe.name`; change it there
   if you prefer another name in the same zone.
3. From this folder: `npx wrangler deploy`.
4. Add the secrets, one by one, with `npx wrangler secret put <NAME>`:
   - `CDN_PASS_SECRET` (at least 32 random characters, e.g. `openssl rand -hex 32`; same value on the website)
   - `B2_FILES_KEY_ID` and `B2_FILES_APPLICATION_KEY` (best: a separate **read-only** key for this one bucket)
   - `B2_FILES_BUCKET_NAME`, `B2_FILES_ENDPOINT` (e.g. `s3.us-west-004.backblazeb2.com`), `B2_FILES_REGION`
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
- Workers requests count toward Cloudflare's limits; R2 downloads count twice (front door + cached reader).

## Tests
From the repository root: `node --test scripts/tests/b2-storage.test.mjs`.
