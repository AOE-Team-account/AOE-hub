import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countryForIp, isSignupRegionBlocked, signupRegionStatus, resetCountryCacheForTests } from "../../src/lib/geo/country.ts";

const CSV = [
  "192.0.2.0,192.0.2.255,FR",
  "198.51.100.0,198.51.100.255,DE",
  "203.0.113.0,203.0.113.255,ZZ",
  "2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,GB",
  "",
].join("\n");

async function withFixture(t, gz) {
  const dir = await mkdtemp(join(tmpdir(), "geo-country-"));
  const file = join(dir, gz ? "ranges.csv.gz" : "ranges.csv");
  await writeFile(file, gz ? gzipSync(CSV) : CSV);
  process.env.GEO_COUNTRY_FILE = file;
  resetCountryCacheForTests();
  t.after(async () => {
    delete process.env.GEO_COUNTRY_FILE;
    resetCountryCacheForTests();
    await rm(dir, { recursive: true, force: true });
  });
}

for (const gz of [false, true]) {
  test(`lookups (${gz ? "csv.gz" : "csv"})`, async (t) => {
    await withFixture(t, gz);
    assert.equal(await countryForIp("192.0.2.100"), "FR"); // middle of a range
    assert.equal(await countryForIp("192.0.2.0"), "FR"); // first address of a range
    assert.equal(await countryForIp("192.0.2.255"), "FR"); // last address of a range
    assert.equal(await countryForIp("198.51.100.200"), "DE"); // second range
    assert.equal(await countryForIp("192.0.3.1"), null); // between two ranges
    assert.equal(await countryForIp("203.0.114.1"), null); // past the end
    assert.equal(await countryForIp("203.0.113.5"), null); // ZZ range is unknown
    assert.equal(await countryForIp("2001:db8::1"), "GB"); // IPv6 found
    assert.equal(await countryForIp("2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"), "GB"); // IPv6 last address
    assert.equal(await countryForIp("::ffff:192.0.2.1"), "FR"); // IPv4-mapped IPv6
    assert.equal(await countryForIp("not-an-ip"), null); // garbage text
    assert.equal(await countryForIp(""), null); // empty string
    assert.equal(await countryForIp(null), null);
    assert.equal(await countryForIp(undefined), null);
    assert.equal(await countryForIp("10.0.0.1"), null); // private address
    assert.equal(await countryForIp("127.0.0.1"), null); // loopback
    assert.equal(await countryForIp("169.254.1.1"), null); // link-local
    assert.equal(await countryForIp("::1"), null); // IPv6 loopback
  });
}

test("GEO_COUNTRY_FILE unset gives null", async () => {
  delete process.env.GEO_COUNTRY_FILE;
  resetCountryCacheForTests();
  assert.equal(await countryForIp("192.0.2.1"), null);
});

test("missing file gives null", async () => {
  process.env.GEO_COUNTRY_FILE = join(tmpdir(), "geo-country-does-not-exist.csv");
  resetCountryCacheForTests();
  assert.equal(await countryForIp("192.0.2.1"), null);
  delete process.env.GEO_COUNTRY_FILE;
  resetCountryCacheForTests();
});

test("a file with one broken line still answers for the good lines", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "geo-country-"));
  const file = join(dir, "ranges.csv");
  await writeFile(
    file,
    "this,is,not,an-ip-range\n192.0.2.0,192.0.2.255,FR\nbrokenline\n198.51.100.0,198.51.100.255,DE\n",
  );
  process.env.GEO_COUNTRY_FILE = file;
  resetCountryCacheForTests();
  t.after(async () => {
    delete process.env.GEO_COUNTRY_FILE;
    resetCountryCacheForTests();
    await rm(dir, { recursive: true, force: true });
  });
  assert.equal(await countryForIp("192.0.2.50"), "FR");
  assert.equal(await countryForIp("198.51.100.50"), "DE");
});

// ---- Sign-up check: fail-closed (Carita, Dec 4, 2026) ----

const BLOCKED = ["FR", "GB", "CH", "GG", "JE", "IM", "GI"];
const BYPASS = "GEO_TEST_ALLOW_UNKNOWN_IP_TEST_ONLY";
const env = process.env;

function setEnv(name, value) {
  if (value === undefined) delete env[name];
  else env[name] = value;
}

async function signupFixture(t) {
  const saved = { bypass: env[BYPASS], nodeEnv: env.NODE_ENV, file: env.GEO_COUNTRY_FILE };
  await withFixture(t, false);
  delete env[BYPASS];
  t.after(() => {
    setEnv(BYPASS, saved.bypass);
    setEnv("NODE_ENV", saved.nodeEnv);
    setEnv("GEO_COUNTRY_FILE", saved.file);
    resetCountryCacheForTests();
  });
}

test("sign-up: blocked country is blocked, allowed country is allowed", async (t) => {
  await signupFixture(t);
  assert.equal(await isSignupRegionBlocked("192.0.2.1", BLOCKED), true); // FR
  assert.equal(await isSignupRegionBlocked("2001:db8::1", BLOCKED), true); // GB over IPv6
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), false); // DE, not in this list
  assert.equal(await isSignupRegionBlocked("198.51.100.1", ["DE"]), true);
  assert.equal(await isSignupRegionBlocked("::ffff:192.0.2.1", BLOCKED), true); // IPv4-mapped FR
});

test("sign-up: unset, missing or empty country file blocks everyone", async (t) => {
  await signupFixture(t);
  delete env.GEO_COUNTRY_FILE;
  resetCountryCacheForTests();
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
  env.GEO_COUNTRY_FILE = join(tmpdir(), "geo-country-does-not-exist.csv");
  resetCountryCacheForTests();
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
  const dir = await mkdtemp(join(tmpdir(), "geo-country-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const empty = join(dir, "empty.csv");
  await writeFile(empty, "not,a,good-line\n");
  env.GEO_COUNTRY_FILE = empty;
  resetCountryCacheForTests();
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
  // Even the test bypass never covers a missing file.
  env[BYPASS] = "1";
  env.NODE_ENV = "test";
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
});

test("sign-up: a file that appears later is picked up (failure is not cached)", async (t) => {
  await signupFixture(t);
  const good = env.GEO_COUNTRY_FILE;
  env.GEO_COUNTRY_FILE = join(tmpdir(), "geo-country-does-not-exist.csv");
  resetCountryCacheForTests();
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
  env.GEO_COUNTRY_FILE = good;
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), false);
});

const UNKNOWN_ADDRESSES = [
  null, undefined, "", "   ", "not-an-ip", "203.0.113.5" /* ZZ */, "203.0.114.1" /* not in file */,
  "10.0.0.1", "172.16.5.5", "192.168.1.1", "127.0.0.1", "0.0.0.0", "169.254.1.1", "100.64.0.1",
  "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "ff02::1",
];

test("sign-up: missing, unknown, private, loopback and reserved addresses block", async (t) => {
  await signupFixture(t);
  for (const ip of UNKNOWN_ADDRESSES) {
    assert.equal(await isSignupRegionBlocked(ip, BLOCKED), true, `should block ${String(ip)}`);
  }
});

test("sign-up: the test bypass is off by default and only the exact value 1 turns it on", async (t) => {
  await signupFixture(t);
  env.NODE_ENV = "test";
  for (const v of [undefined, "", "0", "true", "yes", "1 ", " 1", "01"]) {
    setEnv(BYPASS, v);
    assert.equal(await isSignupRegionBlocked("127.0.0.1", BLOCKED), true, `value ${JSON.stringify(v)} must not bypass`);
  }
  env[BYPASS] = "1";
  assert.equal(await isSignupRegionBlocked("127.0.0.1", BLOCKED), false); // local test only
  assert.equal(await isSignupRegionBlocked(null, BLOCKED), false);
  assert.equal(await isSignupRegionBlocked("203.0.114.1", BLOCKED), false);
  // The bypass never lets a blocked country through.
  assert.equal(await isSignupRegionBlocked("192.0.2.1", BLOCKED), true);
});

test("sign-up: the test bypass is ignored in production", async (t) => {
  await signupFixture(t);
  env[BYPASS] = "1";
  env.NODE_ENV = "production";
  for (const ip of ["127.0.0.1", "10.0.0.1", null, "203.0.114.1"]) {
    assert.equal(await isSignupRegionBlocked(ip, BLOCKED), true, `production must block ${String(ip)}`);
  }
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), false); // normal allowed country still works
});

test("sign-up status: blocked country vs allowed country vs cannot tell", async (t) => {
  await signupFixture(t);
  assert.equal(await signupRegionStatus("192.0.2.1", BLOCKED), "blocked"); // FR
  assert.equal(await signupRegionStatus("2001:db8::1", BLOCKED), "blocked"); // GB
  assert.equal(await signupRegionStatus("198.51.100.1", BLOCKED), "allowed"); // DE
  assert.equal(await signupRegionStatus("198.51.100.1", ["DE", "AX", "GF", "GP", "MQ", "RE", "YT", "MF"]), "blocked");
  for (const ip of UNKNOWN_ADDRESSES) {
    assert.equal(await signupRegionStatus(ip, BLOCKED), "unknown", `should be unknown for ${String(ip)}`);
    assert.equal(await isSignupRegionBlocked(ip, BLOCKED), true);
  }
  delete env.GEO_COUNTRY_FILE;
  resetCountryCacheForTests();
  assert.equal(await signupRegionStatus("198.51.100.1", BLOCKED), "unknown"); // missing file
  assert.equal(await isSignupRegionBlocked("198.51.100.1", BLOCKED), true);
});

test("sign-up status: bypass turns unknown into allowed, never blocked, never covers a missing file", async (t) => {
  await signupFixture(t);
  env.NODE_ENV = "test";
  env[BYPASS] = "1";
  assert.equal(await signupRegionStatus("127.0.0.1", BLOCKED), "allowed");
  assert.equal(await signupRegionStatus(null, BLOCKED), "allowed");
  assert.equal(await signupRegionStatus("192.0.2.1", BLOCKED), "blocked");
  const good = env.GEO_COUNTRY_FILE;
  delete env.GEO_COUNTRY_FILE;
  resetCountryCacheForTests();
  assert.equal(await signupRegionStatus("198.51.100.1", BLOCKED), "unknown");
  env.GEO_COUNTRY_FILE = good;
  resetCountryCacheForTests();
  env.NODE_ENV = "production";
  assert.equal(await signupRegionStatus("127.0.0.1", BLOCKED), "unknown");
});

test("sign-up: an EMPTY list of blocked countries blocks everyone as unknown (fail closed), bypass or not", async (t) => {
  await signupFixture(t);
  for (const list of [[], [""], ["  "]]) {
    for (const ip of ["192.0.2.1", "198.51.100.1", "2001:db8::1", "127.0.0.1", null]) {
      assert.equal(await signupRegionStatus(ip, list), "unknown", `list ${JSON.stringify(list)} ip ${String(ip)}`);
      assert.equal(await isSignupRegionBlocked(ip, list), true);
    }
  }
  // The test bypass must not turn an empty list into allowed.
  env.NODE_ENV = "test";
  env[BYPASS] = "1";
  assert.equal(await signupRegionStatus("127.0.0.1", []), "unknown");
  assert.equal(await signupRegionStatus("198.51.100.1", []), "unknown");
  assert.equal(await isSignupRegionBlocked(null, []), true);
  // A real list still works with the bypass on.
  assert.equal(await signupRegionStatus("198.51.100.1", BLOCKED), "allowed");
});
