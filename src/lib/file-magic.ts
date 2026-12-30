// Lightweight magic-bytes inspection for uploaded files.
// Catches disguised executables, shell scripts, and active HTML/SVG payloads
// even when renamed to .txt, .pdf, .jpg, etc., without false-positiving real
// documents (.docx, .xlsx, .pptx, .zip, .pdf, .txt, images, audio, video).

export type MagicCheckResult =
  | { ok: true }
  | { ok: false; detected: string; reason: string };

function hasBinaryControlBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) return true;
  }
  return false;
}

function decodeSnippet(head: Uint8Array, maxBytes = 512): { text: string; shebangOffset: number } {
  // UTF-16 LE BOM
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
    const end = Math.min(head.length, 2 + maxBytes);
    const evenEnd = end - ((end - 2) % 2);
    return {
      text: new TextDecoder("utf-16le").decode(head.subarray(2, evenEnd)),
      shebangOffset: -1,
    };
  }
  // UTF-16 BE BOM
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) {
    const end = Math.min(head.length, 2 + maxBytes);
    const evenEnd = end - ((end - 2) % 2);
    return {
      text: new TextDecoder("utf-16be").decode(head.subarray(2, evenEnd)),
      shebangOffset: -1,
    };
  }
  // Optional UTF-8 BOM
  let offset = 0;
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    offset = 3;
  }
  return {
    text: new TextDecoder("latin1").decode(head.subarray(offset, Math.min(head.length, offset + maxBytes))),
    shebangOffset: offset,
  };
}

/** Strip leading HTML/XML comments and XML declarations so payloads cannot hide behind them. */
function stripLeadingMarkupProlog(s: string): string {
  let cur = s.trimStart();
  for (let i = 0; i < 6; i++) {
    if (cur.startsWith("<!--")) {
      const end = cur.indexOf("-->");
      if (end < 0) break;
      cur = cur.slice(end + 3).trimStart();
      continue;
    }
    if (/^<\?xml\b/i.test(cur)) {
      const end = cur.indexOf("?>");
      if (end < 0) break;
      cur = cur.slice(end + 2).trimStart();
      continue;
    }
    break;
  }
  return cur;
}

export function inspectDangerousMagicBytes(head: Uint8Array): MagicCheckResult {
  if (!head || head.length === 0) return { ok: true };

  // 1. ELF executable (\x7fELF)
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    return { ok: false, detected: "elf", reason: "Executable program files cannot be uploaded." };
  }

  // 2. Windows PE / MZ executable (MZ followed by DOS stub 0x90 or binary control bytes)
  if (
    head.length >= 4 &&
    head[0] === 0x4d &&
    head[1] === 0x5a &&
    (head[2] === 0x90 || hasBinaryControlBytes(head.subarray(2, Math.min(head.length, 64))))
  ) {
    return { ok: false, detected: "pe", reason: "Executable program files cannot be uploaded." };
  }

  // 3. Mach-O executable (32/64-bit little/big endian) or Mach-O universal binary
  if (head.length >= 4) {
    const m = ((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0;
    if (m === 0xfeedface || m === 0xcefaedfe || m === 0xfeedfacf || m === 0xcffaedfe) {
      return { ok: false, detected: "mach-o", reason: "Executable program files cannot be uploaded." };
    }
    if (m === 0xcafebabe && head.length >= 8) {
      const nfat = ((head[4] << 24) | (head[5] << 16) | (head[6] << 8) | head[7]) >>> 0;
      if (nfat >= 1 && nfat <= 20) {
        return { ok: false, detected: "mach-o-fat", reason: "Executable program files cannot be uploaded." };
      }
    }
  }

  const { text: snippet, shebangOffset } = decodeSnippet(head, 512);

  // 4. Shell/script shebang (#!)
  if (
    (shebangOffset >= 0 && head.length >= shebangOffset + 2 && head[shebangOffset] === 0x23 && head[shebangOffset + 1] === 0x21) ||
    snippet.startsWith("#!")
  ) {
    return { ok: false, detected: "shebang", reason: "Script files cannot be uploaded." };
  }

  // 5. Disguised active HTML or SVG web document (including after BOM, XML prolog, or leading comments)
  const stripped = stripLeadingMarkupProlog(snippet);
  const lower = stripped.toLowerCase();
  if (
    /^<!doctype\s+html\b/.test(lower) ||
    /^<(?:html|head|body|script|svg|iframe|object|embed)(?:[\s/>]|$)/.test(lower) ||
    /^<[a-z][a-z0-9-]{0,30}\b[^>]{0,300}\bon[a-z]{2,20}\s*=/.test(lower)
  ) {
    return { ok: false, detected: "active-web", reason: "Active web pages and SVG scripts cannot be uploaded." };
  }

  return { ok: true };
}
