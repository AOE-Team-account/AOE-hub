"use client";

import { LicencePicker } from "@/components/files/LicencePicker";
import { cleanLicence, DEFAULT_LICENCE, type Licence } from "@/lib/files/licences";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { RichTextEditor } from "@/components/ui/RichTextEditor";

export type EditKind = "post" | "file";

// The "Update" form for a member's own post or file. It loads the text exactly as
// it was saved (with its formatting marks), so the writer sees and edits the same
// formatting everyone else sees. Saving goes through /api/my-content/edit, which
// checks that the item is theirs.
export function EditContentModal({ kind, id, onClose, onSaved }: { kind: EditKind; id: string; onClose: () => void; onSaved: (v: { title?: string; text: string }) => void }) {
  const { t } = useLanguage();
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [licence, setLicence] = useState<Licence>(DEFAULT_LICENCE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    (async () => {
      const db = createClient();
      const { data } = kind === "file"
        ? await db.from("file_posts").select("title, description, licence").eq("id", id).maybeSingle()
        : await db.from("experience_posts").select("title, body").eq("id", id).maybeSingle();
      if (gone) return;
      const row = (data ?? {}) as { title?: string | null; description?: string | null; body?: string | null; licence?: string | null };
      if (kind === "file") setLicence(cleanLicence(row.licence) ?? DEFAULT_LICENCE);
      setTitle(row.title ?? "");
      setText((kind === "file" ? row.description : row.body) ?? "");
      setLoaded(true);
    })();
    return () => { gone = true; };
  }, [kind, id]);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/my-content/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, id, title: kind === "file" ? title : undefined, text, licence: kind === "file" ? licence : undefined }),
    });
    setBusy(false);
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { code?: string };
      return setError(d.code === "blocked-link" ? t("edit.blockedLink") : t("edit.failed"));
    }
    onSaved({ title: kind === "file" ? title.trim() : undefined, text: text.trim() });
  }

  const tooLong = kind === "file" ? text.length > 10000 || title.length > 300 : text.length > 20000;
  const empty = kind === "file" ? !title.trim() : !text.trim();

  return (
    <Modal open onClose={onClose}>
      <p role="heading" aria-level={2} className="title">{t(kind === "file" ? "edit.fileTitle" : "edit.postTitle")}</p>
      {!loaded ? (
        <p className="tiny">{t("common.loading")}</p>
      ) : (
        <>
          {kind === "file" && (
            <>
              <label className="field-label" htmlFor="edit-title" style={{ marginTop: 0 }}>{t("upload.titleLabel")}</label>
              <input id="edit-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
            </>
          )}
          <label className="field-label" htmlFor="edit-text">{t(kind === "file" ? "upload.description" : "xnew.story")}</label>
          <RichTextEditor id="edit-text" value={text} onChange={setText} maxLength={kind === "file" ? 10000 : 20000} minHeight={200} />
          {kind === "file" && <LicencePicker value={licence} onChange={setLicence} idPrefix="edit-licence" />}
          {error && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{error}</p>}
          <div className="row" style={{ gap: 8, marginTop: 12 }}>
            <Button variant="primary" disabled={busy || empty || tooLong} onClick={save}>{busy ? t("common.saving") : t("common.save")}</Button>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
