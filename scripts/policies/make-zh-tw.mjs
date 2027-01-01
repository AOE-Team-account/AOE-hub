#!/usr/bin/env node
// Makes content/policies/{terms,privacy,copyright,contact}.zh-TW.md from the final zh-CN files:
// OpenCC "s2tw" (opencc-js from "cn" to "tw": characters only),
// then fixSlips (采用, 天后 after a number …), then 周 meaning an age ("周岁") or a week ("每周", "一周", "周内", "N周") becomes 週,
// then taiwanizePolicy, so a rerun keeps Taiwan wording (伺服器, 資料庫, 資訊) instead of overwriting it.
// Every other 周 (周到, 四周, 周期 …) is left as it is. Contains no policy text.
// toZhTW itself stays character-only, for UI strings.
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

/**
 * Taiwan wording for the policy files (Carita, 23 Dec 2026). Applied after the character-only conversion.
 * Official mainland statute titles such as 《個人信息保護法》 stay as they are.
 * UI strings keep using toZhTW / toZhTWUi, which do not apply this.
 */
export function taiwanizePolicy(s) {
  const kept = [];
  const park = (text) => {
    kept.push(text);
    return `\uE100${kept.length - 1}\uE101`;
  };
  let out = s
    .replace(/《個人信息保護法》/g, (m) => park(m))
    .replace(/課程、文件、書籍/g, (m) => park(m))
    .replace(/通過掃描/g, (m) => park(m))
    .replace(/《通用數據保護條例》/g, "《一般資料保護規範》")
    .replace(/《數字服務法》/g, "《數位服務法》")
    .replace(/數字存儲/g, "數位儲存")
    .replace(/元數據/g, "詮釋資料")
    .replace(/數據庫/g, "資料庫")
    .replace(/數據/g, "資料")
    .replace(/信息/g, "資訊")
    .replace(/服務器/g, "伺服器")
    .replace(/軟件/g, "軟體")
    .replace(/聯繫郵箱/g, "聯絡電子郵件")
    .replace(/電子郵箱/g, "電子郵件")
    .replace(/郵箱地址/g, "電子郵件地址")
    .replace(/郵箱/g, "電子郵件")
    .replace(/登錄/g, "登入")
    .replace(/賬號/g, "帳號")
    .replace(/網絡/g, "網路")
    .replace(/設置/g, "設定")
    .replace(/默認/g, "預設")
    .replace(/鏈接/g, "連結")
    .replace(/視頻/g, "影片")
    .replace(/文件板/g, "資源板")
    .replace(/文件/g, "檔案")
    .replace(/存儲/g, "儲存")
    .replace(/日誌/g, "紀錄")
    .replace(/界面/g, "介面")
    .replace(/置頂帖/g, "置頂貼文")
    .replace(/發帖/g, "發文")
    .replace(/帖子/g, "貼文")
    .replace(/社區/g, "社群")
    .replace(/哈希/g, "雜湊")
    .replace(/訪問/g, "存取")
    .replace(/域名/g, "網域")
    .replace(/源代碼/g, "原始碼")
    .replace(/代碼/g, "程式碼")
    .replace(/密鑰/g, "金鑰")
    .replace(/文本/g, "文字")
    .replace(/坐標/g, "座標")
    .replace(/運營/g, "營運")
    .replace(/營銷/g, "行銷")
    .replace(/畫像/g, "側寫")
    .replace(/數字同意/g, "數位同意")
    .replace(/聯繫/g, "聯絡")
    .replace(/示例/g, "範例")
    .replace(/創建/g, "建立")
    .replace(/添加/g, "新增")
    .replace(/獲取/g, "取得")
    .replace(/顯示名(?!稱)/g, "顯示名稱")
    .replace(/設備/g, "裝置")
    .replace(/信號/g, "訊號")
    .replace(/互聯網/g, "網際網路")
    .replace(/運行/g, "運作")
    .replace(/字號/g, "文字大小")
    .replace(/支付/g, "付款")
    .replace(/身份/g, "身分")
    .replace(/合同/g, "契約")
    .replace(/查看/g, "檢視")
    .replace(/發郵件至/g, "寄送電子郵件至")
    .replace(/用戶/g, "使用者")
    .replace(/質量/g, "品質")
    .replace(/搜索/g, "搜尋")
    .replace(/發私信/g, "傳私訊")
    .replace(/消息/g, "訊息")
    .replace(/通信地址/g, "通訊地址")
    .replace(/打開/g, "開啟")
    .replace(/通過/g, "透過")
    .replace(/髮布/g, "發布")
    .replace(/髮送/g, "發送")
    .replace(/複制/g, "複製")
    .replace(/復制/g, "複製")
    .replace(/併發布/g, "並發布")
    .replace(/併發出/g, "並發出")
    .replace(/併力求/g, "並力求")
    .replace(/"([^"\n]+)"/g, "「$1」")
    .replace(/“([^”\n]+)”/g, "「$1」");
  out = out.replace(/\uE100(\d+)\uE101/g, (_, i) => kept[Number(i)]);
  return out;
}

/**
 * Leo's hand-fixed Taiwan wording for the 29 Dec 2026 storage update (applied last, after taiwanizePolicy).
 * Longer phrases come first, so 普通文檔 becomes 一般文件 before the general 文檔 rule.
 * 普通 on its own (普通登入) is left alone.
 */
const POLICY_TW_FIXES = [
  ["壓縮包檔案", "壓縮檔"],
  ["普通文檔", "一般文件"],
  ["文檔", "文件"],
  ["音頻", "音訊"],
  ["緩存", "快取"],
  ["內容分發網路", "內容傳遞網路"],
];

/** Policy-file conversion: character conversion plus Taiwan wording, then Leo's fixed phrases. */
export function toZhTWPolicy(zhCnText, root) {
  let out = taiwanizePolicy(toZhTW(zhCnText, root));
  for (const [from, to] of POLICY_TW_FIXES) out = out.split(from).join(to);
  // Carita (1 Jan 2027): zh-TW uses the friendly 你, never 您, in policies too.
  out = out.replace(/您/g, "你");
  return out;
}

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
    if (b.meta.title !== toZhTWPolicy(a.meta.title, root)) problems.push(`${slug}.zh-TW: title is not the converted zh-CN title`);
    const ba = blocksFromMd(a.body), bb = blocksFromMd(b.body);
    if (ba.length !== bb.length) problems.push(`${slug}.zh-TW: ${bb.length} blocks, zh-CN has ${ba.length}`);
    else ba.forEach((x, i) => {
      if (x.kind !== bb[i].kind || x.bold.length !== bb[i].bold.length) problems.push(`${slug}.zh-TW: block ${i + 1} has a different shape from zh-CN`);
    });
    if (t !== toZhTWPolicy(cn, root)) problems.push(`${slug}.zh-TW is not exactly the Taiwan-wording conversion of zh-CN`);
  }
  return problems;
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (process.argv.includes("--check")) {
    const problems = checkZhTw(root);
    if (problems.length) { problems.forEach((p) => console.error(p)); process.exitCode = 1; }
    else console.log("ok: each zh-TW policy is the Taiwan-wording conversion of its zh-CN file, with the same blocks, version and date");
  } else {
    for (const slug of SLUGS) {
      fs.writeFileSync(path.join(root, rel(slug, "zh-TW")), toZhTWPolicy(fs.readFileSync(path.join(root, rel(slug, "zh-CN")), "utf8")));
      console.log(`wrote ${rel(slug, "zh-TW")}`);
    }
  }
}
