import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { blocksFromXml, blocksFromMd, compareHalf, splitHalves, checkAll, DEFAULT_DOCX_DIR } from "../policies/check-md-vs-docx.mjs";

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

// The real check, when Leo's three files are on this computer.
const haveDocx = fs.existsSync(`${DEFAULT_DOCX_DIR}/terms-of-use.docx`);
test("the imported policy md files match Leo's final docx files", { skip: !haveDocx && "docx files not on this computer" }, () => {
  assert.deepEqual(checkAll(DEFAULT_DOCX_DIR, fileURLToPath(new URL("../..", import.meta.url))), []);
});
