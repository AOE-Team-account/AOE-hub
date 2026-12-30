// Signing out used to wait for the Supabase sign-in service to answer the
// logout call before the browser left the page. When that service (or the
// trip to it) is slow, the member sat waiting. Now the browser forgets the
// session straight away, asks the sign-in service to end the session in the
// background (a request that keeps going even after the page changes), and
// goes to the home page.

const BASE64_PREFIX = "base64-";

function readCookies(): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of document.cookie.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    let value = part.slice(i + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep as is */
    }
    jar.set(name, value);
  }
  return jar;
}

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** The stored sign-in session, read from the (possibly split) Supabase cookies. */
function readStoredSession(jar: Map<string, string>): { key: string; accessToken: string | null } | null {
  for (const name of jar.keys()) {
    const m = /^(sb-.+-auth-token)(?:\.\d+)?$/.exec(name);
    if (!m) continue;
    const key = m[1];
    let raw = jar.get(key);
    if (raw === undefined) {
      const pieces: string[] = [];
      for (let i = 0; jar.has(key + "." + i); i++) pieces.push(jar.get(key + "." + i)!);
      if (pieces.length === 0) continue;
      raw = pieces.join("");
    }
    let accessToken: string | null = null;
    try {
      const json = raw.startsWith(BASE64_PREFIX) ? fromBase64Url(raw.slice(BASE64_PREFIX.length)) : raw;
      const parsed = JSON.parse(json) as { access_token?: unknown } | unknown[];
      if (!Array.isArray(parsed) && typeof parsed.access_token === "string") accessToken = parsed.access_token;
    } catch {
      accessToken = null;
    }
    return { key, accessToken };
  }
  return null;
}

function forgetSessionCookies(key: string, jar: Map<string, string>) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  for (const name of jar.keys()) {
    if (name === key || name.startsWith(key + ".") || name === key + "-code-verifier" || name.startsWith(key + "-code-verifier.")) {
      document.cookie = name + "=; Max-Age=0; Path=/; SameSite=Lax" + secure;
    }
  }
}

/**
 * Ends the session in this browser right away. Returns false when no stored
 * session was found, so the caller can fall back to the normal sign-out.
 */
export function signOutWithoutWaiting(supabaseUrl: string, anonKey: string, options?: { notifyServer?: boolean }): boolean {
  const jar = readCookies();
  const stored = readStoredSession(jar);
  if (!stored) return false;
  // After the account itself was deleted, the sign-in service no longer knows this user
  // and answers the logout call with 403, so that call is skipped (notifyServer: false).
  if (stored.accessToken && options?.notifyServer !== false) {
    try {
      // Same call the Supabase library makes (POST /logout?scope=global), but it
      // is not waited for, and keepalive lets it finish after the page changes.
      void fetch(supabaseUrl + "/auth/v1/logout?scope=global", {
        method: "POST",
        headers: { apikey: anonKey, Authorization: "Bearer " + stored.accessToken },
        keepalive: true,
      }).catch(() => undefined);
    } catch {
      /* the browser has already forgotten the session */
    }
  }
  forgetSessionCookies(stored.key, jar);
  return true;
}
