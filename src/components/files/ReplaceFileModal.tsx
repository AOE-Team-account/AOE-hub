"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { sendFile, type UploadInstruction } from "@/lib/upload-client";
import { LARGE_ARCHIVE_THRESHOLD_BYTES } from "@/lib/upload-rules";
import { formatBytes } from "@/lib/format";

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
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [version, setVersion] = useState("");
  const [updateDate, setUpdateDate] = useState("");
  const [iaConsent, setIaConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const needsIaConsent = !isGameOrApp && Boolean(file && file.size > LARGE_ARCHIVE_THRESHOLD_BYTES);
  const canSubmit = Boolean(file && note.trim().length > 0 && (!needsIaConsent || iaConsent) && !busy);

  async function submit() {
    if (!file || !canSubmit) return;
    setBusy(true);
    setError(null);
    setStatus(t("upload.scanning"));
    try {
      const initRes = await fetch("/api/upload/replace", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          postId,
          assetId,
          file: { name: file.name, size: file.size, mimeType: file.type, label: file.name },
          note: note.trim(),
          version: version.trim() || null,
          updateDate: updateDate.trim() || null,
          internetArchiveConsent: iaConsent,
        }),
      });
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok) {
        setBusy(false);
        setStatus(null);
        setError(initData.error || t("file.replace.error"));
        return;
      }

      const instruction = initData.upload as UploadInstruction;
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
        setBusy(false);
        setStatus(null);
        setError(t("file.replace.error"));
        return;
      }

      setBusy(false);
      setStatus(null);
      setOpen(false);
      setFile(null);
      setNote("");
      setVersion("");
      setUpdateDate("");
      setIaConsent(false);
      router.refresh();
    } catch {
      setBusy(false);
      setStatus(null);
      setError(t("file.replace.error"));
    }
  }

  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        {t("file.replace.button")}
      </Button>
      <Modal open={open} onClose={() => !busy && setOpen(false)} boxClass="edit-modal-panel" ariaLabelledBy={"replace-title-" + assetId}>
        <div className="row between" style={{ marginBottom: 8 }}>
          <p id={"replace-title-" + assetId} role="heading" aria-level={2} className="title" style={{ margin: 0 }}>
            {t("file.replace.title")}
          </p>
          <button className="btn small" type="button" disabled={busy} onClick={() => setOpen(false)}>{t("common.cancel")}</button>
        </div>
        <p className="tiny" style={{ margin: "0 0 10px" }}>{t("file.replace.replacing", { name: assetLabel })}</p>

        <label className="field-label">{t("file.replace.chooseNew")}</label>
        <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
          <input ref={inputRef} type="file" style={{ display: "none" }} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setIaConsent(false); }} />
          <Button size="small" onClick={() => inputRef.current?.click()} disabled={busy}>
            {file ? `${file.name} (${formatBytes(file.size)})` : t("upload.chooseFile")}
          </Button>
        </div>

        {needsIaConsent && (
          <div className="card" style={{ marginTop: 10, padding: 10, background: "var(--bg)", borderColor: "var(--accent)" }}>
            <label className="check-item" style={{ alignItems: "flex-start", margin: 0 }}>
              <input type="checkbox" checked={iaConsent} onChange={(e) => setIaConsent(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
              <span className="tiny">{t("upload.largeArchiveConsent")}</span>
            </label>
          </div>
        )}

        <label className="field-label" htmlFor={"replace-note-" + assetId}>{t("file.replace.noteLabel")}</label>
        <textarea
          id={"replace-note-" + assetId}
          rows={3}
          maxLength={2000}
          placeholder={t("file.replace.notePlaceholder")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />

        <div className="row wrap" style={{ gap: 10, marginTop: 8 }}>
          <div style={{ flex: "1 1 160px" }}>
            <label className="field-label" htmlFor={"replace-ver-" + assetId} style={{ marginTop: 4 }}>{t("file.replace.versionLabel")}</label>
            <input id={"replace-ver-" + assetId} maxLength={60} placeholder={t("file.replace.versionPlaceholder")} value={version} onChange={(e) => setVersion(e.target.value)} />
          </div>
          <div style={{ flex: "1 1 160px" }}>
            <label className="field-label" htmlFor={"replace-date-" + assetId} style={{ marginTop: 4 }}>{t("file.replace.dateLabel")}</label>
            <input id={"replace-date-" + assetId} type="date" value={updateDate} onChange={(e) => setUpdateDate(e.target.value)} />
          </div>
        </div>

        {status && <p className="tiny" style={{ marginTop: 8 }}>{status}</p>}
        {error && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{error}</p>}

        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          <Button variant="primary" disabled={!canSubmit} onClick={submit}>
            {busy ? t("upload.uploading") : t("file.replace.submit")}
          </Button>
          <Button disabled={busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
        </div>
      </Modal>
    </>
  );
}
