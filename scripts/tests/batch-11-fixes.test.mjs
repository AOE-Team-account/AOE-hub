import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Item 1: Profile pages show user.name heading while posts/Buzzora show display name", () => {
  const profile = read("src/app/profile/page.tsx");
  const pubProfile = read("src/app/u/[userId]/page.tsx") + "\n" + read("src/components/profile/PublicProfileHeader.tsx");
  const buzzBoard = read("src/app/buzzora/BuzzoraBoardClient.tsx");
  const buzzDetail = read("src/app/buzzora/[postId]/page.tsx");

  assert.match(profile, />\{user\.name\}<\/p>/);
  assert.match(pubProfile, />\{user\.name\}<\/p>/);
  assert.match(buzzBoard, /!post\.isAi && post\.posterAvatar \? post\.posterAvatar\.name : "AOEhub"/);
  assert.match(buzzDetail, /!post\.isAi && post\.posterAvatar \? post\.posterAvatar\.name : "AOEhub"/);
});

test("Item 2 & 3: Media limits (4 images everywhere, 2 videos 5 min 50 MB, 1200x1200 & 1 MB)", () => {
  const mediaTs = read("src/lib/media.ts");
  assert.match(mediaTs, /fileImages:\s*4/);
  assert.match(mediaTs, /experienceImages:\s*4/);
  assert.match(mediaTs, /buzzoraImages:\s*4/);
  assert.match(mediaTs, /fileVideos:\s*2/);
  assert.match(mediaTs, /videoBytes:\s*50 \* 1024 \* 1024/);
  assert.match(mediaTs, /videoSeconds:\s*5 \* 60/);
  assert.match(mediaTs, /imageMaxDim:\s*1200/);
  assert.match(mediaTs, /imageMaxOutputBytes:\s*1024 \* 1024/);
});

test("Item 2: sharp resize preserves aspect ratio inside 1200x1200 and compresses under 1 MB", async () => {
  // 2400x1200 horizontal image -> should shrink proportionally to 1200x600 and <= 1 MB
  const widePng = await sharp({
    create: { width: 2400, height: 1200, channels: 3, background: { r: 60, g: 120, b: 200 } },
  }).png().toBuffer();

  const { data: wideOut, info: wideInfo } = await sharp(widePng)
    .rotate()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });

  assert.equal(wideInfo.width, 1200);
  assert.equal(wideInfo.height, 600);
  assert.ok(wideOut.length <= 1024 * 1024);

  // 800x1600 vertical image -> should shrink proportionally to 600x1200 without flattening
  const tallPng = await sharp({
    create: { width: 800, height: 1600, channels: 3, background: { r: 200, g: 100, b: 60 } },
  }).png().toBuffer();

  const { data: tallOut, info: tallInfo } = await sharp(tallPng)
    .rotate()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });

  assert.equal(tallInfo.width, 600);
  assert.equal(tallInfo.height, 1200);
  assert.ok(tallOut.length <= 1024 * 1024);
});

test("Item 2, 4, 5: MediaFlowContent, PostPreviewToggle, and responsive EditContentModal are wired", () => {
  const expNew = read("src/app/experience/new/page.tsx");
  const filesNew = read("src/app/files/new/page.tsx");
  const staffTools = read("src/components/buzzora/StaffTools.tsx");
  const editModal = read("src/components/ui/EditContentModal.tsx");
  const expDetail = read("src/app/experience/[postId]/page.tsx");
  const buzzDetail = read("src/app/buzzora/[postId]/page.tsx");
  const fileDetail = read("src/app/files/[fileId]/page.tsx");

  for (const src of [expNew, filesNew, staffTools, editModal]) {
    assert.match(src, /PostPreviewToggle/);
    assert.match(src, /PreviewPicker/);
  }
  for (const src of [expDetail, buzzDetail, fileDetail]) {
    assert.match(src, /MediaFlowContent/);
  }
  assert.match(editModal, /boxClass="edit-modal"/);
});

test("Item 6: 2-line TranslationNotice + visible Show original button on boards and pre-sign-in policies", () => {
  const translated = read("src/components/ui/Translated.tsx");
  const policyView = read("src/components/policy/PolicyView.tsx");
  const policyApi = read("src/app/api/policy-translate/route.ts");

  assert.match(translated, /translation-notice-2line/);
  assert.match(translated, /translate-toggle-btn/);
  assert.match(policyView, /translation-notice-2line/);
  assert.match(policyView, /translate-toggle-btn/);
  assert.doesNotMatch(policyView, /requireAuth()/);
  assert.doesNotMatch(policyApi, /sign_in_required/);
});

test("Item 7: Profile stats show posts & files on own and public profiles, FollowButton refreshes", () => {
  const profile = read("src/app/profile/page.tsx");
  const pubProfile = read("src/app/u/[userId]/page.tsx") + "\n" + read("src/components/profile/PublicProfileHeader.tsx");
  const followBtn = read("src/components/profile/FollowButton.tsx");

  assert.match(profile, /profile\.posts/);
  assert.match(pubProfile, /profile\.posts/);
  assert.match(pubProfile, /profile\.files/);
  assert.match(pubProfile, /force-dynamic/);
  assert.match(followBtn, /router\.refresh()/);
});

test("Item 8: Comment notification trigger (Migration 63), text mapping, and TopBar unread badge", () => {
  const mig63 = read("supabase/migrations/20261219_63_media_placement_comment_notifs_file_updates.sql");
  const notifText = read("src/lib/notifications/text.ts");
  const topBar = read("src/components/layout/TopBar.tsx");

  assert.match(mig63, /comments_notify_owner/);
  assert.match(mig63, /v_owner = new\.author_id/);
  assert.match(notifText, /case "new-comment":/);
  assert.match(topBar, /notif-badge/);
  assert.match(topBar, /markVisibleNotificationsRead/);
});

test("Item 9: Buzzora trusted fallback includes msn.com and board pages are force-dynamic", () => {
  const trusted = read("src/lib/buzzora/trusted.ts");
  assert.match(trusted, /"msn\.com"/);
  for (const rel of ["src/app/experience/page.tsx", "src/app/files/page.tsx", "src/app/buzzora/page.tsx"]) {
    assert.match(read(rel), /export const dynamic = "force-dynamic"/);
  }
});

test("Item 10 & 11: File replacement API & modal + files go through the shared storage router (Backblaze B2)", () => {
  const replaceApi = read("src/app/api/upload/replace/route.ts");
  const initApi = read("src/app/api/upload/init/route.ts");
  const filesNew = read("src/app/files/new/page.tsx");
  const fileDetail = read("src/app/files/[fileId]/page.tsx");
  const scannerRun = read("src/lib/scanner/run.ts");
  const mediaIdApi = read("src/app/api/media/[id]/route.ts");

  assert.match(replaceApi, /refuseCrossSite/);
  assert.match(replaceApi, /isBlockedFileName/);
  assert.match(replaceApi, /replaces_asset_id/);
  assert.match(mediaIdApi, /refuseCrossSite/);
  assert.match(scannerRun, /replaces_asset_id/);
  assert.match(fileDetail, /ReplaceFileButton/);
  assert.match(fileDetail, /file\.updates\.title/);
  assert.match(initApi, /routeFile/);
  assert.match(replaceApi, /routeFile/);
  assert.match(filesNew, /upload\.useLinkInstead/);
  assert.doesNotMatch(initApi + filesNew, /ia-consent-required|largeArchive/);
});
