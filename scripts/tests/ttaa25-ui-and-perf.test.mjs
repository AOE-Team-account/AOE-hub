import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
const readSrc = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

test("download route runs getViewerId in parallel with asset lookups", () => {
  const dl = readSrc("src/app/api/download/[assetId]/route.ts");
  assert.match(dl, /Promise\.all\(\[\s*getViewerId\(supabase\)/);
});

test("profile page uses session user id and embeds file_assets to avoid sequential waterfall", () => {
  const prof = readSrc("src/app/profile/page.tsx");
  assert.match(prof, /useSessionUserId\(\)/);
  assert.match(prof, /file_assets\(is_link,\s*link_url\)/);
});

test("link-post Edit dialog uses upload.title and hides upload.largeExternalHelp", () => {
  const edit = readSrc("src/components/ui/EditContentModal.tsx");
  assert.match(edit, /t\(kind === "file" \? "upload\.titleLabel" : "xnew\.postTitle"\)/);
  const rep = readSrc("src/components/files/ReplaceFileModal.tsx");
  assert.match(rep, /\{!linkOnlyPost && <p className="tiny"[^>]*>\{t\("upload\.largeExternalHelp"\)\}<\/p>\}/);
});

test("File Board heading syncs with client language and Recommended heading does not wrap", () => {
  assert.match(readSrc("src/app/files/page.tsx"), /<BoardHeading labelKey="tabs\.files"/);
  assert.match(readSrc("src/app/files/FileBoardClient.tsx"), /whiteSpace:\s*"nowrap"[\s\S]*?files\.recommended/);
});

test("delete-account dialog has spacing and onboarding shows mild AI note once", () => {
  const settings = readSrc("src/app/settings/page.tsx");
  assert.match(settings, /marginBottom:\s*12[\s\S]*?settings\.deleteConfirmBody/);
  const ob = readSrc("src/app/onboarding/page.tsx");
  assert.match(ob, /t\("settings\.aiBody"\)/);
  assert.match(ob, /<AiKeyForm[^>]*hideRecommend/);
});
