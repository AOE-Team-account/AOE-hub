import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as OpenCC from "opencc-js";
import { checkVersionSync } from "../policies/check-version-sync.mjs";
import { parseFrontmatter } from "../policies/check-md-vs-docx.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const i18n = (l) => JSON.parse(read(`src/lib/i18n/${l}.json`));
const en = i18n("en"), zhCN = i18n("zh-CN"), zhTW = i18n("zh-TW");
const toTW = OpenCC.Converter({ from: "cn", to: "tw" });
const policyMd = (slug, lang) => parseFrontmatter(read(`content/policies/${slug}.${lang}.md`));

test("version, date, seed rows, the code constant and the sign-up text agree", () => {
  const r = checkVersionSync(root);
  assert.deepEqual(r.problems, []);
  assert.equal(r.expectedVersion, "1.0");
  assert.equal(r.expectedDate, "2026-12-29");
  assert.ok(fs.existsSync(path.join(root, "src/lib/policies/version.ts")), "version.ts exists");
});

test("the page chrome shows 'Version 1.0 · Effective date' in all three languages, with the date as the documents write it", () => {
  assert.equal(en["policy.versionEffective"], "Version {version} · Effective date: {date}");
  assert.equal(zhCN["policy.versionEffective"], "版本 {version} · 生效日期：{date}");
  assert.equal(zhTW["policy.versionEffective"], "版本 {version} · 生效日期：{date}");
  assert.equal(policyMd("terms", "en").meta.updated, "December 29, 2026");
  assert.equal(policyMd("terms", "zh-CN").meta.updated, "2026年12月29日");
  assert.equal(toTW("2026年12月29日"), "2026年12月29日");
  assert.match(read("src/components/policy/PolicyView.tsx"), /doc\.draft \? "policy\.version" : "policy\.versionEffective"/);
});

test("the footer and sign-up names are the documents' titles (zh-TW is converted from zh-CN)", () => {
  const names = { terms: "policy.name.terms", copyright: "policy.name.copyright", privacy: "policy.name.privacy" };
  for (const [slug, key] of Object.entries(names)) {
    const wantEn = policyMd(slug, "en").meta.title.replace(/^AOEhub /, "");
    const wantCN = policyMd(slug, "zh-CN").meta.title.replace(/^AOEhub /, "");
    assert.equal(en[key], wantEn, `en ${key}`);
    assert.equal(zhCN[key], wantCN, `zh-CN ${key}`);
    assert.equal(zhTW[key], toTW(wantCN), `zh-TW ${key}`);
  }
  for (const [l, j] of [["en", en], ["zh-CN", zhCN], ["zh-TW", zhTW]]) {
    const labels = [...j["signup.agreeTerms"].matchAll(/<([ty])>([^<]*)<\/\1>/g)].map((m) => m[2]);
    assert.deepEqual(labels, [j["policy.name.terms"], j["policy.name.copyright"]], `${l} sign-up link labels`);
  }
});

// Dec 17, 2026: re-enabled after Leo updated the Terms quote to the new age rule (13 or the country minimum age; parent permission only under the country's digital-consent age).
test("the sign-up tick text is the quoted tick text in the final 'How you agree' section", () => {
  const quote = (md) => {
    const para = md.body.split("\n").find((x) => /^\*\*(How you agree|如何同意)/.test(x));
    // Dec 23, 2026: zh-TW policy files use Taiwan quotation marks 「」.
    return para.match(/\*(?:"([^*"]+)"|「([^」]+)」)\*/).slice(1).find(Boolean).trim();
  };
  const strip = (s) => s.replace(/<\/?[ty]>/g, "");
  assert.equal(strip(en["signup.agreeTerms"]), quote(policyMd("terms", "en")));
  assert.equal(strip(zhCN["signup.agreeTerms"]), quote(policyMd("terms", "zh-CN")));
  // Dec 17, 2026: zh-TW is compared with the committed zh-TW Terms, which use the Taiwan wording 網路 (Carita's approved text).
  assert.equal(strip(zhTW["signup.agreeTerms"]), quote(policyMd("terms", "zh-TW")));
});

test("zh-TW is converted one character at a time (tw), never with phrase rewording (twp)", () => {
  const src = read("src/lib/policies/load.ts");
  // Dec 23, 2026 (Carita approved): the missing-file fallback uses the Taiwan-wording conversion (toZhTWPolicy).
  assert.match(src, /toZhTWPolicy/);
  assert.doesNotMatch(src, /to: "tw"/);
  assert.doesNotMatch(src, /to: "twp"/);
  assert.equal(toTW("软件和信息"), "軟件和信息"); // twp would give 軟體和資訊
});

test("every /policy/ link and aoe.ai link in the imported texts goes to a route that exists", () => {
  const routes = new Set(["/", "/takedown"]);
  for (const slug of ["terms", "privacy", "copyright", "about", "contact"]) routes.add(`/policy/${slug}`);
  assert.ok(fs.existsSync(path.join(root, "src/app/takedown/page.tsx")));
  assert.ok(fs.existsSync(path.join(root, "src/app/policy/[slug]/page.tsx")));
  const redirects = read("next.config.ts");
  assert.match(redirects, /source: "\/copyright", destination: "\/policy\/copyright"/);
  routes.add("/copyright");
  const seen = new Set();
  for (const slug of ["terms", "privacy", "copyright"]) {
    for (const lang of ["en", "zh-CN"]) {
      const text = read(`content/policies/${slug}.${lang}.md`);
      for (const m of text.matchAll(/https:\/\/aoe\.ai(\/[A-Za-z0-9/_-]*)?/g)) {
        const p = (m[1] ?? "/").replace(/\/$/, "") || "/";
        seen.add(p);
        assert.ok(routes.has(p), `${slug}.${lang}.md links to ${m[0]}, which is not a route`);
      }
      for (const m of text.matchAll(/\]\((\/[^)\s]*)\)/g)) assert.ok(routes.has(m[1].split("?")[0]), `${slug}.${lang}.md links to ${m[1]}`);
    }
  }
  // Dec 17, 2026: the policy links are now relative (/policy/..., /takedown), because aoe.ai still serves the old site.
  const rel = new Set();
  for (const slug of ["terms", "privacy", "copyright"]) {
    for (const lang of ["en", "zh-CN"]) {
      for (const m of read("content/policies/" + slug + "." + lang + ".md").matchAll(/\]\((\/[^)\s]*)\)/g)) rel.add(m[1]);
    }
  }
  assert.ok(rel.has("/policy/copyright") && rel.has("/policy/privacy") && rel.has("/takedown"));
  assert.ok(!seen.has("/policy/copyright") && !seen.has("/policy/privacy") && !seen.has("/takedown"), "no absolute aoe.ai policy or takedown links");
});

test("a web address in the policy text ends at Chinese characters and full-width punctuation", () => {
  const src = read("src/components/policy/Markdown.tsx");
  const lit = src.match(/const MAIL_OR_URL = (\/.*\/g);/)[1];
  const rx = new Function(`return ${lit}`)();
  const urls = (s) => [...s.matchAll(rx)].filter((m) => m[2]).map((m) => m[2]);
  assert.deepEqual(urls("（https://aoe.ai/policy/copyright）是本条款的一部分"), ["https://aoe.ai/policy/copyright"]);
  assert.deepEqual(urls("或使用表单 https://aoe.ai/takedown。正式的"), ["https://aoe.ai/takedown"]);
  assert.deepEqual(urls("use https://aoe.ai/takedown or mail"), ["https://aoe.ai/takedown"]);
});

test("migration 27 adds the 1.0 rows (material for the Terms and the Copyright Policy) and is mirrored", () => {
  const mig = read("supabase/migrations/20261206_27_policy_version_1_0.sql");
  assert.match(mig, /\('terms',\s+'1\.0', 'hub', '[^']*', true,/);
  assert.match(mig, /\('copyright', '1\.0', 'hub', '[^']*', true,/);
  assert.match(mig, /\('privacy',\s+'1\.0', 'hub', '[^']*', false,/);
  assert.match(mig, /on conflict \(kind, version\) do nothing/);
  assert.ok(read("supabase/schema.sql").includes(mig), "supabase/schema.sql contains migration 27");
  // The parts are split by size, so migration 27 can move between parts as schema.sql grows.
  const parts = ["supabase/parts/schema-part-1-of-4.sql", "supabase/parts/schema-part-2-of-4.sql", "supabase/parts/schema-part-3-of-4.sql", "supabase/parts/schema-part-4-of-4.sql"];
  assert.equal(parts.filter((f) => read(f).includes(mig)).length, 1, "exactly one schema part contains migration 27");
});

test("migration 28 renames the moderation reasons, only where the old text is, and is mirrored after 27", () => {
  const mig = read("supabase/migrations/20261206_28_moderation_reasons_terms_of_use.sql");
  assert.match(mig, /replace\(label, 'Terms and Conditions', 'Terms of Use'\)/);
  assert.match(mig, /replace\(note, 'Terms and Conditions', 'Terms of Use'\)/);
  assert.match(mig, /where label like '%Terms and Conditions%' or note like '%Terms and Conditions%'/);
  for (const f of ["supabase/schema.sql", ...["supabase/parts/schema-part-1-of-4.sql", "supabase/parts/schema-part-2-of-4.sql", "supabase/parts/schema-part-3-of-4.sql", "supabase/parts/schema-part-4-of-4.sql"].filter((f) => read(f).includes(mig))]) {
    const s = read(f);
    assert.ok(s.includes(mig), `${f} contains migration 28`);
    assert.ok(s.lastIndexOf(mig) > s.lastIndexOf(read("supabase/migrations/20261206_27_policy_version_1_0.sql")), `${f}: 28 comes after 27`);
  }
});
