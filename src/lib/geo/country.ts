import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

type V4Range = { start: number; end: number; code: string };
type V6Range = { start: bigint; end: bigint; code: string };
type LoadedData = { v4: V4Range[]; v6: V6Range[] };
type ParsedIp = { kind: "v4"; value: number } | { kind: "v6"; value: bigint };

let loaded: LoadedData | null = null;
let loading: Promise<LoadedData | null> | null = null;

function parseIpv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

function parseIpv6(text: string): bigint | null {
  let s = text;
  // An embedded IPv4 address in the last group, e.g. ::ffff:192.0.2.1.
  const v4Match = /:([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/.exec(s);
  if (v4Match) {
    const v4 = parseIpv4(v4Match[1]);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    s = s.slice(0, s.length - v4Match[1].length) + hi + ":" + lo;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): string[] | null => {
    if (side === "") return [];
    const groups = side.split(":");
    for (const g of groups) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    }
    return groups;
  };
  let groups: string[];
  if (halves.length === 2) {
    const head = parseSide(halves[0]);
    const tail = parseSide(halves[1]);
    if (head === null || tail === null) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array(missing).fill("0"), ...tail];
  } else {
    const all = parseSide(s);
    if (all === null || all.length !== 8) return null;
    groups = all;
  }
  if (groups.length !== 8) return null;
  let value = BigInt(0);
  for (const g of groups) {
    value = (value << BigInt(16)) | BigInt(Number.parseInt(g, 16));
  }
  return value;
}

function parseIp(text: string): ParsedIp | null {
  if (text.includes(":")) {
    const v6 = parseIpv6(text);
    if (v6 === null) return null;
    // IPv4-mapped IPv6 (::ffff:a.b.c.d) counts as IPv4.
    if ((v6 >> BigInt(32)) === BigInt(0xffff)) {
      return { kind: "v4", value: Number(v6 & BigInt(0xffffffff)) };
    }
    return { kind: "v6", value: v6 };
  }
  const v4 = parseIpv4(text);
  return v4 === null ? null : { kind: "v4", value: v4 };
}

function isPrivateV4(n: number): boolean {
  return (
    (n >>> 24) === 0 || // 0.0.0.0/8 ("this network")
    (n >>> 24) === 10 || // 10.0.0.0/8 private
    (n >>> 24) === 127 || // 127.0.0.0/8 loopback
    (n >>> 16) === 0xa9fe || // 169.254.0.0/16 link-local
    (n >>> 20) === 0xac1 || // 172.16.0.0/12 private
    (n >>> 16) === 0xc0a8 || // 192.168.0.0/16 private
    (n >>> 22) === 0x191 || // 100.64.0.0/10 carrier-grade NAT (shared address space)
    (n >>> 8) === 0xc00000 || // 192.0.0.0/24 IETF protocol assignments
    (n >>> 17) === 0x6309 || // 198.18.0.0/15 network benchmark testing
    (n >>> 28) >= 0xe || // 224.0.0.0/4 multicast and 240.0.0.0/4 reserved (includes broadcast)
    n === 0xffffffff // 255.255.255.255 broadcast
  );
}

function isNonPublicV6(v: bigint): boolean {
  if (v === BigInt(0)) return true; // :: unspecified
  if (v === BigInt(1)) return true; // ::1 loopback
  if ((v >> BigInt(118)) === BigInt(0x3fa)) return true; // fe80::/10 link-local
  if ((v >> BigInt(121)) === BigInt(0x7e)) return true; // fc00::/7 unique local
  if ((v >> BigInt(120)) === BigInt(0xff)) return true; // ff00::/8 multicast
  return false;
}

// Returns null when the country file cannot be used: GEO_COUNTRY_FILE unset,
// file missing or unreadable, or no valid line in it. Callers must treat null
// as "unavailable", never as "no country found".
async function loadData(): Promise<LoadedData | null> {
  try {
    const path = process.env.GEO_COUNTRY_FILE;
    if (!path) return null;
    const raw = await readFile(path);
    const text = path.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    const v4: V4Range[] = [];
    const v6: V6Range[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      const parts = trimmed.split(",");
      if (parts.length !== 3) continue;
      const start = parseIp(parts[0].trim());
      const end = parseIp(parts[1].trim());
      const code = parts[2].trim();
      if (start === null || end === null) continue;
      if (!/^[A-Z]{2}$/.test(code)) continue;
      if (start.kind !== end.kind) continue;
      if (start.kind === "v4" && end.kind === "v4") {
        if (start.value > end.value) continue;
        v4.push({ start: start.value, end: end.value, code });
      } else if (start.kind === "v6" && end.kind === "v6") {
        if (start.value > end.value) continue;
        v6.push({ start: start.value, end: end.value, code });
      }
    }
    v4.sort((a, b) => a.start - b.start);
    v6.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    if (v4.length === 0 && v6.length === 0) return null;
    return { v4, v6 };
  } catch {
    return null;
  }
}

// The loaded file, or null when it is unavailable. A failure is not kept, so a
// file that appears or is fixed later is picked up without a restart.
async function getData(): Promise<LoadedData | null> {
  if (loaded !== null) return loaded;
  if (loading === null) loading = loadData();
  const data = await loading;
  if (data === null) {
    loading = null;
    return null;
  }
  loaded = data;
  return data;
}

function findV4(ranges: V4Range[], ip: number): string | null {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (ip < r.start) hi = mid - 1;
    else if (ip > r.end) lo = mid + 1;
    else return r.code === "ZZ" ? null : r.code;
  }
  return null;
}

function findV6(ranges: V6Range[], ip: bigint): string | null {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (ip < r.start) hi = mid - 1;
    else if (ip > r.end) lo = mid + 1;
    else return r.code === "ZZ" ? null : r.code;
  }
  return null;
}

export async function countryForIp(ip: string | null | undefined): Promise<string | null> {
  try {
    if (typeof ip !== "string" || ip === "") return null;
    const parsed = parseIp(ip.trim());
    if (parsed === null) return null;
    if (parsed.kind === "v4") {
      if (isPrivateV4(parsed.value)) return null;
    } else if (isNonPublicV6(parsed.value)) {
      return null;
    }
    const data = await getData();
    if (data === null) return null;
    if (parsed.kind === "v4") return findV4(data.v4, parsed.value);
    return findV6(data.v6, parsed.value);
  } catch {
    return null;
  }
}

// TEST-ONLY bypass. Lets a local test sign-up through when the address is missing,
// unknown, private, loopback or reserved (as on localhost). It is OFF unless the
// variable is exactly "1", and it is ignored whenever NODE_ENV is "production".
// It never covers a missing or unreadable country file, and never lets a blocked
// country through. Must never be set on the real site.
export const GEO_TEST_BYPASS_ENV = "GEO_TEST_ALLOW_UNKNOWN_IP_TEST_ONLY";

export function geoTestBypassOn(): boolean {
  return process.env.NODE_ENV !== "production" && process.env[GEO_TEST_BYPASS_ENV] === "1";
}

export type SignupRegionStatus = "allowed" | "blocked" | "unknown";

/**
 * Sign-up region check, fail-closed.
 * - "blocked": the file says the address is in a country on the blocked list.
 * - "unknown": we cannot tell (country file unset, missing or unreadable; lookup
 *   error; address missing, unparseable, private, loopback, reserved or not in
 *   the file). The sign-up is still refused, but the /blocked page must not say
 *   the visitor appears to be in a blocked country.
 * - "allowed": the file says the address is in a country that is not on the list
 *   (or, in tests only, the bypass above covers an unknown address).
 */
export async function signupRegionStatus(
  ip: string | null | undefined,
  blockedCodes: readonly string[],
): Promise<SignupRegionStatus> {
  // An empty list of blocked countries blocks everyone (fail closed): it never
  // switches the check off, and the test bypass does not apply to it.
  if (!blockedCodes.some((c) => typeof c === "string" && c.trim() !== "")) return "unknown";
  try {
    const data = await getData();
    if (data === null) return "unknown"; // no usable country file: block everyone
    const parsed = typeof ip === "string" && ip.trim() !== "" ? parseIp(ip.trim()) : null;
    if (parsed === null) return geoTestBypassOn() ? "allowed" : "unknown";
    if (parsed.kind === "v4" ? isPrivateV4(parsed.value) : isNonPublicV6(parsed.value)) {
      return geoTestBypassOn() ? "allowed" : "unknown";
    }
    const code = parsed.kind === "v4" ? findV4(data.v4, parsed.value) : findV6(data.v6, parsed.value);
    if (code === null) return geoTestBypassOn() ? "allowed" : "unknown";
    return blockedCodes.includes(code) ? "blocked" : "allowed";
  } catch {
    return "unknown";
  }
}

export async function isSignupRegionBlocked(
  ip: string | null | undefined,
  blockedCodes: readonly string[],
): Promise<boolean> {
  return (await signupRegionStatus(ip, blockedCodes)) !== "allowed";
}

export function resetCountryCacheForTests(): void {
  loaded = null;
  loading = null;
}
