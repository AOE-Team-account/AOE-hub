// Rules for what may be uploaded, shared by the server and the upload page.

/** Programs, scripts, and active web documents are never accepted as downloads here. */
export const BLOCKED_EXTENSIONS = [
  "exe", "msi", "bat", "cmd", "com", "scr", "pif", "js", "jse", "mjs", "cjs", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1",
  "jar", "apk", "app", "dmg", "pkg", "sh", "lnk", "reg", "hta", "cpl", "dll", "sys", "scf", "inf", "msp", "gadget",
  "svg", "svgz", "html", "htm", "xhtml", "shtml", "mhtml", "mht", "phtml", "php",
] as const;

const BLOCKED_SET = new Set<string>(BLOCKED_EXTENSIONS);

export function extensionOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,10})$/);
  return m ? m[1] : "";
}

/**
 * Rejects files whose final OR intermediate extension segment is a blocked
 * executable/script/active-web type (e.g. "virus.exe.txt", "payload.bat.pdf", "run.sh.zip", "icon.svg").
 */
export function isBlockedFileName(name: string): boolean {
  const base = (name.split(/[\\/]/).pop() ?? name).trim().toLowerCase();
  if (!base) return false;
  const parts = base.split(".").filter(Boolean);
  if (parts.length < 2) return false;
  // Every segment after the leading stem is an extension segment.
  for (let i = 1; i < parts.length; i++) {
    if (BLOCKED_SET.has(parts[i])) return true;
  }
  return false;
}

/** A name safe to keep in a storage path and to show: no folders, no odd characters. Long names keep their ending. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[^\p{L}\p{N}._ ()+-]/gu, "_").replace(/^\.+/, "").trim();
  if (cleaned.length <= 150) return cleaned || "file";
  const ext = extensionOf(cleaned);
  return ext ? cleaned.slice(0, 149 - ext.length) + "." + ext : cleaned.slice(0, 150);
}

/** The most any file may be, for everyone (Creator and one-time lifts included). Also the scanner's limit
 * and the most the free Cloudflare CDN caches. */
export const ABSOLUTE_MAX_FILE_BYTES = 512 * 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024;

/** Turns get_upload_max_file's answer (the Creator panel setting) into the limits used by upload and replace. */
export function uploadLimitsFrom(info: { normal?: number | null; once?: number | null; unlimited?: boolean } | null | undefined) {
  const m = info ?? {};
  const cap = (n: number) => Math.min(n, ABSOLUTE_MAX_FILE_BYTES);
  const raw = Number(m.normal ?? DEFAULT_MAX_FILE_BYTES);
  const normalMax = cap(Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_FILE_BYTES);
  const onceMax = m.once ? cap(Number(m.once)) : null;
  const unlimited = m.unlimited === true;
  const effectiveMax = unlimited ? ABSOLUTE_MAX_FILE_BYTES : Math.max(normalMax, onceMax ?? 0);
  return { normalMax, onceMax, unlimited, effectiveMax };
}

/** Games, apps, web apps, code and skills are shared as links only, whatever their size. */
export const LINK_ONLY_MEDIA_TYPES = ["game", "app", "webapp", "code", "skill"] as const;
export const LINK_ONLY_SECTIONS = ["games", "apps"] as const;
const LINK_ONLY_MEDIA = new Set<string>([...LINK_ONLY_MEDIA_TYPES, "web-app", "web_app", "games", "apps", "skills"]);
const LINK_ONLY_SECTION = new Set<string>([...LINK_ONLY_SECTIONS, "code", "skills"]);

export function isLinkOnly(mediaType?: string | null, section?: string | null): boolean {
  return LINK_ONLY_MEDIA.has((mediaType ?? "").toLowerCase()) || LINK_ONLY_SECTION.has((section ?? "").toLowerCase());
}

/** Bundles of files. They are shared as a link instead. */
export const ARCHIVE_EXTENSIONS = [
  "zip", "zipx", "rar", "7z", "tar", "gz", "tgz", "gzip", "bz2", "bzip2", "tbz", "tbz2", "tb2", "xz", "txz",
  "lz", "lzma", "tlz", "lz4", "lzo", "lzh", "lha", "z", "taz", "zst", "tzst", "cab", "arj", "ace", "iso", "img",
  "cpio", "war", "ear", "xpi", "crx", "wim", "sit", "sitx", "s7z", "z01", "r00", "r01", "001", "deb", "rpm",
  "msix", "appx", "ipa", "xapk", "br", "sz", "tbz1", "tzo", "zoo", "vhd", "vhdx", "vmdk", "qcow2",
] as const;
const ARCHIVE_SET = new Set<string>(ARCHIVE_EXTENSIONS);

const ARCHIVE_MIME = new Set([
  "application/zip", "application/x-zip", "application/x-zip-compressed", "multipart/x-zip", "application/x-7z-compressed",
  "application/vnd.rar", "application/x-rar", "application/x-rar-compressed", "application/x-tar", "application/gzip",
  "application/x-gzip", "application/x-bzip", "application/x-bzip2", "application/x-xz", "application/zstd",
  "application/x-iso9660-image", "application/vnd.ms-cab-compressed", "application/x-cpio",
]);

/**
 * Everyday documents that happen to be built as a zip inside. These stay welcome.
 * Keep this list the same as ZIP_DOCUMENTS in scanner/inspect.mjs (a test checks it).
 */
export const ZIP_DOCUMENT_EXTENSIONS = [
  // Microsoft Office
  "docx", "dotx", "xlsx", "xltx", "pptx", "ppsx", "potx", "vsdx", "xps", "oxps",
  // OpenDocument
  "odt", "ott", "ods", "ots", "odp", "otp", "odg", "otg", "odf", "odm", "oth",
  // Books, comics and study cards
  "epub", "apkg", "colpkg", "cbz", "lyx",
  // Apple iWork
  "pages", "numbers", "key",
  // Learning, music, maths, drawing
  "mscz", "mxl", "ggb", "ggt", "kra", "ora", "kmz", "3mf", "usdz", "xmind", "goodnotes", "notability", "hwpx", "xopp", "xoj",
] as const;
const ZIP_DOC_SET = new Set<string>(ZIP_DOCUMENT_EXTENSIONS);

/** A few drawing apps save one gzip-squeezed document. Only these may start with gzip bytes. */
export const GZIP_DOCUMENT_EXTENSIONS = ["xopp", "xoj", "lyx", "fzz"] as const;
const GZIP_DOC_SET = new Set<string>(GZIP_DOCUMENT_EXTENSIONS);

export function isZipDocument(name: string): boolean {
  return ZIP_DOC_SET.has(extensionOf(name.trim()));
}
export function isGzipDocument(name: string): boolean {
  return GZIP_DOC_SET.has(extensionOf(name.trim()));
}

/** True for a zip, rar, 7z, tar... judged by its name (and by its type when the name says nothing useful). */
export function isArchiveFile(name: string, mimeType?: string | null): boolean {
  // Trailing dots and spaces are dropped by some systems, so they must not hide an ending.
  const base = (name.split(/[\\/]/).pop() ?? name).trim().toLowerCase().replace(/[.\s]+$/, "");
  const ext = extensionOf(base);
  if (ARCHIVE_SET.has(ext) || /^r\d\d$/.test(ext) || /^z\d\d$/.test(ext)) return true;
  if (ZIP_DOC_SET.has(ext) || GZIP_DOC_SET.has(ext)) return false;
  if (/\.tar\.[a-z0-9]+$/.test(base) || /\.(zip|rar|7z)\.\d{1,3}$/.test(base)) return true;
  const mime = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  return ARCHIVE_MIME.has(mime);
}

/** What the first bytes say about bundles, whatever the name claims. */
export function sniffArchive(head: Uint8Array): "zip" | "gzip" | "archive" | null {
  const at = (sig: number[], off = 0) => head.length >= off + sig.length && sig.every((b, i) => head[off + i] === b);
  if (at([0x50, 0x4b, 3, 4]) || at([0x50, 0x4b, 5, 6]) || at([0x50, 0x4b, 7, 8])) return "zip";
  if (at([0x1f, 0x8b, 8])) return "gzip";
  if (at([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return "archive"; // rar
  if (at([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "archive"; // 7z
  if (at([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return "archive"; // xz
  if (at([0x28, 0xb5, 0x2f, 0xfd])) return "archive"; // zstd
  if (at([0x75, 0x73, 0x74, 0x61, 0x72], 257)) return "archive"; // tar
  if (at([0x42, 0x5a, 0x68]) && head[3] >= 0x31 && head[3] <= 0x39 && at([0x31, 0x41, 0x59, 0x26, 0x53, 0x59], 4)) return "archive"; // bzip2
  if (at([0x4d, 0x53, 0x43, 0x46, 0, 0, 0, 0])) return "archive"; // cab
  return null;
}

/** True when the bytes are a bundle and the name is not one of the welcome document kinds. */
export function isRefusedArchiveContent(name: string, head: Uint8Array): boolean {
  if (isArchiveFile(name)) return true;
  const kind = sniffArchive(head);
  if (kind === "zip") return !isZipDocument(name);
  if (kind === "gzip") return !isGzipDocument(name);
  return kind === "archive";
}
