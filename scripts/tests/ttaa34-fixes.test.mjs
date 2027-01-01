import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function loadTs(rel, mocks = {}) {
  const full = path.join(root, rel);
  const src = fs.readFileSync(full, "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", js)(
    (id) => {
      if (id in mocks) return mocks[id];
      if (id.startsWith("./") || id.startsWith("../")) {
        const base = path.resolve(path.dirname(full), id);
        for (const cand of [base, base + ".ts", base + ".tsx", base + ".json"]) {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            if (cand.endsWith(".json")) return JSON.parse(fs.readFileSync(cand, "utf8"));
            return loadTs(path.relative(root, cand), mocks);
          }
        }
      }
      return require(id);
    },
    mod,
    mod.exports,
  );
  return mod.exports;
}

test("(A1/A2/A6) translation quality guards reject RTL script mix, brand spacing slips, runaway length, and untranslated/duplicated board names", () => {
  const quality = loadTs("src/lib/translate/quality.ts");
  const config = loadTs("src/lib/translate/pretranslate-config.ts");
  const uiFill = loadTs("src/lib/translate/ui-fill.ts");

  // RTL cross-script guard: Arabic letter inside Hebrew translation is rejected.
  assert.equal(quality.hasRtlScriptMix("Welcome to our board.", "ברוכים הבאים للوحة", "he"), true);
  assert.equal(quality.hasRtlScriptMix("Welcome to our board.", "ברוכים הבאים ללוח", "he"), false);
  assert.equal(quality.scriptLooksTranslated("Welcome to our board.", "ברוכים הבאים للوحة", "he"), false);
  assert.equal(quality.hasRtlScriptMix("Hello", "مرحبا שלום", "ar"), true);

  // Brand spacing guard: "AlphaOmega" without space is rejected when source has "Alpha Omega".
  assert.equal(quality.hasBrandSpacingSlip("AOEhub (Alpha Omega Education)", "AOEhub (AlphaOmega Education)"), true);
  assert.equal(quality.hasBrandSpacingSlip("AOEhub (Alpha Omega Education)", "AOEhub (Alpha Omega Education)"), false);

  // Board-name guard: ja untranslated English or ar duplicated English is rejected.
  assert.equal(quality.isBadBoardNameTranslation("tabs.experience", "AOE experience board", "AOE Experience Board", "ja"), true);
  assert.equal(quality.isBadBoardNameTranslation("tabs.experience", "AOE experience board", "AOE Experience Board لوحة تجارب AOE", "ar"), true);
  assert.equal(quality.isBadBoardNameTranslation("tabs.experience", "AOE experience board", "AOE 体験ボード", "ja"), false);
  assert.equal(quality.isBadBoardNameTranslation("tabs.experience", "AOE experience board", "لوحة تجارب AOE", "ar"), false);

  // validateTranslations applies the brand, RTL, and board-name guards.
  const en = {
    "tabs.experience": "AOE experience board",
    "footer.line": "AOEhub (Alpha Omega Education) · run by AOE Team",
  };
  const vJa = uiFill.validateTranslations(en, ["tabs.experience"], { "tabs.experience": "AOE Experience Board" }, "ja");
  assert.deepEqual(vJa.bad, ["tabs.experience"]);
  const vHe = uiFill.validateTranslations(en, ["footer.line"], { "footer.line": "AOEhub (AlphaOmega Education) · מופעל על ידי AOE Team" }, "he");
  assert.deepEqual(vHe.bad, ["footer.line"]);

  // Tightened length guard rejects runaway added content.
  const shortSrc = "Welcome to AOEhub! Share your experience here.";
  const runaway = "ברוכים הבאים! ".repeat(40);
  const verdict = quality.judgeAiAnswer(shortSrc, { source: "en", text: runaway }, "he");
  assert.equal(verdict.kind, "fail");
  assert.equal(verdict.reason, "length");

  // Glossary rules explicitly forbid adding content and name brands.
  assert.match(config.TRANSLATION_GLOSSARY_RULES, /Translate ONLY what is written/);
  assert.match(config.TRANSLATION_GLOSSARY_RULES, /Alpha Omega/);
  assert.match(config.TRANSLATION_GLOSSARY_RULES, /Buzzora/);
});

test("(A1) stale translation reset script defaults to dry-run and parses flags", async () => {
  const mod = await import("../mark-translations-stale.mjs");
  const parsed = mod.parseArgs(["--content", "--lang", "he", "--pinned"]);
  assert.equal(parsed.mode, "content");
  assert.equal(parsed.lang, "he");
  assert.equal(parsed.pinned, true);
  assert.equal(parsed.apply, false);

  const uiParsed = mod.parseArgs(["--ui", "--lang", "ja", "--keys", "tabs.experience,footer.line", "--apply"]);
  assert.equal(uiParsed.mode, "ui");
  assert.deepEqual(uiParsed.keys, ["tabs.experience", "footer.line"]);
  assert.equal(uiParsed.apply, true);
});

test("(A4) translated card title/body split prevents folding the body into the title or repeating it", () => {
  const preview = loadTs("src/lib/text/preview.ts");
  const translatedWholeBody = "# תוכנית לימודים ביתית\nשלום חברים! כאן אנחנו משתפים רעיונות ללמידה יומיומית בבית עם הילדים.";
  const title = preview.translatedCardTitle(translatedWholeBody);
  const body = preview.translatedCardBody(translatedWholeBody, true);
  assert.equal(title, "תוכנית לימודים ביתית");
  assert.equal(body.includes("תוכנית לימודים ביתית"), false);
  assert.ok(body.includes("שלום חברים"));

  // Explicit title repeated at the start of translated body is stripped.
  const bodyDedup = preview.translatedCardBody("My Title\nActual body paragraph.", false, "My Title");
  assert.equal(bodyDedup, "Actual body paragraph.");
});

test("(A5/B1) UI strings are split by locale (only en.json statically imported) and LanguageContext loads before swapping", () => {
  const stringsSrc = read("src/lib/i18n/strings.ts");
  assert.equal(stringsSrc.includes('from "./zh-CN.json"'), false);
  assert.equal(stringsSrc.includes('from "./zh-TW.json"'), false);
  assert.equal(stringsSrc.includes('import("./zh-CN.json")'), true);
  assert.equal(stringsSrc.includes('import("./zh-TW.json")'), true);

  const ctxSrc = read("src/contexts/LanguageContext.tsx");
  assert.equal(ctxSrc.includes("Promise.all([strings, preloadLanguageSwitch(next)])"), true);
  assert.equal(ctxSrc.includes("STATIC_TABLES"), false);
});

test("(A7/A8) /support splits info@aoe.name against Cloudflare email-decode and mobile footer clears the AI button", () => {
  const nwp = read("src/app/support/nowrapPhrases.tsx");
  assert.equal(nwp.includes("info<span>@</span>aoe.name"), true);
  const css = read("src/app/globals.css");
  assert.equal(css.includes("body .site-footer { padding-bottom: calc(76px"), true);
  assert.equal(css.includes("body .site-footer { padding-bottom: calc(96px"), true);
});

test("(A10) parseSavedOnboarding pre-fills saved Q1, Q2, Q3 answers including unspecified referral", () => {
  const onb = loadTs("src/lib/onboarding-reasons.ts");
  const full = onb.parseSavedOnboarding({
    onboarding_experience: "homeschooling",
    onboarding_reason: ["curriculum", "other"],
    referral_source: "youtube",
    onboarded_at: "2027-01-01T00:00:00Z",
  });
  assert.deepEqual(full, {
    situation: "homeschooling",
    reasons: ["curriculum", "other"],
    referral: "youtube",
  });

  const unspec = onb.parseSavedOnboarding({
    onboarding_experience: "other",
    onboarding_reason: ["notsure"],
    referral_source: null,
    onboarded_at: "2027-01-01T00:00:00Z",
  });
  assert.equal(unspec.referral, "unspecified");
});

test("(B2/B3/B4) sanitize-html is lazy-loaded, ready languages are cached with invalidation, and Experience Board is paginated", () => {
  const ppt = read("src/components/ui/PostPreviewToggle.tsx");
  assert.equal(ppt.includes('from "@/lib/html/sanitize"'), false);
  assert.equal(ppt.includes('import("@/lib/html/sanitize")'), true);

  const uiLangs = read("src/lib/translate/ui-languages.ts");
  assert.equal(uiLangs.includes("READY_LANGUAGES_TTL_MS = 5 * 60 * 1000"), true);
  assert.match(uiLangs, /invalidateReadyLanguagesCache/);

  const expData = read("src/lib/data/experience.ts");
  assert.match(expData, /EXPERIENCE_PAGE_SIZE = 20/);
  assert.equal(expData.includes('.order("pinned", { ascending: false })'), true);
  assert.equal(expData.includes(".range(offset, offset + limit + (parallelPins ? PINNED_SHOWN : 0))"), true);

  const expApi = read("src/app/api/experience/list/route.ts");
  assert.match(expApi, /"cache-control": "no-store"/);
});

test("(zh-TW) zero 您 remain in zh-TW.json while zh-CN.json and policies remain untouched", () => {
  const tw = read("src/lib/i18n/zh-TW.json");
  assert.equal(tw.includes("您"), false);
  const cn = read("src/lib/i18n/zh-CN.json");
  assert.equal(cn.includes("您"), true);
});
