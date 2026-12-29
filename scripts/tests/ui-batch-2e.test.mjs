import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const rd = (rel) => readFileSync(path.join(root, rel), "utf8");

test("Item 1: ItemMenu hidden from non-authors, red Report button above comments, top-right TranslationNotice", () => {
  const itemMenu = rd("src/components/ui/ItemMenu.tsx");
  assert.match(itemMenu, /if\s*\(!mine\)\s*return\s+null;/, "ItemMenu must return null when viewer is not the author");
  assert.doesNotMatch(itemMenu, /openReport/, "ItemMenu must not render Report fallback for non-authors");

  const expBoard = rd("src/app/experience/ExperienceBoardClient.tsx");
  const buzzBoard = rd("src/app/buzzora/BuzzoraBoardClient.tsx");
  assert.doesNotMatch(expBoard, /ReportButton/, "ExperienceBoardClient cards must not show ReportButton");
  assert.doesNotMatch(buzzBoard, /ReportButton/, "BuzzoraBoardClient cards must not show ReportButton");

  const reportBtn = rd("src/components/ui/ReportButton.tsx");
  assert.match(reportBtn, /report-btn/, "ReportButton must use red report-btn class");
  assert.match(reportBtn, /if\s*\(mine\)\s*return\s+null;/, "ReportButton hides itself for the author");

  const css = rd("src/app/globals.css");
  assert.match(css, /button\.btn\.report-btn.*#c62828/, "globals.css must style report-btn in red");

  for (const page of [
    "src/app/experience/[postId]/page.tsx",
    "src/app/files/[fileId]/page.tsx",
    "src/app/buzzora/[postId]/page.tsx",
  ]) {
    const src = rd(page);
    assert.match(src, /className="detail-header-right"/, page + " must have top-right header slot");
    assert.match(src, /<TranslationNotice\b/, page + " must render TranslationNotice in top-right header");
    assert.doesNotMatch(src, /<Translated[^>]*\bnote\b/, page + " must not duplicate bottom translation note");
    const repIdx = Math.max(src.indexOf("<ReportButton"), src.indexOf("<DetailActionBar"));
    const discIdx = src.indexOf("<Discussion");
    assert.ok(repIdx > 0 && discIdx > repIdx, page + " must place red ReportButton right above Discussion");
  }
});

test("Item 2: Warning rules written out in Watcher, Deacon, and Creator panels (en, zh-CN, zh-TW)", () => {
  const reviewPanel = rd("src/components/review/ReviewPanel.tsx");
  const modPage = rd("src/app/mod/page.tsx");
  const creatorClient = rd("src/app/creator/CreatorClient.tsx");
  const warnCard = rd("src/components/review/WarningRulesCard.tsx");

  assert.match(reviewPanel, /<WarningRulesCard\s*\/>/, "ReviewPanel must render WarningRulesCard");
  assert.match(modPage, /<ReviewPanel\b/, "Watcher/Deacon panel must render ReviewPanel");
  assert.match(creatorClient, /<ReviewPanel\b/, "Creator panel must render ReviewPanel");
  for (const key of [
    "staff.warningRules.green",
    "staff.warningRules.yellow",
    "staff.warningRules.red",
    "staff.warningRules.r1",
    "staff.warningRules.r2",
    "staff.warningRules.r3",
    "staff.warningRules.r4",
  ]) {
    assert.ok(warnCard.includes(key), "WarningRulesCard must display " + key);
  }

  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const dict = JSON.parse(rd("src/lib/i18n/" + lang + ".json"));
    assert.ok(dict["staff.warningRules.r1"].includes("10"), lang + " r1 must include 10");
    assert.ok(dict["staff.warningRules.r2"].includes("5"), lang + " r2 must include 5");
    assert.ok(dict["staff.warningRules.r3"].includes("3") && dict["staff.warningRules.r3"].includes("7"), lang + " r3 must include 3 and 7");
    assert.ok(dict["staff.warningRules.r4"].includes("5"), lang + " r4 must include 5");
  }
});

test("Item 3: Report notifications Open/Done, Deacon scope filtering, and daily unresolved-reports cron", () => {
  const mig58 = rd("supabase/migrations/20261218_58_report_notifications_and_daily_email.sql");
  assert.match(mig58, /r\.role = 'deacon' and new\.target_type in \('experience-post', 'comment', 'profile-picture'\)/);
  assert.match(mig58, /reports_status_sync_notify/);
  assert.match(mig58, /public\.staff_report_email_targets/);

  const topBar = rd("src/components/layout/TopBar.tsx");
  assert.match(topBar, /kind:\s*row\.kind/, "TopBar must preserve notification kind");
  assert.match(topBar, /data:/, "TopBar must preserve notification data");

  const notifItem = rd("src/components/layout/NotificationItem.tsx");
  assert.match(notifItem, /notif\.reportStatus\.open/);
  assert.match(notifItem, /notif\.reportStatus\.done/);

  const emailHelper = rd("src/lib/moderation/unresolved-reports-email.ts");
  assert.match(emailHelper, /if\s*\(openReports\.length === 0\)\s*return result;/, "Must send no emails when 0 open reports");
  assert.match(emailHelper, /if\s*\(scoped\.length === 0\)/, "Must skip Deacon when 0 open reports in Deacon scope");
  assert.match(emailHelper, /DEACON_REPORT_TARGET_TYPES = new Set\(\["experience-post", "comment", "profile-picture"\]\)/);

  const cronRoute = rd("src/app/api/cron/unresolved-reports/route.ts");
  assert.match(cronRoute, /isCronRequest/);

  const wf = rd(".github/workflows/scheduled-jobs.yml");
  assert.match(wf, /\/api\/cron\/unresolved-reports/);
});

test("Item 4: Profile pictures (avatars) on Experience/Files detail pages and human Buzzora posts", () => {
  assert.match(rd("src/app/experience/[postId]/page.tsx"), /<AuthorAvatar\b/);
  assert.match(rd("src/app/files/[fileId]/page.tsx"), /<AuthorAvatar\b/);

  const expData = rd("src/lib/data/experience.ts");
  assert.match(expData, /buzzoraPosterAvatars/);
  assert.match(expData, /\.eq\("is_ai", false\)/);
  assert.match(expData, /PUBLIC_PROFILE_COLUMNS/);

  for (const buzzFile of ["src/app/buzzora/BuzzoraBoardClient.tsx", "src/app/buzzora/[postId]/page.tsx"]) {
    const src = rd(buzzFile);
    assert.match(src, /!post\.isAi && post\.posterAvatar/);
    assert.match(src, /<AuthorAvatar logo name="AOEhub"/);
  }
});

test("Item 5: Link safety (https:// only, shorteners blocked, daily URLHaus/OpenPhish blocklist sync)", async () => {
  const safety = await import(path.join(root, "src/lib/links/safety.ts"));
  assert.deepEqual(safety.checkLinkSafety("See https://example.org/guide and mailto:hi@example.org"), { ok: true });
  assert.deepEqual(safety.checkLinkSafety("Watch https://youtu.be/dQw4w9WgXcQ"), { ok: true });
  assert.deepEqual(safety.checkLinkSafety("Visit http://example.org"), { ok: false, reason: "https_required" });
  assert.deepEqual(safety.checkLinkSafety("Go to https://bit.ly/abc123"), { ok: false, reason: "shortener_blocked", host: "bit.ly" });
  assert.deepEqual(safety.checkLinkSafety("Go to https://www.tinyurl.com/xyz"), { ok: false, reason: "shortener_blocked", host: "tinyurl.com" });

  const domains = safety.extractFeedDomains([
    "# comment line",
    "",
    "https://evil-phish.example/login",
    "http://www.evil-phish.example/dup",
    "https://192.168.1.1/malware",
    "127.0.0.1 bad-hostfile.example",
    "https://second-bad.example:8443/a",
  ].join("\n"), 2);
  assert.deepEqual(domains, ["evil-phish.example", "bad-hostfile.example"]);

  const fe = rd("src/lib/i18n/friendly-error.ts");
  assert.match(fe, /error\.httpsRequired/);
  assert.match(fe, /error\.shortenerBlocked/);

  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const dict = JSON.parse(rd("src/lib/i18n/" + lang + ".json"));
    assert.ok(dict["error.httpsRequired"], lang + " missing error.httpsRequired");
    assert.ok(dict["error.shortenerBlocked"], lang + " missing error.shortenerBlocked");
  }

  const mig59 = rd("supabase/migrations/20261218_59_link_safety_and_blocklist_sync.sql");
  assert.match(mig59, /add column if not exists source text not null default 'manual'/);
  assert.match(mig59, /Only https:\/\/ links are allowed/);
  assert.match(mig59, /Shortened links are not allowed/);
  assert.match(mig59, /public\.sync_blocked_links_feed/);
  assert.match(mig59, /on conflict \(pattern\) do nothing/);

  const syncRoute = rd("src/app/api/cron/sync-link-blocklist/route.ts");
  assert.match(syncRoute, /urlhaus-api\.abuse\.ch/);
  assert.match(syncRoute, /openphish\.com/);
  assert.match(syncRoute, /AbortSignal\.timeout/);
  assert.match(syncRoute, /sync_blocked_links_feed/);

  const wf = rd(".github/workflows/scheduled-jobs.yml");
  assert.match(wf, /\/api\/cron\/sync-link-blocklist/);
});
