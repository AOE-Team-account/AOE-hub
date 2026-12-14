"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { friendlyError } from "@/lib/i18n/friendly-error";

interface Option {
  id: string;
  label: string;
  flagged: boolean;
}

type Board = "post" | "file";

// Answerers and Verified members choose what appears in the pinned area of the
// boards: a few of their own posts and files (the database sets the limit).
// Nothing is picked for them.
export function VerifiedPinsCard() {
  const { t } = useLanguage();
  const [posts, setPosts] = useState<Option[]>([]);
  const [files, setFiles] = useState<Option[]>([]);
  const [pinned, setPinned] = useState<{ board: Board; id: string }[]>([]);
  const [choice, setChoice] = useState<{ post: string; file: string }>({ post: "", file: "" });
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    const supabase = createClient();
    const { data: auth } = await supabase.auth.getUser();
    const uid = auth.user?.id;
    if (!uid) return;
    const [p, f, pins] = await Promise.all([
      supabase.from("experience_posts").select("id, title, body").eq("author_id", uid).eq("board", "experience").order("created_at", { ascending: false }).limit(50),
      supabase.from("file_posts").select("id, title").eq("author_id", uid).order("created_at", { ascending: false }).limit(50),
      supabase.from("verified_pins").select("board, item_id").eq("user_id", uid),
    ]);
    const noticed = new Set<string>();
    const ids = [...(p.data ?? []).map((r) => r.id as string), ...(f.data ?? []).map((r) => r.id as string)];
    if (ids.length) {
      const { data: n } = await supabase.from("item_notices").select("item_id").in("item_id", ids);
      (n ?? []).forEach((r) => noticed.add(r.item_id as string));
    }
    setPosts((p.data ?? []).map((r) => ({ id: r.id as string, label: ((r.title as string) || (r.body as string)).slice(0, 70), flagged: noticed.has(r.id as string) })));
    setFiles((f.data ?? []).map((r) => ({ id: r.id as string, label: r.title as string, flagged: noticed.has(r.id as string) })));
    setPinned((pins.data ?? []).map((r) => ({ board: r.board as Board, id: r.item_id as string })));
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  async function pin(board: Board) {
    setMessage(null);
    const { error } = await createClient().rpc("pin_my_item", { p_board: board, p_item_id: choice[board] });
    if (error) return setMessage(friendlyError(t, error.message, { extra: [[/pin up to/i, "pins.limit"], [/pinned|not available/i, "pins.cannotPin"]] }));
    setChoice((c) => ({ ...c, [board]: "" }));
    await load();
  }
  async function unpin(board: Board, id: string) {
    setMessage(null);
    await createClient().rpc("unpin_my_item", { p_board: board, p_item_id: id });
    await load();
  }

  const row = (board: Board, title: string, options: Option[]) => {
    const mine = pinned.filter((p) => p.board === board);
    const free = options.filter((o) => !o.flagged && !mine.some((m) => m.id === o.id));
    return (
      <div style={{ marginTop: 10 }}>
        <p className="tiny" style={{ marginBottom: 4 }}>{title}</p>
        {mine.map((m) => (
          <div key={m.id} className="row between wrap" style={{ gap: 8, marginBottom: 4 }}>
            <span className="muted" style={{ margin: 0 }}>{t("pins.current", { label: options.find((o) => o.id === m.id)?.label ?? "…" })}</span>
            <Button size="small" onClick={() => unpin(board, m.id)}>{t("pins.unpin")}</Button>
          </div>
        ))}
        <div className="row" style={{ gap: 8 }}>
          <select value={choice[board]} onChange={(e) => setChoice((c) => ({ ...c, [board]: e.target.value }))}>
            <option value="">{t("pins.choose")}</option>
            {free.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <Button size="small" variant="primary" disabled={!choice[board]} onClick={() => pin(board)}>{t("pins.pin")}</Button>
        </div>
      </div>
    );
  };

  return (
    <div className="card">
      <p className="label" style={{ fontWeight: 500, margin: "0 0 4px" }}>{t("pins.title")}</p>
      <p className="tiny">
        {t("pins.intro")}
      </p>
      {row("post", t("pins.post"), posts)}
      {row("file", t("pins.file"), files)}
      {message && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{message}</p>}
    </div>
  );
}
