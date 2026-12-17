import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { signingKey } from "@/lib/server-secrets";
import { checkDigestToken } from "@/lib/digest/token";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Switches the weekly email off from a signed link in the email (?t=...). Two ways in, both a POST
// (a plain GET never changes anything, so mail scanners that open links cannot unsubscribe anyone):
//  1. the "Yes, stop" button on /digest, and
//  2. the mail program's one-click unsubscribe (List-Unsubscribe-Post: List-Unsubscribe=One-Click).
// Token "u" = the member's own unsubscribe. Token "p" = a parent or guardian: the emails stop AND the
// member cannot switch them back on. No sign-in needed (the signature is the proof); it only ever switches OFF.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const token = new URL(request.url).searchParams.get("t");
  const checked = checkDigestToken(signingKey("aoehub-weekly-digest"), token);
  if (!checked) return NextResponse.json({ error: "This link is not valid." }, { status: 400 });
  // Token "a" = an Answerer stopping the daily new-questions email (the weekly email is not touched).
  const { error } = checked.purpose === "a"
    ? await createServiceRoleClient().rpc("answerer_digest_turn_off", { p_user: checked.userId })
    : await createServiceRoleClient().rpc("digest_turn_off", { p_user: checked.userId, p_parent: checked.purpose === "p" });
  if (error) {
    console.error("digest unsubscribe failed:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  // Same answer whether or not the account still exists.
  return NextResponse.json({ ok: true, by: checked.purpose === "p" ? "parent" : checked.purpose === "a" ? "answerer" : "member" });
}
