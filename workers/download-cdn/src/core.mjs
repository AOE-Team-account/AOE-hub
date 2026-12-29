// AOEhub download CDN. No dependencies; plain web APIs so it runs in Workers and in node tests.
//
// GET /<r2|b2>/<storage key>?exp=<unix>&t=<normal|curriculum>&n=<file name>&sig=<hmac>
// The signature text must match src/lib/storage/cdn-pass.ts.

const enc = new TextEncoder();
const DEFAULT_TTL = 7 * 86400;
const CURRICULUM_TTL = 30 * 86400;
// Same shape the scanner writes (scanner/server.mjs FINAL_KEY).
const U = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_RE = new RegExp(`^${U}/${U}-[^/]{1,300}$`, "i");

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const hmacKey = (raw, usage = ["sign", "verify"]) => crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, usage);
const hmac = async (raw, text) => crypto.subtle.sign("HMAC", await hmacKey(raw), enc.encode(text));
const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));

/** RFC 3986 encoding, as S3 signing wants it. */
export const encodeKey = (key) => key.split("/").map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");

export function signedText({ backend, tier, expires, fileName, key }) {
  return ["aoe-cdn-1", backend, tier, String(expires), fileName ?? "", key].join("\n");
}

export async function signPass(secret, pass) {
  return b64url(await hmac(enc.encode(secret), signedText(pass)));
}

/** Returns the checked pass, or null. */
export async function verifyPass(url, secret, now = Math.floor(Date.now() / 1000)) {
  if (!secret || secret.length < 32) return null;
  const m = /^\/(r2|b2)\/(.+)$/.exec(url.pathname);
  if (!m) return null;
  let key;
  try { key = decodeURIComponent(m[2]); } catch { return null; }
  if (!KEY_RE.test(key) || key.includes("..")) return null;
  const expRaw = url.searchParams.get("exp") ?? "";
  const tier = url.searchParams.get("t") ?? "";
  const fileName = url.searchParams.get("n") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!/^\d{9,11}$/.test(expRaw) || (tier !== "normal" && tier !== "curriculum")) return null;
  const expires = Number(expRaw);
  if (expires <= now || expires > now + 3600 || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;
  const pass = { backend: m[1], key, tier, expires, fileName };
  const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(enc.encode(secret)), raw, enc.encode(signedText(pass)));
  return ok ? pass : null;
}

export function ttlFor(tier, env) {
  const n = Number(tier === "curriculum" ? env.CDN_CURRICULUM_TTL_SECONDS : env.CDN_TTL_SECONDS);
  return Number.isInteger(n) && n > 0 ? n : tier === "curriculum" ? CURRICULUM_TTL : DEFAULT_TTL;
}

/** Only one simple byte range is passed on. */
export function cleanRange(value) {
  return value && /^bytes=(\d+-\d*|-\d+)$/.test(value) ? value : null;
}

function b2Host(env) {
  const endpoint = String(env.B2_FILES_ENDPOINT || "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!endpoint || !env.B2_FILES_BUCKET_NAME || !env.B2_FILES_KEY_ID || !env.B2_FILES_APPLICATION_KEY || !env.B2_FILES_REGION) throw new Error("B2 is not set up");
  return `${env.B2_FILES_BUCKET_NAME}.${endpoint}`;
}

/** AWS Signature V4 in headers (like the Backblaze cloudflare-b2 sample), so the address itself never changes. */
export async function signedB2Request(env, key, { range, method = "GET", date = new Date() } = {}) {
  const host = b2Host(env);
  const path = "/" + encodeKey(key);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payload = "UNSIGNED-PAYLOAD";
  const headers = { host, "x-amz-content-sha256": payload, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const scope = `${day}/${env.B2_FILES_REGION}/s3/aws4_request`;
  const canonical = [method, path, "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payload].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(canonical)].join("\n");
  let k = await hmac(enc.encode("AWS4" + env.B2_FILES_APPLICATION_KEY), day);
  for (const part of [env.B2_FILES_REGION, "s3", "aws4_request"]) k = await hmac(k, part);
  const signature = hex(await hmac(k, toSign));
  const out = new Headers({
    "x-amz-content-sha256": payload,
    "x-amz-date": amzDate,
    "accept-encoding": "identity",
    authorization: `AWS4-HMAC-SHA256 Credential=${env.B2_FILES_KEY_ID}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  });
  if (range) out.set("range", range);
  return { url: `https://${host}${path}`, headers: out };
}

async function fromB2(env, pass, range, fetcher) {
  const ttl = ttlFor(pass.tier, env);
  // Always a GET underneath, so HEAD and GET share one cached copy.
  for (let attempt = 0; ; attempt++) {
    const req = await signedB2Request(env, pass.key, { range });
    const res = await fetcher(req.url, {
      method: "GET",
      headers: req.headers,
      redirect: "manual",
      cf: { cacheEverything: true, cacheTtl: ttl },
    });
    // Like the Backblaze sample: retry when a range answer comes back whole.
    if (range && res.status === 200 && attempt < 2) { await res.body?.cancel(); continue; }
    return res;
  }
}

/**
 * Reads a whole object from the private B2 bucket. Runs behind the cached entrypoint.
 * Plain fetch() caching answers BYPASS for these signed requests, so the caching happens
 * in front of this reader, with headers we choose. Errors are never stored.
 */
export async function readB2Whole(env, key, tier, fetcher = fetch) {
  const fail = (status) => new Response(null, { status, headers: { "cache-control": "no-store" } });
  if (!KEY_RE.test(key) || key.includes("..") || (tier !== "normal" && tier !== "curriculum")) return fail(404);
  try {
    const req = await signedB2Request(env, key);
    const res = await fetcher(req.url, { method: "GET", headers: req.headers, redirect: "manual" });
    if (res.status !== 200) {
      await res.body?.cancel();
      if (res.status !== 404) console.error(JSON.stringify({ event: "cdn-origin-status", backend: "b2", status: res.status }));
      return fail(res.status === 404 ? 404 : 502);
    }
    const h = new Headers({ "content-type": "application/octet-stream", "cache-control": `public, max-age=${ttlFor(tier, env)}` });
    const etag = res.headers.get("etag");
    if (etag) h.set("etag", etag);
    const len = res.headers.get("content-encoding") ? null : res.headers.get("content-length");
    let body = res.body;
    if (len && /^\d+$/.test(len)) {
      h.set("content-length", len);
      // Workers keeps the length of a fetched stream only through FixedLengthStream.
      if (body && typeof FixedLengthStream !== "undefined") body = body.pipeThrough(new FixedLengthStream(Number(len)));
    }
    return new Response(body, { status: 200, headers: h });
  } catch (err) {
    console.error(JSON.stringify({ event: "cdn-origin-error", backend: "b2", error: String(err?.message ?? err) }));
    return fail(502);
  }
}

async function fromB2Cached(env, pass, range, cached, fetcher) {
  if (!cached) return fromB2(env, pass, range, fetcher);
  // The inner address holds only tier and key: never the pass.
  const res = await cached.fetch(`https://b2.internal/${pass.tier}/${encodeKey(pass.key)}`, { headers: range ? { range } : {} });
  if (range && res.status === 200) { await res.body?.cancel(); return fromB2(env, pass, range, fetcher); }
  return res;
}

/** Reads a whole object from the private R2 bucket. Runs behind the cached entrypoint. */
export async function readR2Whole(env, key, tier) {
  if (!KEY_RE.test(key)) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const obj = await env.R2_FILES.get(key);
  if (!obj) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(obj.body, {
    status: 200,
    headers: { "content-length": String(obj.size), etag: obj.httpEtag, "cache-control": `public, max-age=${ttlFor(tier, env)}` },
  });
}

function parseRange(range, size) {
  const [a, b] = range.slice(6).split("-");
  let start, end;
  if (a === "") { start = Math.max(0, size - Number(b)); end = size - 1; if (Number(b) === 0) return null; }
  else { start = Number(a); end = b === "" ? size - 1 : Math.min(Number(b), size - 1); }
  return start > end || start >= size ? null : { start, end };
}

async function fromR2Direct(env, key, range) {
  if (!range) return readR2Whole(env, key, "normal");
  const head = await env.R2_FILES.head(key);
  if (!head) return new Response(null, { status: 404 });
  const r = parseRange(range, head.size);
  if (!r) return new Response(null, { status: 416, headers: { "content-range": `bytes */${head.size}` } });
  const length = r.end - r.start + 1;
  const obj = await env.R2_FILES.get(key, { range: { offset: r.start, length } });
  if (!obj) return new Response(null, { status: 404 });
  return new Response(obj.body, { status: 206, headers: { "content-length": String(length), "content-range": `bytes ${r.start}-${r.end}/${head.size}`, etag: obj.httpEtag } });
}

async function fromR2(env, pass, range, cached) {
  if (!cached) return fromR2Direct(env, pass.key, range);
  // The inner address holds only tier and key: never the pass.
  const inner = `https://r2.internal/${pass.tier}/${encodeKey(pass.key)}`;
  const res = await cached.fetch(inner, { headers: range ? { range } : {} });
  if (range && res.status === 200) { await res.body?.cancel(); return fromR2Direct(env, pass.key, range); }
  return res;
}

function disposition(name, key) {
  const safe = (name || key.split("/").pop().slice(37) || "file").replace(/[\r\n"\\]/g, "_");
  const star = encodeURIComponent(safe).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${star}`;
}

const plain = (status, text) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });

export async function handle(request, env, deps = {}) {
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "Only downloads live here.");
  const pass = await verifyPass(new URL(request.url), env.CDN_PASS_SECRET, deps.now);
  if (!pass) return plain(403, "This download link has run out. Pop back to AOEhub and press Download again.");
  const range = request.method === "GET" ? cleanRange(request.headers.get("range")) : null;

  let res;
  try {
    res = pass.backend === "b2" ? await fromB2Cached(env, pass, range, deps.cachedB2, deps.fetch ?? fetch) : await fromR2(env, pass, range, deps.cachedR2);
  } catch (err) {
    console.error(JSON.stringify({ event: "cdn-origin-error", backend: pass.backend, error: String(err?.message ?? err) }));
    return plain(502, "We couldn't reach that file just now. Please try again in a moment.");
  }
  if (res.status !== 200 && res.status !== 206) {
    await res.body?.cancel();
    if (res.status === 416) {
      const out = plain(416, "That part of the file isn't there.");
      const cr = res.headers.get("content-range");
      if (cr) out.headers.set("content-range", cr);
      return out;
    }
    if (res.status === 404) return plain(404, "We couldn't find that file.");
    console.error(JSON.stringify({ event: "cdn-origin-status", backend: pass.backend, status: res.status }));
    return plain(502, "We couldn't reach that file just now. Please try again in a moment.");
  }

  // Only these headers leave. A member's file is always a download, never a page.
  const h = new Headers({
    "content-type": "application/octet-stream",
    "content-disposition": disposition(pass.fileName, pass.key),
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-site",
    "x-robots-tag": "noindex",
  });
  for (const name of ["content-length", "content-range", "etag", "cf-cache-status"]) {
    const v = res.headers.get(name);
    if (v) h.set(name, v);
  }
  if (request.method === "HEAD") { await res.body?.cancel(); return new Response(null, { status: res.status, headers: h }); }
  return new Response(res.body, { status: res.status, headers: h });
}
