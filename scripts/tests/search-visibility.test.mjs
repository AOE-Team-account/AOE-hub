import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

register(new URL("./ts-alias-loader.mjs", import.meta.url));

const root = new URL("../../", import.meta.url);
const { buildSitemap, readAllPages, staticPages } = await import(new URL("src/lib/seo/sitemap-entries.ts", root).href);
const { tabTitle, itemTitle, itemDescription, pageMetadata, shownText } = await import(new URL("src/lib/seo/page-metadata.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

const content = {
  experience: [{ id: "e1", created_at: "2026-12-20T10:00:00Z" }],
  files: [{ id: "f1", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-21T10:00:00Z" }],
  buzzora: [{ id: "b1", created_at: "2026-12-22T10:00:00Z" }],
};

test("Sitemap: empty while private or without SITE_URL, and never touches the database then", async () => {
  let calls = 0;
  const load = async () => { calls++; return content; };
  assert.deepEqual(await buildSitemap({ privateSite: true, base: "https://aoe.ai", policySlugs: [], loadPublicContent: load }), []);
  assert.deepEqual(await buildSitemap({ privateSite: false, base: "", policySlugs: [], loadPublicContent: load }), []);
  assert.equal(calls, 0);
});

test("Sitemap: lists boards, support, policies and every public post/file/Buzzora post with lastModified", async () => {
  const out = await buildSitemap({ privateSite: false, base: "https://aoe.ai", policySlugs: ["terms"], loadPublicContent: async () => content });
  const urls = out.map((e) => e.url);
  for (const u of ["https://aoe.ai", "https://aoe.ai/experience", "https://aoe.ai/files", "https://aoe.ai/buzzora", "https://aoe.ai/support", "https://aoe.ai/policy/terms", "https://aoe.ai/experience/e1", "https://aoe.ai/files/f1", "https://aoe.ai/buzzora/b1"]) {
    assert.ok(urls.includes(u), u);
  }
  assert.equal(out.find((e) => e.url.endsWith("/files/f1")).lastModified.toISOString(), "2026-12-21T10:00:00.000Z");
  assert.equal(out.find((e) => e.url.endsWith("/experience/e1")).lastModified.toISOString(), "2026-12-20T10:00:00.000Z");
});

test("Sitemap: a database failure falls back to the static pages instead of an error", async () => {
  const out = await buildSitemap({ privateSite: false, base: "https://aoe.ai", policySlugs: ["terms"], loadPublicContent: async () => { throw new Error("down"); } });
  assert.deepEqual(out.map((e) => e.url), [...staticPages("https://aoe.ai").map((e) => e.url), "https://aoe.ai/policy/terms"]);
});

test("Sitemap: reads past the default row limit, page by page", async () => {
  const all = Array.from({ length: 2350 }, (_, i) => ({ id: "p" + i, created_at: null }));
  const ranges = [];
  const rows = await readAllPages(async (from, to) => { ranges.push([from, to]); return { data: all.slice(from, to + 1), error: null }; });
  assert.equal(rows.length, 2350);
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]]);
  await assert.rejects(readAllPages(async () => ({ data: null, error: { message: "boom" } })));
});

test("Sitemap source: anonymous client only (no cookies, no service role), public filters kept", () => {
  const src = read("src/app/sitemap.ts");
  assert.match(src, /@supabase\/supabase-js/);
  assert.doesNotMatch(src, /service-role|supabase\/service|cookies\(\)|supabase\/server/);
  assert.match(src, /\.eq\("upload_status", "ready"\)/);
  assert.equal((src.match(/\.is\("deleted_at", null\)/g) ?? []).length, 2);
});

test("Titles: 'Title · AOEhub', heading fallback, plain short descriptions", () => {
  assert.equal(tabTitle("My first week"), "My first week · AOEhub");
  assert.equal(tabTitle("About AOEhub"), "About AOEhub");
  assert.equal(tabTitle(""), "AOEhub");
  assert.equal(itemTitle(null, "# Morning basket\n\nWe read **together**."), "Morning basket");
  assert.equal(itemTitle("Own title", "body"), "Own title");
  assert.equal(itemDescription("<p>Hello <b>world</b></p>"), "Hello world");
  assert.match(itemDescription(""), /free education hub/);
  assert.equal(shownText("Original", { text: "原文" }), "原文");
  assert.equal(shownText("Original", { text: null }), "Original");
  assert.equal(shownText("Original", undefined), "Original");
});

test("Metadata: share title/description match, and robots is never set (layout noindex stays)", () => {
  const m = pageMetadata("A · AOEhub", "Desc", "article");
  assert.equal(m.openGraph.title, "A · AOEhub");
  assert.equal(m.twitter.description, "Desc");
  assert.equal(m.openGraph.images[0].url, "/social/aoehub-share.png");
  assert.equal(m.twitter.images[0].url, "/social/aoehub-share.png");
  assert.equal("robots" in m, false);
  assert.doesNotMatch(read("src/lib/seo/page-metadata-server.ts"), /robots/);
  assert.doesNotMatch(read("src/lib/seo/page-metadata-server.ts"), /hubChat|translateItems|requestTranslation/);
});

test("Board cards: a real link covers each card, with no nested anchors", () => {
  const src = read("src/components/ui/ClickableCard.tsx");
  assert.match(src, /<Link href=\{href\} className="card-cover"/);
  assert.doesNotMatch(src, /router\.push/);
  for (const f of ["src/app/experience/ExperienceBoardClient.tsx", "src/app/files/FileBoardClient.tsx", "src/app/buzzora/BuzzoraBoardClient.tsx"]) {
    assert.match(read(f), /<ClickableCard /, f);
  }
});
