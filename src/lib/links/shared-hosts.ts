// Places where thousands of strangers each get their own address underneath
// (Public Suffix List entries and similar). Approving one of these as a whole would
// approve everybody on it, so only one person's own address below it may be used.
// The same list lives in private.shared_link_hosts (migration 72); a test compares them.
export const SHARED_LINK_HOSTS: readonly string[] = [
  "r2.dev", "cloudflarestorage.com", "r2.cloudflarestorage.com", "pages.dev", "workers.dev", "trycloudflare.com", "vercel.app", "now.sh", "netlify.app", "netlify.com",
  "github.io", "githubusercontent.com", "gitlab.io", "bitbucket.io", "glitch.me", "herokuapp.com", "herokussl.com", "web.app",
  "firebaseapp.com", "appspot.com", "blogspot.com", "run.app", "a.run.app", "cloudfunctions.net", "storage.googleapis.com", "amazonaws.com",
  "cloudfront.net", "amazonaws.cn", "amplifyapp.com", "elasticbeanstalk.com", "awsapprunner.com", "on.aws", "azurewebsites.net", "azurestaticapps.net",
  "azureedge.net", "windows.net", "core.windows.net", "blob.core.windows.net", "web.core.windows.net", "cloudapp.net", "cloudapp.azure.com", "ondigitalocean.app",
  "digitaloceanspaces.com", "fly.dev", "onrender.com", "railway.app", "up.railway.app", "replit.app", "replit.dev", "repl.co",
  "surge.sh", "deno.dev", "deno.net", "pythonanywhere.com", "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok.dev",
  "ngrok-free.dev", "loca.lt", "duckdns.org", "no-ip.org", "ddns.net", "hopto.org", "zapto.org", "sytes.net",
  "dyndns.org", "dynu.net", "freeddns.org", "dpdns.org", "us.kg", "eu.org", "pp.ua", "co.com",
  "us.com", "uk.com", "eu.com", "cn.com", "de.com", "com.de", "js.org", "carrd.co",
  "wixsite.com", "wixstudio.io", "weebly.com", "wordpress.com", "webflow.io", "framer.app", "framer.website", "framer.ai",
  "notion.site", "super.site", "hashnode.dev", "substack.com", "medium.com", "gitbook.io", "readthedocs.io", "neocities.org",
  "cargo.site", "mystrikingly.com", "jimdosite.com", "square.site", "myshopify.com", "bubbleapps.io", "lovable.app", "lovableproject.com",
  "bolt.host", "streamlit.app", "hf.space", "gradio.live", "codesandbox.io", "csb.app", "stackblitz.io", "webcontainer.io",
  "canva.site", "my.canva.site", "godaddysites.com", "b-cdn.net", "fastly.net", "akamaized.net", "edgekey.net", "backblazeb2.com",
  "wasabisys.com", "linodeobjects.com", "supabase.in", "on.fleek.co", "ipfs.io", "dweb.link", "codeberg.page", "srht.site",
  "kinsta.cloud", "translate.goog", "ngrok.pizza", "ply.gg", "serveo.net", "serveo.app", "nip.io", "sslip.io",
  "xip.io", "lvh.me", "localtest.me", "traefik.me", "rbndr.us", "1u.ms", "co.uk", "org.uk",
  "ac.uk", "gov.uk", "me.uk", "com.au", "net.au", "org.au", "edu.au", "co.nz",
  "org.nz", "co.jp", "ne.jp", "or.jp", "ac.jp", "co.kr", "or.kr", "com.cn",
  "net.cn", "org.cn", "edu.cn", "gov.cn", "com.tw", "org.tw", "edu.tw", "idv.tw",
  "com.hk", "org.hk", "edu.hk", "com.sg", "edu.sg", "com.my", "com.br", "com.mx",
  "com.ar", "co.in", "org.in", "co.za", "com.tr", "com.ru", "qc.ca", "on.ca",
  "bc.ca", "mb.ca", "ab.ca",
];

const SHARED = new Set(SHARED_LINK_HOSTS);

/** Services whose inner levels are shared too (s3.us-east-1.amazonaws.com, co.example...). */
const SHARED_PATTERNS = [
  /^(s3|s3-website|execute-api|compute)([.-][a-z0-9-]+)*\.amazonaws\.com(\.cn)?$/,
  /^(s3|f\d{3})(\.[a-z0-9-]+)?\.backblazeb2\.com$/,
  /^[a-z0-9-]+\.r2\.cloudflarestorage\.com$/,
  /^(co|com|org|net|gov|edu|ac|gob|mil)\.[a-z]{2}$/,
  /^blogspot\.[a-z.]{2,6}$/,
];
export const SHARED_PATTERN_SOURCES = SHARED_PATTERNS.map((r) => r.source);

const norm = (h: string) => h.trim().toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");

const exactShared = (h: string) => SHARED.has(h) || SHARED_PATTERNS.some((r) => r.test(h));

/** True when this is a whole shared host (or sits above one), so it must never be approved as a whole. */
export function isSharedHost(host: string): boolean {
  const h = norm(host);
  if (exactShared(h)) return true;
  return SHARED_LINK_HOSTS.some((s) => s.endsWith("." + h));
}

