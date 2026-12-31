// Data-access layer for users/profiles — queries the real `profiles` table.

import { createClient } from "@/lib/supabase/server";
import { userFromProfileRow, type ProfileRow, PUBLIC_PROFILE_COLUMNS } from "@/lib/profile";
import type { User } from "@/lib/types";
import { getBadgeMap } from "@/lib/data/badges";

export async function getUserById(id: string): Promise<User | undefined> {
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS).eq("id", id).single();
  if (!data) return undefined;
  const badges = await getBadgeMap(supabase, [id]);
  return userFromProfileRow(data as ProfileRow, [], undefined, badges[id] ?? []);
}

/** Same public profile + badges as getUserById, for many people at once:
 *  one profiles query and one badges query instead of two per person. */
export async function getUsersByIds(ids: string[]): Promise<Record<string, User | undefined>> {
  const unique = [...new Set(ids)];
  const users: Record<string, User | undefined> = Object.fromEntries(unique.map((id) => [id, undefined]));
  if (unique.length === 0) return users;
  const supabase = await createClient();
  const [{ data }, badges] = await Promise.all([
    supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS).in("id", unique),
    getBadgeMap(supabase, unique),
  ]);
  for (const row of (data ?? []) as ProfileRow[]) {
    users[row.id] = userFromProfileRow(row, [], undefined, badges[row.id] ?? []);
  }
  return users;
}

export async function listUsers(): Promise<User[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS);
  const badges = await getBadgeMap(supabase, (data ?? []).map((r) => r.id as string));
  return (data ?? []).map((row) => userFromProfileRow(row as ProfileRow, [], undefined, badges[row.id as string] ?? []));
}
