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

const cases = [
  [
    "我们家每天晚上一起读书，还会聊聊书里的图画。孩子们很喜欢这样安静的时光，常常要求我们再读一个故事，然后他们就会开心地去睡觉。早上，我们一起在花园里散步，看看花草和昆虫，讨论天气的变化。",
    "בכל ערב אנחנו קוראים יחד כמשפחה ומדברים על התמונות בספרים. הילדים אוהבים את הזמן השקט הזה ולעתים קרובות מבקשים ממנו עוד סיפור, ואחר כך הם הולכים לישון בשמחה. בבוקר אנחנו מטיילים יחד בגינה, מסתכלים על הפרחים והחרקים ומדברים על השינויים במזג האוויר.",
    "zh-CN",
    "he"
  ],
  [
    "我们家每天晚上一起读书，还会聊聊书里的图画。孩子们很喜欢这样安静的时光，常常要求我们再读一个故事。",
    "בכל ערב אנחנו קוראים יחד כמשפחה ומדברים על התמונות בספרים. הילדים אוהבים את הזמן השקט הזה ולעתים קרובות מבקשים מאיתנו לספר להם עוד סיפור לפני השינה.",
    "zh-CN",
    "he"
  ],
  [
    "Every evening our family reads together and talks about the pictures in the books. The children love this quiet time and often ask us to read another story before they happily go to sleep. In the morning we walk together in the garden, look at the flowers and insects, and discuss changes in the weather.",
    "Jeden Abend liest unsere Familie zusammen und spricht über die Bilder in den Büchern. Die Kinder lieben diese ruhige Zeit und bitten uns oft, noch eine Geschichte vorzulesen, bevor sie fröhlich schlafen gehen. Am Morgen spazieren wir zusammen im Garten, betrachten die Blumen und Insekten und sprechen über das Wetter.",
    "en",
    "de"
  ],
  [
    "Yesterday afternoon, after we finished doing all of our mathematics and reading lessons, the children went outside into the garden behind our house to plant some beautiful flowers and vegetables.",
    "Gestern Nachmittag, nachdem wir alle unsere Mathematik- und Leselektionen beendet hatten, gingen die Kinder hinaus in den Garten hinter unserem Haus, um wunderschöne Blumen und Gemüse zu pflanzen.",
    "en",
    "de"
  ]
];

const compact = [
  [
    "I think that it is very important that we should all of us try to make sure that every one of the children in our family is able to have a good night's sleep before going to school in the morning.",
    "我们都应该确保家里每个孩子上学前能睡好，这一点非常重要。"
  ],
  [
    "We are going to have a meeting on the afternoon of next Monday in order to talk about the plans that we have for the summer holidays with all of the families.",
    "下周一我们开会讨论所有家庭的暑假计划。"
  ]
];


test("severely truncated translations fail, half translations are flagged, and full versions are accepted", () => {
  for (const [source, full, from, to] of cases) {
    assert.deepEqual(q.judgeAiAnswer(source, { source: from, text: full }, to), { kind: "translated" }, from + " -> " + to);
    for (const fraction of [0.15, 0.5]) {
      const text = full.slice(0, Math.round(full.length * fraction)).trim();
      if (fraction === 0.15) {
        assert.deepEqual(q.judgeAiAnswer(source, { source: from, text }, to), { kind: "fail", reason: "too-short" }, from + " -> " + to + " " + fraction);
      } else {
        assert.deepEqual(q.judgeAiAnswer(source, { source: from, text }, to), { kind: "translated" }, from + " -> " + to + " " + fraction);
        assert.equal(q.translationCompletenessWarning(source, { source: from, text }, to), "possibly_incomplete", from + " -> " + to);
      }
    }
  }
});

test("complete compact English-to-Chinese translations are accepted", () => {
  assert.deepEqual(compact.map(([s]) => s.length), [196, 158]);
  for (const [source, text] of compact) {
    for (const lang of ["zh-CN", "zh-TW"]) {
      assert.deepEqual(q.judgeAiAnswer(source, { source: "en", text }, lang), { kind: "translated" });
    }
  }
});

test("sentence splitting ignores decimals, abbreviations, initials and numbered list markers", () => {
  assert.equal(q.translationStructure("Dr. Smith met J. Brown at 3.5 km. They read the U.S. report together! Did they go home?").sentences, 3);
  assert.equal(q.translationStructure("我们读书。他们在家？是的！").sentences, 3);
  assert.equal(q.translationStructure("هل قرأت الكتاب؟ نعم قرأته۔ هذا جميل").sentences, 3);
  assert.equal(q.translationStructure("זה ספר טוב׃ אנחנו קוראים יחד").sentences, 2);
  const list = q.translationStructure("1. Read a book\n2. Draw a picture\n3. Visit 2.5 places");
  assert.deepEqual({ sentences: list.sentences, paragraphs: list.paragraphs, lists: list.lists }, { sentences: 0, paragraphs: 0, lists: 3 });
});

test("merged sentences are accepted when the ending remains", () => {
  const source = "The children went to the library after breakfast. They borrowed several books about animals and plants.";
  const text = "Die Kinder gingen nach dem Frühstück in die Bibliothek und liehen sich mehrere Bücher über Tiere und Pflanzen aus.";
  assert.deepEqual(q.judgeAiAnswer(source, { source: "en", text }, "de"), { kind: "translated" });

  const three = "We read together every evening. We talk about the pictures. We choose another book for tomorrow.";
  const merged = "Wir lesen jeden Abend zusammen und sprechen über die Bilder. Danach wählen wir ein weiteres Buch für morgen aus.";
  assert.equal(q.translationStructureProblem(three, merged), null);
});

test("missing paragraphs and list items are detected, including when a cut ends at a boundary", () => {
  const paragraphs = [
    "In the morning the children read a story together with their mother.",
    "After lunch they went outside to plant flowers in the family garden.",
    "In the afternoon they drew pictures of the birds near their window.",
    "Before dinner they washed their hands and helped to prepare the table.",
  ];
  const translated = [
    "Am Morgen lasen die Kinder zusammen mit ihrer Mutter eine Geschichte.",
    "Nach dem Mittagessen gingen sie nach draußen und pflanzten Blumen im Garten.",
    "Am Nachmittag zeichneten sie Bilder von den Vögeln vor ihrem Fenster.",
    "Vor dem Abendessen wuschen sie sich die Hände und halfen beim Tischdecken.",
  ];
  for (const prefix of ["", "- ", "1. "]) {
    const join = (arr) => arr.map((x) => prefix + x).join("\n\n");
    assert.deepEqual(q.judgeAiAnswer(join(paragraphs), { source: "en", text: join(translated) }, "de"), { kind: "translated" });
    const cut = { source: "en", text: join(translated.slice(0, 2)) };
    assert.deepEqual(q.judgeAiAnswer(join(paragraphs), cut, "de"), { kind: "translated" });
    assert.equal(q.translationCompletenessWarning(join(paragraphs), cut, "de"), "possibly_incomplete");
  }
  assert.equal(q.translationStructureProblem(paragraphs.join("\n"), translated.join(" ")), null);

  const listSource = ["- Red apples from the garden", "- Fresh bread from the bakery", "- Yellow cheese for lunch", "- Milk and juice for dinner"].join("\n");
  const listCut = ["- Rote Äpfel aus dem Garten", "- Frisches Brot aus der Bäckerei"].join("\n");
  assert.ok(q.translationStructureProblem(listSource, listCut));
});

test("length remains a loose backstop for severe truncation of unpunctuated text", () => {
  const source = "昨天晚上我们和孩子们一起在花园里读书分享白天学到的新东西然后一起看星星讨论明天要做的事情";
  const full = "Gestern Abend lasen wir mit den Kindern im Garten, teilten unsere neuen Erfahrungen und betrachteten gemeinsam die Sterne";
  assert.deepEqual(q.judgeAiAnswer(source, { source: "zh-CN", text: full }, "de"), { kind: "translated" });
  assert.equal(q.judgeAiAnswer(source, { source: "zh-CN", text: full.slice(0, Math.round(full.length * 0.15)) }, "de").reason, "too-short");
});

test("capitalized English phrases must be translated, while names remain unchanged", () => {
  const phrases = ["Please Read This", "Read The Books", "Welcome To Everyone", "Share Your Story", "Help Us Learn", "Contact Us Today", "READ THIS"];
  const names = ["Clara", "Maria and Tom", "Maria & Tom", "New York", "Facebook", "https://aoe.name", "hello@aoe.name", "12345"];
  for (const lang of ["de", "fr", "ja", "he", "ar", "zh-CN"]) {
    for (const text of phrases) {
      assert.deepEqual(q.judgeAiAnswer(text, { source: "en", text }, lang), { kind: "fail", reason: "echo" }, lang + ": " + text);
    }
    for (const text of names) {
      assert.notEqual(q.judgeAiAnswer(text, { source: "en", text }, lang).kind, "fail", lang + ": " + text);
    }
  }
  assert.deepEqual(q.judgeAiAnswer("Please Read This", { source: "en", text: "Please Read This" }, "en"), { kind: "same" });
});
