import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getBadgeMap } from "@/lib/data/badges";
import { getServerT } from "@/lib/i18n/server";
import { RoleBadges } from "@/components/ui/RoleBadges";
import { CreatorUnpinButton } from "@/components/boards/CreatorUnpinButton";
import { Translated } from "@/components/ui/Translated";

const CAP = 5;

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
    .limit(CAP * 3);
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
    authorIds.length ? supabase.from("profiles").select("id, name, display_name").in("id", authorIds) : { data: [] },
    getBadgeMap(supabase, authorIds),
  ]);
  const names = new Map((people ?? []).map((p) => [p.id as string, (p.display_name as string) || (p.name as string)]));

  const pinnerOf = new Map(pins.map((p) => [p.item_id as string, p.user_id as string]));
  const shown = pins
    .map((p) => byId.get(p.item_id as string))
    .filter((i): i is Record<string, string | null> => Boolean(i))
    .slice(0, CAP);
  if (shown.length === 0) return null;

  return (
    <div className="card" style={{ background: "var(--pin-bg)", borderColor: "var(--pin-border)" }}>
      <p className="label" style={{ fontWeight: 500, margin: "0 0 8px" }}>{t("pins.title")}</p>
      {shown.map((i) => {
        const href = board === "file" ? `/files/${i.id}` : `/experience/${i.id}`;
        // The full original goes to Translated (it is matched to the saved text), cut to one line by CSS,
        // so the pinned area is shown in the reader's language like the rest of the board.
        const isFile = board === "file";
        const title = (i.title as string) || "";
        const body = ((isFile ? i.description : i.body) as string) || "";
        const titleField = isFile || title ? "title" : "body";
        const titleText = isFile ? title : title || body;
        const authorId = i.author_id as string;
        return (
          <div key={i.id as string} className="row wrap" style={{ gap: 8, padding: "4px 0" }}>
            <Link href={href} style={{ fontWeight: 600, fontSize: 16, minWidth: 0, flex: "1 1 220px", color: "inherit" }}>
              <Translated type={isFile ? "file" : "experience-post"} id={i.id as string} field={titleField} text={titleText} as="span" marker toggle previewWords={25} style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }} />
              {!isFile && title && body && (
                <Translated type="experience-post" id={i.id as string} field="body" text={body} className="muted" previewWords={25} style={{ fontWeight: 400, fontSize: 14, WebkitLineClamp: 2, margin: "2px 0 0" }} />
              )}
              {isFile && body && (
                <Translated type="file" id={i.id as string} field="description" text={body} className="muted" previewWords={25} style={{ fontWeight: 400, fontSize: 14, WebkitLineClamp: 2, margin: "2px 0 0" }} />
              )}
            </Link>
            <span className="tiny">{t("verified.by", { name: names.get(authorId) ?? t("verified.aMember") })}</span>
            <RoleBadges roles={badges[authorId]} />
            <CreatorUnpinButton board={board} itemId={i.id as string} pinnerId={pinnerOf.get(i.id as string) ?? ""} />
          </div>
        );
      })}
    </div>
  );
}
