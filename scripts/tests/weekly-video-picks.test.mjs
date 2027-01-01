import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));
const DAY = 86_400_000;
const HOUR = 3_600_000;
const WINDOW = 7 * DAY - 6 * HOUR;
const NOW = Date.parse("2027-01-08T03:17:00Z");

const video = (age, extra = {}) => ({
  category: "videos", is_ai: true, created_at: new Date(NOW - age).toISOString(),
  link_url: "https://example.test/old", body: "old post", ...extra,
});

function fixture({ rows = [], settings = { video_picks_daily_cap: 3 }, countFails = false } = {}) {
  const state = { rows: rows.map((r) => ({ ...r })), searches: 0, youtube: 0, writes: 0, settingsRead: [], logs: [] };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [NOW])); }
    static now() { return NOW; }
  }
  const db = {
    from(table) {
      const filters = [];
      let ordering = null, limit = Infinity, single = false, inserted = null;
      const run = () => {
        if (table === "hub_settings") {
          const key = filters.length ? keyRead : null;
          if (key) state.settingsRead.push(key);
          return { data: key && Object.hasOwn(settings, key) ? { value: settings[key] } : null, error: null };
        }
        assert.equal(table, "experience_posts");
        if (inserted) {
          state.writes++;
          state.rows.push({ ...inserted, created_at: new Date(NOW).toISOString() });
          return { error: null };
        }
        let found = state.rows.filter((r) => filters.every((f) => f(r)));
        const count = found.length;
        if (ordering) found = [...found].sort((a, b) => ordering(a, b));
        found = found.slice(0, limit);
        if (countFails && isWeekly) return { data: null, count: null, error: { message: "read failed" } };
        return { data: single ? found[0] : found, count, error: null };
      };
      let keyRead = null, isWeekly = false;
      const q = {
        select() { return q; },
        eq(k, v) { keyRead = k === "key" ? v : keyRead; filters.push((r) => r[k] === v); return q; },
        gte(k, v) { if (k === "created_at" && Date.parse(v) === NOW - WINDOW) isWeekly = true; filters.push((r) => Date.parse(r[k]) >= Date.parse(v)); return q; },
        ilike() { filters.push(() => false); return q; },
        in(k, vs) { filters.push((r) => vs.includes(r[k])); return q; },
        order(k, { ascending }) { ordering = (a, b) => (Date.parse(a[k]) - Date.parse(b[k])) * (ascending ? 1 : -1); return q; },
        limit(n) { limit = n; return q; },
        maybeSingle() { single = true; return q; },
        insert(r) { inserted = r; return q; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      return q;
    },
    rpc: async () => ({ data: [], error: null }),
  };
  const fetch = async (input) => {
    const u = new URL(input);
    state.youtube++;
    assert.equal(u.hostname, "www.googleapis.com");
    let body;
    if (u.pathname.endsWith("/search")) {
      state.searches++;
      body = { items: [1, 2, 3].map((n) => ({ id: { videoId: "v" + n } })) };
    } else if (u.pathname.endsWith("/videos")) {
      body = { items: [1, 2, 3].map((n) => ({ id: "v" + n, snippet: { title: "Learning video " + n, channelTitle: "Channel " + n, description: "Learning at home" }, contentDetails: { duration: "PT5M" } })) };
    } else if (u.pathname.endsWith("/commentThreads")) body = { items: [] };
    else throw new Error("Unexpected request " + u.pathname);
    return { ok: true, json: async () => body };
  };
  const mocks = {
    "server-only": {},
    "@/lib/supabase/service": { createServiceRoleClient: () => db },
    "@/lib/ai/server/hub-ai": {
      hubChat: async () => ({ text: JSON.stringify([1, 2, 3].map((n) => ({ id: "v" + n, score: 10 - n, blurb: "A useful explanation of learning at home together." }))) }),
    },
    "@/lib/ai/server/embeddings": { embedTexts: async (texts) => texts.map(() => []) },
    "@/lib/ai/server/embedding-models": { getLiveEmbeddingModel: async () => "test" },
    "system-user": { ensureSystemUser: async () => { state.writes++; return "system"; } },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/server-secrets": { isCronRequest: () => true },
  };
  const cache = new Map();
  function load(rel) {
    const file = path.join(root, rel);
    if (cache.has(file)) return cache.get(file);
    const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = { exports: {} };
    const local = (id) => {
      if (id in mocks) return mocks[id];
      if (id === "./system-user") return mocks["system-user"];
      if (id.startsWith("@/")) return load("src/" + id.slice(2) + ".ts");
      if (id.startsWith(".")) return load(path.relative(root, path.resolve(path.dirname(file), id)) + ".ts");
      return require(id);
    };
    new Function("require", "module", "exports", "fetch", "process", "Date", "console", js)(
      local, mod, mod.exports, fetch, { env: { YOUTUBE_API_KEY: "test-key" } }, FakeDate,
      { ...console, log: (...args) => state.logs.push(args.join(" ")) },
    );
    cache.set(file, mod.exports);
    return mod.exports;
  }
  return { state, run: load("src/lib/buzzora/video-picks.ts").runVideoPicks, POST: load("src/app/api/cron/video-picks/route.ts").POST };
}

test("weekly cap reached: no YouTube search, and the cron route returns success", async () => {
  const f = fixture({ rows: [video(2 * DAY)] });
  const res = await f.POST(new Request("https://hub.test/api/cron/video-picks", { method: "POST" }));
  assert.equal(res.status, 200);
  const report = await res.json();
  assert.equal(report.remainingThisWeek, 0);
  assert.equal(f.state.youtube, 0);
  assert.equal(f.state.writes, 0);
  assert.match(report.log.join("\n"), /video picks: weekly cap reached \(1\/1 in last 7 days minus 6 hours\), next due ~2027-01-12T21:17:00.000Z/);
  assert.equal(f.state.logs.length, 1);
  assert.equal(f.state.settingsRead.includes("video_picks_daily_cap"), false);
});

test("when due, exactly one video is posted; unrelated and member posts do not count", async () => {
  const f = fixture({ rows: [video(DAY, { is_ai: false }), video(DAY, { category: "philosophy" })] });
  const first = await f.run({ maxPosts: 3 });
  assert.equal(first.remainingThisWeek, 1);
  assert.equal(first.posted.length, 1);
  const added = f.state.rows.slice(2);
  assert.equal(added.length, 1);
  assert.equal(added[0].is_ai, true);
  assert.equal(added[0].category, "videos");
  const searches = f.state.searches;
  const second = await f.run();
  assert.equal(second.posted.length, 0);
  assert.equal(f.state.searches, searches);
});

test("daily timer grace: a video from 7 days minus 30 seconds ago is due, one from 6.5 days ago is not", async () => {
  const due = fixture({ rows: [video(7 * DAY - 30_000)] });
  assert.equal((await due.run()).posted.length, 1);
  assert.equal(due.state.searches, 3);

  const early = fixture({ rows: [video(6.5 * DAY)] });
  assert.equal((await early.run()).posted.length, 0);
  assert.equal(early.state.youtube, 0);
});

test("weekly window includes exactly 7 days minus 6 hours and expires 1 ms later", async () => {
  for (const age of [WINDOW - 1, WINDOW]) {
    const f = fixture({ rows: [video(age)] });
    assert.equal((await f.run()).posted.length, 0);
    assert.equal(f.state.youtube, 0);
  }
  const due = fixture({ rows: [video(WINDOW + 1)] });
  assert.equal((await due.run()).posted.length, 1);
  assert.equal(due.state.searches, 3);
});

test("a configured weekly cap overrides the default and controls the next due date", async () => {
  const f = fixture({ rows: [video(6 * DAY), video(4 * DAY), video(DAY)], settings: { video_picks_weekly_cap: 2 } });
  assert.match((await f.run()).log.join("\n"), /weekly cap reached \(3\/2 in last 7 days minus 6 hours\), next due ~2027-01-10T21:17:00.000Z/);
  const more = fixture({ rows: [video(DAY)], settings: { video_picks_weekly_cap: 2 } });
  assert.equal((await more.run()).posted.length, 1);
});

test("dry run previews one video without writing, and respects the weekly cap", async () => {
  const f = fixture();
  const res = await f.POST(new Request("https://hub.test/api/cron/video-picks?dry=1", { method: "POST" }));
  const report = await res.json();
  assert.equal(res.status, 200);
  assert.equal(report.dry, true);
  assert.equal(report.posted.length, 1);
  assert.equal(report.scores.length, 3);
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.rows.length, 0);

  const capped = fixture({ rows: [video(DAY)] });
  const skipped = await capped.run({ dry: true });
  assert.equal(skipped.posted.length, 0);
  assert.equal(capped.state.youtube, 0);
  assert.equal(capped.state.writes, 0);
});

test("a failed weekly count stops before searching", async () => {
  const f = fixture({ countFails: true });
  await assert.rejects(f.run(), /Could not count this week's video posts/);
  assert.equal(f.state.youtube, 0);
});
