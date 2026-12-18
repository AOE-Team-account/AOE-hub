import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("Step 2B: viewer theme & font apply site-wide and reset on sign-out", () => {
  const themeCtx = read("src/contexts/ThemeContext.tsx");
  assert.match(themeCtx, /fontChoice/);
  assert.match(themeCtx, /setFontChoice/);
  assert.match(themeCtx, /resetTheme/);
  assert.match(themeCtx, /--font-body/);
  assert.match(themeCtx, /--font-heading/);

  const authCtx = read("src/contexts/AuthContext.tsx");
  assert.match(authCtx, /resetTheme\(\)/);
  assert.match(authCtx, /SIGNED_OUT/);

  const settings = read("src/app/settings/page.tsx");
  assert.match(settings, /settings\.font/);
  assert.match(settings, /setFontChoice/);

  const noAuthorLook = [
    "src/app/experience/ExperienceBoardClient.tsx",
    "src/app/files/FileBoardClient.tsx",
    "src/app/experience/[postId]/page.tsx",
    "src/app/files/[fileId]/page.tsx",
    "src/app/profile/page.tsx",
    "src/app/u/[userId]/page.tsx",
  ];
  for (const f of noAuthorLook) {
    const src = read(f);
    assert.doesNotMatch(src, /lookStyle\(/, f + " should not call lookStyle");
    assert.doesNotMatch(src, /lookBackgroundStyle\(/, f + " should not call lookBackgroundStyle");
  }
});

test("Step 2C: separate optional Title field on experience posts (new, edit, detail)", () => {
  const expNew = read("src/app/experience/new/page.tsx");
  assert.match(expNew, /id="exp-title"/);
  assert.match(expNew, /xnew\.postTitle/);

  const expApi = read("src/app/api/experience/post/route.ts");
  assert.match(expApi, /rawTitle\.length > 300/);
  assert.match(expApi, /title: rawTitle/);

  const editModal = read("src/components/ui/EditContentModal.tsx");
  assert.match(editModal, /id="edit-title"/);
  assert.match(editModal, /xnew\.postTitle/);

  const editApi = read("src/app/api/my-content/edit/route.ts");
  assert.match(editApi, /postTitle/);
  assert.match(editApi, /title: postTitle \|\| null/);

  const expDetail = read("src/app/experience/[postId]/page.tsx");
  assert.match(expDetail, /\{post\.title && <Translated type="experience-post"/);
  assert.doesNotMatch(expDetail, /post\.linkUrl && post\.title/);
});

test("Step 2C & 2D: comment translation with wrapBody + rich HTML comments & editing", () => {
  const translated = read("src/components/ui/Translated.tsx");
  assert.match(translated, /wrapBody\?:/);

  const discussion = read("src/components/discussion/Discussion.tsx");
  assert.doesNotMatch(discussion, /<textarea\b/, "Discussion should use HtmlEditor, not raw textarea");
  assert.match(discussion, /<HtmlEditor/);
  assert.match(discussion, /fetch\("\/api\/comments"/);
  assert.match(discussion, /\/api\/comments\/\$\{comment\.id\}/);
  assert.match(discussion, /type="comment"/);
  assert.match(discussion, /html=\{comment\.bodyHtml\}/);
  assert.match(discussion, /html=\{reply\.bodyHtml\}/);
  assert.match(discussion, /wrapBody=\{\(node\) => <CommentBody>\{node\}<\/CommentBody>\}/);

  const menu = read("src/components/discussion/CommentMenu.tsx");
  assert.match(menu, /discussion\.edit/);
  assert.match(menu, /onEdit/);

  const commentsData = read("src/lib/data/comments.ts");
  assert.match(commentsData, /cleanHtml\(row\.body_html\)/);

  const css = read("src/app/globals.css");
  assert.match(css, /\.comment-clamp\s*\{\s*max-height:/);
});

test("Step 2D: Word/Pages-style HtmlEditor polish, paste cleanup, and comment API routes", () => {
  const editor = read("src/components/ui/HtmlEditor.tsx");
  assert.match(editor, /lastEmittedRef/);
  assert.match(editor, /editor\.clearFormat/);
  assert.match(editor, /unsetAllMarks\(\)\.clearNodes\(\)/);
  assert.match(editor, /wysi-sep/);

  const paste = read("src/lib/html/paste.ts");
  assert.match(paste, /<xml/);
  assert.match(paste, /Mso/);
  assert.match(paste, /Apple-interchange-newline/);

  const postRoute = read("src/app/api/comments/route.ts");
  assert.match(postRoute, /prepareHtml\(b\.html, 5000\)/);
  assert.match(postRoute, /body_format: "html"/);

  const patchRoute = read("src/app/api/comments/[id]/route.ts");
  assert.match(patchRoute, /prepareHtml\(b\.html, 5000\)/);
  assert.match(patchRoute, /auto_checks/);
});

test("Migration 57: rich comments & edit RLS + server-only HTML guard + blocked links", () => {
  const mig = read("supabase/migrations/20261218_57_rich_comments_and_edit.sql");
  assert.match(mig, /add column if not exists body_html text/i);
  assert.match(mig, /add column if not exists body_format text not null default 'markdown'/i);
  assert.match(mig, /add column if not exists updated_at timestamptz/i);
  assert.match(mig, /create policy "authors can edit own comments" on public\.comments/i);
  assert.match(mig, /private\.can_participate\(auth\.uid\(\)\)/i);
  assert.match(mig, /comments_html_only_from_server/i);
  assert.match(mig, /when 'comments' then array\['body', 'body_html'\]/i);
});

test("i18n: all new keys exist in en, zh-CN, and zh-TW", () => {
  const keys = [
    "settings.font",
    "settings.fontHint",
    "xnew.postTitle",
    "xnew.postTitlePh",
    "discussion.edit",
    "discussion.edited",
    "editor.clearFormat",
  ];
  for (const loc of ["en", "zh-CN", "zh-TW"]) {
    const obj = JSON.parse(read("src/lib/i18n/" + loc + ".json"));
    for (const k of keys) {
      assert.ok(typeof obj[k] === "string" && obj[k].length > 0, "Missing " + k + " in " + loc + ".json");
    }
  }
});
