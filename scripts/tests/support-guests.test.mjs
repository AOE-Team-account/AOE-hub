import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const tables = Object.fromEntries(["en", "zh-CN", "zh-TW"].map((l) => [l, JSON.parse(read("src/lib/i18n/" + l + ".json"))]));

function compile(source, load) {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", js)(load, mod, mod.exports);
  return mod.exports;
}

const queryDb = () => { throw new Error("The support page must not query member data"); };

function fixture({ viewer = null, hydrated = false, status = "guest", lang = "en" } = {}) {
  const redirects = [];
  const cache = new Map();
  const auth = {
    hydrated, status,
    user: {
      id: "private-user-id",
      email: "private-member@example.test",
      name: "Private Member Name",
      history: ["private donation history"],
    },
  };
  const Link = ({ href, children, ...rest }) => React.createElement("a", { href, ...rest }, children);
  const mocks = {
    "next/link": { __esModule: true, default: Link },
    "next/navigation": {
      usePathname: () => "/support",
      useRouter: () => ({ replace: (u) => redirects.push(u), push: (u) => redirects.push(u) }),
      redirect: (u) => { redirects.push(u); throw new Error("redirect " + u); },
    },
    "@/contexts/AuthContext": {
      useAuth: () => auth,
      useRequireAuthPage: (url) => { redirects.push(url); return false; },
    },
    "@/contexts/LanguageContext": {
      useLanguage: () => ({
        t: (key, params = {}) => {
          assert.ok(key in tables[lang], "missing " + lang + " " + key);
          return String(tables[lang][key]).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
        },
      }),
    },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: { getClaims: async () => ({ data: viewer ? { claims: { sub: viewer, email: "private-member@example.test" } } : null, error: null }) },
        from: queryDb,
        rpc: queryDb,
      }),
    },
  };

  function loadFile(file) {
    if (file.endsWith(".css")) return {};
    if (cache.has(file)) return cache.get(file);
    let resolved = [file, file + ".ts", file + ".tsx"].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    assert.ok(resolved, "cannot resolve " + file);
    const exp = compile(fs.readFileSync(resolved, "utf8"), (id) => {
      if (id in mocks) return mocks[id];
      if (id.startsWith("@/")) return loadFile(path.join(root, "src", id.slice(2)));
      if (id.startsWith(".")) return loadFile(path.resolve(path.dirname(resolved), id));
      return require(id);
    });
    cache.set(file, exp);
    return exp;
  }
  return { load: (p) => loadFile(path.join(root, p)), redirects, auth };
}

async function renderSupport(opts = {}) {
  const f = fixture(opts);
  const page = f.load("src/app/support/page.tsx").default;
  const element = await page();
  return { html: renderToStaticMarkup(element), element, f };
}

function renderProxy() {
  class NextResponse {
    constructor(body, init = {}) {
      this.status = init.status ?? 200;
      this.headers = new Headers(init.headers ?? {});
      this.cookies = { getAll: () => [], set() {} };
    }
    static next() { return new NextResponse(null); }
    static redirect(to, status = 307) {
      const r = new NextResponse(null, { status });
      r.headers.set("location", String(to));
      return r;
    }
  }
  const onboarding = [];
  const mocks = {
    "next/server": { NextResponse },
    "@supabase/ssr": { createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }) } }) },
    "@/lib/supabase/config": { supabaseUrl: "http://127.0.0.1", supabaseAnonKey: "test" },
    "@/lib/site-private": { isPrivateSite: () => false, siteUrl: () => "https://aoe.ai" },
    "@/lib/auth/onboarding-after-sign-in": { isOnboardingWaitPath: () => false },
    "@/lib/onboarding-gate": { onboardingState: async () => { onboarding.push(1); return "unknown"; } },
    "@/lib/safe-return-path": { safeReturnPath: (p) => p },
    "@/lib/security-headers": { buildCsp: () => "default-src 'self'", newNonce: () => "nonce", GARDEN_CSP: "", isGardenPath: () => false },
    "@/lib/client-ip": { forwardedForOptions: () => ({}) },
    "@/lib/hosting-redirects": { oldAoeAiRedirectTarget: () => null, wwwRedirectTarget: () => null },
    "@/lib/origin-lock": { isOriginLockAllowed: () => true },
  };
  const mod = compile(read("src/proxy.ts"), (id) => {
    if (id in mocks) return mocks[id];
    throw new Error("Unexpected proxy import " + id);
  });
  return mod;
}

test("guest /support is not redirected by the proxy or a page guard", async () => {
  const { proxy } = renderProxy();
  const nextUrl = new URL("https://aoe.ai/support");
  const res = await proxy({
    method: "GET",
    nextUrl,
    headers: new Headers({ host: "aoe.ai", "x-forwarded-proto": "https" }),
    cookies: { getAll: () => [], get: () => undefined },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  assert.equal(fs.existsSync(path.join(root, "src/middleware.ts")), false);

  for (const opts of [{}, { hydrated: true, status: "guest" }]) {
    const { html, f } = await renderSupport(opts);
    assert.deepEqual(f.redirects, []);
    assert.match(html, /Water a seed/);
    assert.ok(html.includes(tables.en["support.letter.3"]));
    assert.ok(html.includes(tables.en["support.guest.title"]));
    assert.match(html, /href="\/login\?next=%2Fsupport"/);
  }

  const ty = fixture({ hydrated: true, status: "guest" });
  const thankYou = renderToStaticMarkup(React.createElement(ty.load("src/app/support/ThankYouPageClient.tsx").default));
  assert.deepEqual(ty.redirects, []);
  assert.ok(thankYou.includes(tables.en["thankyou.guest.title"]));
  assert.equal(thankYou.includes(tables.en["thankyou.lead"]), false);
});

test("18+ confirmation and every way to donate need a session", async () => {
  const { WALLET_ADDRESS } = fixture().load("src/app/support/placeholders.ts");
  for (const opts of [{}, { hydrated: true, status: "guest" }, { viewer: "member-1", hydrated: true, status: "guest" }]) {
    const { html } = await renderSupport(opts);
    assert.equal(html.includes('role="checkbox"'), false);
    assert.equal(html.includes("paypal.com/paypalme"), false);
    assert.equal(html.includes(WALLET_ADDRESS), false);
    assert.equal(html.includes(tables.en["support.cta"]), false);
    assert.match(html, /href="\/login\?next=%2Fsupport"/);
  }

  const member = await renderSupport({ viewer: "member-1", hydrated: true, status: "authed" });
  assert.match(member.html, /role="checkbox"[^>]*aria-checked="false"|aria-checked="false"[^>]*role="checkbox"/);
  assert.ok(member.html.includes(WALLET_ADDRESS));
  assert.equal(member.html.includes(tables.en["support.guest.title"]), false);
  // Donations stay 18+: before the box is ticked there is no PayPal link.
  assert.equal(member.html.includes("paypal.com/paypalme"), false);
  assert.match(member.html, /<button[^>]*disabled=""[^>]*>[\s\S]*?Copy/);

  const src = read("src/app/support/SupportPageClient.tsx");
  assert.match(src, /function toggleAge\(\) \{\s*if \(!member\) return;/);
  assert.match(src, /function pickTile\(n: number\) \{\s*if \(!member \|\| !ageOk\) return;/);
  assert.match(src, /async function copyAddress\(address: string, key: string\) \{\s*if \(!member \|\| !ageOk\) return;/);
  assert.match(src, /href=\{\s*member && ageOk &&/);
});

test("guest render contains no member data and is not blank on the server", async () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const { html, element } = await renderSupport({ lang });
    assert.deepEqual(element.props, { initialSignedIn: false });
    const text = html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    assert.ok(text.includes(tables[lang]["support.letter.1"]), lang);
    assert.ok(text.includes(tables[lang]["support.guest.text"]), lang);
    for (const secret of ["private-user-id", "private-member@example.test", "Private Member Name", "private donation history"]) {
      assert.equal(html.includes(secret), false, secret);
    }
    assert.equal(html.includes('href="/settings"'), false);
  }
  const member = await renderSupport({ viewer: "private-user-id" });
  assert.deepEqual(member.element.props, { initialSignedIn: true });
  assert.equal(member.html.includes("private-user-id"), false);
  assert.equal(member.html.includes("private-member@example.test"), false);

  const server = read("src/app/support/page.tsx");
  assert.doesNotMatch(server, /\.from\(|\.rpc\(|createServiceRoleClient/);
  assert.doesNotMatch(read("src/app/support/SupportPageClient.tsx"), /useRequireAuthPage|if \(!ready\) return null/);
});

test("guest thank-you sign-in returns to the thank-you page through safe-next validation", () => {
  const f = fixture({ hydrated: true, status: "guest" });
  const guest = renderToStaticMarkup(React.createElement(f.load("src/app/support/ThankYouPageClient.tsx").default));
  assert.match(guest, /href="\/login\?next=%2Fsupport%2Fthank-you"/);
  const { safeReturnPath, DEFAULT_RETURN_PATH } = f.load("src/lib/safe-return-path.ts");
  assert.equal(safeReturnPath("/support/thank-you"), "/support/thank-you");
  const href = guest.match(/href="(\/login\?next=[^"]+)"/)[1];
  const next = new URL(href, "https://aoe.ai").searchParams.get("next");
  assert.equal(safeReturnPath(next), "/support/thank-you");
  for (const unsafe of ["https://example.com/support/thank-you", "//example.com/support", "/support/../settings", "javascript:alert(1)", "/support/thank-you?next=evil"]) {
    assert.equal(safeReturnPath(unsafe), DEFAULT_RETURN_PATH, unsafe);
  }
  const member = fixture({ hydrated: true, status: "authed" });
  const html = renderToStaticMarkup(React.createElement(member.load("src/app/support/ThankYouPageClient.tsx").default));
  assert.ok(html.includes(tables.en["thankyou.lead"]));
});

test("Permissions-Policy has no interest-cohort and keeps the other protections", () => {
  const files = ["next.config.ts", "src/lib/security-headers.ts", "src/proxy.ts"];
  for (const f of files) {
    if (fs.existsSync(path.join(root, f))) assert.equal(read(f).includes("interest-cohort"), false, f);
  }
  const line = read("next.config.ts").split("\n").find((l) => l.includes('"Permissions-Policy"'));
  assert.ok(line);
  assert.match(line, /camera=\(\)/);
  assert.match(line, /payment=\(\)/);
});

test("navigation loading hint follows internal link clicks only", () => {
  const f = fixture();
  const { navigationTarget } = f.load("src/components/layout/NavigationProgress.tsx");
  const current = new URL("https://aoe.ai/experience");
  const click = (attrs, extra = {}) => {
    const a = {
      href: new URL(attrs.href, current).href,
      getAttribute: (k) => attrs[k] ?? null,
      hasAttribute: (k) => k in attrs,
    };
    return { button: 0, target: { closest: () => a }, ...extra };
  };
  assert.equal(navigationTarget(click({ href: "/support" }), current), "https://aoe.ai/support");
  assert.equal(navigationTarget(click({ href: "https://example.com/" }), current), null);
  assert.equal(navigationTarget(click({ href: "/support", target: "_blank" }), current), null);
  assert.equal(navigationTarget(click({ href: "/support" }, { ctrlKey: true }), current), null);
  assert.equal(navigationTarget(click({ href: "/experience#main-content" }), current), null);
  assert.equal(navigationTarget(click({ href: "/file", download: "" }), current), null);
  assert.match(read("src/components/layout/AppShell.tsx"), /<NavigationProgress \/>/);
  assert.ok(fs.existsSync(path.join(root, "src/app/support/loading.tsx")));
});
