#!/usr/bin/env node
/**
 * Marks bad cached machine translations stale by deleting their rows from
 * `content_translations` and/or `ui_strings` so the hub re-translates them
 * with the tightened prompts and guards on next view / fill cycle.
 *
 * Defaults to --dry-run (reads only). Pass --apply to actually delete rows.
 *
 * Examples:
 *   # Preview stale Hebrew pinned experience post translations:
 *   node scripts/mark-translations-stale.mjs --content --lang he --pinned
 *
 *   # Apply deletion for Hebrew pinned experience post translations:
 *   node scripts/mark-translations-stale.mjs --content --lang he --pinned --apply
 *
 *   # Preview stale UI strings (ja/ar board name, he footer):
 *   node scripts/mark-translations-stale.mjs --ui --lang ja --keys tabs.experience
 *   node scripts/mark-translations-stale.mjs --ui --lang ar --keys tabs.experience
 *   node scripts/mark-translations-stale.mjs --ui --lang he --keys footer.line
 *
 *   # Delete a specific content item's translation in one language:
 *   node scripts/mark-translations-stale.mjs --content --lang he --type experience-post --id <uuid> --apply
 */

import { createClient } from "@supabase/supabase-js";

export function parseArgs(argv) {
  const out = {
    mode: null, // "content" | "ui"
    lang: null,
    type: null,
    id: null,
    pinned: false,
    keys: [],
    apply: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--content") out.mode = "content";
    else if (a === "--ui") out.mode = "ui";
    else if (a === "--pinned") out.pinned = true;
    else if (a === "--apply") out.apply = true;
    else if (a === "--dry-run") out.apply = false;
    else if (a === "--lang") out.lang = argv[++i] ?? null;
    else if (a === "--type") out.type = argv[++i] ?? null;
    else if (a === "--id") out.id = argv[++i] ?? null;
    else if (a === "--keys") out.keys = (argv[++i] ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.mode || !args.lang) {
    console.log("Usage:");
    console.log("  node scripts/mark-translations-stale.mjs --content --lang <code> [--pinned | --type <type> --id <uuid>] [--apply]");
    console.log("  node scripts/mark-translations-stale.mjs --ui --lang <code> --keys <k1,k2> [--apply]");
    process.exit(args.help ? 0 : 1);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  if (args.mode === "content") {
    let ids = args.id ? [args.id] : null;
    let type = args.type;
    if (args.pinned) {
      type = "experience-post";
      const { data: pinnedRows, error: pinErr } = await supabase
        .from("experience_posts")
        .select("id")
        .eq("pinned", true)
        .is("deleted_at", null);
      if (pinErr) throw pinErr;
      ids = (pinnedRows ?? []).map((r) => r.id);
      if (ids.length === 0) {
        console.log("No pinned experience posts found.");
        return;
      }
    }
    let query = supabase
      .from("content_translations")
      .select("item_type, item_id, field, target_lang, method")
      .eq("target_lang", args.lang);
    if (type) query = query.eq("item_type", type);
    if (ids) query = query.in("item_id", ids);

    const { data: rows, error } = await query;
    if (error) throw error;
    console.log(`[content_translations] matched ${(rows ?? []).length} row(s) for lang=${args.lang}`);
    for (const r of (rows ?? []).slice(0, 20)) {
      console.log(`  - ${r.item_type}:${r.item_id}:${r.field} (${r.method})`);
    }
    if (!args.apply) {
      console.log("Dry run only. Pass --apply to delete these rows so they re-translate.");
      return;
    }
    if ((rows ?? []).length === 0) return;
    let del = supabase.from("content_translations").delete().eq("target_lang", args.lang);
    if (type) del = del.eq("item_type", type);
    if (ids) del = del.in("item_id", ids);
    const { error: delErr } = await del;
    if (delErr) throw delErr;
    console.log(`Deleted ${rows.length} row(s) from content_translations.`);
    return;
  }

  if (args.mode === "ui") {
    if (args.keys.length === 0) {
      console.error("For --ui mode, pass --keys <key1,key2>");
      process.exit(1);
    }
    const { data: rows, error } = await supabase
      .from("ui_strings")
      .select("lang, key, value")
      .eq("lang", args.lang)
      .in("key", args.keys);
    if (error) throw error;
    console.log(`[ui_strings] matched ${(rows ?? []).length} row(s) for lang=${args.lang}`);
    for (const r of rows ?? []) {
      console.log(`  - ${r.key}: ${String(r.value).slice(0, 80)}`);
    }
    if (!args.apply) {
      console.log("Dry run only. Pass --apply to delete these rows (and reset retry counts) so they re-translate.");
      return;
    }
    const { error: delErr } = await supabase
      .from("ui_strings")
      .delete()
      .eq("lang", args.lang)
      .in("key", args.keys);
    if (delErr) throw delErr;
    await supabase
      .from("ui_string_tries")
      .delete()
      .eq("lang", args.lang)
      .in("key", args.keys);
    console.log(`Deleted ${(rows ?? []).length} row(s) from ui_strings and cleared ui_string_tries.`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
