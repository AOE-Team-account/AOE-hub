import type { User } from "./types";

export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** The member's chosen display name when set, falling back to their account name. */
export function publicDisplayName(u: { name: string; displayName?: string | null }): string {
  const d = (u.displayName ?? "").trim();
  return d || u.name;
}

// The profile columns anyone may read (AOE-SEC-03). The database only lets the
// browser read these; region, language, onboarding answers, referral source and
// age check are private and are read by the owner through the my_profile() function.
export const PUBLIC_PROFILE_COLUMNS =
  "id, name, display_name, member_since, followers_count, following_count, files_count, avatar_path, avatar_ring_path, profile_frame, profile_background, post_font" as const;

// Row shape from the `profiles` table (see supabase/schema.sql).
export interface ProfileRow {
  id: string;
  name: string;
  display_name: string | null;
  member_since: string;
  followers_count: number;
  following_count: number;
  files_count: number;
  account_status?: "active" | "suspended" | "deleted";
  region?: "china" | "world" | null;
  language?: string | null;
  avatar_path?: string | null;
  avatar_ring_path?: string | null;
  profile_frame?: string | null;
  profile_background?: string | null;
  post_font?: string | null;
}

// `roles` is only ever passed for the signed-in person themselves: who holds a
// staff role is secret, so other people's profiles are built with no roles.
export function userFromProfileRow(
  row: ProfileRow,
  roles: string[] = [],
  restrictedUntil?: string,
  badges?: ("answerer" | "verified")[]
): User {
  const shownName = (row.display_name ?? "").trim() || row.name;
  return {
    id: row.id,
    name: row.name,
    displayName: row.display_name ?? undefined,
    initials: initialsFromName(shownName),
    roles,
    badges: badges ?? (roles.filter((r) => r === "answerer" || r === "verified") as ("answerer" | "verified")[]),
    isCreator: roles.includes("creator"),
    accountStatus: row.account_status ?? "active",
    region: row.region ?? null,
    language: row.language ?? null,
    restrictedUntil,
    memberSince: row.member_since,
    followers: row.followers_count,
    following: row.following_count,
    filesCount: row.files_count,
    avatarV: row.avatar_path ? row.avatar_path.split("/").pop()!.slice(0, 8) : undefined,
    avatarRingV: row.avatar_ring_path ? row.avatar_ring_path.split("/").pop()!.slice(0, 8) : undefined,
    frame: row.profile_frame ?? "none",
    background: row.profile_background ?? "none",
    postFont: row.post_font ?? "default",
  };
}
