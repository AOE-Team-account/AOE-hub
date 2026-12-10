"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { DigestOptIn } from "@/components/ui/DigestOptIn";
import { DigestCountries } from "@/components/ui/DigestCountries";
import { Button } from "@/components/ui/Button";

// Settings: the member's own switch for the weekly best-posts email. It shows the saved choice, and, when a
// parent or guardian switched it off with the link in an email, the date. Turning it on here is allowed
// after that (DG-2: a parent off is not permanent).
export function DigestSettingsCard() {
  const { t, lang } = useLanguage();
  const [loaded, setLoaded] = useState(false);
  const [on, setOn] = useState(false);
  const [countries, setCountries] = useState<string[]>([]);
  const [parentOffAt, setParentOffAt] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "saved" | "error">("idle");

  useEffect(() => {
    fetch("/api/digest/preferences", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { opt_in?: boolean; countries?: string[]; parent_off_at?: string | null } | null) => {
        if (d) {
          setOn(d.opt_in === true);
          setCountries(Array.isArray(d.countries) ? d.countries : []);
          setParentOffAt(d.parent_off_at ?? null);
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  async function save() {
    setState("busy");
    const res = await fetch("/api/digest/preferences", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ opt_in: on, countries }),
    }).catch(() => null);
    if (res && res.ok) {
      setState("saved");
      if (on) setParentOffAt(null);
    } else {
      setState("error");
    }
  }

  const dateText = parentOffAt ? (() => { try { return new Date(parentOffAt).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" }); } catch { return parentOffAt; } })() : null;

  return (
    <section className="settings-block">
      <p className="label">{t("digest.settings.title")}</p>
      {loaded && (
        <>
          {dateText && <p className="tiny" style={{ margin: "0 0 6px" }}>{t("digest.settings.offByLink", { date: dateText })}</p>}
          <DigestOptIn checked={on} onChecked={(v) => { setOn(v); setState("idle"); }} />
          {on && <DigestCountries value={countries} onChange={(v) => { setCountries(v); setState("idle"); }} />}
          <div className="row" style={{ gap: 8, marginTop: 10, alignItems: "center" }}>
            <Button variant="primary" onClick={save} disabled={state === "busy"}>{state === "busy" ? t("common.saving") : t("common.save")}</Button>
            {state === "saved" && <span className="tiny" role="status">{t("digest.settings.saved")}</span>}
            {state === "error" && <span className="tiny" role="status" style={{ color: "#b5471f" }}>{t("digest.page.error")}</span>}
          </div>
        </>
      )}
    </section>
  );
}
