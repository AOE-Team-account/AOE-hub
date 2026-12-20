"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { sendFile, type UploadInstruction } from "@/lib/upload-client";
import { isBlockedFileName, LARGE_ARCHIVE_THRESHOLD_BYTES } from "@/lib/upload-rules";
import { formatBytes } from "@/lib/format";

export function ReplaceFileForm({
  postId,
  assetId,
  assetLabel,
  isGameOrApp,
  idPrefix,
  onDone,
  onCancel,
}: {
  postId: string;
  assetId: string;
  assetLabel: string;
  isGameOrApp: boolean;
  idPrefix?: string;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const { t } = useLanguage();
  const router = useRouter();
  const [mode, setMode] = useState<"file" | "link">("file");
  const [file, setFile] = useState<File | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [note, setNote] = useState("");
  const [version, setVersion] = useState("");
  const [updateDate, setUpdateDate] = useState("");
  const [iaConsent, setIaConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const uid = useId();
  const prefix = `${idPrefix ?? `replace-${assetId}`}-${uid}`;
  const needsIaConsent = mode === "file" && !isGameOrApp && Boolean(file && file.size > LARGE_ARCHIVE_THRESHOLD_BYTES);
  const hasPayload = mode === "file" ? Boolean(file) : Boolean(linkUrl.trim());
  const canSubmit = Boolean(hasPayload && note.trim().length > 0 && (!needsIaConsent || iaConsent) && !busy);

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    setDoneMsg(null);
    setStatus(mode === "file" ? t("upload.scanning") : t("common.saving"));
    try {
      const initBody =
        mode === "link"
          ? {
              postId,
              assetId,
              link: { url: linkUrl.trim(), label: linkLabel.trim() || undefined },
              note: note.trim(),
              version: version.trim() || null,
              updateDate: updateDate.trim() || null,
            }
          : {
              postId,
              assetId,
              file: { name: file!.name, size: file!.size, mimeType: file!.type, label: file!.name },
              note: note.trim(),
              version: version.trim() || null,
              updateDate: updateDate.trim() || null,
              internetArchiveConsent: iaConsent,
            };

      const initRes = await fetch("/api/upload/replace", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(initBody),
      });
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok) {
        setBusy(false);
        setStatus(null);
        setError(initData.error || t("file.replace.error"));
        return;
      }

      if (mode === "file" && file) {
        const instruction = initData.upload as UploadInstruction;
        const cleanupOrphan = async () => {
          if (!instruction?.assetId) return;
          await fetch(`/api/upload/replace?assetId=${encodeURIComponent(instruction.assetId)}`, { method: "DELETE" }).catch(() => undefined);
        };
        try {
          const parts = await sendFile(file, instruction, (bytes) => {
            setStatus(t("upload.sending", { name: file.name.slice(0, 30), percent: Math.min(100, Math.round((bytes / file.size) * 100)) }));
          });

          setStatus(t("upload.scanning"));
          const completeRes = await fetch("/api/upload/complete", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              postId,
              files: [{ assetId: instruction.assetId, parts }],
              replaceMeta: initData.replaceMeta,
            }),
          });
          if (!completeRes.ok) {
            await cleanupOrphan();
            setBusy(false);
            setStatus(null);
            setError(t("file.replace.error"));
            return;
          }
        } catch {
          await cleanupOrphan();
          throw new Error("replace-upload-failed");
        }
      }

      setBusy(false);
      setStatus(null);
      setFile(null);
      setLinkUrl("");
      setLinkLabel("");
      setNote("");
      setVersion("");
      setUpdateDate("");
      setIaConsent(false);
      setDoneMsg(t("file.replace.success"));
      router.refresh();
      onDone?.();
    } catch {
      setBusy(false);
      setStatus(null);
      setError(t("file.replace.error"));
    }
  }

  return (
    <div>
      <p className="tiny" style={{ margin: "0 0 10px" }}>{t("file.replace.replacing", { name: assetLabel })}</p>

      <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
        <button
          type="button"
          className={`btn small${mode === "file" ? " primary" : ""}`}
          aria-pressed={mode === "file"}
          disabled={busy}
          onClick={() => { setMode("file"); setError(null); }}
        >
          {t("file.replace.modeFile")}
        </button>
        <button
          type="button"
          className={`btn small${mode === "link" ? " primary" : ""}`}
          aria-pressed={mode === "link"}
          disabled={busy}
          onClick={() => { setMode("link"); setError(null); }}
        >
          {t("file.replace.modeLink")}
        </button>
      </div>

      {mode === "file" ? (
        <>
          <span className="field-label" id={`${prefix}-file-label`}>{t("file.replace.chooseNew")}</span>
          <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              aria-labelledby={`${prefix}-file-label`}
              onClick={() => inputRef.current?.click()}
            >
              {file ? `${file.name} (${formatBytes(file.size)})` : t("upload.chooseFile")}
            </button>
            <input
              id={`${prefix}-file`}
              ref={inputRef}
              type="file"
              disabled={busy}
              style={{ display: "none" }}
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                if (picked && isBlockedFileName(picked.name)) {
                  setFile(null);
                  setIaConsent(false);
                  setDoneMsg(null);
                  setError(t("upload.blockedType"));
                  e.target.value = "";
                  return;
                }
                setFile(picked);
                setIaConsent(false);
                setDoneMsg(null);
                setError(null);
              }}
            />
          </div>
          {needsIaConsent && (
            <div className="card" style={{ marginTop: 10, padding: 10, background: "var(--bg)", borderColor: "var(--accent)" }}>
              <label className="check-item" style={{ alignItems: "flex-start", margin: 0 }}>
                <input type="checkbox" checked={iaConsent} onChange={(e) => setIaConsent(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
                <span className="tiny">{t("upload.largeArchiveConsent")}</span>
              </label>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="tiny" style={{ margin: "0 0 8px" }}>{t("upload.largeExternalHelp")}</p>
          <label className="field-label" htmlFor={`${prefix}-link-url`}>{t("upload.linkUrl")}</label>
          <input
            id={`${prefix}-link-url`}
            type="url"
            placeholder="https://drive.google.com/..."
            value={linkUrl}
            onChange={(e) => { setLinkUrl(e.target.value); setDoneMsg(null); }}
            disabled={busy}
          />
          <label className="field-label" htmlFor={`${prefix}-link-label`}>{t("upload.linkLabel")}</label>
          <input
            id={`${prefix}-link-label`}
            maxLength={120}
            placeholder={assetLabel}
            value={linkLabel}
            onChange={(e) => setLinkLabel(e.target.value)}
            disabled={busy}
          />
        </>
      )}

      <label className="field-label" htmlFor={`${prefix}-note`}>{t("file.replace.noteLabel")}</label>
      <textarea
        id={`${prefix}-note`}
        rows={3}
        maxLength={2000}
        placeholder={t("file.replace.notePlaceholder")}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        disabled={busy}
      />

      <div className="row wrap" style={{ gap: 10, marginTop: 8 }}>
        <div style={{ flex: "1 1 160px" }}>
          <label className="field-label" htmlFor={`${prefix}-ver`} style={{ marginTop: 4 }}>{t("file.replace.versionLabel")}</label>
          <input id={`${prefix}-ver`} maxLength={60} placeholder={t("file.replace.versionPlaceholder")} value={version} onChange={(e) => setVersion(e.target.value)} disabled={busy} />
        </div>
        <div style={{ flex: "1 1 160px" }}>
          <label className="field-label" htmlFor={`${prefix}-date`} style={{ marginTop: 4 }}>{t("file.replace.dateLabel")}</label>
          <input id={`${prefix}-date`} type="date" value={updateDate} onChange={(e) => setUpdateDate(e.target.value)} disabled={busy} />
        </div>
      </div>

      {status && <p className="tiny" style={{ marginTop: 8 }}>{status}</p>}
      {doneMsg && <p className="tiny" style={{ color: "var(--accent-link)", marginTop: 8 }}>{doneMsg}</p>}
      {error && <p className="tiny" role="alert" style={{ color: "#b5471f", marginTop: 8 }}>{error}</p>}

      <div className="row" style={{ gap: 8, marginTop: 12 }}>
        <Button variant="primary" disabled={!canSubmit} onClick={submit}>
          {busy ? t("upload.uploading") : t("file.replace.submit")}
        </Button>
        {onCancel && <Button disabled={busy} onClick={onCancel}>{t("common.cancel")}</Button>}
      </div>
    </div>
  );
}

export function ReplaceFileButton({
  postId,
  assetId,
  assetLabel,
  isGameOrApp,
}: {
  postId: string;
  assetId: string;
  assetLabel: string;
  isGameOrApp: boolean;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        {t("file.replace.button")}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} boxClass="edit-modal-panel" ariaLabelledBy={"replace-title-" + assetId}>
        <div className="row between" style={{ marginBottom: 8 }}>
          <p id={"replace-title-" + assetId} role="heading" aria-level={2} className="title" style={{ margin: 0 }}>
            {t("file.replace.title")}
          </p>
          <button className="btn small" type="button" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
        </div>
        <ReplaceFileForm
          postId={postId}
          assetId={assetId}
          assetLabel={assetLabel}
          isGameOrApp={isGameOrApp}
          onDone={() => setOpen(false)}
          onCancel={() => setOpen(false)}
        />
      </Modal>
    </>
  );
}
