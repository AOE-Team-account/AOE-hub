"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";

/** A note about members' own websites, with the ones this member already uses. */
export function MyLinkSites() {
  const { t } = useLanguage();
  const [sites, setSites] = useState<{ id: string; host: string }[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const { data } = await createClient().from("member_link_sites").select("id, host").in("status", ["pending", "active"]).order("created_at");
    setSites((data ?? []) as { id: string; host: string }[]);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function drop(s: { id: string; host: string }) {
    if (!window.confirm(t("upload.mySiteConfirm", { host: s.host }))) return;
    const { error } = await createClient().rpc("drop_my_link_site", { p_site: s.id });
    setFailed(!!error);
    await load();
  }

  return (
    <div style={{ margin: "6px 0 8px" }}>
      <p className="tiny" style={{ margin: 0 }}>{t("upload.ownSiteHelp")}</p>
      {sites.length > 0 && (
        <div className="row wrap tiny" style={{ gap: 8, marginTop: 6, alignItems: "center" }}>
          <span>{t("upload.mySites")}</span>
          {sites.map((s) => (
            <button key={s.id} type="button" className="btn small" aria-label={t("upload.mySiteRemove", { host: s.host })} title={t("upload.mySiteRemove", { host: s.host })} onClick={() => drop(s)}>
              {s.host} ×
            </button>
          ))}
        </div>
      )}
      {failed && <p className="tiny" role="alert">{t("upload.mySiteFailed")}</p>}
    </div>
  );
}
