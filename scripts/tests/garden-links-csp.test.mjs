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
  "/policy/terms": 1, "/policy/privacy": 2, "/policy/copyright": 1, "/policy/about": 1,
  "/policy/contact": 1, "/support": 1,
};

test("every garden link that leaves the garden points to an existing hub route", () => {
  const hrefs = links.map((a) => a.match(/href="([^"]*)"/)?.[1]).filter((h) => h && h.startsWith("/"));
  const counts = {};
  for (const h of hrefs) {
    assert.ok(routeExists(h), `${h} is not an existing route`);
    counts[h] = (counts[h] ?? 0) + 1;
  }
  assert.deepEqual(counts, planned);
});

test("linked buttons no longer open the 'Not connected yet' dialog; AI notice is unchanged", () => {
  const dialogs = [...garden.matchAll(/data-dialog="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(dialogs, ["aiNotice"]);
  assert.match(garden, /<a href="#" data-dialog="aiNotice" data-copy="aiNotice">AI notice<\/a>/);
});

test("the in-page # links are untouched", () => {
  const hashes = (t) => [...t.matchAll(/href="(#[^"]*)"/g)].map((m) => m[1]);
  const original = execFileSync("git", ["show", "1e6e3c8:public/garden/index.html"], { cwd: root, encoding: "utf8" });
  // The linked buttons were href="#", so compare the # links in page order,
  // ignoring the old "#" placeholders.
  assert.deepEqual(hashes(garden).filter((h) => h !== "#"), hashes(original).filter((h) => h !== "#"));
});

// src/lib/security-headers.ts uses the "@/..." import alias, which plain node
// cannot resolve, so these checks read the source text and compare it with git.
const headersNow = read("src/lib/security-headers.ts");
const headersBefore = execFileSync("git", ["show", "7a15952:src/lib/security-headers.ts"], { cwd: root, encoding: "utf8" });

test("the garden CSP allows only our own scripts, with no inline scripts and no eval", () => {
  const block = headersNow.match(/export const GARDEN_CSP = \[([\s\S]*?)\]\.join/)[1];
  const dirs = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(dirs, [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self'",
    "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
  ]);
});

test("only /garden and /garden/* get the garden CSP", () => {
  assert.match(headersNow, /export const isGardenPath = \(pathname: string\) => pathname === "\/garden" \|\| pathname\.startsWith\("\/garden\/"\);/);
  assert.match(read("src/proxy.ts"), /const csp = isGardenPath\(request\.nextUrl\.pathname\) \? GARDEN_CSP : buildCsp\(nonce, host, proto\);/);
});

test("the hub's own CSP builder is byte-for-byte the version before the garden work", () => {
  assert.ok(headersNow.startsWith(headersBefore), "existing security-headers.ts content changed");
  const added = headersNow.slice(headersBefore.length);
  assert.match(added, /export const GARDEN_CSP/);
  assert.doesNotMatch(added, /function buildCsp/);
});
