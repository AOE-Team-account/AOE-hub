import type { SupabaseClient } from "@supabase/supabase-js";

// Who is looking at this page? Reads the signed-in member's id from the
// session cookie and checks the token's signature here on the server.
// Unlike auth.getUser(), this does not ask the Supabase Auth server on every
// page view (the project signs tokens with ES256 keys), so signed-in pages
// skip that extra round trip. src/proxy.ts has already refreshed the session
// for this request. Use auth.getUser() instead where an action must confirm
// the account still exists (uploads, deletes, staff tools).
export async function getViewerId(supabase: SupabaseClient): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (error) return null;
    const sub = data?.claims?.sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}
