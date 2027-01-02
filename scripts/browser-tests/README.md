# Language menu browser tests

Build and start the app against local mock services, then run from the repository root:

```sh
AOE_TEST_BASE_URL=http://127.0.0.1:3298 AOE_TEST_MOCK_AUTH_URL=http://127.0.0.1:18881 node node_modules/playwright/cli.js test -c scripts/browser-tests/playwright.config.mjs
```

Playwright is optional and is not installed as a project dependency. Use a locally available installation by linking it into `node_modules/playwright`, or set `PLAYWRIGHT_MODULE` to its directory and run that directory's `cli.js`. The mock data must include Finnish and Hebrew.

- `AOE_TEST_BASE_URL`: running app, default `http://127.0.0.1:3298`.
- `AOE_TEST_MOCK_AUTH_URL`: local mock authentication server for the signed-in settings test. Without it, that test is skipped.
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE`: browser executable. The config uses `/usr/bin/google-chrome` when present.

Output is written to `scripts/test-results`; use `--output /tmp/aoe-browser-tests` to put it elsewhere.
