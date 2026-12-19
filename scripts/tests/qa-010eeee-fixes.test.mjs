import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Migration 64 grants SELECT(upload_status) on file_posts and audits partial-select tables", () => {
  const sql = readSrc("supabase/migrations/20261219_64_qa_grants_links_and_notifs.sql");
  assert.match(sql, /grant select \(upload_status, description_html, description_format\) on public\.file_posts to anon, authenticated/i);
  assert.match(sql, /grant select \(custom_kind, body_html, body_format\) on public\.experience_posts to anon, authenticated/i);
  assert.match(sql, /grant select \(avatar_ring_path\) on public\.profiles to anon, authenticated/i);
  assert.match(sql, /grant select \(body_html, body_format, updated_at\) on public\.comments to anon, authenticated/i);
});

test("Migration 64 blocks open-redirectors, restores Buzzora sources & custom_kind, checks file_post_updates, and dedupes comment+reply notifs", () => {
  const sql = readSrc("supabase/migrations/20261219_64_qa_grants_links_and_notifs.sql");
  assert.match(sql, /create or replace function private\.redirector_in/i);
  assert.ok(sql.includes("'google.com/url'"));
  assert.ok(sql.includes("'l.facebook.com'"));
  assert.ok(sql.includes("'youtube.com/redirect'"));
  assert.ok(sql.includes("when 'experience_posts' then array['title', 'body', 'body_html', 'link_url', 'sources', 'custom_kind']"));
  assert.ok(sql.includes("when 'file_post_updates' then array['note']"));
  assert.match(sql, /create trigger file_post_updates_refuse_blocked_links/i);
  assert.match(sql, /if v_parent_comment_author = v_owner then\s+return new;/i);
});

test("TypeScript link safety blocks open-redirect wrappers while allowing normal Google/YouTube URLs", () => {
  const safety = readSrc("src/lib/links/safety.ts");
  assert.match(safety, /isOpenRedirectUrl/);
  assert.ok(safety.includes('["google.com", "/url"]'));
  assert.ok(safety.includes('["youtube.com", "/redirect"]'));
  assert.ok(safety.includes('"l.facebook.com"'));
  assert.ok(safety.includes('reason: "redirector_blocked"'));

  const replaceApi = readSrc("src/app/api/upload/replace/route.ts");
  const completeApi = readSrc("src/app/api/upload/complete/route.ts");
  assert.match(replaceApi, /checkLinkSafety\(note\)/);
  assert.match(replaceApi, /blocked_link_check/);
  assert.match(completeApi, /checkLinkSafety\(updateNote\)/);
  assert.match(completeApi, /blocked_link_check/);
});

test("Header search routes to /search?q=... and /search queries both Experience posts and Files", () => {
  const topBar = readSrc("src/components/layout/TopBar.tsx");
  assert.ok(topBar.includes('router.push("/search?q="'));
  assert.ok(!topBar.includes('router.push("/files?q="'));

  const searchPage = readSrc("src/app/search/page.tsx");
  assert.ok(searchPage.includes('export const dynamic = "force-dynamic"'));
  assert.ok(searchPage.includes("listExperiencePosts()"));
  assert.ok(searchPage.includes("listFilePosts()"));
  assert.ok(searchPage.includes("!p.isAi"));
});

test("Policy pages include English original for non-English docs and render 2-line notice + Show original button", () => {
  const load = readSrc("src/lib/policies/load.ts");
  assert.ok(load.includes("original?: { title: string; body: string }"));
  const view = readSrc("src/components/policy/PolicyView.tsx");
  assert.ok(view.includes("hasBuiltInNonEnglish"));
  assert.ok(view.includes("translation-notice-2line"));
  assert.ok(view.includes("translate-toggle-btn"));
  assert.ok(view.includes("translate.showOriginal"));
});

test("File detail page renders 2-line TranslationNotice fallback and LocalDate for createdAt", () => {
  const fileDetail = readSrc("src/app/files/[fileId]/page.tsx");
  assert.match(fileDetail, /<TranslationNotice[^>]+type="file"/);
  assert.ok(fileDetail.includes("<LocalDate iso={file.createdAt} />"));
  const translated = readSrc("src/components/ui/Translated.tsx");
  assert.ok(translated.includes("translation-notice-2line"));
});

test("PostPreviewToggle renders attached local & existing videos inside Computer/Phone preview", () => {
  const preview = readSrc("src/components/ui/PostPreviewToggle.tsx");
  assert.ok(preview.includes("selectedVideos = []"));
  assert.ok(preview.includes("localVideoUrls"));
  assert.ok(preview.includes("<video"));
  const filesNew = readSrc("src/app/files/new/page.tsx");
  assert.ok(filesNew.includes("selectedVideos={previewVideos}"));
});

test("Follow button & profile avatar/ring update client state immediately without reload + updated displayName helper text", () => {
  const follow = readSrc("src/components/profile/FollowButton.tsx");
  assert.ok(follow.includes("onFollowChange?.(next)"));
  assert.ok(follow.includes("patchUser"));
  const pubHeader = readSrc("src/components/profile/PublicProfileHeader.tsx");
  assert.ok(pubHeader.includes("setFollowers"));
  const prof = readSrc("src/app/profile/page.tsx");
  assert.ok(prof.includes("patchUser({ avatarV:"));
  assert.ok(prof.includes("patchUser({ avatarRingV:"));

  const en = JSON.parse(readSrc("src/lib/i18n/en.json"));
  assert.match(en["profile.displayNameHelp"], /profile page/i);
  assert.match(en["profile.displayNameHelp"], /posts, files, comments, and Buzzora/i);
});
