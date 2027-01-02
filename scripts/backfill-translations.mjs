#!/usr/bin/env node
// Paced backfill script for the 19 pre-translated languages (UI strings + existing content).
// Calls the hub's protected /api/cron/translate-queue endpoint in paced batches with
// exponential backoff on 429/5xx so it stays comfortably inside Gemini/Groq free limits.
//
// Usage (DO NOT run without owner approval):
//   SITE_URL=https://aoe.ai CRON_SECRET=... node scripts/backfill-translations.mjs --dry-run
//   SITE_URL=https://aoe.ai CRON_SECRET=... node scripts/backfill-translations.mjs --pace-ms=4500 --max-runs=50
//   SITE_URL=https://aoe.ai CRON_SECRET=... node scripts/backfill-translations.mjs --ui-only --lang=ja

import { pathToFileURL } from "node:url";

export const DEFAULT_PACE_MS = 4500; // ~13 RPM, inside Gemini free-tier 15 RPM
export const DEFAULT_MAX_RUNS = 100;

export function parseArgs(argv) {
  const opts = {
    dryRun: false,
    uiOnly: false,
    contentOnly: false,
    lang: "",
    paceMs: DEFAULT_PACE_MS,
    maxRuns: DEFAULT_MAX_RUNS,
    maxItems: 2,
    maxUiChunks: 2,
  };
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--ui-only") opts.uiOnly = true;
    else if (arg === "--content-only") opts.contentOnly = true;
    else if (arg.startsWith("--lang=")) opts.lang = arg.slice("--lang=".length).trim();
    else if (arg.startsWith("--pace-ms=")) opts.paceMs = Math.max(0, Number(arg.slice("--pace-ms=".length)) || DEFAULT_PACE_MS);
    else if (arg.startsWith("--max-runs=")) opts.maxRuns = Math.max(1, Number(arg.slice("--max-runs=".length)) || DEFAULT_MAX_RUNS);
    else if (arg.startsWith("--max-items=")) opts.maxItems = Math.max(0, Number(arg.slice("--max-items=".length)) || 0);
    else if (arg.startsWith("--max-ui-chunks=")) opts.maxUiChunks = Math.max(0, Number(arg.slice("--max-ui-chunks=".length)) || 0);
  }
  if (opts.uiOnly) opts.maxItems = 0;
  if (opts.contentOnly) opts.maxUiChunks = 0;
  return opts;
}

export function computeBackoffMs(attempt, baseMs = 5000, maxMs = 120_000) {
  return Math.min(maxMs, baseMs * Math.pow(2, attempt));
}

export function buildQueueUrl(siteUrl, opts) {
  const base = siteUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({
    maxItems: String(opts.maxItems),
    maxUiChunks: String(opts.maxUiChunks),
    paceMs: String(opts.paceMs),
  });
  if (opts.lang) params.set("lang", opts.lang);
  return `${base}/api/cron/translate-queue?${params.toString()}`;
}

export async function runBackfillLoop(opts, deps = {}) {
  const siteUrl = deps.siteUrl ?? process.env.SITE_URL ?? "";
  const cronSecret = deps.cronSecret ?? process.env.CRON_SECRET ?? "";
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? console.log;

  if (opts.dryRun) {
    const url = buildQueueUrl(siteUrl || "https://aoe.ai", opts);
    log(`[dry-run] Would POST ${url} up to ${opts.maxRuns} runs, paced every ${opts.paceMs}ms.`);
    return { runs: 0, totalUiFilled: 0, totalContentSaved: 0, stoppedReason: "dry-run" };
  }

  if (!siteUrl || !cronSecret) {
    throw new Error("SITE_URL and CRON_SECRET environment variables are required.");
  }

  const url = buildQueueUrl(siteUrl, opts);
  let runs = 0;
  let totalUiFilled = 0;
  let totalContentSaved = 0;
  let totalPossiblyIncomplete = 0;
  const finish = (stoppedReason) => {
    log("Possibly incomplete warnings: " + totalPossiblyIncomplete);
    return { runs, totalUiFilled, totalContentSaved, totalPossiblyIncomplete, stoppedReason };
  };
  let consecutiveErrors = 0;

  while (runs < opts.maxRuns) {
    if (runs > 0 && opts.paceMs > 0) await sleep(opts.paceMs);
    let res;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${cronSecret}` },
      });
    } catch (err) {
      consecutiveErrors++;
      if (consecutiveErrors > 4) return finish("network-error");
      await sleep(computeBackoffMs(consecutiveErrors - 1));
      continue;
    }

    if (res.status === 429 || res.status >= 500) {
      consecutiveErrors++;
      if (consecutiveErrors > 4) return finish(`http-${res.status}`);
      await sleep(computeBackoffMs(consecutiveErrors - 1));
      continue;
    }

    if (!res.ok) {
      return finish(`http-${res.status}`);
    }

    consecutiveErrors = 0;
    const data = await res.json();
    runs++;
    totalUiFilled += Number(data.uiStringsFilled ?? 0);
    totalContentSaved += Number(data.translationsSaved ?? 0);
    log(`Run ${runs}: uiFilled=${data.uiStringsFilled ?? 0}, contentSaved=${data.translationsSaved ?? 0}, paused=${Boolean(data.paused)}`);
    if (Array.isArray(data.failures) && data.failures.length) log("Failures: " + JSON.stringify(data.failures));
    const warnings = Array.isArray(data.warnings)
      ? data.warnings.filter((w) => w && typeof w === "object" && w.reason === "possibly_incomplete")
      : [];
    for (const w of warnings) {
      const id = w.id ?? w.itemId ?? w.key ?? "unknown";
      const field = w.field ?? w.key ?? "unknown";
      log("Warning: " + JSON.stringify({ id, lang: w.lang ?? "unknown", field, reason: w.reason }));
    }
    totalPossiblyIncomplete += warnings.length;
    log("Run " + runs + " possibly_incomplete=" + warnings.length);

    if (data.paused) {
      return finish("daily-cap-paused");
    }
    if ((data.uiChunksRun ?? 0) === 0 && (data.itemsProcessed ?? 0) === 0) {
      return finish("complete");
    }
  }

  return finish("max-runs");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  runBackfillLoop(opts)
    .then((summary) => {
      console.log("Backfill finished:", JSON.stringify(summary));
    })
    .catch((err) => {
      console.error("Backfill error:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
