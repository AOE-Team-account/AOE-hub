import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("1. Migration 69 allows Creator to dismiss own reports while keeping self-report lock for Watchers/Deacons", () => {
  const mig = read("supabase/migrations/20261221_69_moderation_panel_fixes.sql");
  assert.match(mig, /create or replace function public\.dismiss_report\(p_report_id uuid, p_reason text\)/);
  assert.match(mig, /set search_path = ''/);
  assert.match(mig, /if v_author = v_uid and private\.top_reviewer_role\(v_uid\) <> 'creator' then/);
  assert.match(mig, /This one is yours\. Another reviewer will handle it\./);

  const rp = read("src/components/review/ReviewPanel.tsx");
  assert.match(rp, /const isOwnTarget =/);
  assert.match(rp, /const canDismiss = isCreator \|\| !isOwnTarget;/);
  assert.match(rp, /\{canDismiss && \(/);
});

test("2. No stale /watcher 404 links remain in src/ and Migration 69 rewrites notifications to /mod or /creator", () => {
  function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  }
  const srcFiles = walk(path.join(root, "src"));
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, "utf8");
    assert.equal(text.includes("/watcher"), false, `Stale /watcher reference found in ${path.relative(root, f)}`);
  }

  const urgent = read("src/lib/moderation/urgent-report-email.ts");
  assert.match(urgent, /role === "creator" \|\| targetType === "user" \? "\/creator" : "\/mod"/);
  assert.match(urgent, /\?report=\$\{encodeURIComponent\(reportId\)\}/);

  const mig = read("supabase/migrations/20261221_69_moderation_panel_fixes.sql");
  assert.match(mig, /create or replace function private\.notify_report_filed\(\)/);
  assert.match(mig, /'\/creator\?report=' \|\| new\.id::text/);
  assert.match(mig, /'\/mod\?report=' \|\| new\.id::text/);
  assert.match(mig, /update public\.notifications n[\s\S]*where n\.data ->> 'href' = '\/watcher'/);

  const rp = read("src/components/review/ReviewPanel.tsx");
  assert.match(rp, /id=\{`report-\$\{r\.id\}`\}/);
  assert.match(rp, /new URLSearchParams\(window\.location\.search\)\.get\("report"\)/);
});

test("3. Remove warning RPCs and UI are wired in ReviewPanel and CreatorClient", () => {
  const mig = read("supabase/migrations/20261221_69_moderation_panel_fixes.sql");
  assert.match(mig, /create or replace function public\.list_user_warnings\(p_user_id uuid\)/);
  assert.match(mig, /create or replace function public\.remove_warning\(p_warning_id uuid, p_reason text default null\)/);
  assert.match(mig, /Only the Creator can remove warnings\./);
  assert.match(mig, /set undone_at = now\(\), undone_by = v_uid/);

  const modal = read("src/components/review/RemoveWarningModal.tsx");
  assert.match(modal, /supabase[\s\S]*\.rpc\("list_user_warnings"/);
  assert.match(modal, /supabase\.rpc\("remove_warning"/);

  const rp = read("src/components/review/ReviewPanel.tsx");
  assert.match(rp, /RemoveWarningModal/);
  assert.match(rp, /t\("staff\.removeWarning"\)/);

  const cc = read("src/app/creator/CreatorClient.tsx");
  assert.match(cc, /RemoveWarningModal/);
  assert.match(cc, /t\("staff\.removeWarning"\)/);
});

test("4. Remove notice has direct button + confirmation modal and Creator own-item support", () => {
  const mig = read("supabase/migrations/20261221_69_moderation_panel_fixes.sql");
  assert.match(mig, /create or replace function public\.remove_notice\(p_kind text, p_id uuid\)/);
  assert.match(mig, /if v_author = v_uid and v_tier <> 'creator' then/);

  const rp = read("src/components/review/ReviewPanel.tsx");
  assert.match(rp, /type === "removeNotice"/);
  assert.match(rp, /supabase\.rpc\("remove_notice"/);
  assert.match(rp, /t\("staff\.removeNotice"\)/);
  assert.match(rp, /t\("staff\.title\.removeNotice"\)/);
});

test("5. Browse the hub collapses long posts with Show more / Show less, has role-scoped filter tabs, and has search bar", () => {
  const rp = read("src/components/review/ReviewPanel.tsx");
  assert.match(rp, /import \{ CommentBody \} from "@\/components\/discussion\/CommentBody"/);
  assert.match(rp, /wrapBody=\{\(node\) => <CommentBody>\{node\}<\/CommentBody>\}/);

  // Role-scoped filter tabs: All, Posts, Comments, Files (based on data.kinds)
  assert.match(rp, /staff\.browse\.all/);
  assert.match(rp, /data\.kinds\.includes\("post"\)[\s\S]*staff\.browse\.posts/);
  assert.match(rp, /data\.kinds\.includes\("comment"\)[\s\S]*staff\.browse\.comments/);
  assert.match(rp, /data\.kinds\.includes\("file"\)[\s\S]*staff\.browse\.files/);

  // Search bar matching Find a person styling (input + Search button + Enter key + Clear)
  assert.match(rp, /onKeyDown=\{\(e\) => e\.key === "Enter" && applyBrowseSearch\(\)\}/);
  assert.match(rp, /placeholder=\{t\("staff\.browse\.searchPh"\)\}/);
  assert.match(rp, /t\("staff\.browse\.search"\)/);
  assert.match(rp, /t\("staff\.browse\.clear"\)/);
  assert.match(rp, /item\.title\.toLowerCase\(\)\.includes\(q\)/);
  assert.match(rp, /item\.excerpt\.toLowerCase\(\)\.includes\(q\)/);
  assert.match(rp, /item\.authorName\.toLowerCase\(\)\.includes\(q\)/);
});

test("6. All new i18n keys exist in en, zh-CN, and zh-TW", () => {
  const keys = [
    "staff.removeWarning",
    "staff.confirmRemoveWarning",
    "staff.title.removeWarning",
    "staff.help.removeWarning",
    "staff.noActiveWarnings",
    "staff.done.warningRemoved",
    "staff.title.removeNotice",
    "staff.help.removeNotice",
    "staff.browse.all",
    "staff.browse.posts",
    "staff.browse.comments",
    "staff.browse.files",
    "staff.browse.searchPh",
    "staff.browse.search",
    "staff.browse.clear",
    "staff.browse.noMatch",
  ];
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const json = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    for (const k of keys) {
      assert.equal(typeof json[k], "string", `Missing ${k} in ${lang}.json`);
      assert.ok(json[k].length > 0, `Empty ${k} in ${lang}.json`);
    }
  }
});
