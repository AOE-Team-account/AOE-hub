#!/usr/bin/env node
// Makes content/policies/{terms,privacy,copyright,contact}.zh-TW.md from the final zh-CN files:
// OpenCC "s2tw" (opencc-js from "cn" to "tw": characters only, no Taiwan phrase rewording),
// then fixSlips (采用, 天后 after a number …), then 周 meaning an age ("周岁") or a week ("每周", "一周", "周内", "N周") becomes 週.
// Every other 周 (周到, 四周, 周期 …) is left as it is. Contains no policy text.
//
// Usage: node scripts/policies/make-zh-tw.mjs          writes the three zh-TW files
//        node scripts/policies/make-zh-tw.mjs --check  checks them against zh-CN (exit 1 on a problem)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as OpenCC from "opencc-js";
import { parseFrontmatter, blocksFromMd } from "./check-md-vs-docx.mjs";

export const SLUGS = ["terms", "privacy", "copyright", "contact"];
const tw = OpenCC.Converter({ from: "cn", to: "tw" });

/** 周 that means an age or a week becomes 週 (also on text that is still, or already, converted). */
export function fixWeeks(s) {
  return s
    .replace(/周(岁|歲)/g, "週歲")
    .replace(/(每|一|上|下|本|这|這|該|该)周/g, "$1週")
    .replace(/周(内|內)/g, "週內")
    .replace(/(\d+\s*)周(?![岁歲])/g, "$1週");
}

/**
 * Slips that the character-only conversion leaves for Taiwan usage (Leo's review, 6 Dec 2026).
 * No blanket 后 to 後 rule: 皇后 and 王后 must stay 后.
 */
export function fixSlips(s) {
  return s
    .replace(/采(用|取|集|纳|納|访|訪|购|購)/g, "採$1") // 采用 is 採用 (general rule); 采取, 采集 …
    .replace(/(\d\s*|[几幾數数一二两兩三四五六七八九十百千]\s*)天后/g, "$1天後") // "after 30 days"
    .replace(/(之|以|然|最)后/g, "$1後") // 之后 以后 然后 最后
    .replace(/后(来|來|果)/g, "後$1") // 后来 后果
    .replace(/回复/g, "回覆") // 回复 here always means "reply" (回復 in Taiwan usage is "recover"); Leo, 10 Dec 2026
    .replace(/回復/g, "回覆");
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
// Sentences that the app already has in approved zh-CN and zh-TW wording (src/lib/i18n). Where a policy
// repeats one, the approved zh-TW sentence is used as it is, not the s2tw conversion of the zh-CN one.
const SHARED_KEYS = ["upload.freeNotice", "signup.agreeTerms"]; // signup.agreeTerms keeps its approved 網路 (s2tw would give 網絡)

/** Fixed phrases with approved zh-TW wording, for UI strings only, not the policy md files (the CC sentence in policyUpdate.summary uses the upload-notice words 均依…分享). */
const PHRASES = [["均按 CC BY-NC 4.0 共享", "均依 CC BY-NC 4.0 分享"]];

/** [zh-CN sentence, approved zh-TW sentence] pairs. */
export function overrides(root = ROOT, withPhrases = false) {
  const load = (l) => JSON.parse(fs.readFileSync(path.join(root, "src", "lib", "i18n", `${l}.json`), "utf8"));
  const cn = load("zh-CN"), t = load("zh-TW");
  return [...SHARED_KEYS.map((k) => [cn[k], t[k]]), ...(withPhrases ? PHRASES : [])];
}

export function toZhTW(zhCnText, root = ROOT, withPhrases = false) {
  // Park each shared sentence behind a private-use token that OpenCC leaves alone, convert, then put the approved zh-TW sentence in.
  const pairs = overrides(root, withPhrases);
  let text = zhCnText;
  pairs.forEach(([cn], i) => { text = text.split(cn).join(`\uE000${i}\uE001`); });
  text = fixSlips(fixWeeks(tw(text)));
  pairs.forEach(([, twText], i) => { text = text.split(`\uE000${i}\uE001`).join(twText); });
  return text;
}

/** For UI strings (i18n JSON): shared sentences plus the fixed phrases. */
export const toZhTWUi = (zhCnText, root = ROOT) => toZhTW(zhCnText, root, true);

const rel = (slug, lang) => path.join("content", "policies", `${slug}.${lang}.md`);

export function checkZhTw(root) {
  const problems = [];
  for (const slug of SLUGS) {
    const cnFile = path.join(root, rel(slug, "zh-CN"));
    const twFile = path.join(root, rel(slug, "zh-TW"));
    if (!fs.existsSync(cnFile) || !fs.existsSync(twFile)) { problems.push(`missing ${rel(slug, fs.existsSync(cnFile) ? "zh-TW" : "zh-CN")}`); continue; }
    const cn = fs.readFileSync(cnFile, "utf8");
    const t = fs.readFileSync(twFile, "utf8");
    const a = parseFrontmatter(cn), b = parseFrontmatter(t);
    for (const k of ["version", "updated", "effective", "status"]) {
      if (a.meta[k] !== b.meta[k]) problems.push(`${slug}.zh-TW: ${k} is ${JSON.stringify(b.meta[k])}, zh-CN has ${JSON.stringify(a.meta[k])}`);
    }
    if (b.meta.title !== toZhTW(a.meta.title, root)) problems.push(`${slug}.zh-TW: title is not the converted zh-CN title`);
    const ba = blocksFromMd(a.body), bb = blocksFromMd(b.body);
    if (ba.length !== bb.length) problems.push(`${slug}.zh-TW: ${bb.length} blocks, zh-CN has ${ba.length}`);
    else ba.forEach((x, i) => {
      if (x.kind !== bb[i].kind || x.bold.length !== bb[i].bold.length) problems.push(`${slug}.zh-TW: block ${i + 1} has a different shape from zh-CN`);
    });
    const mask = (text, side) => overrides(root).reduce((acc, pair) => acc.split(pair[side]).join(""), text);
    if (mask(t, 1).length !== mask(cn, 0).length) problems.push(`${slug}.zh-TW: ${mask(t, 1).length} characters, zh-CN has ${mask(cn, 0).length} (a character-only conversion keeps the length)`);
    if (t !== toZhTW(cn, root)) problems.push(`${slug}.zh-TW is not exactly the s2tw conversion of zh-CN (plus the 週 rule)`);
  }
  return problems;
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (process.argv.includes("--check")) {
    const problems = checkZhTw(root);
    if (problems.length) { problems.forEach((p) => console.error(p)); process.exitCode = 1; }
    else console.log("ok: each zh-TW policy is the character-only conversion of its zh-CN file, with the same blocks, version and date");
  } else {
    for (const slug of SLUGS) {
      fs.writeFileSync(path.join(root, rel(slug, "zh-TW")), toZhTW(fs.readFileSync(path.join(root, rel(slug, "zh-CN")), "utf8")));
      console.log(`wrote ${rel(slug, "zh-TW")}`);
    }
  }
}
