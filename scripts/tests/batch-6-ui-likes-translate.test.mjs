import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("#1 Profile page: single Choose picture CTA, pill-accent buttons, profile.background.* labels, and background applied on /profile & /u/[userId]", () => {
  const profile = read("src/app/profile/page.tsx");
  const pubHeader = read("src/components/profile/PublicProfileHeader.tsx");
  const css = read("src/app/globals.css");

  assert.equal((profile.match(/\{picturePickerButton\}/g) || []).length, 1, "Choose new picture must not be duplicated");
  assert.ok(profile.includes('className="btn-pill-accent"'), "Picture/ring upload buttons use dark-green pill style");
  assert.ok(profile.includes("profile.background.${c}"), "Account background uses profile.background.* i18n keys");
  assert.ok(!profile.includes("profile.bg.${c}"), "Old broken profile.bg.* lookup removed");
  assert.ok(profile.includes("lookBackgroundStyle({ background })"), "/profile applies background to header card");
  assert.ok(pubHeader.includes("lookBackgroundStyle({ background: user.background })"), "/u/[userId] applies background to header card");
  assert.ok(css.includes(".btn-pill-accent") && css.includes(".profile-header-night"), "CSS includes pill-accent and night contrast rules");
});

test("#2 EditContentModal & /api/my-content/edit: matching fields, HTML_MAX headroom, and clear length errors (no cryptic Bad length.)", () => {
  const editRoute = read("src/app/api/my-content/edit/route.ts");
  const editModal = read("src/components/ui/EditContentModal.tsx");
  const sanitize = read("src/lib/html/sanitize.ts");

  assert.ok(!editRoute.includes('"Bad length."'), "Cryptic Bad length. removed");
  assert.ok(editRoute.includes("b.bodyHtml") && editRoute.includes("b.descriptionHtml"), "edit route accepts both html and bodyHtml/descriptionHtml");
  assert.ok(editModal.includes("text: text.trim(), html"), "EditContentModal sends text and html");
  assert.ok(sanitize.includes("export const HTML_MAX = 250_000"), "HTML_MAX raised to 250_000 for rich HTML posts");
  assert.ok(sanitize.includes("export function prepareHtmlDetailed"), "prepareHtmlDetailed provides exact length reason");
});

test("#3 Yellow Pinned box: author avatar and name link to /u/<authorId>", () => {
  const vv = read("src/components/boards/VerifiedVoices.tsx");
  assert.ok(vv.includes('href={`/u/${authorId}`}'), "Pinned author links to public profile");
});

test("#4 Likes: Migration 66 grants & trigger, /api/likes, DetailActionBar (Report left, Like right), and LikesCount beside Views", () => {
  const mig66 = read("supabase/migrations/20261220_66_likes_and_search_path.sql");
  const apiLikes = read("src/app/api/likes/route.ts");
  const actionBar = read("src/components/ui/DetailActionBar.tsx");
  const expDetail = read("src/app/experience/[postId]/page.tsx");
  const fileDetail = read("src/app/files/[fileId]/page.tsx");
  const buzzDetail = read("src/app/buzzora/[postId]/page.tsx");

  assert.ok(mig66.includes("grant select (likes_count) on public.experience_posts to anon, authenticated"), "experience_posts likes_count SELECT granted");
  assert.ok(mig66.includes("grant select (likes_count) on public.file_posts to anon, authenticated"), "file_posts likes_count SELECT granted");
  assert.ok(mig66.includes("set search_path = ''"), "sync_likes_count has SET search_path = ''");
  assert.ok(mig66.includes("alter function private.redirector_in(text) set search_path = ''"), "redirector_in search_path fixed");
  assert.ok(apiLikes.includes("refuseCrossSite") && apiLikes.includes("likes_count"), "/api/likes has CSRF guard and returns likesCount");
  assert.ok(actionBar.indexOf("ReportButton") < actionBar.indexOf("LikeButton"), "Report sits on left, Like sits on right");
  assert.ok(expDetail.includes("DetailActionBar") && expDetail.includes("LikesCount"), "Experience detail has DetailActionBar + LikesCount");
  assert.ok(fileDetail.includes("DetailActionBar") && fileDetail.includes("LikesCount"), "File detail has DetailActionBar + LikesCount");
  assert.ok(buzzDetail.includes("DetailActionBar") && buzzDetail.includes("LikesCount"), "Buzzora detail has DetailActionBar + LikesCount");
});

test("#5 & #10 Translation: custom_kind tags, comment body_html fallback, parallel/cached speedups, and secondaryField on TranslationNotice", () => {
  const content = read("src/lib/translate/content.ts");
  const client = read("src/lib/i18n/content-client.ts");
  const translated = read("src/components/ui/Translated.tsx");
  const expBoard = read("src/app/experience/ExperienceBoardClient.tsx");
  const fileDetail = read("src/app/files/[fileId]/page.tsx");

  assert.ok(content.includes('"custom_kind"'), "custom_kind included in experience-post translatable fields");
  assert.ok(content.includes("body_html"), "comment source loading falls back to body_html if body empty");
  assert.ok(content.includes("Promise.all([loadSources(viewer, reqs), loadCache(reqs, lang)])"), "loadSources and loadCache run in parallel");
  assert.ok(content.includes("const CONCURRENCY = Math.min(4, batches.length)"), "AI batches run in parallel");
  assert.ok(client.includes("sessionStorage") && client.includes("CHUNK_SIZE = 12"), "Client caches in sessionStorage and fetches parallel chunks");
  assert.ok(translated.includes("secondaryField?: string"), "TranslationNotice supports secondaryField");
  assert.ok(expBoard.includes('field="custom_kind"'), "Experience board translates customKind tags");
  assert.ok(fileDetail.includes('secondaryField={file.description.trim() ? "title" : undefined}'), "File detail TranslationNotice watches both description and title");
});

test("#6 & #11 /policy/contact CSP fix: Markdown linkifies emails inside bold/italic/code and mailto links via SafeEmailLink", () => {
  const md = read("src/components/policy/Markdown.tsx");
  assert.ok(md.includes("<strong key={key}>{linkifyPlain(m[2], key, 0)}</strong>"), "Emails inside **bold** render via SafeEmailLink");
  assert.ok(md.includes("const mailtoMatch = /^mailto:"), "mailto: markdown links render via SafeEmailLink");
});

test("#7 Async image scan + parallel preview uploads + non-racing redirects on /experience/new and /files/new", () => {
  const mediaRoute = read("src/app/api/media/route.ts");
  const mediaClient = read("src/lib/media-client.ts");
  const expNew = read("src/app/experience/new/page.tsx");
  const filesNew = read("src/app/files/new/page.tsx");

  assert.ok(mediaRoute.includes("const useAsyncScan = isVideo || (isScannerConfigured && isStagingConfigured)"), "Images use async ClamAV background scan like videos");
  assert.ok(mediaRoute.includes("after(() => runPreviewScan(row.id)"), "Background runPreviewScan scheduled");
  assert.ok(mediaClient.includes("const concurrency = Math.min(3, items.length)"), "Preview uploads run in parallel");
  assert.ok(!expNew.includes('router.push("/experience");\n    router.refresh()'), "/experience/new does not race router.refresh() after push");
  assert.ok(expNew.includes('router.push(`/experience/${created.id}`)'), "/experience/new redirects to created post");
  assert.ok(!filesNew.includes('router.push(`/files/${data.postId}`);\n      router.refresh()'), "/files/new does not race router.refresh() after push");
});

test("#8 Replace-file: UploadInstruction shape, scanner-valid finalKey, native label file picker, and orphan cleanup", () => {
  const replaceRoute = read("src/app/api/upload/replace/route.ts");
  const replaceModal = read("src/components/files/ReplaceFileModal.tsx");

  assert.ok(replaceRoute.includes("const finalKey = `${postId}/${newAssetId}-${safeName}`"), "finalKey matches scanner FINAL_KEY regex");
  assert.ok(replaceRoute.includes("upload: { assetId: newAssetId, label, size, type: mimeType, upload: instruction }"), "replace route returns full UploadInstruction shape");
  assert.ok(replaceRoute.includes("export async function DELETE"), "replace route supports cleaning up failed uploads");
  assert.ok(replaceModal.includes('htmlFor={`${prefix}-file`}'), "ReplaceFileForm uses native label htmlFor for file picker");
  assert.ok(replaceModal.includes("cleanupOrphan"), "ReplaceFileForm cleans up orphan uploading asset on failure");
});

test("#9 /api/upload/abort checks upload_status = 'uploading' (matching Migration 62)", () => {
  const abortRoute = read("src/app/api/upload/abort/route.ts");
  assert.ok(abortRoute.includes('post.upload_status !== "uploading"'), "Checks uploading status");
  assert.ok(abortRoute.includes('.eq("upload_status", "uploading")'), "Deletes uploading status");
  assert.ok(!abortRoute.includes('"pending"'), "No stale pending status check");
});

test("#12 Warning rollover math (10 green=1 yellow, 5 yellow=1 red) + first crossing only + Watchers exclude user reports", async () => {
  const warnCounts = read("src/lib/moderation/warning-counts.ts");
  const warnRoute = read("src/app/api/moderation/warn/route.ts");
  const unres = read("src/lib/moderation/unresolved-reports-email.ts");

  assert.ok(warnCounts.includes("Math.floor(green / 10)") && warnCounts.includes("Math.floor(yellow / 5)"), "Matches DB 10 green=1 yellow, 5 yellow=1 red");
  assert.ok(warnRoute.includes("redBefore < 5 && red >= 5"), "Creator 5-red email sent only on first crossing");
  assert.ok(unres.includes('if (role === "watcher")') && unres.includes('r.target_type !== "user"'), "Watchers excluded from account (user) reports in daily digest");
});
