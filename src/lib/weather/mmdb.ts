import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";

/**
 * Minimal pure-TypeScript MaxMind DB (.mmdb) reader for DB-IP City Lite.
 * Zero external dependencies. Extracts only coarse latitude, longitude, and
 * time_zone; never logs or retains visitor IP addresses.
 */

const METADATA_MARKER = Buffer.from([
  0xab, 0xcd, 0xef, 0x4d, 0x61, 0x78, 0x4d, 0x69, 0x6e, 0x64, 0x2e, 0x63, 0x6f, 0x6d,
]);
const DATA_SECTION_SEPARATOR_SIZE = 16;

interface MmdbMeta {
  nodeCount: number;
  recordSize: number;
  ipVersion: number;
  treeSize: number;
  dataSectionStart: number;
}

export interface CoarseGeo {
  latitude: number;
  longitude: number;
  timezone?: string;
}

interface Decoded {
  value: unknown;
  next: number;
}

function readUintBE(buf: Buffer, offset: number, length: number): number {
  let out = 0;
  for (let i = 0; i < length; i++) {
    out = out * 256 + buf[offset + i]!;
  }
  return out;
}

function decodeSize(buf: Buffer, ctrl: number, offset: number): { size: number; next: number } {
  const base = ctrl & 0x1f;
  if (base < 29) return { size: base, next: offset };
  if (base === 29) return { size: 29 + buf[offset]!, next: offset + 1 };
  if (base === 30) return { size: 285 + readUintBE(buf, offset, 2), next: offset + 2 };
  return { size: 65821 + readUintBE(buf, offset, 3), next: offset + 3 };
}

function decodeValue(buf: Buffer, baseOffset: number, offset: number, depth = 0): Decoded {
  if (depth > 16 || offset < 0 || offset >= buf.length) {
    return { value: null, next: offset + 1 };
  }
  const ctrl = buf[offset]!;
  let type = ctrl >>> 5;
  let pos = offset + 1;

  // Pointer (type 1)
  if (type === 1) {
    const sizeBits = (ctrl >>> 3) & 0x03;
    const v = ctrl & 0x07;
    let ptr = 0;
    if (sizeBits === 0) {
      ptr = (v << 8) + buf[pos]!;
      pos += 1;
    } else if (sizeBits === 1) {
      ptr = ((v << 16) + readUintBE(buf, pos, 2)) + 2048;
      pos += 2;
    } else if (sizeBits === 2) {
      ptr = ((v << 24) + readUintBE(buf, pos, 3)) + 526336;
      pos += 3;
    } else {
      ptr = readUintBE(buf, pos, 4);
      pos += 4;
    }
    const target = decodeValue(buf, baseOffset, baseOffset + ptr, depth + 1);
    return { value: target.value, next: pos };
  }

  // Extended type (type 0)
  if (type === 0) {
    type = buf[pos]! + 7;
    pos += 1;
  }

  const { size, next } = decodeSize(buf, ctrl, pos);
  pos = next;

  switch (type) {
    case 2: // UTF-8 string
      return { value: buf.toString("utf8", pos, pos + size), next: pos + size };
    case 3: // IEEE 754 double (8 bytes)
      return { value: size === 8 ? buf.readDoubleBE(pos) : 0, next: pos + size };
    case 4: // bytes
      return { value: buf.subarray(pos, pos + size), next: pos + size };
    case 5: // uint16
    case 6: // uint32
    case 9: // uint64 (safe int range for metadata)
    case 10: // uint128
      return { value: readUintBE(buf, pos, size), next: pos + size };
    case 8: { // int32
      let n = readUintBE(buf, pos, size);
      if (size === 4 && n >= 0x80000000) n -= 0x100000000;
      return { value: n, next: pos + size };
    }
    case 7: { // map
      const map: Record<string, unknown> = {};
      let cur = pos;
      for (let i = 0; i < size; i++) {
        const k = decodeValue(buf, baseOffset, cur, depth + 1);
        const val = decodeValue(buf, baseOffset, k.next, depth + 1);
        if (typeof k.value === "string") map[k.value] = val.value;
        cur = val.next;
      }
      return { value: map, next: cur };
    }
    case 11: { // array
      const arr: unknown[] = [];
      let cur = pos;
      for (let i = 0; i < size; i++) {
        const item = decodeValue(buf, baseOffset, cur, depth + 1);
        arr.push(item.value);
        cur = item.next;
      }
      return { value: arr, next: cur };
    }
    case 14: // boolean
      return { value: size !== 0, next: pos };
    case 15: // float (4 bytes)
      return { value: size === 4 ? buf.readFloatBE(pos) : 0, next: pos + size };
    default:
      return { value: null, next: pos + size };
  }
}

function ipToBytes(ip: string): Uint8Array | null {
  const kind = isIP(ip);
  if (kind === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return Uint8Array.from(parts);
  }
  if (kind === 6) {
    const [head, tail] = ip.split("::");
    const h = head ? head.split(":") : [];
    const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
    const missing = 8 - h.length - t.length;
    if (missing < 0) return null;
    const groups = [...h, ...Array(tail === undefined ? 0 : missing).fill("0"), ...t];
    if (groups.length !== 8) return null;
    const out = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
      const val = parseInt(groups[i]!, 16);
      if (!Number.isFinite(val)) return null;
      out[i * 2] = (val >>> 8) & 0xff;
      out[i * 2 + 1] = val & 0xff;
    }
    return out;
  }
  return null;
}

class MmdbReader {
  private buf: Buffer;
  private meta: MmdbMeta;
  private ipv4StartNode: number;

  constructor(buf: Buffer) {
    const markerIdx = buf.lastIndexOf(METADATA_MARKER);
    if (markerIdx < 0) throw new Error("Invalid MMDB file");
    const metaStart = markerIdx + METADATA_MARKER.length;
    const decoded = decodeValue(buf, metaStart, metaStart).value as Record<string, unknown> | null;
    if (!decoded) throw new Error("Invalid MMDB metadata");
    const nodeCount = Number(decoded.node_count);
    const recordSize = Number(decoded.record_size);
    const ipVersion = Number(decoded.ip_version ?? 6);
    if (!Number.isFinite(nodeCount) || !Number.isFinite(recordSize)) {
      throw new Error("Invalid MMDB tree metadata");
    }
    const treeSize = ((recordSize * 2) / 8) * nodeCount;
    this.buf = buf;
    this.meta = {
      nodeCount,
      recordSize,
      ipVersion,
      treeSize,
      dataSectionStart: treeSize + DATA_SECTION_SEPARATOR_SIZE,
    };
    this.ipv4StartNode = ipVersion === 6 ? this.findIpv4StartNode() : 0;
  }

  private readNode(nodeNumber: number, bit: number): number {
    const { recordSize } = this.meta;
    const base = (nodeNumber * recordSize * 2) / 8;
    if (recordSize === 24) {
      const off = base + bit * 3;
      return (this.buf[off]! << 16) | (this.buf[off + 1]! << 8) | this.buf[off + 2]!;
    }
    if (recordSize === 28) {
      const middle = this.buf[base + 3]!;
      if (bit === 0) {
        return (((middle & 0xf0) << 20) | (this.buf[base]! << 16) | (this.buf[base + 1]! << 8) | this.buf[base + 2]!) >>> 0;
      }
      return (((middle & 0x0f) << 24) | (this.buf[base + 4]! << 16) | (this.buf[base + 5]! << 8) | this.buf[base + 6]!) >>> 0;
    }
    if (recordSize === 32) {
      return this.buf.readUInt32BE(base + bit * 4);
    }
    return this.meta.nodeCount;
  }

  private findIpv4StartNode(): number {
    let node = 0;
    for (let i = 0; i < 96 && node < this.meta.nodeCount; i++) {
      node = this.readNode(node, 0);
    }
    return node;
  }

  lookup(ip: string): CoarseGeo | null {
    const bytes = ipToBytes(ip);
    if (!bytes) return null;
    if (bytes.length === 16 && this.meta.ipVersion === 4) return null;

    let node = bytes.length === 4 ? this.ipv4StartNode : 0;
    const bitCount = bytes.length * 8;
    for (let i = 0; i < bitCount && node < this.meta.nodeCount; i++) {
      const bit = (bytes[i >>> 3]! >>> (7 - (i & 7))) & 1;
      node = this.readNode(node, bit);
    }

    if (node <= this.meta.nodeCount) return null;
    const dataOffset = node - this.meta.nodeCount - DATA_SECTION_SEPARATOR_SIZE;
    if (dataOffset < 0) return null;
    const record = decodeValue(this.buf, this.meta.dataSectionStart, this.meta.dataSectionStart + dataOffset).value;
    if (!record || typeof record !== "object") return null;
    const loc = (record as Record<string, unknown>).location;
    if (!loc || typeof loc !== "object") return null;
    const locRec = loc as Record<string, unknown>;
    const lat = typeof locRec.latitude === "number" ? locRec.latitude : NaN;
    const lon = typeof locRec.longitude === "number" ? locRec.longitude : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      latitude: lat,
      longitude: lon,
      timezone: typeof locRec.time_zone === "string" ? locRec.time_zone : undefined,
    };
  }
}

let cachedPath = "";
let cachedMtime = -1;
let cachedReader: MmdbReader | null = null;

export function getLocalMmdbReader(filePath: string): MmdbReader | null {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return null;
    if (cachedReader && cachedPath === filePath && cachedMtime === st.mtimeMs) {
      return cachedReader;
    }
    const buf = readFileSync(filePath);
    cachedReader = new MmdbReader(buf);
    cachedPath = filePath;
    cachedMtime = st.mtimeMs;
    return cachedReader;
  } catch {
    return null;
  }
}

/** File name of the DB-IP City Lite database kept beside the standalone server.js. */
export const CITY_DB_FILENAME = "dbip-city-lite.mmdb";
/** Local development copy on the build computer. Not present on the host. */
export const LOCAL_CITY_DB_PATH = "/workspace/aoe-hub-data/dbip-city-lite.mmdb";

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Where /api/weather looks for the DB-IP City Lite file.
 * An explicit DBIP_CITY_MMDB_PATH always wins. When it is empty, the file
 * beside the standalone server.js is used (the app root, outside public/),
 * then the local development copy. The Next standalone server.js changes
 * into its own directory, so process.cwd() is that directory on the host.
 */
export function resolveCityDbPath(
  configured: string | undefined = process.env.DBIP_CITY_MMDB_PATH,
  cwd: string = process.cwd(),
  entry: string | undefined = process.argv[1],
  localFallback: string = LOCAL_CITY_DB_PATH,
): string {
  const explicit = (configured ?? "").trim();
  if (explicit) return explicit;

  const dirs = [cwd];
  if (entry && path.basename(entry) === "server.js") {
    const entryDir = path.dirname(path.resolve(entry));
    if (!dirs.includes(entryDir)) dirs.push(entryDir);
  }
  const besideServer = dirs.map((dir) => path.join(dir, CITY_DB_FILENAME));
  for (const candidate of besideServer) {
    if (isExistingFile(candidate)) return candidate;
  }
  if (isExistingFile(localFallback)) return localFallback;
  return besideServer[0]!;
}
