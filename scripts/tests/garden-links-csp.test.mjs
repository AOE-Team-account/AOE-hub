import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (f) => fs.readFileSync(`${root}/${f}`, "utf8");
const garden = read("public/garden/index.html");

// A page route exists when src/app/<path>/page.tsx exists, or a [slug] folder
// under its parent lists it (the policy pages).
function routeExists(href) {
  const parts = href.split("/").filter(Boolean);
  if (fs.existsSync(`${root}/src/app/${parts.join("/")}/page.tsx`)) return true;
  const parent = parts.slice(0, -1).join("/");
  const slugFile = `${root}/src/app/${parent}/[slug]/page.tsx`;
  if (!fs.existsSync(slugFile)) return false;
  const slugs = read("src/lib/policies/slugs.ts").match(/POLICY_SLUGS = \[([^\]]*)\]/)[1];
  return slugs.includes(`"${parts.at(-1)}"`);
}

const links = [...garden.matchAll(/<a\b([^>]*)>/g)].map((m) => m[1]);
const planned = {
  "/experience": 2, "/files": 2, "/buzzora": 2, "/login": 2, "/signup": 3,
  "/policy/terms": 1, "/policy/privacy": 3, "/policy/copyright": 1, "/policy/about": 1,
  "/policy/contact": 1, "/support": 1,
};

test("every garden link that leaves the garden points to an existing hub route", () => {
  const hrefs = links.map((a) => a.match(/href="([^"]*)"/)?.[1]).filter((h) => h && h.startsWith("/")).map((h) => h.split("#")[0]);
  const counts = {};
  for (const h of hrefs) {
    assert.ok(routeExists(h), `${h} is not an existing route`);
    counts[h] = (counts[h] ?? 0) + 1;
  }
  assert.deepEqual(counts, planned);
});

test("no garden button opens the 'Not connected yet' dialog; AI notice is a normal link to the privacy policy's AI section", () => {
  assert.deepEqual([...garden.matchAll(/data-dialog="([^"]*)"/g)].map((m) => m[1]), []);
  assert.match(garden, /<a href="\/policy\/privacy#section-7" data-copy="aiNotice">AI notice<\/a>/);
  // The anchor really exists: section 7 of the policy is "AI services" in all three languages.
  for (const [lang, title] of [["en", "AI services"], ["zh-CN", "AI 服务"], ["zh-TW", "AI 服務"]]) {
    assert.ok(read("content/policies/privacy." + lang + ".md").includes("\n## 7. " + title + "\n"), lang);
  }
  assert.match(read("src/components/policy/Markdown.tsx"), /id=\{num \? .section-\$\{num\}. : undefined\}/);
  // Labels: English is the link text itself; both Chinese labels are in the garden dictionaries.
  assert.equal(JSON.parse(read("public/garden/i18n/zh-CN.json")).aiNotice, "AI 使用说明");
  assert.equal(JSON.parse(read("public/garden/i18n/zh-TW.json")).aiNotice, "AI 使用說明");
});

test("the in-page # links are untouched", () => {
  const hashes = (t) => [...t.matchAll(/href="(#[^"]*)"/g)].map((m) => m[1]);
  const original = execFileSync("git", ["show", "1dccff3:public/garden/index.html"], { cwd: root, encoding: "utf8" });
  // The linked buttons were href="#", so compare the # links in page order,
  // ignoring the old "#" placeholders.
  assert.deepEqual(hashes(garden).filter((h) => h !== "#"), hashes(original).filter((h) => h !== "#"));
});

// src/lib/security-headers.ts uses the "@/..." import alias, which plain node
// cannot resolve, so these checks read the source text and compare it with git.
const headersNow = read("src/lib/security-headers.ts");
// The Cloudflare Turnstile allowance was taken out on Dec 17, 2026 (the check was removed everywhere);
// apart from that the builder must be unchanged.
// 1dccff3 is Wen's original garden copy, before the garden CSP was added.
// Later approved changes to the hub builder: Turnstile removed (5e3c77d) and the
// download CDN origin added (01011a6). Apply those, then the builder must match.
const headersBefore = execFileSync("git", ["show", "1dccff3:src/lib/security-headers.ts"], { cwd: root, encoding: "utf8" })
  .replace(/ {2}\/\/ The "are you a person\?" check \(Cloudflare Turnstile\)[^\n]*\n {2}const turnstile = [^\n]*\n/, "")
  .replace("...store, turnstile, dev", "...store, cdnOrigin(), dev")
  .replace('${turnstile ? ` ${turnstile}` : ""}', "")
  // Jan 1, 2027: the owner approved adding the exact B2 video origin to media-src only.
  .replace("  const store = fileStoreOrigins();\n", "  const store = fileStoreOrigins();\n  const b2Video = b2VideoOrigin();\n")
  .replace("    `media-src 'self' blob: ${store.join(\" \")}`,", "    `media-src 'self' blob: ${store.join(\" \")}${b2Video ? ` ${b2Video}` : \"\"}`,");

test("the garden CSP allows only our own scripts, with no inline scripts and no eval", () => {
  const block = headersNow.match(/export const GARDEN_CSP = \[([\s\S]*?)\]\.join/)[1];
  const dirs = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(dirs, [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self'",
    "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
  ]);
});

test("only /, /garden and /garden/* get the garden CSP", () => {
  assert.match(headersNow, /export const isGardenPath = \(pathname: string\) => pathname === "\/" \|\| pathname === "\/garden" \|\| pathname\.startsWith\("\/garden\/"\);/);
  assert.match(read("src/proxy.ts"), /const csp = isGardenPath\(request\.nextUrl\.pathname\) \? GARDEN_CSP : buildCsp\(nonce, host, proto\);/);
});

test("'/' is the 3D garden: the old marketing page is gone and '/' is rewritten to the garden", () => {
  assert.ok(!fs.existsSync(`${root}/src/app/page.tsx`), "src/app/page.tsx must not exist");
  assert.ok(!fs.existsSync(`${root}/src/components/brand/Logo.tsx`));
  assert.ok(!fs.existsSync(`${root}/src/components/ui/Reveal.tsx`));
  const cfg = read("next.config.ts");
  assert.match(cfg, /\{ source: "\/", destination: "\/garden\/index\.html" \}/);
  assert.match(cfg, /\{ source: "\/garden", destination: "\/garden\/index\.html" \}/);
  for (const l of ["en", "zh-CN", "zh-TW"]) assert.doesNotMatch(read(`src/lib/i18n/${l}.json`), /"landing\./, l);
  // No <base> tag: it made the in-page # links reload the page at /garden. Files use absolute /garden/ paths instead.
  assert.doesNotMatch(garden, /<base /);
  assert.deepEqual([...garden.matchAll(/(?:src|href)="(?!\/|#|mailto:|https?:)[^"]*"/g)].map((m) => m[0]), []);
  assert.match(read("public/garden/garden-lighting.js"), /new URL\(source, import\.meta\.url\)/);
});

test("signed-in members who open '/' are sent on to /experience (as the old home page did)", () => {
  const proxy = read("src/proxy.ts");
  assert.match(proxy, /request\.nextUrl\.pathname === "\/" && claimsData\?\.claims/);
  assert.match(proxy, /to\.pathname = "\/experience"/);
});

test("every AOEhub logo and home link goes to '/' (a plain link, so the garden page loads fresh)", () => {
  assert.match(read("src/components/layout/TopBar.tsx"), /<a href="\/" className="brand">/);
  assert.match(read("src/components/ui/ErrorPanel.tsx"), /<a href="\/" className=/);
  assert.match(read("src/app/blocked/page.tsx"), /<a href="\/" /);
  assert.match(read("src/app/support/ThankYouPageClient.tsx"), /<a href="\/" className="btn">/);
  assert.match(read("src/components/ui/BackLink.tsx"), /href === "\/"\) window\.location\.href = "\/"/);
  assert.match(read("src/contexts/AuthContext.tsx"), /window\.location\.href = "\/"/);
  // No page still links to the old page's # anchors, e.g. href="/#how".
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name.startsWith("._")) continue;
    const p = `${d}/${e.name}`;
    if (e.isDirectory()) walk(p); else if (/\.(tsx?|md|html)$/.test(e.name) && /["'`]\/#[A-Za-z]/.test(fs.readFileSync(p, "utf8"))) found.push(p);
  } };
  for (const d of ["src", "content", "supabase/email-templates"]) walk(`${root}/${d}`);
  assert.deepEqual(found, []);
});

test("the hub's own CSP builder matches the version before the garden work, apart from the approved Turnstile removal and CDN origin", () => {
  const builder = (src) => src.slice(src.indexOf("export function buildCsp"), src.indexOf("export function newNonce"));
  assert.equal(builder(headersNow), builder(headersBefore), "existing buildCsp changed");
  const added = headersNow.slice(headersNow.indexOf("export const GARDEN_CSP"));
  assert.match(added, /export const GARDEN_CSP/);
  assert.doesNotMatch(added, /function buildCsp/);
});
