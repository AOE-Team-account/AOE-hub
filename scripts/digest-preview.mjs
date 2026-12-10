#!/usr/bin/env node
// Makes a PREVIEW of the weekly best-posts email, in English, Simplified and Traditional Chinese, from
// made-up sample posts. Sends nothing, reads no database, needs no keys.
//   node scripts/digest-preview.mjs [folder]      (default folder: digest-preview-out/)
// Open the .html files in a browser; the .txt files are the plain-text part of the same email.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDigest } from "../src/lib/digest/render.ts";
import { makeDigestToken } from "../src/lib/digest/token.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "digest-preview-out"));
fs.mkdirSync(out, { recursive: true });
const sample = {
  pinned: [
    { title: "Welcome to the AOE Experience Board", excerpt: "A short note about how to share what is working for your family, and how to be kind to each other here.", url: "https://aoe.ai/experience/00000000-0000-4000-8000-000000000001" },
    { title: "How we started unschooling (sample)", excerpt: "Sample text: our first month, what surprised us, and what we would do differently.", url: "https://aoe.ai/experience/00000000-0000-4000-8000-000000000002" },
  ],
  news: [{ title: "Sample news: a new home education rule is proposed", excerpt: "Sample text: what is proposed, who it affects, and what is still not known.", url: "https://aoe.ai/buzzora/00000000-0000-4000-8000-000000000003" }],
};
const key = Buffer.from("preview-only-key-not-a-secret-000");
const id = "00000000-0000-4000-8000-0000000000aa";
const links = { unsubscribe: `https://aoe.ai/digest?t=${makeDigestToken(key, "u", id)}`, parentOff: `https://aoe.ai/digest?t=${makeDigestToken(key, "p", id)}` };
for (const lang of ["en", "zh-CN", "zh-TW"]) {
  const table = JSON.parse(fs.readFileSync(path.join(root, "src/lib/i18n", `${lang}.json`), "utf8"));
  const t = (k, params) => (table[k] ?? k).replace(/\{(\w+)\}/g, (w, n) => (params && n in params ? String(params[n]) : w));
  const mail = renderDigest(t, sample, links, { name: "AOEhub", email: "info@aoe.name", site: "https://aoe.ai" });
  fs.writeFileSync(path.join(out, `weekly-email.${lang}.html`), mail.html);
  fs.writeFileSync(path.join(out, `weekly-email.${lang}.txt`), `Subject: ${mail.subject}\n\n${mail.text}\n`);
}
console.log(`Preview files written to ${out}`);
