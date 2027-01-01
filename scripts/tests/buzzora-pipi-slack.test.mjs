import { test } from "node:test";
import assert from "node:assert/strict";

const root = new URL("../../", import.meta.url);
const P = await import(new URL("src/lib/buzzora/pipi-parse.ts", root).href);
// server-only is a Next.js build marker that plain node cannot load, and the real database and AI modules
// are not needed (every outside call is mocked): run a copy with those imports replaced by stubs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pipi-"));
const src = (f) => fs.readFileSync(new URL(f, root), "utf8");
fs.writeFileSync(path.join(tmp, "pipi-parse.ts"), src("src/lib/buzzora/pipi-parse.ts"));
fs.writeFileSync(path.join(tmp, "text.ts"), src("src/lib/buzzora/text.ts"));
fs.writeFileSync(path.join(tmp, "stubs.ts"), "export const createServiceRoleClient = () => { throw new Error('not in tests'); };\nexport const hubChat = createServiceRoleClient;\nexport const safeFetchText = createServiceRoleClient;\nexport const ensureSystemUser = async () => 'system';\n");
for (const [file, pairs] of Object.entries({
  "news-cap.ts": [["@/lib/supabase/service", "./stubs.ts"], ["./settings", "./settings.ts"]],
  "settings.ts": [["@/lib/supabase/service", "./stubs.ts"]],
})) {
  let text = src("src/lib/buzzora/" + file).replace('import "server-only";', "");
  for (const [from, to] of pairs) text = text.replace('from "' + from + '"', 'from "' + to + '"');
  fs.writeFileSync(path.join(tmp, file), text);
}
fs.writeFileSync(path.join(tmp, "pipi-slack.ts"), src("src/lib/buzzora/pipi-slack.ts")
  .replace('import "server-only";', "")
  .replace('from "@/lib/supabase/service"', 'from "./stubs.ts"')
  .replace('from "@/lib/ai/server/hub-ai"', 'from "./stubs.ts"')
  .replace('from "./safe-fetch"', 'from "./stubs.ts"')
  .replace('from "./system-user"', 'from "./stubs.ts"')
  .replace('from "./text"', 'from "./text.ts"')
  .replace('from "./pipi-parse"', 'from "./pipi-parse.ts"')
  .replace('from "./news-cap"', 'from "./news-cap.ts"'));
const S = await import(path.join(tmp, "pipi-slack.ts"));

const PIPI = "U0CL0BN0Q8H";
const good = "TITLE: Canada — new home education rules | COUNTRY: Canada | TYPE: Regulation | DATE: 2026-12-16 | LINK: <https://www.example.gov.ca/news/1|example.gov.ca> | SUMMARY: One thing happened. Two more happened. Families should know. It starts in 2027.\nSent using Muse";
const messy = "• *title :*  Messy item\n*country:*  Texas \n type:  Law \n date: 2026-12-15\n link: <https://example.com/a?x=1&amp;y=2>\n summary: A court ruled. The ruling matters. More later.\n*Sent using Muse*";
const multi = "TITLE: First item | COUNTRY: UK | TYPE: News | DATE: 2026-12-14 | LINK: https://a.example/1 | SUMMARY: S one. S two. S three.\n---\nTITLE: Second item | COUNTRY: UK | TYPE: News | DATE: 2026-01-02 | LINK: http://b.example/2 | SUMMARY: S one.\n---\nTITLE: Third item | LINK: <https://c.example> | SUMMARY: ok.";
const noLink = "TITLE: No link item | COUNTRY: UK | TYPE: News | SUMMARY: Nothing here.";
const httpLink = "TITLE: Old http item | LINK: http://plain.example/x | SUMMARY: Text.";
const longSummary = "TITLE: Long summary item | LINK: https://l.example | SUMMARY: " + Array.from({ length: 10 }, (_, i) => "Sentence number " + i + ".").join(" ");
const dup = "TITLE: canada —  NEW home education rules | LINK: https://other.example/z | SUMMARY: Same title again.";

test("parser: a good message", () => {
  const r = P.parsePipiMessages([good]);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], { title: "Canada — new home education rules", country: "Canada", kind: "regulation", date: "2026-12-16", link: "https://www.example.gov.ca/news/1", summary: "One thing happened. Two more happened. Families should know. It starts in 2027." });
});

test("parser: messy labels, lines, bullets, bold, Slack link and &amp;", () => {
  const [it] = P.parsePipiMessages([messy]).items;
  assert.deepEqual(it, { title: "Messy item", country: "Texas", kind: "law", date: "2026-12-15", link: "https://example.com/a?x=1&y=2", summary: "A court ruled. The ruling matters. More later." });
  assert.equal(P.tidyMessage("Hello\nSent using Muse"), "Hello");
});

test("parser: several items split by ---; http and missing links are skipped", () => {
  const r = P.parsePipiMessages([multi, noLink, httpLink]);
  assert.deepEqual(r.items.map((i) => i.title), ["First item", "Third item"]);
  assert.equal(r.items[1].link, "https://c.example/");
  assert.equal(r.noLink, 3);
  assert.equal(P.httpsLink("javascript:alert(1)"), "");
  assert.equal(P.httpsLink("https://user:pw@example.com/"), "");
});

test("parser: chatter such as 'No new items today' is ignored", () => {
  const r = P.parsePipiMessages(["No new items today.\nSent using Muse", "Hi everyone!", ""]);
  assert.equal(r.items.length, 0);
  assert.equal(r.noLink, 0);
});

test("parser: over-long summaries are cut to 7 sentences and 1200 characters at a sentence end", () => {
  const [it] = P.parsePipiMessages([longSummary]).items;
  assert.equal(it.summary.split(/\.\s*/).filter(Boolean).length, 7);
  const big = "TITLE: Big | LINK: https://big.example | SUMMARY: " + ("Word ".repeat(60) + ". ").repeat(6);
  const [b] = P.parsePipiMessages([big]).items;
  assert.ok(b.summary.length <= 1200);
  assert.match(b.summary, /\.$/);
});

test("parser: duplicates in the same run (same link or same title, ignoring case and spaces) are dropped", () => {
  const r = P.parsePipiMessages([good, dup, good], (u) => u.replace(/\/$/, ""));
  assert.equal(r.items.length, 1);
  assert.equal(r.duplicateInRun, 2);
});

// ---- the run decision, with Slack, link checks and the database mocked ----
function mockDeps({ messages = [], existing = [], opens = true, blocked = false, modOk = true, modThrows = false, token = "xoxb-test-not-real", slackError = null } = {}) {
  const calls = { slack: [], inserted: [], opened: [] };
  const deps = {
    env: token ? { SLACK_BUZZORA_TOKEN: token } : {},
    fetchImpl: async (url, init) => {
      calls.slack.push({ url: String(url), auth: init.headers.authorization, timeout: !!init.signal });
      if (slackError) return { ok: true, json: async () => ({ ok: false, error: slackError }) };
      return { ok: true, json: async () => ({ ok: true, messages }) };
    },
    linkOpens: async (u) => { calls.opened.push(u); return typeof opens === "function" ? opens(u) : opens; },
    existingPosts: async () => existing,
    blockedLink: async () => blocked,
    moderate: async (items) => { if (modThrows) throw new Error("down"); return items.map(() => modOk); },
    dailyCap: async () => ({ cap: 2, count: calls.inserted.length, remaining: Math.max(0, 2 - calls.inserted.length) }),
    insertPost: async (row) => { calls.inserted.push(row); return null; },
    now: () => Date.parse("2026-12-17T03:17:00Z"),
  };
  return { deps, calls };
}
const quiet = async (fn) => { const log = console.log; const lines = []; console.log = (...a) => lines.push(a.join(" ")); try { return { out: await fn(), lines }; } finally { console.log = log; } };

test("run: posts Pipi's items as AOEhub (is_ai), keeps country, type, date and link; wrong users ignored", async () => {
  const { deps, calls } = mockDeps({ messages: [
    { user: PIPI, text: good }, { user: "U0OTHER999", text: messy }, { user: PIPI, text: "No new items today." },
  ] });
  const { out, lines } = await quiet(() => S.collectFromPipi({ dry: false, limit: 3 }, deps));
  assert.equal(out.used, true);
  assert.equal(out.counts.read, 3);
  assert.equal(out.counts.fromPipi, 2);
  assert.equal(out.counts.posted, 1);
  assert.equal(out.counts.skipped["other-user"], 1);
  const row = calls.inserted[0];
  assert.equal(row.board, "buzzora");
  assert.equal(row.is_ai, true);
  assert.equal(row.buzz_kind, "regulation");
  assert.equal(row.country, "Canada");
  assert.equal(row.sources[0].url, "https://www.example.gov.ca/news/1");
  assert.equal(row.sources[0].published, "2026-12-16");
  // Slack call: fixed host, channel, oldest = now - 26h, token only in the header, with a timeout.
  const c = calls.slack[0];
  assert.match(c.url, /^https:\/\/slack\.com\/api\/conversations\.history\?/);
  assert.match(c.url, /channel=C0CT45LV41M/);
  assert.match(c.url, /oldest=1797304620|oldest=/);
  assert.equal(new URL(c.url).searchParams.get("oldest"), ((Date.parse("2026-12-17T03:17:00Z") - 26 * 3600_000) / 1000).toFixed(6));
  assert.doesNotMatch(c.url, /xoxb/);
  assert.equal(c.timeout, true);
  // Logs: counts only.
  assert.ok(lines.some((l) => l.startsWith("buzzora pipi: ")));
  for (const l of [...lines, ...out.log]) assert.doesNotMatch(l, /xoxb|Canada — new|U0OTHER/);
});

test("run: no token -> Slack is not called and the usual search is used", async () => {
  const { deps, calls } = mockDeps({ token: null, messages: [{ user: PIPI, text: good }] });
  const out = await S.collectFromPipi({ dry: false, limit: 3 }, deps);
  assert.equal(out.used, false);
  assert.equal(calls.slack.length, 0);
});

test("run: only chatter, wrong user, bad links or Slack errors -> fall back to the usual search", async () => {
  for (const o of [
    { messages: [{ user: PIPI, text: "No new items today." }] },
    { messages: [{ user: "U0OTHER999", text: good }] },
    { messages: [{ user: PIPI, text: noLink }, { user: PIPI, text: httpLink }] },
    { messages: [{ user: PIPI, text: good }], opens: false },
    { messages: [{ user: PIPI, text: good }], slackError: "not_in_channel" },
  ]) {
    const { deps, calls } = mockDeps(o);
    const { out } = await quiet(() => S.collectFromPipi({ dry: false, limit: 3 }, deps));
    assert.equal(out.used, false, JSON.stringify(o.messages));
    assert.equal(calls.inserted.length, 0);
  }
});

test("run: duplicates of posts already on the board (link or title) are skipped", async () => {
  const { deps, calls } = mockDeps({
    messages: [{ user: PIPI, text: good }, { user: PIPI, text: messy }],
    existing: [{ title: "Something else", sources: [{ url: "https://www.example.gov.ca/news/1/?utm_source=x" }] }, { title: "MESSY   item", sources: [] }],
  });
  const { out } = await quiet(() => S.collectFromPipi({ dry: false, limit: 3 }, deps));
  assert.equal(out.counts.skipped["duplicate-of-posted"], 2);
  assert.equal(out.used, false);
  assert.equal(calls.inserted.length, 0);
});

test("run: blocked links and moderation refusals skip the item; moderation down posts nothing from Pipi", async () => {
  for (const o of [{ blocked: true }, { modOk: false }, { modThrows: true }]) {
    const { deps, calls } = mockDeps({ messages: [{ user: PIPI, text: good }], ...o });
    const { out } = await quiet(() => S.collectFromPipi({ dry: false, limit: 3 }, deps));
    assert.equal(out.used, false);
    assert.equal(calls.inserted.length, 0);
  }
});

test("run: the daily limit is kept, and a dry run saves nothing", async () => {
  const { deps } = mockDeps({ messages: [{ user: PIPI, text: multi }] });
  const { out } = await quiet(() => S.collectFromPipi({ dry: false, limit: 1 }, deps));
  assert.equal(out.counts.posted, 1);
  assert.equal(out.counts.skipped["daily-limit"], 1);
  const d = mockDeps({ messages: [{ user: PIPI, text: good }] });
  const r = await quiet(() => S.collectFromPipi({ dry: true, limit: 3 }, d.deps));
  assert.equal(r.out.used, true);
  assert.equal(d.calls.inserted.length, 0);
  assert.ok(r.out.posted[0].body);
});

test("wiring: the daily job tries Pipi first, then the usual search; env names are documented", async () => {
  const fs = await import("node:fs");
  const collect = fs.readFileSync(new URL("src/lib/buzzora/collect.ts", root), "utf8");
  assert.ok(collect.indexOf("collectFromPipi(") < collect.indexOf("discoverCandidates({"));
  assert.match(collect, /if \(pipi\.used\)/);
  const ex = fs.readFileSync(new URL(".env.example", root), "utf8");
  for (const n of ["SLACK_BUZZORA_TOKEN", "SLACK_BUZZORA_CHANNEL", "SLACK_BUZZORA_USER"]) assert.match(ex, new RegExp("^# " + n + "=", "m"));
  assert.doesNotMatch(ex, /xox[abp]-/);
});
