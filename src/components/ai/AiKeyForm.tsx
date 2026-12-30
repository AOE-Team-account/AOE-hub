"use client";

import { useEffect, useImperativeHandle, useState, type Ref } from "react";
import { BYO_PROVIDERS, BYO_PROVIDER_ORDER, CUSTOM_PROVIDER_ID, type ByoProviderId } from "@/lib/ai/byo-providers";
import { keyHelpId, keyHelpText, type KeyHelpRow } from "@/lib/ai/key-help-text";
import { createClient } from "@/lib/supabase/client";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { SaveButton, useSaveState } from "@/components/ui/SaveButton";
import { Translated } from "@/components/ui/Translated";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { useLanguage } from "@/contexts/LanguageContext";
import { rich } from "@/lib/i18n/rich";
import type { UiKey } from "@/lib/i18n/strings";

export interface AiKeyFormHandle {
  /** Saves the key if one was typed. Resolves true when there's nothing to save or it saved fine. */
  submitIfFilled: () => Promise<boolean>;
}

type Choice = ByoProviderId | typeof CUSTOM_PROVIDER_ID;

interface Saved {
  hasKey: boolean;
  provider: Choice | null;
  model: string | null;
  name?: string | null;
}

// `standalone` (Settings) shows its own Save/Remove buttons. Onboarding passes
// standalone={false} and saves through the page's Continue button instead.
// Everyone sees the whole list of AI services, wherever they are, with the names
// and the free-key help in their own language. "Add your own" takes any other
// service that speaks the common (OpenAI-style) format: a name, its https web
// address and a model name. The key itself is never shown again after saving.
export function AiKeyForm({ ref, standalone = true, hideRecommend = false }: { ref?: Ref<AiKeyFormHandle>; standalone?: boolean; hideRecommend?: boolean }) {
  const { t } = useLanguage();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [providerChoice, setProviderChoice] = useState<Choice | null>(null);
  const [modelChoice, setModelChoice] = useState<string | null>(null);
  const provider: Choice = providerChoice ?? (saved?.hasKey && saved.provider ? saved.provider : "google");
  const isCustom = provider === CUSTOM_PROVIDER_ID;
  const model = modelChoice ?? (saved?.hasKey && saved.provider === provider ? (saved.model ?? "") : "");
  const [customName, setCustomName] = useState("");
  const [customUrl, setCustomUrl] = useState("https://");
  const saveState = useSaveState();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [help, setHelp] = useState<KeyHelpRow[]>([]);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    createClient()
      .from("ai_key_help")
      .select("provider_id, region, title, steps, note, link_url")
      .order("sort_order")
      .then(({ data }) => setHelp((data ?? []) as KeyHelpRow[]));
  }, []);

  useEffect(() => {
    fetch("/api/ai/key")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setSaved(d))
      .catch(() => {});
  }, []);

  const labelOf = (id: Choice | null | undefined, name?: string | null) =>
    id === CUSTOM_PROVIDER_ID ? (name || t("aiKey.provider.custom")) : id ? t(`aiKey.provider.${id}` as UiKey) : "";

  function pickProvider(id: Choice) {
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
        body: JSON.stringify(isCustom ? { provider, model: model.trim(), key, name: customName.trim(), baseUrl: customUrl.trim() } : { provider, model: model.trim(), key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          res.status === 429 || res.status === 401 ? friendlyError(t, data?.error, { status: res.status })
            : data?.code === "custom-url" ? t("aiKey.custom.badUrl")
            : data?.code === "custom-fields" ? t("aiKey.custom.missing")
            : t("aiKey.errorSave")
        );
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

  const info = isCustom ? null : BYO_PROVIDERS[provider as ByoProviderId];
  const ready = key.trim() && (!isCustom || (customName.trim() && /^https:\/\/.+/.test(customUrl.trim()) && model.trim()));

  return (
    <div>
      {saved?.hasKey && saved.provider && (
        <p className="tiny" style={{ marginBottom: 10 }}>
          {rich(t("aiKey.usingYours", { service: `<b>${labelOf(saved.provider, saved.name)}</b>`, model: saved.model ?? "" }), { b: (c) => <strong>{c}</strong> })}
        </p>
      )}
      <select value={provider} onChange={(e) => pickProvider(e.target.value as Choice)} style={{ maxWidth: 360 }} aria-label={t("aiKey.serviceLabel")}>
        {BYO_PROVIDER_ORDER.map((id) => (
          <option key={id} value={id}>{labelOf(id)}</option>
        ))}
        <option value={CUSTOM_PROVIDER_ID}>{t("aiKey.provider.customOption")}</option>
      </select>
      {isCustom && (
        <div style={{ marginTop: 8 }}>
          <p className="tiny" style={{ margin: "0 0 6px" }}>{t("aiKey.custom.help")}</p>
          <input name="provider-custom-name" autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" maxLength={60}
            placeholder={t("aiKey.custom.namePh")} aria-label={t("aiKey.custom.nameLabel")} value={customName}
            onChange={(e) => { setCustomName(e.target.value); saveState.reset(); }} />
          <input name="provider-custom-url" autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" inputMode="url" maxLength={300}
            placeholder="https://api.example.com/v1" aria-label={t("aiKey.custom.urlLabel")} value={customUrl}
            onChange={(e) => { setCustomUrl(e.target.value); saveState.reset(); }} style={{ marginTop: 8 }} />
        </div>
      )}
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
        placeholder={info ? t("aiKey.modelHint", { model: info.defaultModel }) : t("aiKey.custom.modelPh")}
        value={model}
        onChange={(e) => { setModelChoice(e.target.value); saveState.reset(); }}
        style={{ marginTop: 8 }}
        aria-label={t("aiKey.modelLabel")}
      />
      <p className="tiny" style={{ marginTop: 6 }}>
        {t("aiKey.checkedOnce")}
      </p>
      <div className="tiny" style={{ marginTop: 8 }}>
        {!hideRecommend && t("aiKey.recommend")}
        <div style={{ marginTop: 8 }}>
          <button type="button" className="btn small" onClick={() => setShowHelp((v) => !v)}>
            {t("aiKey.howTo")}
          </button>
        </div>
        {showHelp &&
          help.map((h) => (
            <div key={keyHelpId(h)} style={{ marginTop: 10 }}>
              <Translated type="key-help" id={keyHelpId(h)} field="text" text={keyHelpText(h)} rich marker />
              {h.link_url && <a href={h.link_url} target="_blank" rel="noreferrer" style={{ color: "var(--accent-link)" }}>{t("aiKey.openSite")}</a>}
            </div>
          ))}
        {showHelp && help.length === 0 && <p style={{ marginTop: 8 }}>{t("aiKey.noInstructions")}</p>}
      </div>
      {info && (
        <p className="tiny" style={{ marginTop: 6 }}>
          {t("aiKey.alreadyHave")}{" "}
          <a href={info.keyHelpUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent-link)" }}>{t(`aiKey.provider.${info.id}.short` as UiKey)} ↗</a>
        </p>
      )}
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        {standalone && (
          <SaveButton size="small" status={saveState.status} onClick={save} disabled={busy || !ready} idleKey="aiKey.saveKey" savingKey="aiKey.checking" />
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
