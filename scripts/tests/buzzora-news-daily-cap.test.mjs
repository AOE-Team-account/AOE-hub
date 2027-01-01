import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));

function fixture({ rows = [], settings = { buzzora_daily_cap: 5 }, slack = [], countFails = false, onWrite = null } = {}) {
  const state = {
    now: Date.parse("2027-01-08T03:17:00Z"),
    rows: rows.map((r) => ({ ...r })), searches: 0, slackCalls: 0, logs: [], settingsRead: [], failCount: countFails,
  };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [state.now])); }
    static now() { return state.now; }
  }
  const db = {
    from(table) {
      const filters = [];
      let inserted = null, single = false, counting = false, removing = false;
      const run = () => {
        if (table === "buzz_seen_urls") return { data: [], error: null };
        if (table === "hub_settings") {
          const key = filters.key;
          state.settingsRead.push(key);
          return { data: Object.hasOwn(settings, key) ? { value: settings[key] } : null, error: null };
        }
        assert.equal(table, "experience_posts");
        if (inserted) {
          state.rows.push({ ...inserted, created_at: new Date(state.now).toISOString() });
          return { error: null };
        }
        if (counting && state.failCount) return { data: null, count: null, error: { message: "read failed" } };
        if (removing) throw new Error("unexpected delete");
        const found = state.rows.filter((r) => filters.every((f) => f(r)));
        return { data: single ? found[0] ?? null : found, count: found.length, error: null };
      };
      const q = {
        select(_cols, opts) { counting = !!opts?.count; return q; },
        eq(k, v) { if (table === "hub_settings") filters.key = v; filters.push((r) => r[k] === v); return q; },
        gte(k, v) { filters.push((r) => Date.parse(r[k]) >= Date.parse(v)); return q; },
        lt(k, v) { filters.push((r) => Date.parse(r[k]) < Date.parse(v)); return q; },
        in() { return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle() { single = true; return q; },
        insert(r) { inserted = r; return q; },
        upsert() { return q; },
        delete() { if (table !== "buzz_seen_urls") removing = true; return q; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      return q;
    },
    rpc: async () => ({ data: false, error: null }),
  };
  const fetch = async (input) => {
    const u = new URL(String(input));
    assert.equal(u.hostname, "slack.com");
    state.slackCalls++;
    return { ok: true, json: async () => ({ ok: true, messages: slack.map((n) => ({
      user: "U0CL0BN0Q8H",
      text: "TITLE: Slack home education story " + n + " | COUNTRY: Canada | TYPE: News | DATE: 2027-01-07 | LINK: https://slack.example.gov/" + n + " | SUMMARY: New home education rules were proposed for families.",
    })) }) };
  };
  const candidates = [1, 2, 3, 4].map((n) => ({ url: "https://news.example.gov/" + n, title: "Home education headline " + n, domain: "news.example.gov", via: "gdelt" }));
  const mocks = {
    "server-only": {},
    "@/lib/supabase/service": { createServiceRoleClient: () => db },
    "@/lib/ai/server/hub-ai": {
      hubChat: async (messages) => {
        const content = messages[1].content;
        if (messages[0].content.startsWith("You check news summaries")) {
          const items = content.split("\n").filter((line) => line.startsWith("#"));
          return { text: JSON.stringify(items.map((_, i) => ({ n: i + 1, ok: true }))) };
        }
        if (content.startsWith("Headline:")) {
          const n = content.match(/headline (\d+)/i)?.[1] ?? String(state.rows.length);
          if (onWrite) onWrite(state);
          return { provider: "test", text: JSON.stringify({
            skip: false, title: "Canada — home education changes number " + n + " batch " + state.searches,
            kind: "news", country: "Canada",
            summary: "Canada proposed new home education rules. The proposal affects families who teach their children at home.",
            limits: "This is only a proposal and is not final.", published: "",
          }) };
        }
        // The triage prompt receives a JSON list of headlines.
        const start = content.indexOf("["), end = content.lastIndexOf("]");
        const list = JSON.parse(content.slice(start, end + 1));
        return { provider: "test", text: JSON.stringify(list.map((x) => ({ id: x.id, keep: true, story: "story " + x.id }))) };
      },
    },
    discover: { discoverCandidates: async () => { state.searches++; return { candidates, log: [] }; } },
    trusted: { isTrustedSource: () => true },
    "safe-fetch": {
      safeFetchText: async (url) => ({ status: 200, contentType: "text/html", text: url }),
      pageToText: (got) => ({ title: "Home education headline " + got.split("/").pop(), text: "Families and schools. ".repeat(40), siteName: "Government" }),
    },
    "system-user": { ensureSystemUser: async () => "system" },
  };
  const env = slack.length ? { SLACK_BUZZORA_TOKEN: "test-token" } : {};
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
      if (id.startsWith("./") && id.slice(2) in mocks) return mocks[id.slice(2)];
      if (id.startsWith("@/")) return load("src/" + id.slice(2) + ".ts");
      if (id.startsWith(".")) return load(path.relative(root, path.resolve(path.dirname(file), id)) + ".ts");
      return require(id);
    };
    new Function("require", "module", "exports", "fetch", "process", "Date", "console", js)(
      local, mod, mod.exports, fetch, { env }, FakeDate,
      { ...console, log: (...args) => state.logs.push(args.join(" ")), error: (...args) => state.logs.push(args.join(" ")) },
    );
    cache.set(file, mod.exports);
    return mod.exports;
  };
  return {
    state,
    setSlack(enabled) {
      if (enabled) {
        slack.splice(0, slack.length, 1, 2, 3);
        env.SLACK_BUZZORA_TOKEN = "test-token";
      } else {
        slack.splice(0);
        delete env.SLACK_BUZZORA_TOKEN;
      }
    },
    run: (opts) => load("src/lib/buzzora/collect.ts").runBuzzora(opts),
    pipi: (opts = { dry: false, limit: 10 }) => load("src/lib/buzzora/pipi-slack.ts").collectFromPipi(opts),
    cap: load("src/lib/buzzora/news-cap.ts"),
  };
}

const news = (created_at = "2027-01-08T00:00:00.000Z", extra = {}) => ({
  board: "buzzora", is_ai: true, created_at, title: "Earlier article", ...extra,
});
const automated = (state) => state.rows.filter((r) => r.board === "buzzora" && r.is_ai && r.created_at >= "2027-01-08T00:00:00" && r.created_at < "2027-01-09T00:00:00");
const capped = (report) => report.log.some((l) => l.includes("buzzora news: daily cap reached"));

test("AI news: two posts are allowed, the third is skipped, and the retired setting is ignored", async () => {
  const f = fixture({ rows: [
    news("2027-01-08T01:00:00.000Z", { is_ai: false, title: "Hand-written" }),
    news("2027-01-08T01:00:00.000Z", { board: "experience", category: "videos", title: "Video" }),
    news("2027-01-07T23:59:59.999Z", { title: "Yesterday" }),
    news("2027-01-09T00:00:00.000Z", { title: "Tomorrow" }),
  ] });
  const first = await f.run({ maxPosts: 10 });
  assert.equal(first.posted.length, 2, JSON.stringify(first));
  assert.equal(automated(f.state).length, 2);
  assert.ok(capped(first), JSON.stringify(first));
  const searches = f.state.searches;
  const again = await f.run();
  assert.equal(again.posted.length, 0);
  assert.equal(f.state.searches, searches);
  assert.ok(capped(again));
  assert.ok(f.state.logs.some((l) => l.includes("daily cap reached (2/2 today, UTC)")));
  assert.ok(!f.state.settingsRead.includes("buzzora_daily_cap"));
  assert.ok(f.state.settingsRead.includes("buzzora_news_daily_cap"));
});

test("Slack import: two posts are allowed and the third is skipped", async () => {
  const f = fixture({ slack: [1, 2, 3] });
  const first = await f.pipi();
  assert.equal(first.posted.length, 2, JSON.stringify(first));
  assert.equal(first.counts.skipped["daily-limit"], 1);
  assert.ok(capped(first));
  const calls = f.state.slackCalls;
  const again = await f.pipi();
  assert.equal(again.posted.length, 0);
  assert.equal(again.used, true);
  assert.equal(f.state.slackCalls, calls);
  assert.ok(capped(again));
  const job = await f.run();
  assert.equal(job.posted.length, 0);
  assert.equal(f.state.searches, 0);
});

test("Slack and AI news share one count in both directions", async () => {
  const a = fixture({ slack: [1] });
  assert.equal((await a.run()).posted.length, 1);
  a.setSlack(false);
  const ai = await a.run();
  assert.equal(ai.posted.length, 1, JSON.stringify(ai));
  assert.equal((await a.cap.getBuzzoraNewsCap()).count, 2);
  const stopped = await a.run();
  assert.equal(stopped.posted.length, 0);
  assert.ok(capped(stopped));

  const b = fixture();
  assert.equal((await b.run({ maxPosts: 1 })).posted.length, 1);
  b.setSlack(true);
  const slack = await b.run();
  assert.equal(slack.posted.length, 1, JSON.stringify(slack));
  assert.ok(slack.posted[0].title.startsWith("Slack home education"));
  assert.equal((await b.cap.getBuzzoraNewsCap()).count, 2);
  assert.ok(capped(slack));
});

test("the day resets at midnight UTC", async () => {
  const f = fixture({ rows: [news("2027-01-08T00:00:00.000Z"), news("2027-01-08T23:00:00.000Z")] });
  f.state.now = Date.parse("2027-01-08T23:59:59.999Z");
  assert.equal((await f.cap.getBuzzoraNewsCap()).remaining, 0);
  f.state.now = Date.parse("2027-01-09T00:00:00.000Z");
  assert.equal((await f.cap.getBuzzoraNewsCap()).remaining, 2);
  const r = await f.run();
  assert.equal(r.posted.length, 2, JSON.stringify(r));
});

test("a post added during processing still blocks the final insert", async () => {
  const f = fixture({ rows: [news()], onWrite: (state) => {
    if (state.rows.length === 1) state.rows.push(news(undefined, { title: "Another import" }));
  } });
  const r = await f.run();
  assert.equal(r.posted.length, 0, JSON.stringify(r));
  assert.ok(capped(r));
  assert.equal((await f.cap.getBuzzoraNewsCap()).count, 2);
});

test("concurrent AI and Slack runs cannot exceed the shared cap", async () => {
  const f = fixture({ slack: [1, 2] });
  await Promise.all([f.run(), f.pipi()]);
  assert.equal((await f.cap.getBuzzoraNewsCap()).count, 2);
  const g = fixture();
  await Promise.all([g.run(), g.run()]);
  assert.equal((await g.cap.getBuzzoraNewsCap()).count, 2);
});

test("dry runs respect the cap and save nothing", async () => {
  for (const slack of [[], [1, 2, 3]]) {
    const f = fixture({ slack, rows: [news()] });
    const r = await f.run({ dry: true });
    assert.equal(r.posted.length, 1, JSON.stringify(r));
    assert.equal(f.state.rows.length, 1);
    if (slack.length) assert.ok(r.posted[0].title.startsWith("Slack home education"));
  }
});

test("the new setting can lower or pause the cap, and a failed count posts nothing", async () => {
  const lower = fixture({ settings: { buzzora_news_daily_cap: 1 } });
  assert.equal((await lower.run()).posted.length, 1);
  const paused = fixture({ settings: { buzzora_news_daily_cap: 0 } });
  assert.equal((await paused.run()).posted.length, 0);
  const higher = fixture({ settings: { buzzora_news_daily_cap: 5 } });
  assert.equal((await higher.run()).posted.length, 2);
  for (const slack of [[], [1]]) {
    const f = fixture({ slack, countFails: true });
    await assert.rejects(() => f.run(), /Could not count/);
    if (slack.length) await assert.rejects(() => f.pipi(), /Could not count/);
    assert.equal(f.state.rows.length, 0);
  }
});
