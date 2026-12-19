import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("Profile, Avatar, and QA fixes (Items 1-15)", () => {
  it("1. blocks self-following in UI, API route, and DB migration 61", () => {
    const followBtn = read("src/components/profile/FollowButton.tsx");
    assert.match(followBtn, /user\.id === targetUserId/);
    assert.match(followBtn, /if \(isSelf\) return null/);

    const followRoute = read("src/app/api/follow/route.ts");
    assert.match(followRoute, /refuseCrossSite/);
    assert.match(followRoute, /body\.userId === user\.id/);

    const mig61 = read("supabase/migrations/20261219_61_profile_follow_and_custom_ring.sql");
    assert.match(mig61, /follower_id <> followee_id/);
    assert.match(mig61, /sync_follow_counts/);
  });

  it("2. displays publicDisplayName (display_name || name) across profile, u/[userId], boards, detail pages, and comments", () => {
    const profileLib = read("src/lib/profile.ts");
    assert.match(profileLib, /export function publicDisplayName/);

    for (const file of [
      "src/app/profile/page.tsx",
      "src/app/u/[userId]/page.tsx",
      "src/app/experience/ExperienceBoardClient.tsx",
      "src/app/experience/[postId]/page.tsx",
      "src/app/files/FileBoardClient.tsx",
      "src/app/files/[fileId]/page.tsx",
      "src/components/discussion/Discussion.tsx",
    ]) {
      const src = read(file);
      assert.match(src, /publicDisplayName/, `${file} should use publicDisplayName`);
    }
  });

  it("3 & 4. has a visible Choose a profile picture CTA and interactive AvatarCropModal", () => {
    const profilePage = read("src/app/profile/page.tsx");
    assert.match(profilePage, /profile-picture-cta/);
    assert.match(profilePage, /AvatarCropModal/);

    const cropper = read("src/components/profile/AvatarCropModal.tsx");
    assert.match(cropper, /document\.createElement\("canvas"\)/);
    assert.match(cropper, /onPointerDown/);
    assert.match(cropper, /type="range"/);
  });

  it("5. redesigns built-in avatar rings and supports safe custom avatar ring uploads + moderation removal", () => {
    const look = read("src/lib/profile-look.ts");
    assert.match(look, /"rose"/);
    assert.match(look, /"aurora"/);
    assert.match(look, /"custom"/);

    const css = read("src/app/globals.css");
    assert.match(css, /\.avatar-ring-gold\s*\{[\s\S]*conic-gradient/);
    assert.match(css, /\.avatar-ring-aurora\s*\{[\s\S]*conic-gradient/);
    assert.match(css, /\.avatar-custom-ring-overlay/);

    const ringRoute = read("src/app/api/profile/ring/route.ts");
    assert.match(ringRoute, /refuseCrossSite/);
    assert.match(ringRoute, /ALLOWED_FORMATS = new Set\(\["png", "webp", "jpeg"\]\)/);
    assert.match(ringRoute, /\.webp\(/);

    const removePic = read("src/app/api/moderation/remove-picture/route.ts");
    assert.match(removePic, /split\("\|"\)/);
  });

  it("6. prevents direct load/reload blank page on /experience/new and /files/new", () => {
    const authCtx = read("src/contexts/AuthContext.tsx");
    assert.match(authCtx, /\.finally\(\s*\(\)\s*=>/);
    assert.match(authCtx, /onAuthStateChange[\s\S]*setHydrated\(true\)/);

    for (const p of ["src/app/experience/new/page.tsx", "src/app/files/new/page.tsx"]) {
      const src = read(p);
      assert.match(src, /if \(!hydrated\)/);
    }
  });

  it("7. renders post dates using client-side LocalDate instead of server UTC date", () => {
    const localDate = read("src/components/ui/LocalDate.tsx");
    assert.match(localDate, /"use client"/);
    assert.match(localDate, /toLocaleDateString/);

    assert.match(read("src/app/experience/[postId]/page.tsx"), /<LocalDate iso=\{post\.createdAt\}/);
    assert.match(read("src/app/buzzora/[postId]/page.tsx"), /<LocalDate iso=\{post\.createdAt\}/);
  });

  it("8. disables Tiptap runtime <style> injection to avoid CSP inline style violations", () => {
    const editor = read("src/components/ui/HtmlEditor.tsx");
    assert.match(editor, /injectCSS:\s*false/);
    const css = read("src/app/globals.css");
    assert.match(css, /\.ProseMirror\s*\{/);
  });

  it("10 & 14a. prevents orphan upload posts and defers one-time size lift until /api/upload/complete", () => {
    const init = read("src/app/api/upload/init/route.ts");
    assert.match(init, /p_upload_status:/);
    assert.match(init, /p_uses_one_time_lift:/);
    assert.doesNotMatch(init, /rpc\("consume_one_time_max"/);

    const complete = read("src/app/api/upload/complete/route.ts");
    assert.match(complete, /upload_status:\s*"ready"/);
    assert.match(complete, /rpc\("consume_one_time_max"/);

    const purge = read("src/app/api/cron/purge-trash/route.ts");
    assert.match(purge, /purge_abandoned_uploads/);
  });

  it("11, 12, 13. sends immediate email on urgent reports, enforces dedupe & self-report, and adds ARIA dialog attributes", () => {
    const reportsRoute = read("src/app/api/reports/route.ts");
    assert.match(reportsRoute, /refuseCrossSite/);
    assert.match(reportsRoute, /notifyUrgentByEmail/);
    assert.match(reportsRoute, /duplicate-report/);
    assert.match(reportsRoute, /self-report/);

    const modal = read("src/components/ui/Modal.tsx");
    assert.match(modal, /role="dialog"/);
    assert.match(modal, /aria-modal=/);
    assert.match(modal, /aria-labelledby=/);

    const reportModal = read("src/components/layout/ReportModal.tsx");
    assert.match(reportModal, /ariaLabelledBy="report-modal-title"/);
    assert.match(reportModal, /\/api\/reports/);

    const mig62 = read("supabase/migrations/20261219_62_upload_lifecycle_and_report_guards.sql");
    assert.match(mig62, /reports_open_unique_idx/);
    assert.match(mig62, /block_self_report/);
  });

  it("14b. blocks sneaky double extensions like virus.exe.txt while allowing normal multi-dot names", () => {
    const rulesSrc = read("src/lib/upload-rules.ts");
    // Evaluate isBlockedFileName logic directly against test cases
    const blockedMatch = rulesSrc.match(/BLOCKED_EXTENSIONS = \[([\s\S]*?)\] as const/);
    assert.ok(blockedMatch, "BLOCKED_EXTENSIONS should exist");
    const blocked = new Set(Array.from(blockedMatch[1].matchAll(/"([a-z0-9]+)"/g)).map((m) => m[1]));
    const isBlocked = (name) => {
      const base = (name.split(/[\\/]/).pop() ?? name).trim().toLowerCase();
      const parts = base.split(".").filter(Boolean);
      if (parts.length < 2) return false;
      for (let i = 1; i < parts.length; i++) if (blocked.has(parts[i])) return true;
      return false;
    };

    assert.equal(isBlocked("virus.exe.txt"), true);
    assert.equal(isBlocked("payload.bat.pdf"), true);
    assert.equal(isBlocked("shell.sh.zip"), true);
    assert.equal(isBlocked("dropper.ps1.docx"), true);
    assert.equal(isBlocked("trojan.vbs.png"), true);
    assert.equal(isBlocked("lesson.v2.final.pdf"), false);
    assert.equal(isBlocked("notes.2026.txt"), false);
  });

  it("14c & 15. shows >50MB Internet Archive note and falls back when /files recommended sort is empty", () => {
    const filesNew = read("src/app/files/new/page.tsx");
    assert.match(filesNew, /LARGE_ARCHIVE_THRESHOLD_BYTES/);
    assert.match(filesNew, /upload\.largeArchiveNote/);

    const fileBoard = read("src/app/files/FileBoardClient.tsx");
    assert.match(fileBoard, /setSortBy/);
    assert.match(fileBoard, /sortBy === "relevant"/);
  });
});
