import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("the editor replaces the marks toolbar in all six places (including comments); legal forms stay plain", () => {
  for (const p of ["src/app/experience/new/page.tsx", "src/app/files/new/page.tsx", "src/components/buzzora/StaffTools.tsx", "src/components/discussion/Discussion.tsx",
    "src/components/ui/EditContentModal.tsx", "src/app/creator/CreatorClient.tsx"]) {
    const s = read(p);
    assert.match(s, /<HtmlEditor/, p);
    assert.doesNotMatch(s, /<RichTextEditor/, p);
  }
  // Legal and appeal forms and comments keep plain text boxes.
  const plain = ["src/app/appeal", "src/app/takedown"].flatMap((d) => fs.readdirSync(new URL("../../" + d, import.meta.url), { recursive: true }).filter((f) => /\.tsx$/.test(String(f))).map((f) => d + "/" + f));
  assert.ok(plain.length > 0);
  for (const p of [...plain, "src/components/layout/ReportModal.tsx"].filter((x) => fs.existsSync(new URL("../../" + x, import.meta.url)))) {
    assert.doesNotMatch(read(p), /HtmlEditor/, p);
  }
});

test("editor: allowed formatting only, https and mailto links, Word sizes become px", () => {
  const s = read("src/components/ui/HtmlEditor.tsx");
  assert.match(s, /heading: \{ levels: \[2, 3\] \}/);
  assert.match(s, /protocols: \["https", "mailto"\]/);
  assert.match(s, /isAllowedUri: \(url\) => LINK_OK\.test\(url\)/);
  assert.match(s, /transformPastedHTML: tidyPastedHtml/);
  assert.match(s, /immediatelyRender: false/);
  // Buttons keep the selection (no cursor jump on Bold).
  assert.match(s, /onMouseDown=\{keep\}/);
});

test("lists show their dots and numbers in the editor and in posts (Tailwind resets list-style)", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /\.rich-text ul, \.rich-html ul \{ list-style: disc outside;/);
  assert.match(css, /\.rich-text ol, \.rich-html ol \{ list-style: decimal outside;/);
  assert.match(css, /\.wysi-btn, \.wysi-toolbar select\.wysi-select \{ min-width: 44px; min-height: 44px;/);
  assert.match(read("src/components/ui/RichText.tsx"), /className=\{"rich-text"/);
});

test("formatted text is saved only by the server, after cleaning, and cleaned again when read", () => {
  for (const p of ["src/app/api/experience/post/route.ts", "src/app/api/creator/announcement/route.ts", "src/app/api/my-content/edit/route.ts", "src/app/api/upload/init/route.ts", "src/app/api/buzzora/post/route.ts"]) {
    assert.match(read(p), /prepareHtml(?:Detailed)?\(/, p);
  }
  assert.doesNotMatch(read("src/app/experience/new/page.tsx"), /from\("experience_posts"\)\s*\.insert/);
  assert.doesNotMatch(read("src/app/creator/CreatorClient.tsx"), /rpc\("post_announcement"/);
  assert.match(read("src/lib/data/experience.ts"), /cleanHtml\(row\.body_html\)/);
  assert.match(read("src/lib/data/files.ts"), /cleanHtml\(row\.description_html\)/);
  // sanitize-html never goes into the browser bundle.
  for (const p of ["src/components/ui/HtmlEditor.tsx", "src/components/ui/Translated.tsx", "src/components/ui/RichText.tsx", "src/components/ui/EditContentModal.tsx"]) {
    assert.doesNotMatch(read(p), /from "@\/lib\/html\/sanitize"/, p);
  }
  const mig = read("supabase/migrations/20261217_55_formatted_html_bodies.sql");
  assert.match(mig, /html_only_from_server/);
  assert.match(mig, /revoke insert \(body_html, body_format\), update \(body_html, body_format\) on public\.experience_posts from anon, authenticated/i);
});

test("donation: US$ by default, CA$ on request, both on the tiles and the own amount", () => {
  const s = read("src/app/support/SupportPageClient.tsx");
  assert.match(s, /useState<GiftCurrency>\("USD"\)/);
  assert.match(s, /CURRENCY_SIGN: Record<GiftCurrency, string> = \{ USD: "US\$", CAD: "CA\$" \}/);
  assert.match(s, /<span className="pre">\{CURRENCY_SIGN\[currency\]\}<\/span>/);
  assert.equal(read("src/app/support/placeholders.ts").includes('PAYPAL_ME_URL = "https://www.paypal.com/paypalme/AOEivan"'), true);
  for (const f of ["en", "zh-CN", "zh-TW"]) {
    const j = JSON.parse(read("src/lib/i18n/" + f + ".json"));
    for (const k of ["support.give", "support.currency.label", "support.currency.usd", "support.currency.cad"]) assert.ok(j[k], f + " " + k);
    assert.match(j["support.give"], /\{amount\}/);
  }
});
