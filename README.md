# AOE Hub

**AOE Hub** (Alpha Omega Education) is a free education hub for homeschool, unschool and school families. It is a **Next.js 16** website (React 19, App Router) with **Supabase** (database and sign-in) behind it. Accounts are 18+ only.

- Public site: `aoe.ai` (official, listed by search engines). Private test site: `aoe.name` (not listed by search engines).
- The repository is **public**. Never put keys, passwords, `.env` files, database dumps or member data in it (see "Keeping secrets out of git").

## What is inside

| Part | Where | What it does |
|---|---|---|
| Home page | `public/garden/index.html` | The 3D garden is the home page. `/` and `/garden` are rewritten to it in `next.config.ts`. Signed-in members are sent on to `/experience` by `src/proxy.ts`. |
| Pages and boards | `src/app/` | Experience Board, File Board, Buzzora, Videos, profiles, settings, policies, Watcher/Deacon and Creator panels. |
| Server routes | `src/app/api/` | Sign-up, uploads, downloads, AI chat, moderation, takedown and appeal forms, weekly email links, the Supabase "Before User Created" hook, and the scheduled jobs under `api/cron/`. |
| Database | `supabase/` | `schema.sql` (whole database), `migrations/` (numbered updates 01-31), `parts/` (schema split into four smaller pastes). |
| File storage | Backblaze B2 (shared files up to 512 MB), Cloudflare R2 (AOE Curriculum, previews, profile pictures) | `src/lib/storage/`, with every routing rule in `router.ts`. Uploads wait in a private staging bucket until the scanner has passed them. Downloads can go through the Cloudflare Worker in `workers/download-cdn/`. |
| Outside links | `src/lib/links/`, `src/app/go/` | Approved sites plus up to 3 automatically checked sites per member. Games, apps, web apps, code and skills are shared by link only; archives and files over 512 MB are refused. |
| Virus scanner | `scanner/` | A separate small service (ClamAV on Google Cloud Run). The hub calls it through `src/lib/scanner/`. Deploy with `scripts/deploy-scanner.sh` (see `scanner/README.md`). |
| AI assistant | `src/lib/ai/`, `src/app/api/ai/` | Looks up passages in the hub's own content (pgvector) and answers from them. Keys are added by the Creator in the Creator panel; members may add their own (stored encrypted in Supabase Vault). |
| Weekly email | `src/lib/digest/`, `src/app/api/digest/`, `api/cron/weekly-digest` | Best-posts email, sent through Brevo, **only to members who ticked the box** (off by default). |
| Words and policies | `content/policies/`, `src/lib/i18n/` | Policies (version 1.0) and the interface text in English, Simplified Chinese (zh-CN) and Traditional Chinese (zh-TW). |

There is **no points system** (removed 2026-10-25); only plain counters (views, downloads, followers, files). Files are checked by our own ClamAV scanner, not by VirusTotal.

## Run it on your own computer

You need Node.js 20 or newer (24 works) and npm.

```bash
npm install
cp .env.example .env.local     # then fill in the values; .env.local is gitignored
npm run dev                    # http://localhost:3000
```

Without a `.env.local` the site still builds and runs, but sign-in and real data will not work.

Checks (run before every commit):

```bash
node --test scripts/tests/*.test.mjs    # all tests (plain "npm test" does not exist)
npx tsc --noEmit                        # type check
node scripts/i18n-check.mjs             # every text key exists in all 3 languages
```

## Hosting on cPanel (Node.js app, "standalone")

`next.config.ts` has `output: 'standalone'`. A build then makes a small self-contained server in `.next/standalone` that does not need `node_modules` installed again.

1. **Build** (on your computer, or on the host if it has enough memory):

   ```bash
   npm install
   npm run build
   ```

   `NEXT_PUBLIC_*` values (for example `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) are **baked in at build time**, so they must be set (in `.env.local` or the shell) *before* `npm run build`.
2. **Copy the two folders the standalone server does not copy by itself** (Next 16 docs, "output: standalone"):

   ```bash
   cp -r public .next/standalone/
   mkdir -p .next/standalone/.next && cp -r .next/static .next/standalone/.next/
   ```
3. **Upload** the contents of `.next/standalone` (now including `public` and `.next/static`) to the app folder for this site. In cPanel use **Setup Node.js App**: application root = that folder, startup file = `server.js`. Touch only the AOE folder; other sites on the same cPanel must stay untouched.
4. **Environment variables**: enter them in the Node.js app's settings page (names below). `.env.local` is not copied into the standalone folder; do not upload it.
5. **Start** (cPanel's Restart button does this, or by hand):

   ```bash
   node server.js
   ```

   The server listens on `PORT` (and `HOSTNAME`) if the host sets them, for example `PORT=8080 HOSTNAME=0.0.0.0 node server.js`. cPanel normally sets `PORT` itself.
6. Restart the app after every change to an environment variable.

Reaching the site: on the public site (aoe.ai) set `SITE_URL=https://aoe.ai` and `SITE_PRIVATE=false`. On the private test site (aoe.name) set `SITE_URL=https://aoe.name` and `SITE_PRIVATE=true`. If `SITE_PRIVATE` is missing, the site is treated as private (safe default). Only `SITE_URL` and `SITE_PRIVATE` change between hosts; no code edit is needed.

In Supabase also set **Authentication → URL Configuration** (Site URL and Redirect URLs for the host), switch on the **Before User Created** hook (`https://<site>/api/auth-hooks/before-user-created`) and the captcha, otherwise the region and age checks at sign-up do nothing.

### Visitor address for rate limits

Rate limits for signed-out visitors need the visitor's real address. Only a header written by **our own** proxy can be trusted (a visitor can fake `X-Forwarded-For`), so the hub trusts **no** address header until one of these is set:

- `CLIENT_IP_HEADER`: the name of a header our proxy sets and overwrites (for example `cf-connecting-ip` behind Cloudflare, or `x-real-ip` if Apache/nginx sets it); or
- `TRUSTED_PROXY_COUNT`: how many of our own proxies append to `X-Forwarded-For` (1-5).

Check on the live host which header the proxy really writes, then set **one** of them. Until then: signed-out visitors must sign in to use the hub AI, and other signed-out actions (page translation, takedown form) share one small allowance. Members are always counted by account. The same setting is used to tell Supabase Auth the real visitor address (`Sb-Forwarded-For`); Supabase only accepts that with a server-side secret key, so for now its sign-in limits may still count the server as one person.

## Environment variable names

**Names only. Never write a value into this file, an issue, or a commit.** `.env.example` has the same list with longer notes. Secret = server only; never give it a `NEXT_PUBLIC_` prefix.

### Needed to run

| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project address (Project Settings → API). Baked in at build. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase public (anon) key. Baked in at build. |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret. Supabase server key that skips row security; server only. |
| `SITE_URL` | The site's own address: `https://aoe.ai` on the public site, `https://aoe.name` on the private test site. Read at request time. |
| `SITE_PRIVATE` | `true` = private test site (noindex); `false` = public. Unset counts as private. |
| `CRON_SECRET` | Secret. Long random text that protects the `/api/cron/*` job addresses. Also a GitHub secret (see below). |
| `APP_SIGNING_SECRET` | Secret, 32+ random characters. Signs game links, AI answers and the weekly-email unsubscribe links. Strongly recommended; if missing, a key is derived from the Supabase server key and a warning is logged. |
| `SLACK_BUZZORA_TOKEN` | Secret. Bot token of the Slack app that reads #buzzora-news for the daily Buzzora job (see "Buzzora news from Muse"). On the hub's server only. |
| `SLACK_BUZZORA_CHANNEL` | Optional. Slack channel ID to read (default `C0CT45LV41M`, #buzzora-news). |
| `SLACK_BUZZORA_USER` | Optional. The only Slack user whose messages are read (default `U0CL0BN0Q8H`, Muse/Pipi). |
| `CLIENT_IP_HEADER` or `TRUSTED_PROXY_COUNT` | Real visitor address for rate limits (see above). Set only one. |

### Sign-up protection

| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile ("are you a person?") public key. Baked in at build. |
| `TURNSTILE_SECRET_KEY` | Secret. Server check of the same Turnstile widget (takedown form and signed-out AI questions). Set both Turnstile keys together. |
| `BEFORE_USER_CREATED_HOOK_SECRET` | Secret. The `v1,whsec_...` value Supabase shows for the Before User Created hook. |
| `BAN_HASH_SECRET` | Secret, 32+ random characters. Key for the one-way hash of a closed account's email. Changing it ends every existing ban. Never put it in the database. |
| `GEO_COUNTRY_FILE` | Path to the free DB-IP "IP to Country Lite" CSV (.csv or .csv.gz), kept outside git. If it is missing, **every sign-up is refused** (fail-closed). The footer credits DB-IP (CC-BY 4.0). |
| `GEO_TEST_ALLOW_UNKNOWN_IP_TEST_ONLY` | Test only. **Never set on the real site** (ignored in production anyway). |

### Files and virus scanning

| Name | Purpose |
|---|---|
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Secret. Cloudflare R2 account and API token (Object Read and Write). |
| `R2_BUCKET_NAME` | Main R2 bucket for AOE Curriculum, previews, profile pictures and rings. |
| `R2_STAGING_BUCKET_NAME` | Private staging bucket (7-day auto-delete, see `docs/r2-staging-lifecycle.md`) where uploads wait for the scanner. |
| `B2_FILES_KEY_ID`, `B2_FILES_APPLICATION_KEY` | Secret. Backblaze B2 application key limited to the shared-files bucket. Not the backup key. Without it ordinary uploads are unavailable. |
| `B2_FILES_BUCKET_NAME`, `B2_FILES_ENDPOINT`, `B2_FILES_REGION` | The private B2 bucket, its S3 endpoint (`https://s3.<region>.backblazeb2.com`) and region. Also set on the scanner. |
| `CDN_DOWNLOAD_BASE_URL`, `CDN_PASS_SECRET` | Optional. Address of the download Worker and the secret (32+ characters) shared with it. Empty means direct download links. |
| `URLHAUS_AUTH_KEY` | Optional secret. abuse.ch Auth-Key for the URLhaus list. Empty skips that list. |
| `SCANNER_URL` | Address of the ClamAV scanner service on Cloud Run. |
| `SCANNER_SECRET` | Secret, 24+ random characters. Shared with the scanner service. |
| `SCANNER_CALLER_KEY` | Secret. Key of the Google account the hub uses to make a ticket for calling the scanner. |

### AI assistant and content

| Name | Purpose |
|---|---|
| `GOOGLE_AI_API_KEY`, `GROQ_API_KEY` | Optional. Same providers as the Creator panel's keys; the panel is the normal way to add them. |
| `GEMINI_API_BASE`, `GEMINI_OPENAI_BASE`, `GROQ_API_BASE` | Optional. Override the provider web addresses. |
| `GEMINI_CHAT_MODEL`, `GROQ_CHAT_MODEL`, `QWEN_CHAT_MODEL` | Optional. Override the chat model names. |
| `AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY`, `AI_CHAT_MODEL` | **Development fallback only** (a local Ollama). Do not set on the live site: "localhost" only works on your own computer. |
| `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `EMBEDDING_DOC_PREFIX`, `EMBEDDING_QUERY_PREFIX` | The embedding model that turns posts into vectors (the database column is 768 dimensions). Changing the model means pressing **Update index** in the Creator panel. |
| `AI_MIN_SIMILARITY` | Optional. Minimum match score for a passage to count (default 0.4). |
| `AI_RATE_LIMIT` | Test only: `off` lifts AI limits for requests to localhost. |
| `INDEX_TIMING` | Optional. Any value logs how long each indexing step takes. |
| `YOUTUBE_API_KEY` | Secret. For the weekly Videos picks job (`api/cron/video-picks`). Without it the job just logs that it has nothing to search with. |

### Email

| Name | Purpose |
|---|---|
| `BREVO_API_KEY` | Secret. Brevo key for the weekly email and alert emails. Typed in by the owner only; never shared. Brevo must show the sending domain as authenticated (SPF and DKIM). |
| `ALERT_EMAIL_TO` | Optional. Where storage and scan alerts go. |

### Standard Node settings and tools

`NODE_ENV` (set by Next), `PORT` and `HOSTNAME` (used by `server.js`). `NEXT_PUBLIC_SITE_URL` is only a build-time fallback; do not use it to switch hosts. `scripts/bulk-import.mjs` (a Creator tool, run by hand) reads `IMPORT_EMAIL`, `IMPORT_PASSWORD` and `IMPORT_MAX_FILE_BYTES`.

## The database (Supabase)

- **Migrations 01 to 31** are in `supabase/migrations/` (named `YYYYMMDD_NN_topic.sql`). **All 31 were applied to the live database on Dec 13, 2026** (a full backup was taken first). Number 31 makes `report_to_creator`, `warning_summaries` and `decide_appeal` require two-step sign-in.
- **New, empty Supabase project:** paste `supabase/schema.sql` into **SQL Editor → New query → Run** (it is safe to run twice). If the editor refuses the size, run the four files in `supabase/parts/` in order. `schema.sql` includes migrations **01 to 31**, so no migration needs to be run after it. The four files in `supabase/parts/` include migrations 01 to 31 too.
- **Existing database, a new migration:** take a backup first. Then open the new file in `supabase/migrations/`, paste it into the SQL Editor and run it. Run migrations **in number order**, one at a time; if one errors, stop, do not force it, and fix it before going on. Each file starts with a comment that says what it changes. Add the same change to `schema.sql` so a fresh project matches.
- **First Creator:** sign up normally, then in the SQL Editor run `insert into public.user_roles (user_id, role) select id, 'creator' from public.profiles where name = 'YOUR NAME';`. Roles live in `user_roles`. The Creator role is only ever set this way, never from inside the app.

**Migration 72 (B2 storage):** apply it and deploy the matching code and scanner together. Its checks refuse the old code's uploads, and the new code needs its columns.

## Scheduled jobs (cron)

The job addresses live under `src/app/api/cron/`. Each one is a `POST` that needs the header `Authorization: Bearer <CRON_SECRET>`. The timer that calls them is **GitHub Actions**: `.github/workflows/scheduled-jobs.yml` ("Scheduled hub jobs"). It does nothing until the repository has two **GitHub secrets**: `SITE_URL` (the hub's address) and `CRON_SECRET` (the same value as the hub's `CRON_SECRET`). A cPanel cron job can call the same addresses with `curl -X POST -H "Authorization: Bearer ..." https://<site>/api/cron/<name>` instead.

| When (UTC) | Calls | What it does |
|---|---|---|
| Every 15 minutes | `check-pending-scans`, `index-knowledge` | Finishes uploads whose virus check was still waiting and retries links waiting for a safety check; updates the AI's search data. |
| Every day 03:17 | `purge-trash`, `storage-check`, `rescan`, `purge-blocked-email-records`, then `buzzora`, `video-picks`, `auto-check` | Erases what is 30 days past deletion; warns at 8, 9 and 10 GB of R2 storage and at 80 and 90 GB of B2 storage; re-checks every outside link and tells the Creator about new member websites (inside `sync-link-blocklist`, also available as `recheck-links`); re-checks stored files against fresh virus signatures; deletes 1-year blocked-email records; refreshes Buzzora (news and laws) and checks Videos (see Weekly video picks below); runs the daily automatic policy check (reports only, never deletes or warns). The first four run even if an earlier one fails, and then the job fails so it is noticed. |
| Every Monday 01:41 | `weekly-digest` | Sends the best-posts email to members who opted in (not to those emailed in the last 6 days). Needs `BREVO_API_KEY` in the hub. A manual run does not send real emails. |

## Weekly video picks

The daily timer still calls `video-picks`, but by default the job posts only **one AI-chosen video per rolling 7 days**. It counts `is_ai` posts with category `videos` created in the last 7 days minus 6 hours (`VIDEO_PICKS_WINDOW_GRACE_HOURS`) before searching YouTube. This grace lets the same daily run post reliably a week later even if it starts a little earlier than the previous post was saved. A second run on the same day still skips. When the cap is reached, it logs a skip with the approximate next due date and returns success.

The limit is read from `hub_settings` as `video_picks_weekly_cap`; if that row does not exist, the job uses **1**. The old `video_picks_daily_cap` setting is retired and ignored. `?dry=1` uses the same weekly limit and shows what would be posted without saving anything.

## Daily Buzzora news limit

The AI news job and the Pipi **#buzzora-news** Slack import share one limit: **at most 2 automatic Buzzora news posts per day**. Any future automatic importer should use the same helper in `src/lib/buzzora/news-cap.ts`. It counts Buzzora posts with `is_ai = true`, including posts later moved to the trash. A day runs from **00:00 UTC to the next 00:00 UTC**.

The limit is read from `hub_settings` as `buzzora_news_daily_cap`; if that row does not exist, it is **2**, so no database change is needed. The Creator can set it to 1, or to 0 to pause automatic news; values above 2 are treated as 2. The old `buzzora_daily_cap` setting is retired and ignored. When the limit is reached, the job logs a skip. Dry runs preview at most the same number. If the count cannot be read, nothing is posted.

Posts written by hand by the Creator or a Watcher (`is_ai = false`) are outside this daily limit and do not count toward it. They keep their existing rate limit of 20 posts per person per hour. Weekly video picks have their own separate limit.

## Buzzora news from Muse (Pipi) in Slack

Since Dec 17, 2026 the daily Buzzora job (`/api/cron/buzzora`) first reads the last 26 hours of **#buzzora-news** in the Carita Slack and keeps only messages from Muse (Pipi), user `U0CL0BN0Q8H`. Each item looks like:

```
TITLE: ... | COUNTRY: ... | TYPE: News/Law/Regulation | DATE: YYYY-MM-DD | LINK: https://... | SUMMARY: ...
```

(fields may be on separate lines; several items may be in one message, separated by a line of `---`). Items need an https link that opens, must not repeat a Buzzora post already on the board (same link or same title), and pass the blocked-links check and a moderation check. They are posted as AOEhub with the usual "AI-collected summary. Check the source. Not legal advice." label. If there is no valid item from Pipi that day, the job uses the usual GDELT + Bing search. The job logs counts only.

**Where the settings go:** the job runs on the hub's own server (the cPanel Node.js app), not on GitHub. GitHub Actions only calls the job's address with `CRON_SECRET`. So put `SLACK_BUZZORA_TOKEN` (and, only if different, `SLACK_BUZZORA_CHANNEL` and `SLACK_BUZZORA_USER`) in **cPanel → Setup Node.js App → the hub's app → Environment variables**, then restart the app. Do not put them in GitHub secrets.

**Slack app setup:**
1. Go to https://api.slack.com/apps, choose **Create New App → From scratch**, name it (for example "AOEhub Buzzora reader") and pick the **Carita** workspace.
2. Open **OAuth & Permissions**. Under **Bot Token Scopes** add `channels:history` (use `groups:history` instead if #buzzora-news is private).
3. Click **Install to Workspace** (top of the same page) and allow it.
4. Copy the **Bot User OAuth Token** (starts with `xoxb-`) and paste it as `SLACK_BUZZORA_TOKEN` on the server (step above). Never paste it into chat, code or git.
5. In Slack, open #buzzora-news and type `/invite @AOEhub Buzzora reader` (the app's name), so the app can read the channel.

## GitHub workflows (`.github/workflows/`)

| File | When | What it does | Needs |
|---|---|---|---|
| `secret-scan.yml` | Every push and pull request | Runs gitleaks (v8.30.1, checksum checked) over every commit with `.gitleaks.toml`. Fails if a key or password is found. | nothing |
| `db-checks.yml` | Pushes and pull requests that touch `supabase/**` or the DB test files | Builds a **throwaway** Postgres in the runner from `schema.sql` (twice) and from the old schema plus every migration (twice), then checks row security on every table, that strangers cannot call hub functions, that private columns stay hidden, and so on. Never touches the live database. | nothing |
| `scheduled-jobs.yml` | Timers above, or run by hand | Calls the cron addresses. | secrets `SITE_URL`, `CRON_SECRET` |
| `backup-database.yml` | Every day 09:00 UTC, or by hand | `pg_dump` of the live database, **encrypted with age**, uploaded to a private Backblaze B2 bucket (30 days of daily copies, then one a week). | secrets `SUPABASE_DB_URL` (Session pooler, port 5432), `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET_NAME`, `B2_ENDPOINT`; variable `BACKUP_AGE_PUBLIC_KEY` |

**Backups are OFF until `BACKUP_AGE_PUBLIC_KEY` is set.** The workflow never uploads an unencrypted dump; without the key it stops at its first step with a red "Database backup is OFF" error. To set up: set a low spending cap in Backblaze first, make a private bucket with a 30-day lifecycle rule, make an Application Key limited to that bucket, run `age-keygen -o aoehub-backup.key` on your own computer, keep that key file **offline** (never in GitHub or this folder), and put only the public key (`age1...`) into GitHub → Settings → Secrets and variables → Actions → Variables. Add the secrets directly in GitHub's page, never by pasting them into a chat or a file.

**Restore:** download the `.sql.gz.age` file from B2, then `age -d -i aoehub-backup.key -o backup.sql.gz backup.sql.gz.age && gunzip backup.sql.gz && psql "$SUPABASE_DB_URL" -f backup.sql` against a fresh or target database. Always confirm which database you are pointing at first.

## Keeping secrets out of git

Keys live in `.env.local` on your computer and in the host's settings; member data lives in Supabase. Two checks guard this:

1. **Before each commit:** `.githooks/pre-commit` refuses `.env` files, private working documents, database dumps and key files, then runs [gitleaks](https://github.com/gitleaks/gitleaks) on the staged changes. Turn it on once per clone: `git config core.hooksPath .githooks` (install gitleaks first). Do not skip it with `--no-verify`.
2. **On GitHub:** `secret-scan.yml` (above).

Reviewed false alarms are listed by fingerprint (never by value) in `.gitleaksignore`. Scan the whole history by hand with `gitleaks git --redact .`.

## Folder map

```
src/app/            pages and API routes (one folder per page; *Client.tsx files hold the interactive part)
  api/cron/         the scheduled jobs above
  api/auth-hooks/   Supabase "Before User Created" hook
  api/digest/       weekly-email unsubscribe and preference links
src/components/     TopBar, Footer, boards, forms, shared UI pieces
src/contexts/       sign-in session, theme, language
src/lib/            data access (data/), Supabase clients (supabase/), storage, scanner, AI, digest, email, geo, i18n, policies
src/proxy.ts        runs on every request: session refresh, security headers, signed-in redirect
content/policies/   the policies (version 1.0)
supabase/           schema.sql, migrations/, parts/
scanner/            the ClamAV scanner service
scripts/            tests (scripts/tests/), i18n tools, scanner deploy, bulk import
public/garden/      the 3D garden home page
```

## Moderation when a suspension is lifted

Migration 74 must be applied before deploying this version. When an account changes from suspended to active, migration 74 ends its active posting restrictions in the same transaction and adds a "restriction cleared on unsuspend" entry to the activity log. The warnings, restrictions, suspensions and their history remain, and warning counts do not change.

## Staff moderation history

Migration 75 must be applied before deploying this version. It lets the unlocked Creator, Watchers and Deacons read an account's moderation history through the shared review panel. The view is read only and does not change what ordinary members can see.

## Notification after lifting a suspension

Migration 76 updates the database notification to say that past warnings stay on the member's record. The site translates both the new notification and notifications saved before this change.
