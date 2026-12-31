import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("report sent: confirmation banner is wired outside the modal and announced politely", () => {
  const modal = read("src/components/layout/ReportModal.tsx");
  // Success path closes the modal AND raises the confirmation.
  assert.match(modal, /reset\(\);\s*closeReport\(\);\s*noteReportSent\(\);/);
  const ctx = read("src/contexts/ReportContext.tsx");
  assert.match(ctx, /noteReportSent: \(\) => setSentNotice/);
  const shell = read("src/components/layout/AppShell.tsx");
  assert.match(shell, /<ReportSentToast \/>/);
  const toast = read("src/components/layout/ReportSentToast.tsx");
  assert.match(toast, /role="status"/);
  assert.match(toast, /aria-live="polite"/);
  assert.match(toast, /t\("report\.sent"\)/);
  assert.match(toast, /VISIBLE_MS = 5000/);
  // Not rendered inside the modal, so closing the modal cannot hide it.
  assert.doesNotMatch(modal, /report-sent/);
});

test("report sent: text exists in English, Simplified and Traditional Chinese", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const table = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    assert.equal(typeof table["report.sent"], "string", lang);
    assert.ok(table["report.sent"].trim().length > 0, lang);
  }
  assert.equal(JSON.parse(read("src/lib/i18n/en.json"))["report.sent"], "Report sent — thank you!");
});

test("experience post: author sees local copies of just-posted pictures while the virus check runs", () => {
  const form = read("src/app/experience/new/page.tsx");
  // Copies are kept only after every upload succeeded, and before moving to the post page.
  assert.match(form, /picturesDone\.current = true;[\s\S]{0,400}await rememberJustPostedPreviews\(postId, previewImages\);/);
  assert.ok(form.indexOf("rememberJustPostedPreviews(postId") < form.indexOf("router.push("));
  const page = read("src/app/experience/[postId]/page.tsx");
  // Only the author gets the local copies; other readers still see only checked pictures.
  assert.match(page, /viewer\?\.id === post\.authorId && \(\s*<JustPostedPreviews/);
  assert.match(page, /<ScanWatcher active=\{pendingMedia\} \/>/);
  // The server still lists only clean media.
  assert.match(read("src/lib/data/media.ts"), /\.eq\("scan_status", "clean"\)/);
  const handoff = read("src/lib/media-handoff.ts");
  assert.match(handoff, /sessionStorage/);
  assert.match(handoff, /startsWith\("data:image\/"\)/);
});

test("/experience/new: live character counter is always visible with the real 20,000 limit", () => {
  const form = read("src/app/experience/new/page.tsx");
  assert.match(form, /<HtmlEditor labelledBy="xnew-story-label"[^\n]*maxChars=\{20000\}/);
  assert.match(read("src/app/api/experience/post/route.ts"), /prepareHtml\(b\.html, 20000\)/);
  const editor = read("src/components/ui/HtmlEditor.tsx");
  assert.match(editor, /\{maxChars \? \(\s*<p className="tiny muted wysi-count" aria-live="polite"/);
  assert.doesNotMatch(editor, /chars > maxChars \* 0\.8/);
});
