import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { isPlausibleEmail, normalizeEmail } from "@/lib/blocked-emails";

export const runtime = "nodejs";

// Step 1b of sign-up: the sign-up page asks this BEFORE it asks Supabase to create the
// account, so a blocked email gets the polite message at once. It only answers
// {blocked: true/false}; nothing is stored or logged. This is a convenience: the real,
// unbypassable checks are the Before-User-Created hook and the database trigger on
// auth.users. If the list cannot be read, it answers 500 (the page then lets Supabase
// decide, and the hook and trigger still refuse a blocked email).
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { email?: unknown };
  const email = normalizeEmail(body.email);
  if (!isPlausibleEmail(email)) return NextResponse.json({ blocked: false });
  const { data, error } = await createServiceRoleClient().rpc("is_email_blocked", { p_email: email });
  if (error) return NextResponse.json({ error: "unavailable" }, { status: 500 });
  return NextResponse.json({ blocked: data === true });
}
