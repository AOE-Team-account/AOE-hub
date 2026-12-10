#!/usr/bin/env node
// Compares each content/policies/{terms,privacy,copyright}.{en,zh-CN}.md with the
// .docx it came from: same blocks in the same order (headings, bullets, paragraphs,
// table rows), same text after whitespace is normalised, same bold spans, and a
// frontmatter that matches the document's title and "Version … · Effective date: …"
// line. Also fails on any [bracket] or 【bracket】 placeholder left in the text.
// Needs the `unzip` command. Contains no policy text.
//
// Usage: node scripts/policies/check-md-vs-docx.mjs [docxDir] [repoRoot]
// Exit 0 when everything matches, 1 otherwise.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DOCX_FILES = {
  terms: "terms-of-use.docx",
  privacy: "privacy-policy.docx",
  copyright: "copyright-and-takedown-policy.docx",
};
export const DEFAULT_DOCX_DIR = "/home/box/projects/AOE-Hub/files/ivan-policies-2026-12-06/leo-edits-2026-12-06";
const ZH_TITLE_SUFFIX = "（简体中文译本）";

const norm = (s) => s.replace(/\s+/g, " ").trim();
const decode = (s) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Text, style and bold spans of one <w:p> element. */
export function paragraphFromXml(xml) {
  const style = (xml.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || "";
  let text = "";
  const bold = [];
  let curBold = "";
  for (const run of xml.match(/<w:r[ >][\s\S]*?<\/w:r>/g) || []) {
    let t = "";
    for (const m of run.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) t += m[1] !== undefined ? decode(m[1]) : " ";
    const rpr = (run.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [""])[0];
    const isBold = /<w:b\/>|<w:b w:val="(?:1|true|on)"\/>/.test(rpr);
    text += t;
    if (isBold) curBold += t;
    else if (curBold) { bold.push(norm(curBold)); curBold = ""; }
  }
  if (curBold) bold.push(norm(curBold));
  return { style, text: norm(text), bold: bold.filter(Boolean) };
}

/** Ordered blocks of a document.xml: {kind, text, bold} with table rows as cells joined by " | ". */
export function blocksFromXml(xml) {
  const out = [];
  for (const el of xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g) || []) {
    if (el.startsWith("<w:tbl>")) {
      for (const row of el.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || []) {
        const cells = (row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || []).map((c) =>
          (c.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map(paragraphFromXml).map((p) => p.text).filter(Boolean).join(" "));
        const bold = (row.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).flatMap((p) => paragraphFromXml(p).bold);
        out.push({ kind: "row", text: cells.join(" | "), bold });
      }
    } else {
      const p = paragraphFromXml(el);
      if (!p.text) continue;
      const kind = p.style === "Title" ? "title" : p.style === "Heading1" ? "heading" : p.style === "ListBullet" ? "bullet" : "para";
      out.push({ kind, text: p.text, bold: p.bold });
    }
  }
  return out;
}

/** Splits docx blocks into the English half and the Chinese half (at the second Title). */
export function splitHalves(blocks) {
  const halves = { en: [], "zh-CN": [] };
  let titles = 0;
  for (const b of blocks) {
    if (b.kind === "title") titles++;
    halves[titles >= 2 ? "zh-CN" : "en"].push(b);
  }
  return halves;
}

export function parseFrontmatter(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split("\n")) { const i = line.indexOf(":"); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { meta, body: m ? m[2] : raw };
}

const stripInline = (s) => norm(s.replace(/\*\*/g, "").replace(/\*/g, ""));
const boldOf = (s) => [...s.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => norm(m[1]));

/** Blocks of a markdown body, in the same shape as the docx blocks. */
export function blocksFromMd(body) {
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { const raw = para.join(" "); out.push({ kind: "para", text: stripInline(raw), bold: boldOf(raw) }); para = []; } };
  for (const line of body.replace(/\r/g, "").split("\n")) {
    if (!line.trim()) { flush(); continue; }
    let m;
    if ((m = line.match(/^##\s+(.*)$/))) { flush(); out.push({ kind: "heading", text: stripInline(m[1]), bold: boldOf(m[1]) }); }
    else if ((m = line.match(/^-\s+(.*)$/))) { flush(); out.push({ kind: "bullet", text: stripInline(m[1]), bold: boldOf(m[1]) }); }
    else if (line.trim().startsWith("|")) {
      flush();
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
      const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      out.push({ kind: "row", text: cells.map(stripInline).join(" | "), bold: boldOf(line) });
    } else para.push(line);
  }
  flush();
  return out;
}

const VERSION_LINE = /^(?:Version|版本)\s+(\S+)\s+·\s+(?:Effective date|生效日期)[:：]\s*(.+)$/;
const PLACEHOLDER = /\[[^\]]*\]|【[^】]*】|\bVERSION\b|EFFECTIVE DATE|版本号/;

/** Compares one language half of a docx with one md file's text. Returns a list of problems. */
export function compareHalf(label, docxBlocks, mdRaw, { lang }) {
  const problems = [];
  const { meta, body } = parseFrontmatter(mdRaw);
  const title = docxBlocks.find((b) => b.kind === "title");
  const wantTitle = title ? (lang === "zh-CN" ? title.text.replace(ZH_TITLE_SUFFIX, "").trim() : title.text) : "";
  if (meta.title !== wantTitle) problems.push(`${label}: title is ${JSON.stringify(meta.title)}, the document says ${JSON.stringify(wantTitle)}`);
  const vIdx = docxBlocks.findIndex((b) => b.kind === "para" && VERSION_LINE.test(b.text));
  const v = vIdx >= 0 ? docxBlocks[vIdx].text.match(VERSION_LINE) : null;
  if (!v) problems.push(`${label}: the document has no 'Version … · Effective date: …' line`);
  else {
    if (meta.version !== v[1]) problems.push(`${label}: version ${meta.version} but the document says ${v[1]}`);
    if (meta.updated !== v[2]) problems.push(`${label}: date ${JSON.stringify(meta.updated)} but the document says ${JSON.stringify(v[2])}`);
  }
  if (meta.status !== "final") problems.push(`${label}: status is ${JSON.stringify(meta.status)}, expected final`);
  const want = docxBlocks.filter((b, i) => b.kind !== "title" && i !== vIdx);
  const have = blocksFromMd(body);
  if (want.length !== have.length) problems.push(`${label}: ${have.length} blocks in the md, ${want.length} in the document`);
  for (let i = 0; i < Math.min(want.length, have.length); i++) {
    const w = want[i], h = have[i];
    if (w.kind !== h.kind) problems.push(`${label}: block ${i + 1} is a ${h.kind} in the md but a ${w.kind} in the document (${JSON.stringify(w.text.slice(0, 40))})`);
    else if (w.text !== h.text) problems.push(`${label}: block ${i + 1} text differs: md ${JSON.stringify(h.text.slice(0, 60))} vs document ${JSON.stringify(w.text.slice(0, 60))}`);
    else if (JSON.stringify(w.bold) !== JSON.stringify(h.bold)) problems.push(`${label}: block ${i + 1} bold spans differ (${JSON.stringify(w.text.slice(0, 40))})`);
    if (problems.length > 25) { problems.push(`${label}: more differences not shown`); break; }
  }
  for (const m of body.matchAll(new RegExp(PLACEHOLDER, "g"))) problems.push(`${label}: placeholder left in the text: ${m[0]}`);
  return problems;
}

export function readDocxXml(file) {
  return execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export function checkAll(docxDir, root) {
  const problems = [];
  for (const [slug, fn] of Object.entries(DOCX_FILES)) {
    const file = path.join(docxDir, fn);
    if (!fs.existsSync(file)) { problems.push(`missing ${file}`); continue; }
    const halves = splitHalves(blocksFromXml(readDocxXml(file)));
    for (const lang of ["en", "zh-CN"]) {
      const rel = path.join("content", "policies", `${slug}.${lang}.md`);
      const mdFile = path.join(root, rel);
      if (!fs.existsSync(mdFile)) { problems.push(`missing ${rel}`); continue; }
      problems.push(...compareHalf(rel, halves[lang], fs.readFileSync(mdFile, "utf8"), { lang }));
    }
  }
  return problems;
}

// RETIRED 2026-12-10: md is source of truth since 2026-12-10 per Leo. The Dec 6 .docx files are no
// longer compared with content/policies/*.md. The parser functions above stay because other scripts
// import them (make-zh-tw.mjs, policy-wiring and policy-tab-title tests). Running this file directly
// compares nothing and exits 0.
const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  console.log("retired: md is source of truth since 2026-12-10 per Leo; nothing is compared with the docx files.");
}
