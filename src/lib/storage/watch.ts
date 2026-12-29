import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendAlertEmail } from "@/lib/email/alert";
import { measureMainBucket, measureB2Bucket, b2Level, B2_LIMIT_BYTES } from "./usage";
import { isB2Configured } from "./config";

// Watches how full the main R2 bucket is. Cloudflare gives 10 GB free and then
// simply starts charging, so the Creator is told at 8, 9 and 10 GB: by a
// notification in the hub and by email. Each level is announced once as the
// storage grows (and again if it later falls and grows back).

export const STORAGE_LEVELS_BYTES = [8e9, 9e9, 10e9];
export const FREE_ALLOWANCE_BYTES = 10e9;
const KEY = "storage_usage";

export interface StorageState {
  bytes: number;
  objects: number;
  checked_at: string;
  level: number; // how many of the levels are passed (0..3)
}

export async function readStorageState(): Promise<StorageState | null> {
  const { data } = await createServiceRoleClient().from("hub_settings").select("value").eq("key", KEY).maybeSingle();
  return (data?.value as StorageState | undefined) ?? null;
}

const gb = (n: number) => (n / 1e9).toFixed(2);

export async function checkStorage(): Promise<StorageState & { alerted: boolean }> {
  const db = createServiceRoleClient();
  const previous = await readStorageState();
  const { bytes, objects } = await measureMainBucket();
  const level = STORAGE_LEVELS_BYTES.filter((l) => bytes >= l).length;
  const state: StorageState = { bytes, objects, checked_at: new Date().toISOString(), level };
  await db.from("hub_settings").upsert({ key: KEY, value: state }, { onConflict: "key" });

  let alerted = false;
  if (level > (previous?.level ?? 0)) {
    const message =
      level >= 3
        ? `The hub's main storage (Cloudflare R2) now holds ${gb(bytes)} GB. Cloudflare's free 10 GB is used up, so extra storage is now being charged (about $0.015 per GB per month). Nothing stops working.`
        : `The hub's main storage (Cloudflare R2) now holds ${gb(bytes)} GB. Cloudflare's free allowance is 10 GB; beyond that extra storage is charged (about $0.015 per GB per month).`;
    const { data: creators } = await db.from("user_roles").select("user_id").eq("role", "creator");
    for (const c of (creators ?? []) as { user_id: string }[]) {
      await db.from("notifications").insert({ user_id: c.user_id, body: `Storage warning: ${message}`, kind: "storage-warning", data: { bytes, level } });
    }
    await sendAlertEmail(`AOEhub storage warning: ${gb(bytes)} GB used`, `${message}\n\nYou can see it any time in the Creator panel, Hub tab, "Storage".\n`);
    alerted = true;
  }
  return { ...state, alerted };
}

// ---- The B2 file bucket: its own 100 GB budget ----
const B2_KEY = "storage_usage_b2";
export { B2_LIMIT_BYTES };

export async function readB2StorageState(): Promise<StorageState | null> {
  const { data } = await createServiceRoleClient().from("hub_settings").select("value").eq("key", B2_KEY).maybeSingle();
  return (data?.value as StorageState | undefined) ?? null;
}

export async function checkB2Storage(): Promise<(StorageState & { alerted: boolean }) | null> {
  if (!isB2Configured) return null;
  const db = createServiceRoleClient();
  const previous = await readB2StorageState();
  const { bytes, objects } = await measureB2Bucket();
  const level = b2Level(bytes);
  const state: StorageState = { bytes, objects, checked_at: new Date().toISOString(), level };
  await db.from("hub_settings").upsert({ key: B2_KEY, value: state }, { onConflict: "key" });
  let alerted = false;
  if (level > (previous?.level ?? 0)) {
    const message =
      level >= 3
        ? `Heads up, friend: the file storage (Backblaze B2) is full at ${gb(bytes)} GB of 100 GB. New uploads are paused until there's room again. Links still work.`
        : `Little heads up: the file storage (Backblaze B2) holds ${gb(bytes)} GB of its 100 GB. New uploads will pause at 100 GB.`;
    const { error } = await db.rpc("notify_creators_server", { p_body: `Storage warning: ${message}`, p_kind: "storage-warning", p_data: { bytes, level, backend: "b2" } });
    if (error) console.error("Could not warn the Creator about B2 storage:", error.message);
    await sendAlertEmail(`AOEhub file storage: ${gb(bytes)} GB of 100 GB used`, `${message}\n\nYou can peek at it any time in the Creator panel, Hub tab, "Storage".\n`);
    alerted = true;
  }
  return { ...state, alerted };
}

/**
 * Is there room in the B2 bucket for this many more bytes? Uses the database total of stored and
 * waiting B2 files, and the last measured total when that is higher. Fails closed.
 */
export async function hasB2Room(moreBytes: number): Promise<boolean> {
  if (moreBytes <= 0) return true;
  const db = createServiceRoleClient();
  const [counted, measured] = await Promise.all([db.rpc("b2_bytes_in_use"), readB2StorageState()]);
  if (counted.error) {
    console.error("Could not count B2 storage:", counted.error.message);
    return false;
  }
  const inDb = Number(counted.data ?? 0);
  let inBucket = measured?.bytes ?? 0;
  // Near the limit an old measurement may be stale after clean-ups, so measure again.
  if (inBucket > inDb && inBucket + moreBytes > B2_LIMIT_BYTES) {
    const fresh = await checkB2Storage().catch(() => null);
    if (fresh) inBucket = fresh.bytes;
  }
  const used = Math.max(inDb, inBucket);
  if (b2Level(used) > (measured?.level ?? 0)) void checkB2Storage().catch(() => null);
  return used < B2_LIMIT_BYTES && used + moreBytes <= B2_LIMIT_BYTES;
}
