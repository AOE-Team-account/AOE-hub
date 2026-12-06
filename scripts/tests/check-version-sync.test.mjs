import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkVersionSync, SLUGS, LANGS } from "../policies/check-version-sync.mjs";

function md({ version = "1.0", updated = "2026-12-06", status = "final" } = {}) {
  return `---\ntitle: Sample\nversion: ${version}\nupdated: ${updated}\nstatus: ${status}\n---\n\nSample body.\n`;
}

function seedSql(versions) {
  const rows = Object.entries(versions).map(([kind, version]) =>
    `  ('${kind}', '${version}', 'hub', 'placeholder')`
  ).join(",\n");
  return `insert into public.terms_versions (kind, version, scope, summary) values\n${rows}\non conflict (kind, version) do nothing;\n`;
}

function writeTree(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "policy-sync-"));
  const write = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const version = overrides.version ?? "1.0";
  const updated = overrides.updated ?? "2026-12-06";
  for (const slug of SLUGS) {
    for (const lang of ["en", "zh-CN"]) {
      const key = `${slug}.${lang}`;
      write(`content/policies/${slug}.${lang}.md`, overrides[key] ?? md({ version, updated }));
    }
    if (overrides.withTw) {
      write(`content/policies/${slug}.zh-TW.md`, overrides[`${slug}.zh-TW`] ?? md({ version, updated }));
    }
  }
  const seeds = overrides.seeds ?? { terms: version, privacy: version, copyright: version };
  write("supabase/schema.sql", seedSql(seeds));
  write("supabase/parts/schema-part-1-of-4.sql", seedSql(seeds));
  write("supabase/parts/schema-part-3-of-4.sql", seedSql({ privacy: seeds.privacy, copyright: seeds.copyright }));
  const agree = overrides.agreeTerms ?? "I agree to the <t>Terms</t> and the <y>Copyright Policy</y>.";
  for (const lang of LANGS) {
    write(`src/lib/i18n/${lang}.json`, JSON.stringify({ "signup.agreeTerms": agree }));
  }
  if (overrides.constant) {
    write("src/lib/policies/version.ts", overrides.constant);
  }
  return root;
}

test("a matching fixture passes, including a missing zh-TW file", () => {
  const root = writeTree();
  const result = checkVersionSync(root);
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.expectedVersion, "1.0");
  assert.equal(result.expectedDate, "2026-12-06");
});

test("a language with a different version is reported", () => {
  const root = writeTree({ "terms.zh-CN": md({ version: "0.9", updated: "2026-12-06" }) });
  const result = checkVersionSync(root);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes("terms") && p.includes("version")));
});

test("a seed missing the markdown version is reported", () => {
  const root = writeTree({ seeds: { terms: "draft-1", privacy: "draft-1", copyright: "draft-1" } });
  const result = checkVersionSync(root);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes("schema.sql") && p.includes("1.0")));
});

test("a code constant that does not match is reported", () => {
  const root = writeTree({
    constant: 'export const POLICY_VERSION = "0.9";\nexport const POLICY_DATE = "2026-12-06";\n',
  });
  const result = checkVersionSync(root);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes("POLICY_VERSION")));
});

test("sign-up text that names a different version is reported", () => {
  const root = writeTree({ agreeTerms: "I agree to version 0.9 of the Terms." });
  const result = checkVersionSync(root);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes("signup.agreeTerms") && p.includes("0.9")));
});
