import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { prepareHtml } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// The Creator posts an announcement written with the formatting editor (Dec 17, 2026).
// post_announcement runs with the Creator's OWN session (it checks they are the unlocked
// Creator and the lengths); then the cleaned HTML is added with the server key.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as { title?: unknown; html?: unknown };
  const title = typeof b.title === "string" ? b.title.replace(/\s+/g, " ").trim() : "";
  const prepared = prepareHtml(b.html, 5000);
  if (!title || title.length > 200 || !prepared) return NextResponse.json({ error: "Title must be 1 to 200 characters and the message 1 to 5000 characters." }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: id, error } = await supabase.rpc("post_announcement", { p_title: title, p_body: prepared.text });
  if (error || typeof id !== "string") return NextResponse.json({ error: error?.message ?? "Could not post." }, { status: 400 });

  const svc = createServiceRoleClient();
  const { error: htmlError } = await svc.from("experience_posts").update({ body_html: prepared.html, body_format: "html" }).eq("id", id).eq("author_id", user.id);
  if (htmlError) console.error("Saving the announcement formatting failed:", htmlError.message);
  return NextResponse.json({ id, formatted: !htmlError });
}
