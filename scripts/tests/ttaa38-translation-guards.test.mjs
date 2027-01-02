import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// All database and AI calls below are stand-ins.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));

function loader(mocks = {}) {
  const cache = new Map();
  function resolve(base) {
    for (const c of [base, base + ".ts", base + ".tsx", base + ".json"]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error("Cannot resolve " + base);
  }
  function load(rel) {
    const full = path.join(root, rel);
    if (cache.has(full)) return cache.get(full);
    if (full.endsWith(".json")) return JSON.parse(fs.readFileSync(full, "utf8"));
    const js = ts.transpileModule(fs.readFileSync(full, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX }, fileName: full,
    }).outputText;
    const mod = { exports: {} };
    cache.set(full, mod.exports);
    new Function("require", "module", "exports", js)((id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id === "server-only") return {};
      if (id.startsWith("@/")) return load(path.relative(root, resolve(path.join(root, "src", id.slice(2)))));
      if (id.startsWith("./") || id.startsWith("../")) return load(path.relative(root, resolve(path.resolve(path.dirname(full), id))));
      return require(id);
    }, mod, mod.exports);
    return mod.exports;
  }
  return load;
}const q = loader()("src/lib/translate/quality.ts");
const longZh = fs.readFileSync(path.join(root, "scripts/tests/fixtures/guardfix-chinese-source.txt"), "utf8").trim();

const texts = {
  "zh-CN": "我们家每天晚上一起读书，孩子们读完以后会讲一讲自己最喜欢的故事，然后大家一起讨论书里的图画。周末我们会去图书馆，挑选下一周要读的新书。",
  he: "כל ערב אנחנו קוראים יחד כמשפחה. אחרי הקריאה הילדים מספרים על הסיפור שהם הכי אוהבים, ואז כולנו מדברים על התמונות בספר. בסוף השבוע אנחנו הולכים לספרייה ובוחרים ספרים חדשים לשבוע הבא.",
  ar: "نقرأ معًا كعائلة كل مساء. بعد القراءة يتحدث الأطفال عن القصة التي يحبونها أكثر، ثم نناقش جميعًا الصور الموجودة في الكتاب. في عطلة نهاية الأسبوع نذهب إلى المكتبة ونختار كتبًا جديدة للأسبوع القادم.",
  en: "Our family reads together every evening. After reading, the children tell us about their favorite story, and then we all talk about the pictures in the book. On the weekend we go to the library and choose new books to read the following week.",
  ja: "わが家では毎晩みんなで本を読みます。読み終わると、子どもたちは一番好きなお話を聞かせてくれて、それから本の絵について一緒に話し合います。週末は図書館へ行き、次の週に読む新しい本を選びます。",
  ko: "우리 가족은 매일 저녁 함께 책을 읽습니다. 책을 다 읽으면 아이들이 가장 좋아하는 이야기를 들려주고, 우리는 책에 있는 그림에 대해 함께 이야기합니다. 주말에는 도서관에 가서 다음 주에 읽을 새 책을 고릅니다.",
  "zh-TW": "我們家每天晚上一起讀書，孩子們讀完以後會講一講自己最喜歡的故事，然後大家一起討論書裡的圖畫。週末我們會去圖書館，挑選下一週要讀的新書。",
};
/** @typedef {'zh-CN' | 'he' | 'ar' | 'en' | 'ja' | 'ko' | 'zh-TW'} Lang */

test("full Hebrew translation of a long Chinese post passes; 15% cuts fail and 50% cuts are flagged", () => {
  const unit = "בכל ערב אנחנו קוראים יחד כמשפחה ומדברים על התמונות בספר. הילדים אוהבים את הזמן השקט הזה ומבקשים עוד סיפור. ";
  let he = "";
  while (he.length < longZh.length * 2.2) he += unit;
  assert.deepEqual(q.judgeAiAnswer(longZh, { source: "zh-CN", text: he }, "he"), { kind: "translated" });
  for (const part of [0.15, 0.5]) {
    const text = he.slice(0, Math.round(he.length * part));
    const verdict = q.judgeAiAnswer(longZh, { source: "zh-CN", text }, "he");
    if (part === 0.15) {
      assert.deepEqual(verdict, { kind: "fail", reason: "too-short" });
      assert.match(q.translationFailureDetail(longZh, { source: "zh-CN", text }, "he", verdict.reason), /too short/);
    } else {
      assert.equal(verdict.kind, "translated");
      assert.equal(q.translationCompletenessWarning(longZh, { source: "zh-CN", text }, "he"), "possibly_incomplete");
    }
  }
});

test("full translations pass from Chinese to Hebrew, Arabic, English, Japanese and Korean, and from English to Chinese and Japanese", () => {
  const pairs = [
    ["zh-CN", "he"], ["zh-CN", "ar"], ["zh-CN", "en"], ["zh-CN", "ja"], ["zh-CN", "ko"],
    ["en", "zh-CN"], ["en", "zh-TW"], ["en", "ja"], ["en", "ko"], ["en", "he"],
    ["ja", "en"], ["ja", "zh-CN"], ["ko", "en"],
  ];
  for (const [from, to] of pairs) {
    assert.ok(q.minTranslatedContentLength(texts[from], to, from) > 0, from + " -> " + to);
    for (const repeat of [1, 4]) {
      const source = Array(repeat).fill(texts[from]).join(" ");
      const text = Array(repeat).fill(texts[to]).join(" ");
      assert.deepEqual(q.judgeAiAnswer(source, { source: from, text }, to), { kind: "translated" }, from + " -> " + to);
    }
    const cut = texts[to].slice(0, 12);
    const verdict = q.judgeAiAnswer(texts[from], { source: from, text: cut }, to);
    if (verdict.kind !== "fail") {
      assert.equal(q.translationCompletenessWarning(texts[from], { source: from, text: cut }, to), "possibly_incomplete", from + " -> " + to + " cut");
    }
  }
});

test("very short sources and links do not trigger the minimum length check", () => {
  assert.equal(q.minTranslatedContentLength("Good morning", "zh-CN"), 0);
  assert.deepEqual(q.judgeAiAnswer("Good morning", { source: "en", text: "早安" }, "zh-CN"), { kind: "translated" });
  assert.equal(q.minTranslatedContentLength("我们明天见面", "en"), 0);
  assert.deepEqual(q.judgeAiAnswer("我们明天见面", { source: "zh-CN", text: "See you" }, "en"), { kind: "translated" });
  const link = "https://aoe.name/experience/a-very-long-address-that-stays-the-same-in-every-language";
  assert.equal(q.minTranslatedContentLength("See this: " + link, "zh-CN"), 0);
  assert.deepEqual(q.judgeAiAnswer(texts.en + " " + link, { source: "en", text: texts["zh-CN"] + " " + link }, "zh-CN"), { kind: "translated" });
});

test("unchanged names, links, email addresses and very short words are accepted", () => {
  const samples = [
    ["Clara", "de"], ["Maria and Tom", "de"], ["New York", "sv"], ["https://aoe.name", "es"],
    ["Yes", "de"], ["Photos", "it"], ["Contact", "fr"], ["Video", "de"], ["Facebook", "he"],
    ["hello@aoe.name", "ja"], ["www.aoe.name/about", "ar"], ["aoe.name", "zh-CN"],
    ["AOE Hub", "he"], ["New York", "he"], ["Maria and Tom", "ja"], ["12345", "ko"],
  ];
  for (const [text, lang] of samples) {
    for (const source of ["en", null, lang]) {
      const verdict = q.judgeAiAnswer(text, { source, text }, lang);
      assert.notEqual(verdict.kind, "fail", JSON.stringify({ text, lang, source, verdict }));
    }
  }
});

test("unchanged sentences and Chinese paragraphs are still rejected as echoes", () => {
  const english = "Our family reads together every evening and talks about the pictures.";
  const samples = [
    ...["fr", "de", "ja", "he", "ar", "zh-TW", "ko"].map((lang) => [english, lang]),
    [texts["zh-CN"], "ja"], [texts["zh-CN"], "he"], [longZh, "ja"], [longZh, "he"],
    ["Welcome everyone to our home", "de"], ["Contact us today", "fr"],
    ["Read more at https://aoe.name", "es"],
    [texts["zh-CN"] + " https://aoe.name", "he"],
  ];
  for (const [text, lang] of samples) {
    assert.deepEqual(q.judgeAiAnswer(text, { source: null, text }, lang), { kind: "fail", reason: "echo" }, lang + ": " + text.slice(0, 60));
  }
  assert.deepEqual(
    q.judgeAiAnswer(english, { source: "en", text: "Our family reads together every evening, and talks about the pictures!" }, "de"),
    { kind: "fail", reason: "echo" },
  );
});
