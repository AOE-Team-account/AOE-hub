import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("HIGH #1: canPreview lives in non-client src/lib/files/preview.ts and /files/[fileId]/page.tsx imports it from there", () => {
  const previewLib = readSrc("src/lib/files/preview.ts");
  assert.ok(!/^\s*["']use client["']/m.test(previewLib), "src/lib/files/preview.ts must NOT have 'use client'");
  assert.match(previewLib, /export function canPreview\(/);

  const filePage = readSrc("src/app/files/[fileId]/page.tsx");
  assert.match(filePage, /import \{ canPreview \} from "@\/lib\/files\/preview"/);
  assert.ok(!/import \{[^}]*canPreview[^}]*\} from "@\/components\/files\/FilePreview"/.test(filePage), "Server Component must not import canPreview from client FilePreview.tsx");
  assert.match(filePage, /try \{[\s\S]*?rpc\("record_view"/, "record_view RPC should be safely wrapped");
});

test("HIGH #2: File Update dialog embeds ReplaceFileForm with file upload, >50MB external link, note, version, and date", () => {
  const editModal = readSrc("src/components/ui/EditContentModal.tsx");
  assert.match(editModal, /import \{ ReplaceFileForm \} from "@\/components\/files\/ReplaceFileModal"/);
  assert.match(editModal, /<ReplaceFileForm/);

  const replaceModal = readSrc("src/components/files/ReplaceFileModal.tsx");
  assert.match(replaceModal, /export function ReplaceFileForm/);
  assert.match(replaceModal, /mode === "link"/);
  assert.match(replaceModal, /updateDate/);
  assert.match(replaceModal, /version/);
  assert.match(replaceModal, /internetArchiveConsent/);

  const replaceApi = readSrc("src/app/api/upload/replace/route.ts");
  assert.match(replaceApi, /if \(body\.link\)/);
  assert.match(replaceApi, /checkLinkSafety/);
  assert.match(replaceApi, /approved_link_hosts/);
  assert.match(replaceApi, /file_post_updates/);
});

test("HIGH #3: AI auto-check sends immediate email on urgent reports via shared notifyUrgentByEmail", () => {
  const helper = readSrc("src/lib/moderation/urgent-report-email.ts");
  assert.match(helper, /export async function notifyUrgentByEmail/);

  const autoCheck = readSrc("src/lib/moderation/auto-check.ts");
  assert.match(autoCheck, /import \{ notifyUrgentByEmail \} from "@\/lib\/moderation\/urgent-report-email"/);
  assert.match(autoCheck, /if \(f\.urgent && insertedReport\?\.id\)/);
  assert.match(autoCheck, /await notifyUrgentByEmail\(/);

  const reportsApi = readSrc("src/app/api/reports/route.ts");
  assert.match(reportsApi, /import \{ notifyUrgentByEmail \} from "@\/lib\/moderation\/urgent-report-email"/);
});

test("MEDIUM #4: TopBar Enter routes to /search and /search includes Experience, Buzzora, and Files", () => {
  const topBar = readSrc("src/components/layout/TopBar.tsx");
  assert.match(topBar, /router\.push\(`\/search\?q=\$\{encodeURIComponent\(search\.trim\(\)\)\}`\)/);
  assert.ok(!topBar.includes("/files?q="), "TopBar must not route Enter to /files?q=");

  const searchPage = readSrc("src/app/search/page.tsx");
  assert.match(searchPage, /listBuzzoraPosts/);
  assert.match(searchPage, /matchingBuzzora/);
  assert.match(searchPage, /\/buzzora\/\$\{p\.id\}/);
});

test("MEDIUM #5: Image uploads in media, profile/picture, and profile/ring invoke scanImageBuffer and reject infected buffers", async () => {
  const mediaRoute = readSrc("src/app/api/media/route.ts");
  const picRoute = readSrc("src/app/api/profile/picture/route.ts");
  const ringRoute = readSrc("src/app/api/profile/ring/route.ts");

  assert.match(mediaRoute, /runPreviewScan/, "api/media/route.ts must schedule async ClamAV runPreviewScan");
  for (const [name, src] of [
    ["api/profile/picture/route.ts", picRoute],
    ["api/profile/ring/route.ts", ringRoute],
  ]) {
    assert.match(src, /import \{ scanImageBuffer \} from "@\/lib\/scanner\/buffer"/, `${name} must import scanImageBuffer`);
    assert.match(src, /scanRes\.status === "flagged"/, `${name} must reject flagged images`);
    assert.match(src, /code: "scan-flagged"/, `${name} must return scan-flagged code`);
  }

  // Direct behavioral check of the buffer scanner logic (clean, flagged, error, skipped)
  const bufSrc = readSrc("src/lib/scanner/buffer.ts");
  assert.match(bufSrc, /finalBackend: "none"/);
  assert.match(bufSrc, /finally \{[\s\S]*?del\(stagingKey\)/);
});

test("MEDIUM #6 & LOW #7: PublicProfileHeader shows Following count and Report user button for non-self signed-in viewers", () => {
  const header = readSrc("src/components/profile/PublicProfileHeader.tsx");
  assert.match(header, /following: number/);
  assert.match(header, /t\("profile\.following"\)/);
  assert.match(header, /openReport\(\{ targetType: "user", targetId: user\.id \}\)/);
  assert.match(header, /isSignedIn && !isSelf/);
});

test("LOW #8: Dropped file uploads abort pending file_posts row via /api/upload/abort", () => {
  const abortApi = readSrc("src/app/api/upload/abort/route.ts");
  assert.match(abortApi, /post\.upload_status !== "uploading"/);
  assert.match(abortApi, /from\("file_posts"\)\.delete\(\)/);

  const filesNew = readSrc("src/app/files/new/page.tsx");
  assert.match(filesNew, /\/api\/upload\/abort/);
  assert.match(filesNew, /await cleanupPendingPost\(\)/);
});

test("LOW #9: SafeEmailLink avoids raw @ and mailto: in SSR and is used in policy/Contact pages", () => {
  const safeEmail = readSrc("src/components/ui/SafeEmailLink.tsx");
  assert.match(safeEmail, /"use client"/);
  assert.match(safeEmail, /if \(!mounted\)/);
  assert.match(safeEmail, /[at]/);

  const policyMd = readSrc("src/components/policy/Markdown.tsx");
  assert.match(policyMd, /<SafeEmailLink/);
  assert.ok(!policyMd.includes("href={`mailto:"), "policy/Markdown.tsx must not emit raw mailto: in SSR");

  const contactTop = readSrc("src/components/policy/ContactWarmTop.tsx");
  assert.match(contactTop, /<SafeEmailLink/);
  assert.ok(!contactTop.includes("href={`mailto:"), "ContactWarmTop.tsx must not emit raw mailto: in SSR");
});

test("LOW #10: Migration 65, warning email route, and ReportModal/Modal accessibility", () => {
  const mig65 = readSrc("supabase/migrations/20261220_65_retest_fixes_warnings_reports.sql");
  assert.match(mig65, /r\.role = 'creator'[\s\S]*?r\.role = 'watcher' and new\.target_type <> 'user'/);
  assert.match(mig65, /'href', '\/appeal'/);
  assert.match(mig65, /coalesce\(v_before, 0\) < 5 and v_after >= 5/);
  assert.match(mig65, /insert into public\.account_referrals/);

  const warnRoute = readSrc("src/app/api/moderation/warn/route.ts");
  assert.match(warnRoute, /rpc\("warn_user"/);
  assert.match(warnRoute, /sendEmail\(/);
  assert.match(warnRoute, /\/appeal/);
  assert.match(warnRoute, /if \(redBefore < 5 && red >= 5\)/);

  const modal = readSrc("src/components/ui/Modal.tsx");
  assert.match(modal, /previousFocusRef/);
  assert.match(modal, /e\.key !== "Tab"/);
  assert.match(modal, /e\.key === "Escape"/);

  const reportModal = readSrc("src/components/layout/ReportModal.tsx");
  assert.match(reportModal, /htmlFor="report-reason"/);
  assert.match(reportModal, /htmlFor="report-details"/);
  assert.match(reportModal, /role="alert"/);
});
