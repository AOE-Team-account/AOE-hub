"use client";

import { LicencePicker } from "@/components/files/LicencePicker";
import { cleanLicence, DEFAULT_LICENCE, type Licence } from "@/lib/files/licences";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { HtmlEditor } from "@/components/ui/HtmlEditorLazy";
import { markdownToHtml } from "@/lib/html/markdown-to-html";
import { cleanCustomKind, validCustomKind, CUSTOM_KIND_MAX } from "@/lib/posts/custom-kind";
import type { ExperienceCategory } from "@/lib/types";
import type { UiKey } from "@/lib/i18n/strings";

// Kinds a member can pick for their own post. Buzzora, announcements and video posts keep their kind.
const POST_KINDS: { value: ExperienceCategory; key: UiKey }[] = [
  { value: "question", key: "xnew.cat.question" },
  { value: "starting-out", key: "exp.cat.startingOut" },
  { value: "milestones", key: "exp.cat.milestones" },
  { value: "struggles", key: "exp.cat.struggles" },
  { value: "curriculum-reviews", key: "exp.cat.curriculumReviews" },
  { value: "philosophy", key: "exp.cat.philosophy" },
  { value: "reflections", key: "exp.cat.reflections" },
  { value: "just-sharing", key: "exp.cat.justSharing" },
  { value: "custom", key: "xnew.cat.custom" },
];

export type EditKind = "post" | "file";

// The "Update" form for a member's own post or file. It loads the text exactly as
// it was saved (with its formatting marks), so the writer sees and edits the same
// formatting everyone else sees. Saving goes through /api/my-content/edit, which
// checks that the item is theirs.
export function EditContentModal({ kind, id, onClose, onSaved }: { kind: EditKind; id: string; onClose: () => void; onSaved: (v: { title?: string; text: string; category?: ExperienceCategory; customKind?: string }) => void }) {
  const { t } = useLanguage();
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  // The editor works in HTML. Old posts written with marks are turned into HTML when opened.
  const [html, setHtml] = useState("");
  const [licence, setLicence] = useState<Licence>(DEFAULT_LICENCE);
  const [category, setCategory] = useState<ExperienceCategory | null>(null);
  const [customKind, setCustomKind] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    (async () => {
      const db = createClient();
      const { data } = kind === "file"
        ? await db.from("file_posts").select("title, description, licence, description_html, description_format").eq("id", id).maybeSingle()
        : await db.from("experience_posts").select("title, body, category, custom_kind, board, is_announcement, link_url, body_html, body_format").eq("id", id).maybeSingle();
      if (gone) return;
      const row = (data ?? {}) as { title?: string | null; description?: string | null; body?: string | null; licence?: string | null; category?: ExperienceCategory | null; custom_kind?: string | null; board?: string | null; is_announcement?: boolean | null; link_url?: string | null; body_html?: string | null; body_format?: string | null; description_html?: string | null; description_format?: string | null };
      if (kind === "post" && row.board !== "buzzora" && !row.is_announcement && !row.link_url && row.category && row.category !== "videos") {
        setCategory(row.category);
        setCustomKind(row.custom_kind ?? "");
      }
      if (kind === "file") setLicence(cleanLicence(row.licence) ?? DEFAULT_LICENCE);
      setTitle(row.title ?? "");
      const plain = (kind === "file" ? row.description : row.body) ?? "";
      const saved = kind === "file" ? (row.description_format === "html" ? row.description_html : null) : (row.body_format === "html" ? row.body_html : null);
      setText(plain);
      setHtml(saved || markdownToHtml(plain));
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
      body: JSON.stringify({ kind, id, title, text, html, licence: kind === "file" ? licence : undefined, ...(kind === "post" && category ? { category, customKind: category === "custom" ? cleanCustomKind(customKind) : null } : {}) }),
    });
    setBusy(false);
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { code?: string };
      return setError(d.code === "blocked-link" ? t("edit.blockedLink") : t("edit.failed"));
    }
    onSaved({ title: title.trim() || undefined, text: text.trim(), ...(kind === "post" && category ? { category, customKind: category === "custom" ? cleanCustomKind(customKind) : undefined } : {}) });
  }

  const tooLong = kind === "file" ? text.length > 10000 || title.length > 300 : text.length > 20000 || title.length > 300;
  const empty = kind === "file" ? !title.trim() : !text.trim();
  const customBad = kind === "post" && category === "custom" && !validCustomKind(customKind);

  return (
    <Modal open onClose={onClose} boxClass="edit-modal">
      <div className="edit-modal-head">
        <p role="heading" aria-level={2} className="title" style={{ margin: 0 }}>{t(kind === "file" ? "edit.fileTitle" : "edit.postTitle")}</p>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
      </div>
      {!loaded ? (
        <p className="tiny">{t("common.loading")}</p>
      ) : (
        <>
          <div className="edit-modal-body">
          <label className="field-label" htmlFor="edit-title" style={{ marginTop: 0 }}>{t(kind === "file" ? "upload.titleLabel" : "xnew.postTitle")}</label>
          <input id="edit-title" value={title} maxLength={300} placeholder={kind === "post" ? t("xnew.postTitlePh") : undefined} onChange={(e) => setTitle(e.target.value)} />
          {kind === "post" && category && (
            <>
              <label className="field-label" htmlFor="edit-kind" style={{ marginTop: 0 }}>{t("edit.kind")}</label>
              <select id="edit-kind" value={category} onChange={(e) => setCategory(e.target.value as ExperienceCategory)}>
                {POST_KINDS.map((c) => <option key={c.value} value={c.value}>{t(c.key)}</option>)}
              </select>
              {category === "custom" && (
                <>
                  <label className="field-label" htmlFor="edit-custom-kind">{t("xnew.customKind")}</label>
                  <input id="edit-custom-kind" value={customKind} maxLength={CUSTOM_KIND_MAX} placeholder={t("xnew.customKindPh")} onChange={(e) => setCustomKind(e.target.value)} />
                  <p className="tiny">{t("xnew.customKindHelp")}</p>
                </>
              )}
            </>
          )}
          <label className="field-label" id="edit-text-label">{t(kind === "file" ? "upload.description" : "xnew.story")}</label>
          <HtmlEditor id="edit-text" labelledBy="edit-text-label" value={html} onChange={(h, plain) => { setHtml(h); setText(plain); }} maxChars={kind === "file" ? 10000 : 20000} minHeight={200} />
          {kind === "file" && <LicencePicker value={licence} onChange={setLicence} idPrefix="edit-licence" />}
          </div>
          {error && <p className="tiny" style={{ color: "#b5471f", margin: "8px 0 0" }}>{error}</p>}
          <div className="row edit-modal-foot" style={{ gap: 8 }}>
            <Button variant="primary" disabled={busy || empty || tooLong || customBad} onClick={save}>{busy ? t("common.saving") : t("common.save")}</Button>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
