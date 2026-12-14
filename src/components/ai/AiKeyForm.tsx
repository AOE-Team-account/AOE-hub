"use client";

import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { BYO_PROVIDERS, providersForRegion, type ByoProviderId } from "@/lib/ai/byo-providers";
import { createClient } from "@/lib/supabase/client";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { SaveButton, useSaveState } from "@/components/ui/SaveButton";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { useLanguage } from "@/contexts/LanguageContext";
import { rich } from "@/lib/i18n/rich";
import type { Region } from "@/lib/types";

export interface AiKeyFormHandle {
  /** Saves the key if one was typed. Resolves true when there's nothing to save or it saved fine. */
  submitIfFilled: () => Promise<boolean>;
}

interface Saved {
  hasKey: boolean;
  provider: ByoProviderId | null;
  model: string | null;
}

interface HelpRow {
  provider_id: string;
  region: Region;
  title: string;
  steps: string[];
  note: string | null;
  link_url: string | null;
}

// `standalone` (Settings) shows its own Save/Remove buttons. Onboarding passes
// standalone={false} and saves through the page's Continue button instead.
// `region` picks which free-key help is shown (the text is editable data).
export function AiKeyForm({ ref, standalone = true, region = null }: { ref?: Ref<AiKeyFormHandle>; standalone?: boolean; region?: Region | null }) {
  const { t } = useLanguage();
  const [saved, setSaved] = useState<Saved | null>(null);
  // What the member picked; until they pick, the first service for their region is suggested.
  const [providerChoice, setProviderChoice] = useState<ByoProviderId | null>(null);
  const [modelChoice, setModelChoice] = useState<string | null>(null);
  const provider: ByoProviderId = providerChoice ?? (region ? providersForRegion(region)[0] : "google");
  // The model box starts empty (the grey hint shows an example). Only a model the member already saved for this
  // service is shown. Left empty, the server uses the service's default model.
  const model = modelChoice ?? (saved?.hasKey && saved.provider === provider ? (saved.model ?? "") : "");
  const saveState = useSaveState();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [help, setHelp] = useState<HelpRow[]>([]);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    createClient()
      .from("ai_key_help")
      .select("provider_id, region, title, steps, note, link_url")
      .order("sort_order")
      .then(({ data }) => setHelp((data ?? []) as HelpRow[]));
  }, []);

  useEffect(() => {
    fetch("/api/ai/key")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setSaved(d))
      .catch(() => {});
  }, []);

  function pickProvider(id: ByoProviderId) {
    setProviderChoice(id);
    setModelChoice(null);
    saveState.reset();
  }

  async function save(): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNote(null);
    saveState.begin();
    try {
      const res = await fetch("/api/ai/key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, model: model.trim(), key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(res.status === 429 || res.status === 401 ? friendlyError(t, data?.error, { status: res.status }) : t("aiKey.errorSave"));
        saveState.fail();
        return false;
      }
      setSaved(data);
      setModelChoice(null);
      saveState.succeed();
      setKey("");
      setNote(t("aiKey.saved"));
      return true;
    } catch {
      setError(t("aiKey.errorServer"));
      saveState.fail();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    setNote(null);
    const res = await fetch("/api/ai/key", { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setSaved({ hasKey: false, provider: null, model: null });
      setNote(t("aiKey.removed"));
    } else {
      setError(t("aiKey.errorRemove"));
    }
  }

  useImperativeHandle(ref, () => ({
    submitIfFilled: async () => (key.trim() ? save() : true),
  }));

  const info = BYO_PROVIDERS[provider];

  return (
    <div>
      {saved?.hasKey && saved.provider && (
        <p className="tiny" style={{ marginBottom: 10 }}>
          {rich(t("aiKey.usingYours", { service: `<b>${BYO_PROVIDERS[saved.provider].label}</b>`, model: saved.model ?? "" }), { b: (c) => <strong>{c}</strong> })}
        </p>
      )}
      <select value={provider} onChange={(e) => pickProvider(e.target.value as ByoProviderId)} style={{ maxWidth: 320 }}>
        {providersForRegion(region).map((id) => (
          <option key={id} value={id}>{BYO_PROVIDERS[id].label}</option>
        ))}
      </select>
      {/* Not a login box: a non-login name, "new-password" (browsers do not fill a saved password into it) and the
          password-manager opt-outs, so the member's account password is never filled in here. */}
      <PasswordInput
        name="provider-api-key"
        id="provider-api-key"
        autoComplete="new-password"
        data-1p-ignore
        data-lpignore="true"
        data-form-type="other"
        spellCheck={false}
        placeholder={saved?.hasKey ? t("aiKey.replacePlaceholder") : t("aiKey.pastePlaceholder")}
        aria-label={t("aiKey.pastePlaceholder")}
        value={key}
        onChange={(e) => { setKey(e.target.value); saveState.reset(); }}
        style={{ marginTop: 8 }}
      />
      <input
        name="provider-model-name"
        id="provider-model-name"
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-form-type="other"
        placeholder={t("aiKey.modelHint", { model: info.defaultModel })}
        value={model}
        onChange={(e) => { setModelChoice(e.target.value); saveState.reset(); }}
        style={{ marginTop: 8 }}
        aria-label={t("aiKey.modelLabel")}
      />
      <p className="tiny" style={{ marginTop: 6 }}>
        {t("aiKey.checkedOnce")}
      </p>
      {!region ? (
        <p className="tiny" style={{ marginTop: 6 }}>{t("aiKey.chooseRegion")}</p>
      ) : (
        <div className="tiny" style={{ marginTop: 8 }}>
          {t("aiKey.recommend")}
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={() => setShowHelp((v) => !v)}>
              {t("aiKey.howTo")}
            </button>
          </div>
          {showHelp &&
            help
              .filter((h) => h.region === region)
              .map((h) => (
                <div key={h.provider_id} style={{ marginTop: 10 }}>
                  <strong>{h.title}</strong>
                  <ol style={{ margin: "4px 0 4px 18px", padding: 0 }}>
                    {h.steps.map((s, i) => <li key={i} style={{ marginBottom: 3 }}>{s}</li>)}
                  </ol>
                  {h.note && <span>{h.note} </span>}
                  {h.link_url && <a href={h.link_url} target="_blank" rel="noreferrer" style={{ color: "var(--accent-link)" }}>{t("aiKey.openSite")}</a>}
                </div>
              ))}
          {showHelp && help.filter((h) => h.region === region).length === 0 && <p style={{ marginTop: 8 }}>{t("aiKey.noInstructions")}</p>}
        </div>
      )}
      <p className="tiny" style={{ marginTop: 6 }}>
        {t("aiKey.alreadyHave")}{" "}
        <a href={info.keyHelpUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent-link)" }}>{info.label.replace(" (free key available)", "").replace(" (free plan available)", "")} ↗</a>
      </p>
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        {standalone && (
          <SaveButton size="small" status={saveState.status} onClick={save} disabled={busy || !key.trim()} idleKey="aiKey.saveKey" savingKey="aiKey.checking" />
        )}
        {standalone && saved?.hasKey && (
          <button className="btn small" disabled={busy} onClick={remove}>
            {t("aiKey.removeKey")}
          </button>
        )}
      </div>
      {error && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{error}</p>}
      {note && <p className="tiny" style={{ marginTop: 8 }}>{note}</p>}
    </div>
  );
}
