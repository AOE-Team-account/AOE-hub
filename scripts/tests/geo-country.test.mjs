import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countryForIp, resetCountryCacheForTests } from "../../src/lib/geo/country.ts";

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
