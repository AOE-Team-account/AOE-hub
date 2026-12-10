import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { blocksFromXml, blocksFromMd, compareHalf, splitHalves } from "../policies/check-md-vs-docx.mjs";

// Tiny made-up documents only: no policy text here.
const run = (t, bold = false) => `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const para = (runs, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${runs}</w:p>`;
const xml = [
  para(run("Sample Title"), "Title"),
  para(run("Version 1.0 · Effective date: May 1, 2030", true)),
  para(run("One ") + run("bold", true) + run(" word &amp; more.")),
  para(run("1. Head"), "Heading1"),
  para(run("an item"), "ListBullet"),
  `<w:tbl><w:tr><w:tc>${para(run("A"))}</w:tc><w:tc>${para(run("B"))}</w:tc></w:tr><w:tr><w:tc>${para(run("x"))}</w:tc><w:tc>${para(run("y"))}</w:tc></w:tr></w:tbl>`,
  para(run("Titre"), "Title"),
].join("");
const md = `---
title: Sample Title
version: 1.0
updated: May 1, 2030
effective: 2030-05-01
status: final
---

One **bold** word & more.

## 1. Head

- an item

| A | B |
|---|---|
| x | y |
`;

test("docx blocks are read in order, with entities decoded and bold spans kept", () => {
  const b = blocksFromXml(xml);
  assert.deepEqual(b.map((x) => x.kind), ["title", "para", "para", "heading", "bullet", "row", "row", "title"]);
  assert.equal(b[2].text, "One bold word & more.");
  assert.deepEqual(b[2].bold, ["bold"]);
  assert.equal(b[5].text, "A | B");
});

test("md blocks have the same shape", () => {
  const b = blocksFromMd(md.split("---\n")[2]);
  assert.deepEqual(b.map((x) => x.kind), ["para", "heading", "bullet", "row", "row"]);
  assert.deepEqual(b[0].bold, ["bold"]);
});

test("a matching md passes", () => {
  const half = splitHalves(blocksFromXml(xml)).en;
  assert.deepEqual(compareHalf("t", half, md, { lang: "en" }), []);
});

test("a changed letter, a missing block, a lost bold and a wrong version are all reported", () => {
  const half = splitHalves(blocksFromXml(xml)).en;
  assert.ok(compareHalf("t", half, md.replace("word &", "wurd &"), { lang: "en" }).some((p) => p.includes("text differs")));
  assert.ok(compareHalf("t", half, md.replace("- an item\n\n", ""), { lang: "en" }).some((p) => p.includes("blocks")));
  assert.ok(compareHalf("t", half, md.replace("**bold**", "bold"), { lang: "en" }).some((p) => p.includes("bold")));
  assert.ok(compareHalf("t", half, md.replace("version: 1.0", "version: 0.9"), { lang: "en" }).some((p) => p.includes("version")));
  assert.ok(compareHalf("t", half, md.replace("status: final", "status: draft"), { lang: "en" }).some((p) => p.includes("status")));
});

test("a placeholder left in the text is reported", () => {
  const half = splitHalves(blocksFromXml(xml)).en;
  const bad = md.replace("one", "one").replace("an item", "an item [VERSION]");
  assert.ok(compareHalf("t", half, bad, { lang: "en" }).some((p) => p.includes("placeholder")));
});

// RETIRED 2026-12-10: md is source of truth since 2026-12-10 per Leo. The check that compared the
// real content/policies/*.md with the Dec 6 .docx files is removed. The made-up-document tests above
// stay (they test the parser only). Replacement guard: the policy md files exist and the Terms and
// Privacy files (en, zh-CN) contain the Block list sections.
const root = fileURLToPath(new URL("../..", import.meta.url));
const mdFile = (slug, lang) => fs.readFileSync(`${root}/content/policies/${slug}.${lang}.md`, "utf8");

test("the policy md files exist (md is source of truth since 2026-12-10 per Leo)", () => {
  for (const slug of ["terms", "privacy", "copyright", "about", "contact"]) {
    for (const lang of ["en", "zh-CN", "zh-TW"]) {
      assert.ok(fs.existsSync(`${root}/content/policies/${slug}.${lang}.md`), `${slug}.${lang}.md`);
    }
  }
});

test("the Terms and Privacy md files (en, zh-CN) contain the Block list sections", () => {
  assert.match(mdFile("terms", "en"), /^\*\*Block list\.\*\* We keep a block list of email addresses\./m);
  assert.match(mdFile("terms", "zh-CN"), /^\*\*封禁名单。\*\*/m);
  assert.match(mdFile("privacy", "en"), /^\| Block list \(blocked email addresses, added by the site creator\) \|/m);
  assert.match(mdFile("privacy", "zh-CN"), /^\| 封禁名单（网站创建者添加的被封禁邮箱地址） \|/m);
  assert.match(mdFile("privacy", "en"), /blocked email addresses on our block list/);
  assert.match(mdFile("privacy", "zh-CN"), /封禁名单上的被封禁邮箱地址/);
});

test("Privacy section 10: a removed block-list entry is kept 1 year as a record, then deleted (en, zh-CN)", () => {
  const en = mdFile("privacy", "en").split("\n").find((l) => l.startsWith("| Block list (blocked email addresses"));
  const cn = mdFile("privacy", "zh-CN").split("\n").find((l) => l.startsWith("| 封禁名单（网站创建者添加的被封禁邮箱地址）"));
  assert.ok(en && cn);
  assert.equal(en,
    "| Block list (blocked email addresses, added by the site creator) | until the site creator removes the email address from the block list; kept only to stop that email address from creating a new account, including after the account is deleted; if the site creator removes an email address, we keep a record of the removed entry for 1 year (it no longer blocks sign-up), then delete it |");
  assert.equal(cn,
    "| 封禁名单（网站创建者添加的被封禁邮箱地址） | 至网站创建者将该邮箱地址从封禁名单中移除为止；仅用于阻止该邮箱地址注册新账号，账号删除后也是如此；网站创建者移除某邮箱地址后，我们会将该移除记录保留 1 年（不再阻止注册），之后删除 |");
});

test("Leo's block-list wording is in the Terms and Privacy md (en, zh-CN), version and date unchanged", () => {
  for (const f of ["terms", "privacy"]) for (const l of ["en", "zh-CN"]) {
    const md = mdFile(f, l);
    assert.match(md, /^version: 1\.0$/m, `${f}.${l} version`);
    assert.match(md, /^effective: 2026-12-06$/m, `${f}.${l} date`);
  }
  const ten = mdFile("terms", "en");
  assert.ok(ten.includes("**We may remove any comment, post or file, or suspend or close any account, at any time, without notice and without giving a reason.**"));
  assert.ok(ten.includes("but we do not have to, and we may act without notice and without giving a reason (except for copyright notices, see section 9)."));
  assert.ok(ten.includes("**Block list.** We keep a block list of email addresses. Only the site creator can see the block list"));
  const pen = mdFile("privacy", "en");
  assert.ok(pen.includes("| Block list (blocked email addresses, added by the site creator) | until the site creator removes"));
  const tcn = mdFile("terms", "zh-CN");
  assert.ok(tcn.includes("**封禁名单。**"));
  assert.ok(!tcn.includes("黑名单"));
});
