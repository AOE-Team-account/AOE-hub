import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const ROUTE_PATH = path.join(ROOT, "src/app/api/weather/route.ts");
const MMDB_PATH = "/workspace/aoe-hub-data/dbip-city-lite.mmdb";

test("weather route ignores query parameters and never echoes IP, coordinates, or city", () => {
  const src = fs.readFileSync(ROUTE_PATH, "utf8");
  assert.doesNotMatch(src, /searchParams|new URL\(request\.url\)/, "must not read query parameters from request.url");
  assert.doesNotMatch(src, /navigator\.geolocation/, "must never use browser geolocation");
  assert.doesNotMatch(src, /console\.(log|info|debug|warn|error)/, "must never log visitor IP or location");
  assert.match(src, /visitorIpForAuth\(request\.headers\)/, "must read visitor IP only from trusted proxy helper");
  assert.match(src, /CACHE_TTL_MS\s*=\s*30\s*\*\s*60\s*\*\s*1000/, "must cache rounded cells for 30 minutes");
  // Verify all jsonNoStore responses only return allowed minimal keys
  const allowed = new Set(["ok", "available", "reason", "season", "weather"]);
  const blocks = [...src.matchAll(/jsonNoStore\(\{([\s\S]*?)\}\)/g)];
  assert.ok(blocks.length >= 4, "expected jsonNoStore response blocks");
  for (const b of blocks) {
    const keys = [...b[1].matchAll(/^\s*([a-zA-Z0-9_]+)\s*[: ,]/gm)].map((m) => m[1]);
    for (const k of keys) {
      assert.ok(allowed.has(k), `unexpected key "${k}" in /api/weather response`);
    }
  }
});

test("pure-TS MMDB reader resolves coarse 0.25-deg coordinates from local DB-IP City Lite when present", async () => {
  if (!fs.existsSync(MMDB_PATH)) return;
  // Dynamic transpile-free check via ts/node or direct binary parse through compiled route check:
  // Use TypeScript strip-types (Node 24 supports .ts natively!).
  const mod = await import(path.join(ROOT, "src/lib/weather/mmdb.ts"));
  const climate = await import(path.join(ROOT, "src/lib/weather/climate.ts"));
  const reader = mod.getLocalMmdbReader(MMDB_PATH);
  assert.ok(reader, "DB-IP City Lite reader should load");
  const geo = reader.lookup("8.8.8.8");
  assert.ok(geo, "public test IP should resolve to coarse coordinates");
  assert.ok(Number.isFinite(geo.latitude) && geo.latitude >= -90 && geo.latitude <= 90);
  assert.ok(Number.isFinite(geo.longitude) && geo.longitude >= -180 && geo.longitude <= 180);
  const rLat = climate.roundCoord(geo.latitude);
  const rLon = climate.roundCoord(geo.longitude);
  assert.equal(Math.abs((rLat * 4) % 1), 0, "latitude must round to 0.25 deg grid");
  assert.equal(Math.abs((rLon * 4) % 1), 0, "longitude must round to 0.25 deg grid");
  // Private/loopback IP must not resolve to a location
  assert.equal(reader.lookup("127.0.0.1"), null);
});

test("per-visitor weather limit: keyed hash with process salt, short window, bounded, and wired before Open-Meteo", async () => {
  const lim = await import(path.join(ROOT, "src/lib/weather/visitor-limit.ts"));
  const t0 = 1_000_000;
  for (let i = 0; i < lim.WEATHER_LIMIT_PER_WINDOW; i++) {
    assert.equal(lim.weatherLookupLimited("203.0.113.7", t0 + i), false, "within limit");
  }
  assert.equal(lim.weatherLookupLimited("203.0.113.7", t0 + 10), true, "over limit");
  assert.equal(lim.weatherLookupLimited("203.0.113.8", t0 + 10), false, "other visitor not affected");
  assert.equal(lim.weatherLookupLimited("203.0.113.7", t0 + lim.WEATHER_LIMIT_WINDOW_MS + 20), false, "window resets");
  const src = fs.readFileSync(path.join(ROOT, "src/lib/weather/visitor-limit.ts"), "utf8");
  assert.match(src, /randomBytes\(32\)/, "random per-process salt");
  assert.match(src, /createHmac/, "stores only a keyed hash");
  assert.doesNotMatch(src, /console\./, "never logs");
  const route = fs.readFileSync(ROUTE_PATH, "utf8");
  const miss = route.indexOf("if (!weather) {\n    // Only uncached");
  const limit = route.indexOf("weatherLookupLimited(ip");
  const fetchAt = route.indexOf("await fetchOpenMeteo(");
  assert.ok(miss > 0 && limit > miss && fetchAt > limit, "limit checked on cache miss before the Open-Meteo call");
  assert.match(route, /reason: "rate_limited"/);
});

test("weather city file: explicit setting wins, otherwise beside server.js, outside public/", async () => {
  const os = await import("node:os");
  const mod = await import(path.join(ROOT, "src/lib/weather/mmdb.ts"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aoe-citydb-"));
  try {
    const appDir = path.join(tmp, "app");
    fs.mkdirSync(path.join(appDir, "public"), { recursive: true });
    const beside = path.join(appDir, "dbip-city-lite.mmdb");
    const local = path.join(tmp, "local-city.mmdb");
    const entry = path.join(appDir, "server.js");

    assert.equal(mod.resolveCityDbPath("/explicit/city.mmdb", appDir, entry, local), "/explicit/city.mmdb");
    assert.equal(mod.resolveCityDbPath("", appDir, entry, local), beside, "missing file still points beside server.js");

    fs.writeFileSync(path.join(appDir, "public", "dbip-city-lite.mmdb"), "x");
    assert.equal(mod.resolveCityDbPath("", appDir, entry, local), beside, "a copy in public/ is not used");

    fs.writeFileSync(local, "x");
    assert.equal(mod.resolveCityDbPath("  ", appDir, entry, local), local, "local development copy when nothing is beside server.js");

    fs.writeFileSync(beside, "x");
    assert.equal(mod.resolveCityDbPath("", appDir, entry, local), beside, "beside server.js wins over the local copy");
    assert.equal(mod.resolveCityDbPath(undefined, tmp, entry, local), beside, "server.js directory is used when cwd differs");
    assert.equal(mod.resolveCityDbPath("/explicit/city.mmdb", appDir, entry, local), "/explicit/city.mmdb");

    const route = fs.readFileSync(ROUTE_PATH, "utf8");
    assert.match(route, /const mmdbPath = resolveCityDbPath\(\);/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
