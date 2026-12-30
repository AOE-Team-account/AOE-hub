// www.aoe.ai always moves to the fixed address https://aoe.ai.
// Ports are accepted; look-alike hosts and forwarded-host headers are ignored.
const WWW_AOE_AI = /^www\.aoe\.ai(?::\d{1,5})?$/i;

export function wwwRedirectTarget(host: string | null, pathname: string, search: string): string | null {
  if (!host || !WWW_AOE_AI.test(host)) return null;
  const target = new URL("https://aoe.ai/");
  // Setting pathname and search on a fixed URL cannot change its host.
  target.pathname = pathname.startsWith("/") ? pathname : `/${pathname}`;
  target.search = search;
  return target.href;
}

// Pages of the old aoe.ai website. None of these is a current hub route.
export const OLD_AOE_AI_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["/zh2", "/"],
  ["/AOE话题", "/experience"],
  ["/联系AOE", "/policy/contact"],
  ["/AOE歌曲", "/files"],
];

const oldPaths = new Map(OLD_AOE_AI_PATHS);

export function oldAoeAiRedirectTarget(pathname: string, search = ""): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const normalized = decoded.normalize("NFC").replace(/\/+$/, "");
  const target = oldPaths.get(normalized);
  if (target === undefined) return null;
  return target + (search && search !== "?" ? search : "");
}
