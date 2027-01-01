import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getBadgeMap } from "@/lib/data/badges";
import { getServerT } from "@/lib/i18n/server";
import { RoleBadges } from "@/components/ui/RoleBadges";
import { CreatorUnpinButton } from "@/components/boards/CreatorUnpinButton";
import { PinnedLines } from "@/components/boards/PinnedLines";
import { PinnedByLabel, PinnedTitleLabel } from "@/components/boards/PinnedLabels";
import { rotatePinned } from "@/lib/pins/rotate";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { initialsFromName } from "@/lib/profile";

const FETCH = 30; // read up to 30 pins, then show 3 of them (rotating every 4 hours)

// The pinned area: self-pinned by Answerers and Verified members (a few items
// each, newest pin first). Not algorithmic and never part of search. Hidden entirely when
// nobody qualifies. Items that are deleted, hidden or carry a notice drop out
// because the pin is cleared (or the row is no longer visible).
export async function VerifiedVoices({ board }: { board: "file" | "post" }) {
  const { t } = await getServerT();
  const supabase = await createClient();
  const { data: pins } = await supabase
    .from("verified_pins")
    .select("user_id, item_id, pinned_at")
    .eq("board", board)
    .order("pinned_at", { ascending: false })
    .limit(FETCH);
  if (!pins || pins.length === 0) return null;

  const ids = pins.map((p) => p.item_id as string);
  const table = board === "file" ? "file_posts" : "experience_posts";
  const cols = board === "file" ? "id, title, description, author_id" : "id, title, body, author_id";
  const { data: items } = await supabase.from(table).select(cols).in("id", ids);
  const byId = new Map<string, Record<string, string | null>>(
    ((items ?? []) as unknown as Record<string, string | null>[]).map((i) => [i.id as string, i])
  );

  const authorIds = [...new Set((items ?? []).map((i) => (i as unknown as { author_id: string }).author_id))];
  const [{ data: people }, badges] = await Promise.all([
    authorIds.length ? supabase.from("profiles").select("id, name, display_name, avatar_path, avatar_ring_path, profile_frame").in("id", authorIds) : { data: [] },
    getBadgeMap(supabase, authorIds),
  ]);
  // Public picture version, same rule as userFromProfileRow (avatar_path is a public column).
  const avatars = new Map((people ?? []).map((p) => [p.id as string, p.avatar_path ? String(p.avatar_path).split("/").pop()!.slice(0, 8) : undefined]));
  const rings = new Map((people ?? []).map((p) => [p.id as string, p.avatar_ring_path ? String(p.avatar_ring_path).split("/").pop()!.slice(0, 8) : undefined]));
  const frames = new Map((people ?? []).map((p) => [p.id as string, (p.profile_frame as string) || "none"]));
  const names = new Map((people ?? []).map((p) => [p.id as string, (p.display_name as string) || (p.name as string)]));

  const pinnerOf = new Map(pins.map((p) => [p.item_id as string, p.user_id as string]));
  const shown = pins
    .map((p) => byId.get(p.item_id as string))
    .filter((i): i is Record<string, string | null> => Boolean(i));
  const picked = rotatePinned(shown);
  if (shown.length === 0) return null;

  return (
    <div className="card" style={{ background: "var(--pin-bg)", borderColor: "var(--pin-border)" }}>
      <p className="label" style={{ fontWeight: 500, margin: "0 0 8px" }}><PinnedTitleLabel /></p>
      {picked.map((i) => {
        const href = board === "file" ? `/files/${i.id}` : `/experience/${i.id}`;
        const isFile = board === "file";
        const title = (i.title as string) || "";
        const body = ((isFile ? i.description : i.body) as string) || "";
        const authorId = i.author_id as string;
        return (
          <div key={i.id as string} className="row wrap pinned-row" style={{ gap: 8, padding: "4px 0" }}>
            <Link href={href} style={{ fontWeight: 600, fontSize: 16, minWidth: 0, flex: "1 1 220px", color: "inherit" }}>
              {/* Bold title line + short preview, split the same way in the original and in a machine translation. */}
              <PinnedLines type={isFile ? "file" : "experience-post"} id={i.id as string} title={title} body={body} isFile={isFile} />
            </Link>
            {authorId ? (
              <Link href={`/u/${authorId}`} className="row" style={{ gap: 6, alignItems: "center", color: "inherit", textDecoration: "none" }}>
                <AuthorAvatar userId={authorId} name={names.get(authorId) ?? t("verified.aMember")} initials={names.get(authorId) ? initialsFromName(names.get(authorId)!) : "?"} avatarV={avatars.get(authorId)} ringV={rings.get(authorId)} frame={frames.get(authorId)} size={24} />
                <span className="tiny" style={{ textDecoration: "underline", textUnderlineOffset: 2 }}><PinnedByLabel name={names.get(authorId)} /></span>
              </Link>
            ) : (
              <>
                <AuthorAvatar userId={authorId} name={t("verified.aMember")} initials="?" size={24} />
                <span className="tiny"><PinnedByLabel /></span>
              </>
            )}
            <RoleBadges roles={badges[authorId]} />
            <CreatorUnpinButton board={board} itemId={i.id as string} pinnerId={pinnerOf.get(i.id as string) ?? ""} />
          </div>
        );
      })}
    </div>
  );
}
