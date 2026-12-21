import "server-only";
import { randomBytes } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase/service";

// Buzzora posts and video picks are written by one account called "AOEhub",
// so they never carry a person's name (and staff roles stay private). It
// cannot be signed in to: nobody knows its password and it is banned from
// signing in. It is made on first use, and made again if the account list is
// ever cleared. Its id is remembered in hub_settings ("system_user_id").
export async function ensureSystemUser(): Promise<string> {
  const db = createServiceRoleClient();
  const { data: setting } = await db.from("hub_settings").select("value").eq("key", "system_user_id").maybeSingle();
  const saved = typeof setting?.value === "string" ? setting.value : null;
  if (saved) {
    const { data: profile } = await db.from("profiles").select("id").eq("id", saved).maybeSingle();
    if (profile) return saved;
  }
  const email = `aoehub-system-${randomBytes(4).toString("hex")}@noreply.aoe.name`;
  // Leave a one-time ticket (Migration 71) so the database knows this account is
  // made by our server. Supabase saves app_metadata and email_confirmed_at only
  // AFTER the account row is inserted, so the database cannot see them in time.
  // The ticket works once and expires after 2 minutes. Only the server can do this.
  const { error: ticketError } = await db.rpc("authorize_system_user_email", { p_email: email });
  if (ticketError) throw new Error("Could not prepare the AOEhub account: " + ticketError.message);
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: randomBytes(32).toString("base64url"), // never stored or shown anywhere
    email_confirm: true,
    ban_duration: "876000h",
    user_metadata: { name: "AOEhub" },
    // Marks an account the hub's own server made, so the 13+ sign-up check (policy
    // item 5) does not apply. Only the server can set app_metadata.
    app_metadata: { aoe_created_by_server: true },
  });
  if (error || !data.user) throw new Error("Could not create the AOEhub account: " + (error?.message ?? "unknown"));
  await db.from("hub_settings").upsert({ key: "system_user_id", value: data.user.id, updated_at: new Date().toISOString() });
  return data.user.id;
}
