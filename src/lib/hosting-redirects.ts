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

// Pages of the old aoe.ai website, from its live sitemap.xml (Dec 30, 2026). None of these is a current hub route.
export const OLD_AOE_AI_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["/zh2", "/"],
  ["/AOE话题", "/experience"],
  ["/zh2/AOE話題", "/experience"],
  ["/AOE话题/创造力与亲密关系", "/experience"],
  ["/zh2/AOE話題/創造力與親密關係", "/experience"],
  ["/AOE话题/英语学习的思考", "/experience"],
  ["/zh2/AOE話題/英語學習的思考", "/experience"],
  ["/AOE话题/AOE目标", "/policy/about"],
  ["/zh2/AOE話題/AOE目標", "/policy/about"],
  ["/AOE的资源", "/files"],
  ["/zh2/AOE資源", "/files"],
  ["/联系AOE", "/policy/contact"],
  ["/zh2/聯絡AOE", "/policy/contact"],
  ["/AOE歌曲", "/files"],
  ["/zh2/AOE歌曲", "/files"],
  ["/AOE起始阶段", "/policy/about"],
  ["/zh2/AOE起始階段", "/policy/about"],
  ["/AOEName", "/policy/about"],
  ["/zh2/AOEName", "/policy/about"],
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
