import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { toZhTWPolicy, SLUGS } from "../policies/make-zh-tw.mjs";

// When a saved zh-TW policy file is missing, the live fallback must use the same
// Taiwan wording as scripts/policies/make-zh-tw.mjs. The test runs the real loader
// in a temporary copy of the project where the zh-TW files are removed, so the
// saved content/policies/*.zh-TW.md files are never touched.
const root = fileURLToPath(new URL("../..", import.meta.url));
const ALL = [...SLUGS, "about"];

function parse(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split("\n")) { const i = line.indexOf(":"); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { meta, body: (m ? m[2] : raw).trim() };
}

async function loaderIn(tmp) {
  const copy = (rel) => {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.cpSync(path.join(root, rel), path.join(tmp, rel), { recursive: true });
  };
  for (const rel of ["content/policies", "scripts/policies", "src/lib/i18n/en.json", "src/lib/i18n/zh-CN.json", "src/lib/i18n/zh-TW.json", "src/lib/policies/slugs.ts"]) copy(rel);
  fs.mkdirSync(path.join(tmp, "src/lib/policies"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "src/lib/policies/load.ts"), fs.readFileSync(path.join(root, "src/lib/policies/load.ts"), "utf8").replace('import "server-only";', "").replace('from "./slugs"', 'from "./slugs.ts"'));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(tmp, "node_modules"), "dir");
  const prev = process.cwd();
  process.chdir(tmp);
  try {
    return await import(pathToFileURL(path.join(tmp, "src/lib/policies/load.ts")).href);
  } finally {
    process.chdir(prev);
  }
}

test("missing zh-TW policy: the live fallback uses the same Taiwan wording as make-zh-tw.mjs", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "policy-fallback-"));
  try {
    const mod = await loaderIn(tmp);
    for (const slug of ALL) fs.rmSync(path.join(tmp, "content/policies", slug + ".zh-TW.md"), { force: true });
    const prev = process.cwd();
    process.chdir(tmp);
    try {
      for (const slug of ALL) {
        const doc = mod.loadPolicy(slug, "zh-TW");
        assert.ok(doc, slug);
        assert.equal(doc.converted, true, slug + " is the live fallback");
        const want = parse(toZhTWPolicy(fs.readFileSync(path.join(tmp, "content/policies", slug + ".zh-CN.md"), "utf8"), tmp));
        assert.equal(doc.title, want.meta.title, slug + " title");
        assert.equal(doc.body, want.body, slug + " body");
      }
    } finally {
      process.chdir(prev);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("saved zh-TW policy files are still served as they are when present", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "policy-saved-"));
  try {
    const mod = await loaderIn(tmp);
    const prev = process.cwd();
    process.chdir(tmp);
    try {
      for (const slug of ALL) {
        const doc = mod.loadPolicy(slug, "zh-TW");
        const saved = parse(fs.readFileSync(path.join(root, "content/policies", slug + ".zh-TW.md"), "utf8"));
        assert.equal(doc.converted, false, slug);
        assert.equal(doc.body, saved.body, slug);
      }
    } finally {
      process.chdir(prev);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
