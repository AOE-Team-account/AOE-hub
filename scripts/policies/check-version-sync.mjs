#!/usr/bin/env node
// Check that the policy version and date agree across the markdown
// frontmatter, the terms_versions seed, an optional code constant, and
// the sign-up box text if it names a version. Contains no policy body text.
//
// Usage: node scripts/policies/check-version-sync.mjs [repoRoot]
// Exit 0 if they agree, 1 if they do not. Missing zh-TW files are allowed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SLUGS = ["terms", "privacy", "copyright"];
export const LANGS = ["en", "zh-CN", "zh-TW"];
const VERSION_TOKEN = /\b\d+\.\d+\b|\bdraft-\d+\b/gi;
const CONSTANT_FILE = ["src", "lib", "policies", "version.ts"];

function parseFrontmatter(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  if (m) {
    for (const line of m[1].split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return meta;
}

function seedVersions(sql) {
  const out = {};
  const block = /insert\s+into\s+public\.terms_versions\s*\([^;]*?\)\s*values([\s\S]*?)(?:on\s+conflict|;)/gi;
  let m;
  while ((m = block.exec(sql))) {
    const rows = [...m[1].matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'/g)];
    for (const r of rows) {
      const kind = r[1];
      const version = r[2];
      if (!out[kind]) out[kind] = new Set();
      out[kind].add(version);
    }
  }
  return out;
}

/** "December 6, 2026" or "2026年12月6日" to "2026-12-06"; null when it is neither. */
export function displayDateToIso(text) {
  const pad = (n) => String(n).padStart(2, "0");
  let m = text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = text.match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  if (m && months.includes(m[1])) return `${m[3]}-${pad(months.indexOf(m[1]) + 1)}-${pad(m[2])}`;
  return null;
}

function unionSeeds(dir, rx) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((n) => rx.test(n) && !n.startsWith("._"))) {
    for (const [kind, set] of Object.entries(seedVersions(fs.readFileSync(path.join(dir, f), "utf8")))) {
      out[kind] = new Set([...(out[kind] ?? []), ...set]);
    }
  }
  return out;
}

function readConstant(root) {
  const file = path.join(root, ...CONSTANT_FILE);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  const version = text.match(/export\s+const\s+POLICY_VERSION\s*=\s*["']([^"']+)["']/);
  const date = text.match(/export\s+const\s+POLICY_DATE\s*=\s*["']([^"']+)["']/);
  return { file: path.relative(root, file), version: version?.[1] ?? null, date: date?.[1] ?? null };
}

/** @param {string} root */
export function checkVersionSync(root) {
  const problems = [];
  const docs = [];

  for (const slug of SLUGS) {
    const found = [];
    for (const lang of LANGS) {
      const rel = path.join("content", "policies", `${slug}.${lang}.md`);
      const file = path.join(root, rel);
      if (!fs.existsSync(file)) {
        if (lang !== "zh-TW") problems.push(`missing ${rel}`);
        continue;
      }
      const meta = parseFrontmatter(fs.readFileSync(file, "utf8"));
      const version = meta.version ?? "";
      const updated = meta.effective || meta.updated || "";
      const status = meta.status ?? "";
      if (meta.effective && meta.updated && displayDateToIso(meta.updated) !== meta.effective) {
        problems.push(`${rel} date ${meta.updated} does not match effective ${meta.effective}`);
      }
      if (!version) problems.push(`${rel} has no version in the frontmatter`);
      if (!updated) problems.push(`${rel} has no updated date in the frontmatter`);
      if (/^\[.*\]$/.test(version) || /^\[.*\]$/.test(updated)) {
        problems.push(`${rel} still has a placeholder version or date`);
      }
      found.push({ slug, lang, rel, version, updated, status });
    }
    const versions = new Set(found.map((d) => d.version));
    const dates = new Set(found.map((d) => d.updated));
    if (versions.size > 1) problems.push(`${slug}: version differs across languages (${[...versions].join(", ")})`);
    if (dates.size > 1) problems.push(`${slug}: date differs across languages (${[...dates].join(", ")})`);
    docs.push(...found);
  }

  const allVersions = new Set(docs.map((d) => d.version).filter(Boolean));
  const allDates = new Set(docs.map((d) => d.updated).filter(Boolean));
  if (allVersions.size > 1) problems.push(`terms, privacy and copyright versions differ (${[...allVersions].join(", ")})`);
  if (allDates.size > 1) problems.push(`terms, privacy and copyright dates differ (${[...allDates].join(", ")})`);
  const expectedVersion = allVersions.size === 1 ? [...allVersions][0] : null;
  const expectedDate = allDates.size === 1 ? [...allDates][0] : null;

  const schemaRel = path.join("supabase", "schema.sql");
  const schemaPath = path.join(root, schemaRel);
  if (!fs.existsSync(schemaPath)) {
    problems.push(`missing ${schemaRel}`);
  } else {
    const seeds = seedVersions(fs.readFileSync(schemaPath, "utf8"));
    for (const kind of SLUGS) {
      const have = seeds[kind] ?? new Set();
      if (expectedVersion && !have.has(expectedVersion)) {
        problems.push(`${schemaRel} has no terms_versions row for ${kind} version ${expectedVersion} (found: ${[...have].join(", ") || "none"})`);
      }
    }
    for (const [where, rel, rx] of [["the parts files", path.join("supabase", "parts"), /\.sql$/], ["the migrations", path.join("supabase", "migrations"), /\.sql$/]]) {
      const dir = path.join(root, rel);
      if (!fs.existsSync(dir)) continue;
      const union = unionSeeds(dir, rx);
      for (const kind of SLUGS) {
        if (expectedVersion && !(union[kind] ?? new Set()).has(expectedVersion)) {
          problems.push(`${where} (${rel}) have no terms_versions row for ${kind} version ${expectedVersion}`);
        }
      }
    }
  }

  const constant = readConstant(root);
  if (constant) {
    if (expectedVersion && constant.version && constant.version !== expectedVersion) {
      problems.push(`${constant.file} POLICY_VERSION is ${constant.version}, but the markdown version is ${expectedVersion}`);
    }
    if (expectedDate && constant.date && constant.date !== expectedDate) {
      problems.push(`${constant.file} POLICY_DATE is ${constant.date}, but the markdown date is ${expectedDate}`);
    }
    if (!constant.version) problems.push(`${constant.file} has no POLICY_VERSION`);
  }

  for (const lang of LANGS) {
    const rel = path.join("src", "lib", "i18n", `${lang}.json`);
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      problems.push(`missing ${rel}`);
      continue;
    }
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    const text = typeof json["signup.agreeTerms"] === "string" ? json["signup.agreeTerms"] : "";
    if (!text) {
      problems.push(`${rel} has no signup.agreeTerms`);
      continue;
    }
    const tokens = [...text.matchAll(VERSION_TOKEN)].map((m) => m[0]);
    for (const token of tokens) {
      if (expectedVersion && token !== expectedVersion) {
        problems.push(`${rel} signup.agreeTerms names version ${token}, but the markdown version is ${expectedVersion}`);
      }
    }
  }

  return { ok: problems.length === 0, problems, expectedVersion, expectedDate };
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  const result = checkVersionSync(root);
  if (result.ok) {
    console.log(`ok: version ${result.expectedVersion} date ${result.expectedDate}`);
  } else {
    for (const p of result.problems) console.error(p);
    process.exitCode = 1;
  }
}
