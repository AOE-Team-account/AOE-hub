import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
const readSrc = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = resolve(ROOT, "src", specifier.slice(2) + ".ts");
      return nextResolve(pathToFileURL(target).href, context);
    }
    if (context.parentURL?.endsWith(".ts") && (specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z0-9]+$/i.test(specifier)) {
      return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const { inspectDangerousMagicBytes } = await import("../../src/lib/file-magic.ts");
const { isBlockedFileName } = await import("../../src/lib/upload-rules.ts");
const { compressPostImage } = await import("../../src/lib/media-process.ts");
const { cleanHtml } = await import("../../src/lib/html/sanitize.ts");
const { isSafeReturnPath, safeReturnPath } = await import("../../src/lib/safe-return-path.ts");
const { checkLinkSafety, isOpenRedirectUrl, normalizeHost } = await import("../../src/lib/links/safety.ts");
const { parseLink, memberSiteProblem } = await import("../../src/lib/links/member-sites.ts");

const enc = (s) => new TextEncoder().encode(s);

test("1a. Magic-bytes check blocks renamed executables (ELF, PE/MZ, Mach-O, shebang)", () => {
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])).ok, false);
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])).ok, false);
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00])).ok, false);
  assert.equal(inspectDangerousMagicBytes(enc("#!/bin/sh\necho hi")).ok, false);
  assert.equal(inspectDangerousMagicBytes(enc("%PDF-1.7\n1 0 obj")).ok, true);
  assert.equal(inspectDangerousMagicBytes(enc("Lesson 1: Fractions and decimals")).ok, true);
});

test("1b. Magic-bytes check blocks SVG and HTML payloads including comments, fragments, and UTF-16 BOM", () => {
  const payloads = [
    enc("<svg onload=alert(1)></svg>"),
    enc('<?xml version="1.0"?><svg onload=alert(1)></svg>'),
    enc("<!-- comment --><svg onload=alert(1)></svg>"),
    enc("<!DOCTYPE html><html><script>alert(1)<\/script></html>"),
    enc("<!-- comment --><html><script>alert(1)<\/script></html>"),
    enc("<body><img src=x onerror=alert(1)></body>"),
    enc("<img src=x onerror=alert(1)>"),
    enc("<iframe src=javascript:alert(1)></iframe>"),
    new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x68, 0x00, 0x74, 0x00, 0x6d, 0x00, 0x6c, 0x00, 0x3e, 0x00]),
  ];
  for (const bytes of payloads) {
    assert.equal(inspectDangerousMagicBytes(bytes).ok, false);
  }
});

test("1c. Filename check blocks double extensions and active web types", () => {
  for (const bad of ["x.pdf.exe", "x.png.html", "x.exe.txt", "x.svg", "x.svgz", "x.shtml", "x.mhtml", "x.mht", "x.phtml", "x.php", "x.pdf.exe."]) {
    assert.equal(isBlockedFileName(bad), true, "expected blocked: " + bad);
  }
  for (const ok of ["worksheet.pdf", "photo.png", "notes.txt", "slides.v2.pptx"]) {
    assert.equal(isBlockedFileName(ok), false, "expected allowed: " + ok);
  }
});

test("1d. Image processors (post previews and profile pictures) refuse SVG before sharp decodes it", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)<\/script><rect width="32" height="32"/></svg>');
  await assert.rejects(() => compressPostImage(svg), /Unsupported image format/);
  const picRoute = readSrc("src/app/api/profile/picture/route.ts");
  assert.match(picRoute, /ALLOWED_FORMATS\s*=\s*new Set\(/);
  assert.match(picRoute, /\.metadata\(\)/);
  assert.doesNotMatch(picRoute, /ALLOWED_FORMATS[\s\S]*?"svg"/);
});

test("1e. Downloads always force attachment + application/octet-stream + nosniff", () => {
  const b2 = readSrc("src/lib/storage/b2.ts");
  const r2 = readSrc("src/lib/storage/r2.ts");
  const cdn = readSrc("workers/download-cdn/src/core.mjs");
  const nextCfg = readSrc("next.config.ts");
  assert.match(b2, /ResponseContentDisposition:\s*[\x60'"]attachment;/);
  assert.match(b2, /ResponseContentType:\s*"application\/octet-stream"/);
  assert.match(r2, /ResponseContentDisposition:\s*[\x60'"]attachment;/);
  assert.match(r2, /ResponseContentType:\s*"application\/octet-stream"/);
  assert.match(cdn, /"content-type":\s*"application\/octet-stream"/);
  assert.match(cdn, /"x-content-type-options":\s*"nosniff"/);
  assert.match(nextCfg, /X-Content-Type-Options.*nosniff/);
});

test("2. HTML sanitizer strips scripts, event handlers, dangerous hrefs, and CSS payloads", () => {
  const attacks = [
    '<script>alert(1)<\/script>',
    '<img src=x onerror=alert(1)>',
    '<svg/onload=alert(1)>',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="&#106;avascript:alert(1)">click</a>',
    '<a href="java\tscript:alert(1)">click</a>',
    '<a href="data:text/html,<script>alert(1)<\/script>">click</a>',
    '<p style="background:url(javascript:alert(1))">x</p>',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>',
  ];
  for (const raw of attacks) {
    const out = cleanHtml(raw);
    assert.doesNotMatch(out, /<script|<img|<svg|onerror|onload|javascript:|data:|url\(/i, "unsafe output for " + raw + ": " + out);
  }
  const translated = readSrc("src/components/ui/Translated.tsx");
  assert.match(translated, /html && !previewWords && !\(translated && !showOriginal\)\s*\?\s*<RichHtml/);
});

test("3. Content mutation routes and RLS enforce author ownership", () => {
  assert.match(readSrc("src/app/api/my-content/edit/route.ts"), /\.eq\("author_id",\s*user\.id\)/);
  assert.match(readSrc("src/app/api/my-content/delete/route.ts"), /target\.author_id !== user\.id/);
  assert.match(readSrc("src/app/api/comments/[id]/route.ts"), /\.eq\("author_id",\s*user\.id\)/);
  assert.match(readSrc("src/app/api/upload/replace/route.ts"), /post\.author_id !== user\.id/);
  assert.match(readSrc("src/app/api/upload/complete/route.ts"), /post\.author_id !== user\.id/);
  assert.match(readSrc("src/app/api/upload/abort/route.ts"), /post\.author_id !== user\.id/);
  assert.match(readSrc("src/app/api/media/[id]/route.ts"), /userOwnsMedia\(user\.id/);
  const schema = readSrc("supabase/schema.sql");
  assert.match(schema, /create or replace function public\.delete_my_comment[\s\S]*?v_author <> v_uid/);
  assert.match(schema, /create policy "users can update their own profile" on public\.profiles\s+for update using \(auth\.uid\(\) = id\)/);
  const mig68 = readSrc("supabase/migrations/20261220_68_lock_update_grants.sql");
  assert.match(mig68, /revoke update on public\.file_posts from anon, authenticated/i);
  assert.match(mig68, /revoke update on public\.experience_posts from anon, authenticated/i);
  assert.match(mig68, /revoke update on public\.comments from anon, authenticated/i);
});

test("4. Staff pages and APIs enforce server-side role checks", () => {
  assert.match(readSrc("src/app/creator/page.tsx"), /requireStaff\(\["creator"\]\)/);
  assert.match(readSrc("src/app/creator/unlock/page.tsx"), /requireStaff\(\["creator"\]\)/);
  assert.match(readSrc("src/app/mod/page.tsx"), /requireStaff\(\["watcher",\s*"deacon"\]\)/);
  assert.match(readSrc("src/lib/auth/staff.ts"), /notFound\(\)/);
  for (const rel of [
    "src/app/api/creator/ai-keys/route.ts",
    "src/app/api/creator/blocked-emails/route.ts",
    "src/app/api/creator/knowledge/route.ts",
    "src/app/api/creator/knowledge/embedding/route.ts",
    "src/app/api/creator/knowledge/index/route.ts",
    "src/app/api/creator/storage/route.ts",
  ]) {
    assert.match(readSrc(rel), /requireCreator\(\)/, "missing requireCreator in " + rel);
  }
  assert.match(readSrc("src/app/api/moderation/canadian-notices/route.ts"), /can_manage_copyright_strikes/);
  assert.match(readSrc("src/app/api/moderation/notifier-misuse/route.ts"), /can_manage_copyright_strikes/);
  assert.match(readSrc("src/app/api/moderation/takedown-cases/route.ts"), /can_handle_takedown_cases/);
  assert.match(readSrc("src/app/api/moderation/copyright-strikes/route.ts"), /can_handle_takedown_cases/);
  assert.match(readSrc("src/app/api/buzzora/post/route.ts"), /requireBuzzStaff\(\)/);
  assert.match(readSrc("src/app/api/buzzora/post/[id]/route.ts"), /requireBuzzStaff\(\)/);
  assert.match(readSrc("src/app/api/video-link/route.ts"), /requireBuzzStaff\(\)/);
});

test("5. Open redirect payloads are rejected by safeReturnPath", () => {
  const bad = [
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "%2F%2Fevil.com",
    "%252F%252Fevil.com",
    "javascript:alert(1)",
    "/\t/evil.com",
    "/\n/evil.com",
    "/experience\\evil.com",
    "/experience?next=https://evil.com",
    "/experience#https://evil.com",
    "/@evil.com",
    "///evil.com",
  ];
  for (const v of bad) {
    assert.equal(isSafeReturnPath(v), null, "should reject " + JSON.stringify(v));
    assert.equal(safeReturnPath(v, "/experience"), "/experience");
  }
  assert.match(readSrc("src/contexts/AuthContext.tsx"), /window\.location\.href = "\/"/);
});

test("6a. Link safety blocks http, shorteners (including trailing dot & userinfo@), and obfuscated redirectors", () => {
  assert.deepEqual(checkLinkSafety("http://example.com"), { ok: false, reason: "https_required" });
  assert.deepEqual(checkLinkSafety("HTTP://example.com"), { ok: false, reason: "https_required" });

  for (const u of [
    "https://bit.ly/abc",
    "https://BIT.LY/abc",
    "https://bit.ly./abc",
    "https://safe.com@bit.ly/abc",
  ]) {
    const res = checkLinkSafety(u);
    assert.equal(res.ok, false, "expected shortener blocked: " + u);
    assert.equal(res.reason, "shortener_blocked", "expected shortener_blocked for " + u);
  }

  for (const u of [
    "https://google.com/url?q=https://evil.com",
    "https://google.com//url?q=https://evil.com",
    "https://youtube.com//redirect?q=https://evil.com",
    "https://google.com/%75rl?q=https://evil.com",
    "https://google.com/./url?q=https://evil.com",
    "https://google.com./url?q=https://evil.com",
    "https://safe.com@google.com/url?q=https://evil.com",
  ]) {
    const res = checkLinkSafety(u);
    assert.equal(res.ok, false, "expected redirector blocked: " + u);
    assert.equal(res.reason, "redirector_blocked", "expected redirector_blocked for " + u);
    assert.ok(isOpenRedirectUrl(u), "expected isOpenRedirectUrl match for " + u);
  }

  assert.equal(checkLinkSafety("Contact help@example.org or mailto:info@example.org").ok, true);
  assert.equal(checkLinkSafety("HTTPS://youtube.com/watch?v=dQw4w9WgXcQ").ok, true);
  assert.equal(normalizeHost("bit.ly."), "bit.ly");
});

test("6b. Link parsing and member-site checks block punycode, userinfo@, IP literals, and non-https schemes", () => {
  for (const badScheme of ["http://example.com", "HTTP://example.com", "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>alert(1)<\/script>", "DATA:text/html,hi"]) {
    assert.equal(parseLink(badScheme).ok, false, "expected rejected scheme: " + badScheme);
  }
  assert.equal(parseLink("https://youtube.com@evil.com").ok, false);
  assert.equal(parseLink("https://1.2.3.4/").ok, false);
  assert.equal(parseLink("https://[::1]/").ok, false);
  assert.equal(parseLink("https://0x7f000001/").ok, false);
  assert.equal(parseLink("https://2130706433/").ok, false);
  assert.equal(memberSiteProblem("https://127.0.0.1.nip.io/", ["youtube.com"]), "ip");
  assert.equal(memberSiteProblem("https://xn--80ak6aa92e.com/", ["youtube.com"]), "punycode");
  assert.equal(memberSiteProblem("https://\u0430pple.com/", ["youtube.com"]), "punycode");
  assert.equal(parseLink("HTTPS://youtube.com/watch?v=dQw4w9WgXcQ").ok, true);
});
