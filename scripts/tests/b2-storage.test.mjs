import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHmac, createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { loadWithStubs } from "./server-stub-loader.mjs";

const SECRET = "test-only-pass-".padEnd(40, "x");
for (const k of Object.keys(process.env)) if (/^(B2_FILES_|CDN_)/.test(k)) delete process.env[k];
globalThis.__calls = [];
const stub = (n) => `const c = (w, k) => globalThis.__calls.push(w + ":${n}:" + k);
export async function uploadTo${n}(k) { c("up", k); } export async function deleteFrom${n}(k) { c("del", k); }
export async function get${n}DownloadUrl(k) { return "https://direct.${n.toLowerCase()}/" + k; } export async function measure${n}() { return { bytes: 0, objects: 0 }; }`;
loadWithStubs({ "lib/storage/r2.ts": stub("R2"), "lib/storage/b2.ts": stub("B2"), "lib/supabase/service.ts": "export function createServiceRoleClient() {}" });

const root = new URL("../../", import.meta.url);
const load = (p) => import(new URL(p, root).href);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

const R = await load("src/lib/storage/router.ts");
const rules = await load("src/lib/upload-rules.ts");
const pass = await load("src/lib/storage/cdn-pass.ts");
const usage = await load("src/lib/storage/usage.ts");
const shared = await load("src/lib/links/shared-hosts.ts");
const sites = await load("src/lib/links/member-sites.ts");
const dns = await load("src/lib/links/family-dns.ts");
const safety = await load("src/lib/links/safety.ts");
const gate = await load("src/lib/links/gate.ts");
const msgs = await load("src/lib/files/upload-messages.ts");
const W = await load("workers/download-cdn/src/core.mjs");
const scan = await load("scanner/inspect.mjs");

const MB = 1024 * 1024, MAX = 512 * MB;
const MIG = read("supabase/migrations/20261229_72_b2_storage_and_link_safety.sql");
const ID1 = "11111111-2222-4333-8444-555555555555", ID2 = "66666666-7777-4888-9999-000000000000";
const KEY = `${ID1}/${ID2}-lesson (1) 中文.pdf`;

test("router: ordinary files up to 512 MB go to B2, AOE Curriculum to R2", () => {
  assert.equal(rules.ABSOLUTE_MAX_FILE_BYTES, MAX);
  assert.equal(rules.DEFAULT_MAX_FILE_BYTES, MAX);
  for (const section of ["curriculum", "books", "cards", "songs", "art", "printables", "other"])
    for (const mediaType of ["document", "image", "audio", "video", "other"])
      for (const sizeBytes of [1, 49 * MB, 51 * MB, MAX]) {
        const f = { sizeBytes, mediaType, section, fileName: "thing.pdf" };
        assert.deepEqual(R.routeFile(f), { ok: true, backend: "b2", tier: "normal" });
        assert.deepEqual(R.routeFile({ ...f, aoeCurriculum: true }), { ok: true, backend: "r2", tier: "curriculum" });
      }
});

test("router: refusals and side content", () => {
  for (const aoeCurriculum of [false, true]) {
    assert.equal(R.routeFile({ sizeBytes: MAX + 1, mediaType: "video", aoeCurriculum }).code, "too-big-media");
    assert.equal(R.routeFile({ sizeBytes: MAX + 1, mediaType: "document", aoeCurriculum, maxBytes: 4 * MAX }).code, "too-big-document");
    for (const mediaType of ["game", "app", "webapp", "code", "skill"]) assert.equal(R.routeFile({ sizeBytes: 10, mediaType, aoeCurriculum }).code, "link-only");
    assert.equal(R.routeFile({ sizeBytes: 10, mediaType: "document", fileName: "a.zip", aoeCurriculum }).code, "archive");
  }
  assert.equal(R.routeFile({ sizeBytes: 10, mediaType: "document", section: "games" }).code, "link-only");
  assert.equal(R.routeFile({ sizeBytes: 0 }).code, "empty");
  assert.equal(R.routeFile({ sizeBytes: 101 * MB, maxBytes: 100 * MB }).max, 100 * MB);
  for (const kind of ["preview-image", "preview-video", "avatar", "ring"]) assert.equal(R.chooseStorageBackend({ kind, sizeBytes: 100 }), "r2");
  assert.equal(rules.uploadLimitsFrom({ normal: 4 * MAX }).effectiveMax, MAX);
  assert.equal(rules.uploadLimitsFrom({ normal: 100 * MB, once: 4 * MAX }).effectiveMax, MAX);
  assert.equal(rules.uploadLimitsFrom({ normal: 100 * MB, unlimited: true }).effectiveMax, MAX);
  assert.equal(rules.uploadLimitsFrom({ normal: 100 * MB }).normalMax, 100 * MB);
  assert.doesNotMatch(read("src/app/api/upload/replace/route.ts"), /DEFAULT_MAX_FILE_BYTES/);
});

test("router: stored files are read and deleted where they live; no CDN means direct links", async () => {
  assert.equal(R.scannerSourceFor("r2"), "main");
  assert.equal(R.scannerSourceFor("b2"), "b2");
  assert.equal(R.getCdnUrl("b2", KEY), null);
  assert.equal(await R.getDownloadUrl("b2", KEY), "https://direct.b2/" + KEY);
  assert.equal(await R.getDownloadUrl("r2", KEY), "https://direct.r2/" + KEY);
  await R.deleteFileQuietly("b2", "k1"); await R.deleteFile("r2", "k2");
  assert.deepEqual(globalThis.__calls, ["del:B2:k1", "del:R2:k2"]);
  for (const f of ["src/app/api/upload/replace/route.ts", "src/lib/scanner/run.ts", "src/app/api/my-content/delete/route.ts", "src/app/api/cron/purge-trash/route.ts"])
    assert.match(read(f), /deleteFile(Quietly)?\(/, f);
  assert.deepEqual([79e9, 80e9, 90e9, 100e9].map(usage.b2Level), [0, 1, 2, 3]);
  assert.equal(usage.B2_LIMIT_BYTES, 100e9);
});

const zipWith = (...names) => Buffer.from(zipSync(Object.fromEntries(names.map((n) => [n, strToU8("hello")]))));
const inspect = (buf, documentName) => scan.inspectZip(buf.length, async (a, b) => buf.subarray(a, b + 1), { allowScripts: false, documentName });

test("archives are refused, zip-based documents pass", async () => {
  const zip = zipWith("a.txt");
  for (const ext of ["zip", "ZIP", "rar", "7z", "tar", "gz", "tgz", "tar.gz", "bz2", "xz"]) {
    assert.ok(rules.isArchiveFile("pack." + ext), ext);
    assert.ok(scan.archiveVerdict("pack." + ext, Buffer.from("xx")), ext);
  }
  assert.ok(rules.isRefusedArchiveContent("renamed.pdf", zip));
  assert.ok(scan.archiveVerdict("renamed.pdf", zip));
  const docs = { docx: "[Content_Types].xml", xlsx: "[Content_Types].xml", pptx: "[Content_Types].xml", odt: "content.xml", epub: "META-INF/container.xml", apkg: "collection.anki2" };
  for (const [ext, inside] of Object.entries(docs)) {
    const name = "work." + ext, buf = zipWith(inside, "data/1");
    assert.equal(rules.isArchiveFile(name, "application/zip"), false, ext);
    assert.equal(rules.isRefusedArchiveContent(name, buf), false, ext);
    assert.equal(scan.archiveVerdict(name, buf), null, ext);
    assert.ok(!(await inspect(buf, name)).flagged, ext);
    assert.ok((await inspect(zip, name)).flagged, ext + " renamed");
    assert.ok(R.routeFile({ sizeBytes: 100, mediaType: "document", fileName: name }).ok);
  }
  assert.deepEqual([...scan.ZIP_DOCUMENTS].sort(), [...rules.ZIP_DOCUMENT_EXTENSIONS].sort());
  assert.deepEqual([...scan.GZIP_DOCUMENTS].sort(), [...rules.GZIP_DOCUMENT_EXTENSIONS].sort());
  assert.deepEqual([...scan.ARCHIVE_EXTENSIONS].sort(), [...rules.ARCHIVE_EXTENSIONS].sort());
  assert.ok(rules.safeFileName("a".repeat(300) + ".docx").endsWith(".docx"));
});

test("download pass: signing, expiry, binding, and the Worker agrees", async () => {
  const now = 1800000000;
  const p = { backend: "b2", key: KEY, expires: now + 300, tier: "normal", fileName: "Lesson 中.pdf" };
  const sig = pass.signPass(SECRET, p);
  assert.equal(sig, await W.signPass(SECRET, p));
  assert.ok(pass.verifyPass(SECRET, p, sig, now));
  assert.ok(!pass.verifyPass(SECRET, p, sig, now + 300));
  assert.ok(!pass.verifyPass(SECRET, { ...p, key: KEY + "x" }, sig, now));
  const url = new URL(pass.buildCdnUrl("https://files.example.org/", SECRET, { ...p, nowSeconds: now }));
  assert.equal(url.searchParams.get("exp"), String(now + 300));
  assert.deepEqual(await W.verifyPass(url, SECRET, now), p);
  assert.equal(await W.verifyPass(url, SECRET, now + 301), null);
  for (const bad of [url.href.replace("lesson", "other"), url.href.replace("/b2/", "/r2/"), url.href.replace("t=normal", "t=curriculum"), url.href.replace(/exp=\d+/, "exp=" + (now + 900))])
    assert.equal(await W.verifyPass(new URL(bad), SECRET, now), null);
  assert.equal(pass.cdnTtlFor("normal"), W.ttlFor("normal", {}));
  assert.equal(pass.cdnTtlFor("curriculum"), 30 * 86400);
  assert.equal(W.ttlFor("curriculum", {}), 30 * 86400);
});

test("worker: B2 is cached through fetch() without the pass in the address; ranges work", async () => {
  const env = { CDN_PASS_SECRET: SECRET, B2_FILES_ENDPOINT: "https://s3.us-west-004.backblazeb2.com", B2_FILES_REGION: "us-west-004", B2_FILES_BUCKET_NAME: "bucket", B2_FILES_KEY_ID: "id", B2_FILES_APPLICATION_KEY: "k" };
  const seen = [];
  const fake = async (u, init) => { seen.push({ u, init }); return init.headers.get("range") ? new Response("bc", { status: 206, headers: { "content-range": "bytes 1-2/4" } }) : new Response("abcd"); };
  for (const [tier, ttl, now] of [["normal", 7 * 86400, 1800000000], ["curriculum", 30 * 86400, 1800000500]]) {
    const url = pass.buildCdnUrl("https://f.example.org", SECRET, { backend: "b2", key: KEY, tier, nowSeconds: now });
    const res = await W.handle(new Request(url), env, { fetch: fake, now });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /^attachment/);
    const last = seen.at(-1);
    assert.deepEqual(last.init.cf, { cacheEverything: true, cacheTtl: ttl });
    assert.ok(!last.u.includes("?") && !last.u.includes("sig"));
    const part = await W.handle(new Request(url, { headers: { range: "bytes=1-2" } }), env, { fetch: fake, now });
    assert.equal(part.status, 206);
  }
  assert.equal(new Set(seen.map((s) => s.u)).size, 1);
  assert.equal((await W.handle(new Request("https://f.example.org/b2/" + encodeURI(KEY)), env, { fetch: fake })).status, 403);

  // Independent SigV4 check.
  const req = await W.signedB2Request(env, KEY, { date: new Date("2026-12-29T00:00:00Z") });
  const u = new URL(req.url), d = "20261229T000000Z", scope = "20261229/us-west-004/s3/aws4_request";
  const canon = `GET\n${u.pathname}\n\nhost:${u.host}\nx-amz-content-sha256:UNSIGNED-PAYLOAD\nx-amz-date:${d}\n\nhost;x-amz-content-sha256;x-amz-date\nUNSIGNED-PAYLOAD`;
  const h = (k, t) => createHmac("sha256", k).update(t).digest();
  const k = ["20261229", "us-west-004", "s3", "aws4_request"].reduce(h, "AWS4k");
  const want = h(k, `AWS4-HMAC-SHA256\n${d}\n${scope}\n${createHash("sha256").update(canon).digest("hex")}`).toString("hex");
  assert.ok(req.headers.get("authorization").endsWith(want));

  const body = Buffer.from("abcdef");
  const R2_FILES = { head: async () => ({ size: 6 }), get: async (_k, o) => ({ size: 6, httpEtag: '"e"', body: o ? body.subarray(o.range.offset, o.range.offset + o.range.length) : body }) };
  const r2url = pass.buildCdnUrl("https://f.example.org", SECRET, { backend: "r2", key: KEY, tier: "curriculum" });
  const r = await W.handle(new Request(r2url, { headers: { range: "bytes=2-3" } }), { ...env, R2_FILES });
  assert.equal(await r.text(), "cd");
  let inner;
  await W.handle(new Request(r2url), { ...env, R2_FILES }, { cachedR2: { fetch: async (x) => { inner = x; return W.readR2Whole({ R2_FILES }, KEY, "curriculum"); } } });
  assert.ok(inner.startsWith("https://r2.internal/curriculum/") && !inner.includes("sig="));
});

test("worker: B2 through the cached reader stores only whole, good files", async () => {
  const env = { CDN_PASS_SECRET: SECRET, B2_FILES_ENDPOINT: "s3.us-east-005.backblazeb2.com", B2_FILES_REGION: "us-east-005", B2_FILES_BUCKET_NAME: "bucket", B2_FILES_KEY_ID: "id", B2_FILES_APPLICATION_KEY: "k" };
  const ok = async (_u, init) => { assert.equal(init.headers.get("range"), null); return new Response("abcd", { headers: { "content-length": "4", "cache-control": "max-age=0, no-cache, no-store", vary: "*" } }); };
  for (const [tier, ttl] of [["normal", 7 * 86400], ["curriculum", 30 * 86400]]) {
    const res = await W.readB2Whole(env, KEY, tier, ok);
    assert.equal(res.headers.get("cache-control"), `public, max-age=${ttl}`);
    assert.equal(res.headers.get("vary"), null);
    assert.equal(res.headers.get("content-length"), "4");
  }
  for (const [up, down] of [[404, 404], [403, 502], [500, 502]]) {
    const res = await W.readB2Whole(env, KEY, "normal", async () => new Response("x", { status: up }));
    assert.equal(res.status, down);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal((await W.readB2Whole(env, "other/key", "normal", ok)).status, 404);

  const url = pass.buildCdnUrl("https://f.example.org", SECRET, { backend: "b2", key: KEY });
  let inner;
  const cachedB2 = { fetch: async (x) => { inner = x; return W.readB2Whole(env, KEY, "normal", ok); } };
  const direct = async (_u, init) => new Response("bc", { status: 206, headers: { "content-range": "bytes 1-2/4", via: init.headers.get("range") } });
  const res = await W.handle(new Request(url), env, { cachedB2, fetch: direct });
  assert.equal(await res.text(), "abcd");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.ok(inner.startsWith("https://b2.internal/normal/") && !inner.includes("?"));
  assert.equal((await W.handle(new Request(url, { headers: { range: "bytes=1-2" } }), env, { cachedB2, fetch: direct })).status, 206);
  inner = null;
  assert.equal((await W.handle(new Request(url.split("?")[0]), env, { cachedB2, fetch: direct })).status, 403);
  assert.equal(inner, null);
});

test("shared hosts are refused as a whole; one person's address is fine", () => {
  for (const h of ["r2.dev", "www.pages.dev", "workers.dev", "vercel.app", "netlify.app", "github.io", "s3.us-east-1.amazonaws.com"]) assert.ok(shared.isSharedHost(h), h);
  for (const h of ["friend.pages.dev", "pub-123.r2.dev", "example-school.org"]) assert.ok(!shared.isSharedHost(h), h);
  const at = MIG.indexOf("insert into private.shared_link_hosts");
  const block = MIG.slice(at, MIG.indexOf(";", at));
  assert.deepEqual([...new Set([...block.matchAll(/\('([^']+)'\)/g)].map((m) => m[1]))].sort(), [...new Set(shared.SHARED_LINK_HOSTS)].sort());
});

test("member websites: unsafe address shapes", () => {
  for (const u of ["https://mapleleafschool.org/class", "https://www.sunflowerlearning.net"]) assert.equal(sites.memberSiteProblem(u, ["github.com"]), null, u);
  const bad = ["http://mapleleafschool.org", "https://1.2.3.4/x", "https://[::1]/", "https://xn--pple-43d.com", "https://g00gle.com", "https://github.com.mapleleaf.org",
    "https://mapleleafschool.org:8443/", "https://me:pw" + "@mapleleafschool.org/", "https://bit.ly/abc"];
  for (const u of bad) assert.ok(sites.memberSiteProblem(u, ["github.com"]), u);
});

test("family DNS: only a lookup, and an unanswered check leaves the link waiting", async () => {
  const a = (ip) => ({ Status: 0, Answer: [{ type: 1, data: ip }] });
  assert.equal(dns.verdictFromAnswer(a("0.0.0.0")), "blocked");
  assert.equal(dns.verdictFromAnswer(a("93.184.216.34")), "ok");
  assert.equal(dns.verdictFromAnswer({ Status: 2 }), "unavailable");
  const calls = []; const real = globalThis.fetch;
  const answer = (fn) => { globalThis.fetch = async (u, init) => { calls.push([String(u), init.headers.accept]); return fn(); }; };
  const db = { rpc: async (name) => name === "claim_member_link_site" ? { data: { ok: true, id: "s1" } } : { data: null, error: null } };
  try {
    answer(() => Response.json(a("93.184.216.34")));
    assert.equal((await gate.gateLink(db, "u", "https://mapleleafschool.org/page", [])).pending, false);
    answer(() => { throw new Error("down"); });
    const g = await gate.gateLink(db, "u", "https://sunflowerlearning.net/page", []);
    assert.equal(g.pending, true);
    assert.equal(gate.linkColumns(g).link_status, "pending");
    answer(() => Response.json(a("0.0.0.0")));
    assert.equal((await gate.gateLink(db, "u", "https://cedartreelab.org/", [])).code, "link-blocked");
    assert.equal((await gate.gateLink(db, "u", "https://youtu.be/abc", ["youtu.be"])).memberSiteId, null);
  } finally { globalThis.fetch = real; }
  for (const [u, accept] of calls) { assert.ok(u.startsWith("https://family.cloudflare-dns.com/dns-query?name=")); assert.equal(accept, "application/dns-json"); }
});

test("threat feeds block only the exact URL on approved sites", () => {
  const feed = "# c\nhttps://github.com/Bad/Repo/raw/x.exe\nhttps://evil-payload.biz/a\nhttps://steampowered.com/x\nhttps://github.com/";
  const approvedHosts = ["github.com", "store.steampowered.com"];
  assert.deepEqual(safety.extractFeedEntries(feed, { approvedHosts }), { domains: ["evil-payload.biz"], urls: ["github.com/bad/repo/raw/x.exe", "steampowered.com/x"] });
  assert.deepEqual(safety.extractFeedDomains(feed, 100, approvedHosts), ["evil-payload.biz"]);
  assert.ok(safety.extractFeedDomains(feed).includes("github.com"));
  assert.equal(safety.urlhausApiToText({ query_status: "ok", urls: [{ url: "http://a.biz/1" }] }), "http://a.biz/1");
  assert.match(read("src/app/api/cron/sync-link-blocklist/route.ts"), /auth-key/i);
});

test("wording, migration mirror and leftover Internet Archive settings", () => {
  const keys = [...Object.values(msgs.UPLOAD_CODE_KEYS), ...Object.keys(gate.LINK_MESSAGES).filter((c) => !["link-invalid", "link-blocked", "link-host"].includes(c)).map(msgs.uploadCodeKey)];
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read("src/lib/i18n/" + l + ".json"));
    for (const k of keys) assert.ok(d[k], l + " " + k);
  }
  assert.ok(read("supabase/schema.sql").includes(MIG.trim()));
  for (const f of [".env.example", "README.md", "scripts/deploy-scanner.sh", "scanner/storage.mjs"]) assert.doesNotMatch(read(f), /\bIA_[A-Z]|copyToInternetArchive/, f);
});
