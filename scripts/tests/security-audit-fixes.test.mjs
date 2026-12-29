import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// 1. /api/reports insert-without-select + server-side error logging
test("reports route inserts with server-generated UUID and no .select()", () => {
  const src = read("src/app/api/reports/route.ts");
  assert.match(src, /randomUUID\(\)/, "must generate report UUID server-side");
  assert.match(src, /id:\s*reportId/, "must pass explicit id on insert");
  assert.doesNotMatch(src, /\.select\(["']id["']\)/, "must NOT call .select('id') which fails regular-user RLS");
  assert.match(src, /console\.error\("Report insert failed:"/, "must log unexpected Postgres error server-side");
});

// 2. Migration 68 locks table-level UPDATE grants & grants reports INSERT (id)
test("Migration 68 revokes table-level UPDATE on file_posts, experience_posts, comments and grants reports INSERT (id)", () => {
  const sql = read("supabase/migrations/20261220_68_lock_update_grants.sql");
  assert.match(sql, /revoke update on public\.file_posts from anon, authenticated;/i);
  assert.match(sql, /revoke update on public\.experience_posts from anon, authenticated;/i);
  assert.match(sql, /revoke update on public\.comments from anon, authenticated;/i);
  assert.match(sql, /grant insert \(id\) on public\.reports to authenticated;/i);
  assert.doesNotMatch(sql, /grant update \([^)]*(likes_count|views|upload_status|deleted_at|body_html|description_html)/i);
});

// 3. BLOCKED_EXTENSIONS includes .svg, .html, .htm, .xhtml, .mjs, .cjs, .sh + double extensions
test("upload-rules blocks .svg, .html, .htm, .xhtml, .mjs, .cjs, .sh and double extensions", async () => {
  const mod = await import(path.join(root, "src/lib/upload-rules.ts"));
  for (const bad of [
    "sample.svg", "page.html", "index.htm", "doc.xhtml", "mod.mjs", "run.cjs",
    "install.sh", "double.exe.txt", "icon.svg.png", "sneaky.HTML.pdf",
  ]) {
    assert.equal(mod.isBlockedFileName(bad), true, `expected ${bad} to be blocked`);
  }
  for (const good of ["lesson.pdf", "notes.docx", "sheet.xlsx", "slides.pptx", "archive.zip", "readme.txt", "photo.png"]) {
    assert.equal(mod.isBlockedFileName(good), false, `expected ${good} to be allowed`);
  }
});

// 4. Magic-bytes check rejects disguised executables, scripts, SVG/HTML without false positives
test("file-magic rejects ELF, PE/MZ, Mach-O, shebang scripts, SVG/HTML and allows normal docs", async () => {
  const { inspectDangerousMagicBytes } = await import(path.join(root, "src/lib/file-magic.ts"));
  const enc = (s) => new TextEncoder().encode(s);

  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])).ok, false, "ELF rejected");
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])).ok, false, "PE/MZ rejected");
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00])).ok, false, "Mach-O rejected");
  assert.equal(inspectDangerousMagicBytes(enc("#!/bin/sh\necho hi")).ok, false, "shebang rejected");
  assert.equal(inspectDangerousMagicBytes(enc("  <!DOCTYPE html><html><body>x</body></html>")).ok, false, "HTML rejected");
  assert.equal(inspectDangerousMagicBytes(enc("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>")).ok, false, "SVG rejected");
  assert.equal(inspectDangerousMagicBytes(enc("<?xml version='1.0'?><svg></svg>")).ok, false, "XML+SVG rejected");

  assert.equal(inspectDangerousMagicBytes(enc("%PDF-1.7\n1 0 obj")).ok, true, "PDF allowed");
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])).ok, true, "ZIP/DOCX/XLSX/PPTX allowed");
  assert.equal(inspectDangerousMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).ok, true, "PNG allowed");
  assert.equal(inspectDangerousMagicBytes(enc("Hello world! Plain study notes.")).ok, true, "Plain text allowed");
  assert.equal(inspectDangerousMagicBytes(enc("MZ is my initials in plain text.")).ok, true, "Plain text starting with MZ allowed");
});

// 5. MP4 duration parser (v0 and v1 mvhd) + server enforcement in api/media
function buildSyntheticMp4({ version, timescale, duration }) {
  const mvhdPayloadSize = version === 0 ? 20 : 32;
  const mvhdSize = 8 + mvhdPayloadSize;
  const moovSize = 8 + mvhdSize;
  const ftypSize = 16;
  const buf = new Uint8Array(ftypSize + moovSize);
  const view = new DataView(buf.buffer);
  const putStr = (off, s) => { for (let i = 0; i < 4; i++) buf[off + i] = s.charCodeAt(i); };
  view.setUint32(0, ftypSize); putStr(4, "ftyp"); putStr(8, "isom");
  view.setUint32(ftypSize, moovSize); putStr(ftypSize + 4, "moov");
  const mvhdOff = ftypSize + 8;
  view.setUint32(mvhdOff, mvhdSize); putStr(mvhdOff + 4, "mvhd");
  buf[mvhdOff + 8] = version;
  if (version === 0) {
    view.setUint32(mvhdOff + 8 + 12, timescale);
    view.setUint32(mvhdOff + 8 + 16, duration);
  } else {
    view.setUint32(mvhdOff + 8 + 20, timescale);
    view.setUint32(mvhdOff + 8 + 24, Math.floor(duration / 0x100000000));
    view.setUint32(mvhdOff + 8 + 28, duration >>> 0);
  }
  return buf;
}

test("video-duration parses MP4 v0 & v1 durations and api/media rejects > 5 min", async () => {
  const { parseMp4DurationSeconds } = await import(path.join(root, "src/lib/video-duration.ts"));
  assert.equal(parseMp4DurationSeconds(buildSyntheticMp4({ version: 0, timescale: 1000, duration: 180_000 })), 180);
  assert.equal(parseMp4DurationSeconds(buildSyntheticMp4({ version: 0, timescale: 1000, duration: 360_000 })), 360);
  assert.equal(parseMp4DurationSeconds(buildSyntheticMp4({ version: 1, timescale: 600, duration: 600 * 420 })), 420);
  assert.equal(parseMp4DurationSeconds(new TextEncoder().encode("not an mp4")), null);
  const mediaSrc = read("src/app/api/media/route.ts");
  assert.match(mediaSrc, /parseMp4DurationSeconds\(buffer\)/);
  assert.match(mediaSrc, /video-too-long/);
});

// 6. /api/follow rate limit
test("follow route enforces shared rate limit on POST and DELETE", () => {
  const src = read("src/app/api/follow/route.ts");
  assert.match(src, /rateLimitedShared\(`follow:\$\{user\.id\}`/);
  assert.match(src, /status:\s*429/);
});

// 7. HtmlEditor aria-live="polite"
test("HtmlEditor char counter has aria-live=polite", () => {
  const src = read("src/components/ui/HtmlEditor.tsx");
  assert.match(src, /aria-live="polite"[^\n]*\{chars\} \/ \{maxChars\}/);
});

// 8. ReplaceFileModal uses button ref click, useId, and immediate blocked-extension check
test("ReplaceFileModal wires Choose file button to inputRef.current.click() and checks blocked extensions", () => {
  const src = read("src/components/files/ReplaceFileModal.tsx");
  assert.match(src, /useId\(\)/);
  assert.match(src, /onClick=\{\(\) => inputRef\.current\?\.click\(\)\}/);
  assert.match(src, /pickedFileProblem\(picked/);
  assert.match(read("src/lib/files/upload-messages.ts"), /isBlockedFileName\(file\.name\)/);
});

// 9. Delete route & clients handle 404 / double-click / post-delete verification cleanly
test("delete route and clients guard against duplicate clicks and false failures", () => {
  const routeSrc = read("src/app/api/my-content/delete/route.ts");
  assert.match(routeSrc, /status:\s*404/, "missing/already-deleted item returns 404");
  assert.match(routeSrc, /if \(!stillThere\)/, "verifies row absence after transient error");
  assert.match(routeSrc, /deleteStaged/);
  const menuSrc = read("src/components/ui/ItemMenu.tsx");
  assert.match(menuSrc, /if \(deleting\) return;/);
  assert.match(menuSrc, /res\.status !== 404/);
  const profileSrc = read("src/app/profile/page.tsx");
  assert.match(profileSrc, /if \(deletingId === id\) return;/);
  assert.match(profileSrc, /res\.status !== 404/);
});

// 10. New post & file forms show disabled-button hints and immediate file-type warnings
test("new experience and file forms include missing-field hints and immediate blocked-file warnings", () => {
  const expSrc = read("src/app/experience/new/page.tsx");
  assert.match(expSrc, /xnew\.missingPrefix/);
  assert.match(expSrc, /finally\s*\{\s*setSubmitting\(false\)/);
  const fileSrc = read("src/app/files/new/page.tsx");
  assert.match(fileSrc, /pickedFileProblem\(picked/);
  assert.match(read("src/lib/files/upload-messages.ts"), /isBlockedFileName\(file\.name\)/);
  assert.match(fileSrc, /upload\.missingPrefix/);
});
