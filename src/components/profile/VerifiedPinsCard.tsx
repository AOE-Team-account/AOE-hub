"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { previewText } from "@/lib/text/preview";

type Board = "post" | "file";

interface Option {
  board: Board;
  id: string;
  label: string;
  flagged: boolean;
}

// Answerers and Verified members choose what appears in the pinned area of the boards: a few of their own
// posts and files together (the database sets the limit, 3 by default, posts and files counted together).
// One list to choose from and one Pin button; what is pinned is listed underneath, each with Unpin.
// Nothing is picked for them.
export function VerifiedPinsCard() {
  const { t } = useLanguage();
  const [options, setOptions] = useState<Option[]>([]);
  const [pinned, setPinned] = useState<{ board: Board; id: string }[]>([]);
  const [choice, setChoice] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const supabase = createClient();
    const { data: auth } = await supabase.auth.getUser();
    const uid = auth.user?.id;
    if (!uid) return;
    const [p, f, pins] = await Promise.all([
      supabase.from("experience_posts").select("id, title, body").eq("author_id", uid).eq("board", "experience").order("created_at", { ascending: false }).limit(50),
      supabase.from("file_posts").select("id, title").eq("author_id", uid).order("created_at", { ascending: false }).limit(50),
      supabase.from("verified_pins").select("board, item_id, pinned_at").eq("user_id", uid).order("pinned_at", { ascending: true }),
    ]);
    const noticed = new Set<string>();
    const ids = [...(p.data ?? []).map((r) => r.id as string), ...(f.data ?? []).map((r) => r.id as string)];
    if (ids.length) {
      const { data: n } = await supabase.from("item_notices").select("item_id").in("item_id", ids);
      (n ?? []).forEach((r) => noticed.add(r.item_id as string));
    }
    setOptions([
      ...(p.data ?? []).map((r) => ({ board: "post" as const, id: r.id as string, label: previewText((r.title as string) || (r.body as string) || "", 25), flagged: noticed.has(r.id as string) })),
      ...(f.data ?? []).map((r) => ({ board: "file" as const, id: r.id as string, label: previewText((r.title as string) || "", 25), flagged: noticed.has(r.id as string) })),
    ]);
    setPinned((pins.data ?? []).map((r) => ({ board: r.board as Board, id: r.item_id as string })));
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  async function pin() {
    const [board, id] = choice.split(":") as [Board, string];
    if (!board || !id) return;
    setMessage(null);
    setBusy(true);
    const { error } = await createClient().rpc("pin_my_item", { p_board: board, p_item_id: id });
    setBusy(false);
    if (error) return setMessage(friendlyError(t, error.message, { extra: [[/pin up to/i, "pins.limit"], [/pinned|not available/i, "pins.cannotPin"]] }));
    setChoice("");
    await load();
  }
  async function unpin(board: Board, id: string) {
    setMessage(null);
    setBusy(true);
    const { error } = await createClient().rpc("unpin_my_item", { p_board: board, p_item_id: id });
    setBusy(false);
    if (error) setMessage(t("pins.unpinError"));
    await load();
  }

  const isPinned = (o: Option) => pinned.some((m) => m.board === o.board && m.id === o.id);
  const free = options.filter((o) => !o.flagged && !isPinned(o));
  const freePosts = free.filter((o) => o.board === "post");
  const freeFiles = free.filter((o) => o.board === "file");
  const kind = (b: Board) => (b === "post" ? t("pins.kind.post") : t("pins.kind.file"));

  return (
    <div className="card">
      <p className="label" style={{ fontWeight: 500, margin: "0 0 4px" }}>{t("pins.title")}</p>
      <p className="tiny">{t("pins.intro")}</p>

      <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
        <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={t("pins.choose")} style={{ minWidth: 0, flex: "1 1 220px" }}>
          <option value="">{t("pins.choose")}</option>
          {freePosts.length > 0 && (
            <optgroup label={t("pins.group.post")}>
              {freePosts.map((o) => <option key={"post:" + o.id} value={"post:" + o.id}>{o.label}</option>)}
            </optgroup>
          )}
          {freeFiles.length > 0 && (
            <optgroup label={t("pins.group.file")}>
              {freeFiles.map((o) => <option key={"file:" + o.id} value={"file:" + o.id}>{o.label}</option>)}
            </optgroup>
          )}
        </select>
        <Button size="small" variant="primary" disabled={!choice || busy} onClick={pin}>{t("pins.pin")}</Button>
      </div>

      <p className="tiny" style={{ margin: "12px 0 4px", fontWeight: 500 }}>{t("pins.yours", { n: String(pinned.length) })}</p>
      {pinned.length === 0 && <p className="tiny muted" style={{ margin: 0 }}>{t("pins.none")}</p>}
      {pinned.map((m) => (
        <div key={m.board + ":" + m.id} className="row between wrap" style={{ gap: 8, marginBottom: 4 }}>
          <span className="muted" style={{ margin: 0, minWidth: 0 }}>
            <span className="tiny">{kind(m.board)}: </span>
            <span style={{ fontWeight: 600, fontSize: 16 }}>{options.find((o) => o.board === m.board && o.id === m.id)?.label ?? "…"}</span>
          </span>
          <Button size="small" disabled={busy} onClick={() => unpin(m.board, m.id)}>{t("pins.unpin")}</Button>
        </div>
      ))}
      {message && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{message}</p>}
    </div>
  );
}
