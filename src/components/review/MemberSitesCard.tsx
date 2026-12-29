"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { createClient } from "@/lib/supabase/client";
import { creatorLocked } from "@/lib/creator-lock";
import type { UiKey } from "@/lib/i18n/strings";

interface Site { id: string; user_id: string; member_name: string; host: string; status: string; created_at: string; links: number; held: number }

const STATUS: Record<string, UiKey> = { active: "sites.status.active", pending: "sites.status.pending", blocked: "sites.status.blocked", removed: "sites.status.removed" };

// Members' own websites, for Watchers and the Creator. Both database calls check the role again.
export function MemberSitesCard() {
  const { t, lang } = useLanguage();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc("list_member_link_sites");
    if (error) { setFailed(true); return; }
    setSites((data ?? []) as Site[]);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function remove(s: Site) {
    if (!window.confirm(t("sites.confirm", { host: s.host }))) return;
    setBusy(true);
    setFailed(false);
    const { error } = await createClient().rpc("remove_member_link_site", { p_site: s.id });
    setBusy(false);
    if (error) {
      if (await creatorLocked(error.message)) return;
      setFailed(true);
      return;
    }
    await load();
  }

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("sites.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{t("sites.help")}</p>
      {sites !== null && sites.length === 0 && <p className="tiny">{t("sites.none")}</p>}
      {sites?.map((s) => (
        <div key={s.id} className="row between wrap" style={{ gap: 8, borderTop: "1px solid var(--border)", padding: "8px 0" }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontWeight: 500, margin: 0, overflowWrap: "anywhere" }}>
              {s.host} <Badge variant="neutral">{t(STATUS[s.status] ?? "sites.status.pending")}</Badge>
            </p>
            <p className="tiny" style={{ margin: 0 }}>
              <Link href={`/u/${s.user_id}`} style={{ color: "var(--accent-link)" }}>{s.member_name || "…"}</Link>
              {" · "}{new Date(s.created_at).toLocaleDateString(lang)}{" · "}{t("sites.links", { n: s.links })}
              {s.held > 0 && <> · {t("sites.held", { n: s.held })}</>}
            </p>
          </div>
          {s.status !== "removed" && <Button size="small" variant="danger" disabled={busy} onClick={() => remove(s)}>{t("sites.remove")}</Button>}
        </div>
      ))}
      {failed && <p className="tiny" role="alert" style={{ color: "#b5471f", marginTop: 8 }}>{t("sites.failed")}</p>}
    </div>
  );
}
