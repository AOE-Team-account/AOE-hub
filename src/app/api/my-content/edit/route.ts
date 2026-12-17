import { cleanLicence } from "@/lib/files/licences";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";

export const runtime = "nodejs";

// A member updating the text of their OWN post (body) or file (title and
// description). Members cannot write to those tables directly, so this route
// checks ownership with the member's own session and then saves with the server
// key. The blocked-links check in the database still runs on the new text. The
// item is checked again by the daily automatic check (its auto_checks row is
// cleared), and old machine translations stop being used because their source
// text changed. Formatting marks are kept as typed: they are drawn safely
// (never as HTML) by RichText.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as { kind?: unknown; id?: unknown; title?: unknown; text?: unknown; licence?: unknown };
  const kind = b.kind === "file" ? "file" : b.kind === "post" ? "post" : null;
  const id = typeof b.id === "string" && UUID.test(b.id) ? b.id : null;
  const text = typeof b.text === "string" ? b.text.replace(/\r/g, "").replace(/\u0000/g, "").trim() : "";
  const title = typeof b.title === "string" ? b.title.replace(/\s+/g, " ").trim() : "";
  if (!kind || !id) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  if (kind === "post" && (text.length < 1 || text.length > 20000)) return NextResponse.json({ error: "Bad length.", code: "length" }, { status: 400 });
  if (kind === "file" && (title.length < 1 || title.length > 300 || text.length > 10000)) return NextResponse.json({ error: "Bad length.", code: "length" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`edit:${user.id}`, 30, 60 * 60_000)) return NextResponse.json({ error: "Too many edits this hour.", code: "slow" }, { status: 429 });

  const table = kind === "file" ? "file_posts" : "experience_posts";
  const { data: own } = await supabase.from(table).select("id").eq("id", id).eq("author_id", user.id).is("deleted_at", null).maybeSingle();
  if (!own) return NextResponse.json({ error: "That is not yours." }, { status: 403 });
  // Same rule as writing a new post: active, not restricted (migration 42).
  const { data: canWrite } = await supabase.rpc("my_can_participate");
  if (canWrite !== true) return NextResponse.json({ error: "Your account cannot edit right now." }, { status: 403 });

  const svc = createServiceRoleClient();
  const licence = kind === "file" && b.licence !== undefined ? cleanLicence(b.licence) : null;
  if (kind === "file" && b.licence !== undefined && !licence) return NextResponse.json({ error: "Unknown licence." }, { status: 400 });
  const patch = kind === "file" ? { title, description: text, updated_at: new Date().toISOString(), ...(licence ? { licence } : {}) } : { body: text };
  const { error } = await svc.from(table).update(patch).eq("id", id).eq("author_id", user.id).is("deleted_at", null);
  if (error) {
    const blocked = /blocked|not allowed/i.test(error.message);
    if (!blocked) console.error("Edit failed:", error.message);
    return NextResponse.json({ error: "Could not save.", code: blocked ? "blocked-link" : "failed" }, { status: blocked ? 400 : 500 });
  }
  // Check the new text again in the next daily automatic check.
  await svc.from("auto_checks").delete().eq("item_type", kind === "file" ? "file" : "experience-post").eq("item_id", id);
  return NextResponse.json({ ok: true });
}
