// Same-site return paths after sign-in. Reject anything that could be an
// open redirect. Unsafe or unknown values fall back to the default page.

export const DEFAULT_RETURN_PATH = "/experience";

/** Next values longer than this fall back to the default page. */
export const MAX_RETURN_PATH_LENGTH = 2048;

/** First path segments that may be used as a post-sign-in return. */
const ALLOWED_FIRST_SEGMENTS = new Set([
  "support",
  "experience",
  "files",
  "buzzora",
  "profile",
  "settings",
  "policy",
  "takedown",
  "appeal",
  "copyright",
  "onboarding",
  "reset-password",
  "security",
  "policies-update",
  "creator",
  "mod",
  "u",
]);

const CONTROL = /[\u0000-\u001F\u007F]/;
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

function fullyDecode(raw: string): string | null {
  let value = raw;
  for (let i = 0; i < 5; i++) {
    if (CONTROL.test(value)) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      return null;
    }
    if (decoded === value) return value;
    value = decoded;
  }
  return null;
}

/** Returns the path if it is a safe same-site relative path, otherwise null. */
export function isSafeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length > MAX_RETURN_PATH_LENGTH) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.length > MAX_RETURN_PATH_LENGTH) return null;
  if (CONTROL.test(trimmed) || trimmed.includes("\\")) return null;

  const decoded = fullyDecode(trimmed);
  if (decoded === null) return null;
  if (decoded.length > MAX_RETURN_PATH_LENGTH) return null;
  if (CONTROL.test(decoded) || decoded.includes("\\")) return null;
  if (decoded.includes("?") || decoded.includes("#")) return null;
  if (decoded.includes(":")) return null;
  if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.startsWith("/\\")) return null;
  if (decoded.includes("//")) return null;

  if (decoded === "/") return decoded;

  const segments = decoded.slice(1).split("/");
  if (segments.length === 0 || segments.some((s) => s === "" || s === "." || s === ".." || !SAFE_SEGMENT.test(s))) {
    return null;
  }
  if (!ALLOWED_FIRST_SEGMENTS.has(segments[0])) return null;
  return decoded;
}

/** Safe path, or `fallback` (also checked; if that is unsafe, the default page). */
export function safeReturnPath(raw: unknown, fallback: string = DEFAULT_RETURN_PATH): string {
  return isSafeReturnPath(raw) ?? isSafeReturnPath(fallback) ?? DEFAULT_RETURN_PATH;
}

/** Login URL that carries a safe return path in `next`. */
export function loginUrlWithReturn(path: string): string {
  return `/login?next=${encodeURIComponent(safeReturnPath(path))}`;
}
