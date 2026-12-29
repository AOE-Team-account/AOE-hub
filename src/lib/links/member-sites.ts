import { checkLinkSafety, isUrlShortener, normalizeHost, OPEN_REDIRECT_HOSTS } from "@/lib/links/safety";
import { isSharedHost } from "@/lib/links/shared-hosts";

// Rules for a member's own website. Pure: nothing here touches the network.

export const MEMBER_SITE_MIN_ACCOUNT_DAYS = 7;
export const MEMBER_SITE_MAX = 3;

/** Extra shorteners, link wrappers and "any IP as a name" services. */
const EXTRA_SHORTENERS = [
  "lc.cx", "qr.ae", "trib.al", "shorturl.com", "urlz.fr", "u.to", "x.gd", "g.co", "fb.me", "amzn.to", "a.co", "share.google",
  "dwz.cn", "url.cn", "t.cn", "sourl.cn", "suo.im", "reurl.cc", "pse.is", "lihi1.com", "lihi.cc", "lihi2.com", "ppt.cc", "0rz.tw",
  "tinyurl.one", "shorturl.asia", "cutt.us", "chilp.it", "soo.gd", "kutt.it", "surl.li", "clck.ru", "vk.cc", "tinu.be", "2u.pw",
  "4m.cn", "gg.gg", "han.gl", "vo.la", "me2.do", "bitly.com", "j.mp", "ift.tt", "dlvr.it", "ouo.io", "linkvertise.com",
  "redirect.me", "redirectme.net", "tiny.one", "rotf.lol", "dub.sh", "shorturl.gg", "rb.gy", "s.team", "aka.ms", "1drv.ms",
  "translate.goog", "google.co", "web.archive.org", "archive.ph", "archive.is", "archive.today",
];
const WILDCARD_IP = ["nip.io", "sslip.io", "xip.io", "lvh.me", "localtest.me", "traefik.me", "rbndr.us", "1u.ms", "localho.st", "vcap.me"];
const RESERVED_TLDS = new Set(["local", "localhost", "internal", "intranet", "lan", "home", "corp", "test", "invalid", "example", "onion", "arpa", "localdomain", "alt"]);
const OWN_HOSTS = ["aoe.name", "aoe.ai"];

const under = (host: string, parent: string) => host === parent || host.endsWith("." + parent);

/** Well-known names that fakes like to imitate. */
export const LOOKALIKE_TARGETS = [
  "github", "gitlab", "google", "googledrive", "youtube", "dropbox", "onedrive", "microsoft", "apple", "icloud", "amazon",
  "paypal", "facebook", "instagram", "whatsapp", "discord", "steampowered", "steamcommunity", "wikipedia", "cloudflare",
  "backblaze", "netflix", "gmail", "outlook", "roblox", "minecraft", "aoehub", "wikipedia", "khanacademy", "archiveofourown",
  "mediafire", "wetransfer", "mega", "itch",
];
const OFFICIAL = [
  "github.com", "github.io", "githubassets.com", "gitlab.com", "gitlab.io", "google.com", "google.ca", "googleblog.com", "youtube.com",
  "dropbox.com", "dropboxusercontent.com", "onedrive.com", "microsoft.com", "apple.com", "icloud.com", "amazon.com", "amazon.ca",
  "paypal.com", "facebook.com", "instagram.com", "whatsapp.com", "discord.com", "discord.gg", "steampowered.com",
  "steamcommunity.com", "wikipedia.org", "cloudflare.com", "backblaze.com", "netflix.com", "gmail.com", "outlook.com",
  "roblox.com", "minecraft.net", "khanacademy.org", "archiveofourown.org", "mediafire.com", "wetransfer.com", "mega.nz",
  "mega.io", "itch.io", "githubusercontent.com", "googleapis.com", "googleusercontent.com",
];

/** Letters and digits that pass for one another at a glance. */
export function skeleton(label: string): string {
  return label
    .toLowerCase()
    .replace(/-/g, "")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
    .replace(/cl/g, "d")
    .replace(/0/g, "o")
    .replace(/[1i]/g, "l")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/8/g, "b");
}

function oneEdit(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** g00gle.com, githuh.com, github.com.evil.example, my-paypal-login.net ... */
export function isLookalike(host: string, approvedHosts: readonly string[] = []): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  if (OFFICIAL.some((o) => under(h, o) && !o.endsWith(".io") || h === o)) return false;
  const wrapped = "." + h + ".";
  for (const o of [...OFFICIAL, ...approvedHosts]) {
    if (under(h, o)) continue;
    if (wrapped.includes("." + o + ".") && o.includes(".")) return true; // github.com.something.example
  }
  const extra = approvedHosts.map((a) => a.split(".")[0]).filter((l) => l.length >= 7);
  const targets = [...new Set([...LOOKALIKE_TARGETS, ...extra])];
  const labels = h.split(".").slice(0, -1);
  for (const label of labels) {
    const words = [label, ...label.split("-")].filter(Boolean);
    for (const target of targets) {
      const ts = skeleton(target);
      for (const word of words) {
        const ws = skeleton(word);
        if (target.length <= 4) {
          // Short names like "mega" are ordinary words; only a digit swap counts.
          if (word !== target && ws === ts && /\d/.test(word)) return true;
          continue;
        }
        if (ws === ts) return true;
        if (target.length >= 6 && oneEdit(word, target)) return true;
      }
    }
  }
  return false;
}

export type SiteProblem = "invalid" | "https" | "credentials" | "port" | "ip" | "punycode" | "lookalike" | "shortener" | "shared" | "reserved";

export type ParsedLink = { ok: true; url: URL; host: string } | { ok: false; problem: SiteProblem };

const IPISH = /^(\d{1,3}\.){3}\d{1,3}$|^\[|^0x[0-9a-f]+|^\d+$|\.(0x[0-9a-f]+|\d+)$/i;

/** Basic checks every posted link must pass. */
export function parseLink(raw: string): ParsedLink {
  const text = raw.trim();
  let url: URL;
  try { url = new URL(text); } catch { return { ok: false, problem: "invalid" }; }
  if (url.protocol !== "https:") return { ok: false, problem: "https" };
  if (url.username || url.password) return { ok: false, problem: "credentials" };
  if (url.port && url.port !== "443") return { ok: false, problem: "port" };
  if (url.href.length > 500) return { ok: false, problem: "invalid" };
  const host = url.hostname.toLowerCase();
  if (IPISH.test(host) || host.includes(":")) return { ok: false, problem: "ip" };
  return { ok: true, url, host };
}

/** The name a member's site is kept under: no "www.", exact address otherwise. */
export const siteKey = (host: string) => host.toLowerCase().replace(/^www\./, "");

export function isApprovedHost(host: string, approved: readonly string[]): boolean {
  return approved.some((a) => under(host, a));
}

/** Extra checks for a member's own website. Returns null when the address itself is fine. */
export function memberSiteProblem(raw: string, approved: readonly string[] = []): SiteProblem | null {
  const parsed = parseLink(raw);
  if (!parsed.ok) return parsed.problem;
  const { url } = parsed;
  const host = siteKey(parsed.host);
  const authority = raw.trim().replace(/^https:\/\/*/i, "").split(/[/?#]/)[0] ?? "";
  if (/[^\x21-\x7e]/.test(authority) || host.split(".").some((l) => l.startsWith("xn--") || l.slice(2, 4) === "--")) return "punycode";
  if (!normalizeHost(host) || !/\.[a-z]{2,63}$/.test(host) || host.length > 200) return "invalid";
  if (RESERVED_TLDS.has(host.split(".").pop()!) || OWN_HOSTS.some((o) => under(host, o))) return "reserved";
  if (WILDCARD_IP.some((o) => under(host, o)) || /(^|[.-])\d{1,3}[.-]\d{1,3}[.-]\d{1,3}[.-]\d{1,3}($|[.-])/.test(host)) return "ip";
  if (isUrlShortener(host) || EXTRA_SHORTENERS.some((o) => under(host, o)) || [...OPEN_REDIRECT_HOSTS].some((o) => under(host, o))) return "shortener";
  if (!checkLinkSafety(url.href).ok) return "shortener";
  if (isSharedHost(host)) return "shared";
  if (isLookalike(host, approved)) return "lookalike";
  return null;
}
