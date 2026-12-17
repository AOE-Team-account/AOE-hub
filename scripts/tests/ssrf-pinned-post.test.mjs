import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

// server-only is a Next.js build marker that plain node cannot load: run a copy without that line.
const dir = mkdtempSync(join(tmpdir(), "ssrf-"));
const copy = join(dir, "safe-fetch.ts");
writeFileSync(join(dir, "site-private.ts"), read("src/lib/site-private.ts"));
writeFileSync(copy, read("src/lib/buzzora/safe-fetch.ts").replace('import "server-only";', "").replace('from "@/lib/site-private"', 'from "./site-private.ts"'));
const { postPublicHttpsPinned } = await import(pathToFileURL(copy).href);

test("member AI calls: redirects are not followed and the checked IP is pinned (F3)", () => {
  const safe = read("src/lib/buzzora/safe-fetch.ts");
  const fn = safe.slice(safe.indexOf("export async function postPublicHttpsPinned"));
  assert.match(fn, /assertSafe\(rawUrl/);
  assert.match(fn, /lookup:/);
  assert.match(fn, /status >= 300 && status < 400/);
  const chat = read("src/lib/ai/server/chat-providers.ts");
  assert.match(chat, /if \(memberUrl\) return postPinned/);
  assert.match(chat, /target\.memberUrl === true/);
  assert.match(read("src/lib/ai/server/answer.ts"), /memberUrl: true/);
  assert.match(read("src/app/api/ai/key/route.ts"), /memberUrl: true/);
  const emb = read("src/lib/ai/server/embeddings.ts");
  assert.equal((emb.match(/redirect: "manual"/g) ?? []).length, 2);
});

test("member AI errors do not name the status code, port or address (F3)", () => {
  const chat = read("src/lib/ai/server/chat-providers.ts");
  const fn = chat.slice(chat.indexOf("async function postPinned"), chat.indexOf("async function post("));
  assert.doesNotMatch(fn, /\$\{status\}/);
});

test("a private or local address is refused before any connection", async () => {
  for (const u of ["https://localhost/v1", "https://127.0.0.1/v1", "https://[::1]/v1", "http://example.com/v1", "https://example.com:8443/v1"]) {
    await assert.rejects(postPublicHttpsPinned(u, {}, "{}"), (e) => e instanceof Error && !/8443|127\.0\.0\.1/.test(e.message), u);
  }
});
