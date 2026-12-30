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
