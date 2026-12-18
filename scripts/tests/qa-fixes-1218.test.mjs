import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const rd = (rel) => readFileSync(path.join(root, rel), "utf8");

test("1: file detail page never throws on an odd link address and tolerates missing fields", () => {
  const page = rd("src/app/files/[fileId]/page.tsx");
  assert.doesNotMatch(page, /new URL\(asset\.linkUrl\)\.hostname/, "raw new URL(...).hostname throws on a bad address and crashes the page");
  assert.match(page, /function hostOf\(url: string\)/);
  assert.match(page, /assets: found\.assets \?\? \[\]/);
  assert.match(page, /description: found\.description \?\? ""/);
});

test("2: .txt and other files without a preview picture show a document icon, never a broken image", () => {
  const thumb = rd("src/components/files/FileThumb.tsx");
  assert.match(thumb, /onError=\{\(\) => setBroken\(true\)\}/, "a preview picture that fails to load falls back to the icon");
  assert.match(thumb, /M14 3H7a2 2 0 0 0-2 2v14/, "document icon");
  assert.doesNotMatch(thumb, /files\.previewLabel/);
  const board = rd("src/app/files/FileBoardClient.tsx");
  assert.match(board, /<FileThumb file=\{file\} \/>/);
  assert.doesNotMatch(board, /<img/);
  const detail = rd("src/app/files/[fileId]/page.tsx");
  assert.match(detail, /<FileThumb file=\{file\} large \/>/);
  const gallery = rd("src/components/ui/MediaGallery.tsx");
  assert.match(gallery, /onError=\{\(\) => setBroken\(true\)\}/);
});

test("3: saving a comment edit reads the editor's current content", () => {
  const disc = rd("src/components/discussion/Discussion.tsx");
  assert.match(disc, /apiRef=\{editorApi\}/);
  assert.match(disc, /editorApi\.current\.getHtml\(\)/);
  assert.match(disc, /JSON\.stringify\(\{ html: liveHtml \}\)/);
  const editor = rd("src/components/ui/HtmlEditor.tsx");
  assert.match(editor, /apiRef\.current = \{/);
  assert.match(editor, /getHtml: \(\) =>/);
});

test("4: description labels name the editor, not the toolbar dropdown", () => {
  const editor = rd("src/components/ui/HtmlEditor.tsx");
  assert.match(editor, /"aria-labelledby": labelledBy/);
  const modal = rd("src/components/ui/EditContentModal.tsx");
  assert.match(modal, /id="edit-text-label"/);
  assert.match(modal, /labelledBy="edit-text-label"/);
  assert.doesNotMatch(modal, /htmlFor="edit-text"/, "a label for= cannot name a contenteditable div");
  const upload = rd("src/app/files/new/page.tsx");
  assert.match(upload, /id="file-description-label"/);
  assert.match(upload, /labelledBy="file-description-label"/);
});

test("5: phone AI button spacing, search button label, whole-list bullet toggle, confirmation link redirect", () => {
  const css = rd("src/app/globals.css");
  assert.match(css, /@media \(max-width: 480px\)[\s\S]*main\.page-body \{ padding-bottom: 72px; \}/);
  const top = rd("src/components/layout/TopBar.tsx");
  assert.match(top, /className="search-icon-btn"[\s\S]*aria-label=\{t\("nav\.search"\)\}/);
  const editor = rd("src/components/ui/HtmlEditor.tsx");
  assert.match(editor, /function toggleList\(kind: "bulletList" \| "orderedList"\)/);
  assert.match(editor, /toggleList\("bulletList"\)/);
  const confirm = rd("src/app/auth/confirm/route.ts");
  assert.match(confirm, /isRecovery \? "\/forgot-password" : "\/login"/);
  const login = rd("src/app/login/page.tsx");
  assert.match(login, /login\.confirmExpired/);
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const table = JSON.parse(rd(`src/lib/i18n/${lang}.json`));
    for (const key of ["login.confirmExpired", "nav.search", "files.docLabel"]) assert.ok(table[key], `${lang} ${key}`);
  }
});

test("6: migration 60 fixes the search_path of private.shortener_in", () => {
  const mig = rd("supabase/migrations/20261218_60_shortener_search_path.sql");
  assert.match(mig, /alter function private\.shortener_in\(text\) set search_path = '';/);
  const schema = rd("supabase/schema.sql");
  assert.match(schema, /function private\.shortener_in\(p_text text\)\nreturns text\nlanguage plpgsql\nimmutable\nset search_path = ''/);
  assert.match(rd("supabase/parts/schema-part-4-of-4.sql"), /set search_path = ''/);
});
