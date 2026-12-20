// Pure JS MP4 duration parser (reads moov -> mvhd box, zero dependencies).
// Returns duration in seconds, or null if the buffer is not a parseable MP4.

function readUInt32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8) >>> 0) +
    buf[offset + 3]
  );
}

function readUInt64BE(buf: Uint8Array, offset: number): number {
  const hi = readUInt32BE(buf, offset);
  const lo = readUInt32BE(buf, offset + 4);
  return hi * 0x100000000 + lo;
}

function boxType(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
}

function parseMvhd(buf: Uint8Array, start: number, end: number): number | null {
  if (start + 4 > end) return null;
  const version = buf[start];
  if (version === 0) {
    // 4 (version+flags) + 4 (creation) + 4 (modification) + 4 (timescale) + 4 (duration)
    if (start + 20 > end) return null;
    const timescale = readUInt32BE(buf, start + 12);
    const duration = readUInt32BE(buf, start + 16);
    if (!timescale || duration === 0xffffffff) return null;
    return duration / timescale;
  }
  if (version === 1) {
    // 4 (version+flags) + 8 (creation) + 8 (modification) + 4 (timescale) + 8 (duration)
    if (start + 32 > end) return null;
    const timescale = readUInt32BE(buf, start + 20);
    const duration = readUInt64BE(buf, start + 24);
    if (!timescale) return null;
    return duration / timescale;
  }
  return null;
}

function walkBoxes(buf: Uint8Array, start: number, end: number, target: "moov" | "mvhd"): { start: number; end: number } | null {
  let pos = start;
  while (pos + 8 <= end) {
    let size = readUInt32BE(buf, pos);
    const type = boxType(buf, pos + 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = readUInt64BE(buf, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) break;
    if (type === target) {
      return { start: pos + headerSize, end: pos + size };
    }
    pos += size;
  }
  return null;
}

export function parseMp4DurationSeconds(buf: Uint8Array): number | null {
  if (!buf || buf.length < 16) return null;
  const moov = walkBoxes(buf, 0, buf.length, "moov");
  if (!moov) return null;
  const mvhd = walkBoxes(buf, moov.start, moov.end, "mvhd");
  if (!mvhd) return null;
  return parseMvhd(buf, mvhd.start, mvhd.end);
}
