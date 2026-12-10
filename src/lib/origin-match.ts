// BL-31: does an Origin header, when present, name exactly this request's own scheme and host?
// Kept free of Next.js imports so it can be tested with plain node.

function hostOf(value: string): string {
  return value.trim().toLowerCase().replace(/:(?:80|443)$/, "");
}

/** True when the Origin header is missing, or is exactly this request's own scheme + host. */
export function originMatchesRequest(request: Request, url: URL = new URL(request.url)): boolean {
  const origin = request.headers.get("origin");
  if (origin === null || origin.trim() === "") return true;
  if (origin.trim() === "null") return false;
  let parsed: URL;
  try {
    parsed = new URL(origin.trim());
  } catch {
    return false;
  }
  // Behind a proxy the host the visitor typed is in x-forwarded-host (then host); the scheme in x-forwarded-proto.
  const host = request.headers.get("x-forwarded-host")?.split(",")[0] ?? request.headers.get("host") ?? url.host;
  const proto = (request.headers.get("x-forwarded-proto")?.split(",")[0] ?? url.protocol.replace(":", "")).trim().toLowerCase();
  return hostOf(parsed.host) === hostOf(host) && parsed.protocol.replace(":", "").toLowerCase() === proto;
}

