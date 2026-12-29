# AOEhub virus scanner

A small service that checks every uploaded file for viruses with ClamAV (plus the
free extra signature sources from clamav-unofficial-sigs: Sanesecurity, Bofhland,
Winnow, Porcupine, interServer, Linux Malware Detect) and, when the file is clean,
moves it from the private staging bucket to its final place (the private Backblaze B2 file bucket, or
the main R2 bucket for AOE Curriculum and preview videos).

Runs on Google Cloud Run (8 GB memory, scales to zero; you pay only while it works).

## What it refuses to let through
- new uploads that are archives (zip, rar, 7z, tar, gz ...), even when renamed. Documents that are
  zips inside (docx, xlsx, pptx, odt, epub, apkg ...) are welcome, and the common ones must hold
  the files that kind of document really has
- anything ClamAV recognises as a virus, trojan, phishing page or malicious script
- a virus hidden inside a zip (nested up to 12 levels)
- password-protected archives (they cannot be checked)
- Office files with macros
- files the engine cannot fully inspect (too big, too many files inside)
- potentially unwanted programs

## Settings (given by `scripts/deploy-scanner.sh`, kept in Google Secret Manager)
SCANNER_SECRET, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME,
R2_STAGING_BUCKET_NAME, B2_FILES_KEY_ID, B2_FILES_APPLICATION_KEY, B2_FILES_BUCKET_NAME,
B2_FILES_ENDPOINT, B2_FILES_REGION.

Plain settings: SCAN_MAX_BYTES=536870912 and the optional CDN_DOWNLOAD_BASE_URL. With that set, weekly
re-checks read files through the download CDN (only that host is accepted) and fall back to storage.
The scanner never needs CDN_PASS_SECRET.

Accepted destinations: r2, b2, none. Accepted sources: staging, main, b2. Files over 16 MB go to B2
in 16 MB pieces, each read pinned to the scanned copy's ETag.

The first deploy that adds B2, and any change to CDN_DOWNLOAD_BASE_URL, must run WITHOUT SKIP_SETUP=1.

## Looking at it
- `GET /status` shows whether the engine is ready (Google keeps the word "healthz" for itself on Cloud Run, so it is not used).
- `GET /layers` (with the secret) lists the signature collections the engine has loaded.

## Deploy
From the project folder, after `gcloud auth login`:

    scripts/deploy-scanner.sh YOUR_PROJECT_ID us-central1

## Test it on your own computer (needs Docker)
    cd scanner && docker build -t aoehub-scanner:test .
    docker run -p 8080:8080 --env-file your-test.env aoehub-scanner:test
    curl localhost:8080/healthz

Limits: 512 MB per file for everyone. SCAN_MAX_BYTES may lower that but not raise it. ClamAV's own
inner limits stay higher so that unpacked documents can still be checked.

## Updating the scanner later
    SKIP_SETUP=1 scripts/deploy-scanner.sh YOUR_PROJECT_ID us-central1
sends only the new code (services, permissions and keys are already in place).

## Script-in-zip rules switched off

Sanesecurity's `Foxhole.JS_Zip_*` rules flag any zip that contains a `.js` file (made for email).
Games are zips of scripts, so `ignore-js-zip.sh` lists those rules in `aoehub-js-zip.ign2` at start and
every 10 minutes (so new rules of that family are covered). The scanner's own check in `inspect.mjs` still
refuses scripts inside zips for every post that is not a game or app.

## Wrong-secret lockout and lazy engine start

- An address that sends the wrong secret 5 times in 10 minutes gets an instant 429 for 30 minutes (kept in memory only).
- `start.sh` starts only the Node service at boot. The ClamAV engine starts when the first request with the right
  secret arrives (the service writes `/tmp/engine-wanted`). A stranger who wakes the scanner costs about a second.
- The scanner stays public to Google (a service-account key is blocked by the default organization policy); the secret is its lock.
