// Rules for what may be uploaded, shared by the server and the upload page.

/** Programs, scripts, and active web documents are never accepted as downloads here. */
export const BLOCKED_EXTENSIONS = [
  "exe", "msi", "bat", "cmd", "com", "scr", "pif", "js", "jse", "mjs", "cjs", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1",
  "jar", "apk", "app", "dmg", "pkg", "sh", "lnk", "reg", "hta", "cpl", "dll", "sys", "scf", "inf", "msp", "gadget",
  "svg", "html", "htm", "xhtml",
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

/** A name safe to keep in a storage path and to show: no folders, no odd characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[^\p{L}\p{N}._ ()+-]/gu, "_").replace(/^\.+/, "").trim().slice(0, 150);
  return cleaned || "file";
}

/** Files larger than 50 MB (other than games/apps) are stored on the public Internet Archive. */
export const LARGE_ARCHIVE_THRESHOLD_BYTES = 50 * 1024 * 1024;

/** The most a one-time lift can allow, and the most the scanner will check. */
// ClamAV cannot scan a file of 2 GiB or more, so the ceiling is just under that.
export const ABSOLUTE_MAX_FILE_BYTES = 2047 * 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024 * 1024;
