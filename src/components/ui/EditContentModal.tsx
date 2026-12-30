"use client";

import { LicencePicker } from "@/components/files/LicencePicker";
import { ReplaceFileForm } from "@/components/files/ReplaceFileModal";
import { isLinkOnly } from "@/lib/upload-rules";
import { cleanLicence, DEFAULT_LICENCE, type Licence } from "@/lib/files/licences";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { HtmlEditor } from "@/components/ui/HtmlEditorLazy";
import { PreviewPicker } from "@/components/ui/PreviewPicker";
import { PostPreviewToggle } from "@/components/ui/PostPreviewToggle";
import { markdownToHtml } from "@/lib/html/markdown-to-html";
import { cleanCustomKind, validCustomKind, CUSTOM_KIND_MAX } from "@/lib/posts/custom-kind";
import { cleanPlacement, MEDIA_LIMITS, type MediaPlacement, type MediaRef, type SelectedImage } from "@/lib/media";
import { uploadPreviews } from "@/lib/media-client";
import type { ExperienceCategory } from "@/lib/types";
import type { UiKey } from "@/lib/i18n/strings";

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

const PLACEMENTS: MediaPlacement[] = ["left", "center", "right"];

export type EditKind = "post" | "file";

export function EditContentModal({ kind, id, onClose, onSaved, linksOnly = false }: { kind: EditKind; id: string; onClose: () => void; onSaved: (v: { title?: string; text: string; category?: ExperienceCategory; customKind?: string }) => void; linksOnly?: boolean }) {
  const { t } = useLanguage();
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [html, setHtml] = useState("");
  const [licence, setLicence] = useState<Licence>(DEFAULT_LICENCE);
  const [category, setCategory] = useState<ExperienceCategory | null>(null);
  const [customKind, setCustomKind] = useState("");
  const [existingMedia, setExistingMedia] = useState<MediaRef[]>([]);
  const [newImages, setNewImages] = useState<SelectedImage[]>([]);
  const [fileAssets, setFileAssets] = useState<{ id: string; label: string; scanStatus: string }[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string>("");
  const [isGameOrApp, setIsGameOrApp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ownerType = kind === "file" ? "file" : "experience";
  const maxImages = kind === "file" ? MEDIA_LIMITS.fileImages : MEDIA_LIMITS.experienceImages;

  useEffect(() => {
    let gone = false;
    (async () => {
      const db = createClient();
      const [{ data }, { data: mediaRows }, assetsRes] = await Promise.all([
        kind === "file"
          ? db.from("file_posts").select("title, description, licence, media_type, section, description_html, description_format").eq("id", id).maybeSingle()
          : db.from("experience_posts").select("title, body, category, custom_kind, board, is_announcement, link_url, body_html, body_format").eq("id", id).maybeSingle(),
        db.from("post_media").select("id, kind, placement, sort_order").eq("owner_type", ownerType).eq("owner_id", id).eq("scan_status", "clean").order("sort_order"),
        kind === "file"
          ? db.from("file_assets").select("id, label, scan_status").eq("file_post_id", id).order("created_at", { ascending: true })
          : Promise.resolve({ data: [] as { id: string; label: string; scan_status: string }[] }),
      ]);
      if (gone) return;
      const row = (data ?? {}) as { title?: string | null; description?: string | null; body?: string | null; licence?: string | null; category?: ExperienceCategory | null; custom_kind?: string | null; board?: string | null; is_announcement?: boolean | null; link_url?: string | null; body_html?: string | null; body_format?: string | null; description_html?: string | null; description_format?: string | null };
      if (kind === "post" && row.board !== "buzzora" && !row.is_announcement && !row.link_url && row.category && row.category !== "videos") {
        setCategory(row.category);
        setCustomKind(row.custom_kind ?? "");
      }
      if (kind === "file") {
        setLicence(cleanLicence(row.licence) ?? DEFAULT_LICENCE);
        const mt = (row as { media_type?: string | null }).media_type ?? "";
        setIsGameOrApp(isLinkOnly(mt, (row as { section?: string | null }).section));
        const loadedAssets = ((assetsRes.data ?? []) as { id: string; label: string; scan_status: string }[]).map((a) => ({
          id: a.id,
          label: a.label,
          scanStatus: a.scan_status,
        }));
        setFileAssets(loadedAssets);
        if (loadedAssets.length > 0) setSelectedAssetId(loadedAssets[0].id);
      }
      setTitle(row.title ?? "");
      const plain = (kind === "file" ? row.description : row.body) ?? "";
      const savedHtml = kind === "file"
        ? (row.description_format === "html" ? row.description_html : null)
        : (row.body_format === "html" ? row.body_html : null);
      setText(plain);
      setHtml(savedHtml ?? markdownToHtml(plain));
      setExistingMedia(
        ((mediaRows ?? []) as { id: string; kind: "image" | "video"; placement?: string | null }[]).map((m) => ({
          id: m.id,
          kind: m.kind,
          placement: cleanPlacement(m.placement),
        }))
      );
      setLoaded(true);
    })();
    return () => { gone = true; };
  }, [kind, id, ownerType]);

  const max = kind === "file" ? 10000 : 20000;
  const empty = kind === "file" ? (!title.trim() || !text.trim()) : !text.trim();
  const tooLong = text.length > max;
  const customBad = category === "custom" && !validCustomKind(customKind);
  const existingImageCount = existingMedia.filter((m) => m.kind === "image").length;
  const remainingImageSlots = Math.max(0, maxImages - existingImageCount);

  async function updateExistingPlacement(mediaId: string, placement: MediaPlacement) {
    setExistingMedia((prev) => prev.map((m) => (m.id === mediaId ? { ...m, placement } : m)));
    await fetch(`/api/media/${mediaId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ placement }),
    }).catch(() => null);
  }

  async function removeExistingImage(mediaId: string) {
    const res = await fetch(`/api/media/${mediaId}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) setExistingMedia((prev) => prev.filter((m) => m.id !== mediaId));
  }

  async function save() {
    if (busy || empty || tooLong || customBad) return;
    setBusy(true); setError(null);
    const body = kind === "file"
      ? { kind, id, title: title.trim(), text: text.trim(), html, licence }
      : {
          kind,
          id,
          title: title.trim() || null,
          text: text.trim(),
          html,
          ...(category ? { category, customKind: category === "custom" ? cleanCustomKind(customKind) : null } : {}),
        };
    try {
      const res = await fetch("/api/my-content/edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        setError(d.code === "blocked-link" ? t("upload.linkBlocked") : d.error || t("profile.saveError"));
        return;
      }
      if (newImages.length > 0) {
        await uploadPreviews(ownerType, id, newImages);
      }
      onSaved({
        title: title.trim() || undefined,
        text: text.trim(),
        ...(category ? { category, customKind: category === "custom" ? cleanCustomKind(customKind) : undefined } : {}),
      });
      // Always close the popup after a successful save (Profile "Update" and the card menu's Edit).
      onClose();
    } catch {
      setError(t("edit.networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} boxClass="edit-modal" ariaLabelledBy="edit-modal-title">
      <div className="row between" style={{ marginBottom: 8 }}>
        <p id="edit-modal-title" role="heading" aria-level={2} className="title" style={{ margin: 0 }}>
          {t(kind === "file" ? (linksOnly ? "edit.fileTitleLink" : "edit.fileTitle") : "edit.postTitle")}
        </p>
        <button className="btn small" type="button" onClick={onClose}>{t("common.cancel")}</button>
      </div>
      {!loaded ? (
        <p className="tiny">{t("common.loading")}</p>
      ) : (
        <>
          <div className="edit-modal-body">
            <label className="field-label" htmlFor="edit-title">{t(kind === "file" ? (linksOnly ? "upload.titleLink" : "upload.title") : "xnew.postTitle")}</label>
            <input id="edit-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
            {kind === "post" && category && (
              <>
                <label className="field-label" htmlFor="edit-category">{t("xnew.kind")}</label>
                <select id="edit-category" value={category} onChange={(e) => setCategory(e.target.value as ExperienceCategory)}>
                  {POST_KINDS.map((o) => <option key={o.value} value={o.value}>{t(o.key)}</option>)}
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
            <HtmlEditor id="edit-text" labelledBy="edit-text-label" value={html} onChange={(h, plain) => { setHtml(h); setText(plain); }} maxChars={max} minHeight={200} />

            {existingMedia.filter((m) => m.kind === "image").length > 0 && (
              <div style={{ marginTop: 14 }}>
                <label className="field-label">{t("previews.existingImages")}</label>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {existingMedia.filter((m) => m.kind === "image").map((m) => (
                    <div key={m.id} className="card" style={{ padding: 8, margin: 0, background: "var(--bg)" }}>
                      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={"/api/media/" + m.id} alt="" style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)" }} />
                        <div className="row wrap" style={{ gap: 6, alignItems: "center", flex: 1 }}>
                          <span className="tiny">{t("previews.placementLabel")}:</span>
                          {PLACEMENTS.map((pl) => (
                            <button
                              key={pl}
                              type="button"
                              className={`btn small${(m.placement ?? "center") === pl ? " primary" : ""}`}
                              aria-pressed={(m.placement ?? "center") === pl}
                              onClick={() => void updateExistingPlacement(m.id, pl)}
                            >
                              {t(`previews.placement.${pl}` as const)}
                            </button>
                          ))}
                        </div>
                        <button type="button" className="btn small" onClick={() => void removeExistingImage(m.id)}>
                          {t("previews.remove")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {remainingImageSlots > 0 && (
              <PreviewPicker maxImages={remainingImageSlots} images={newImages} onChange={(imgs) => setNewImages(imgs)} />
            )}

            <PostPreviewToggle
              title={title}
              bodyHtml={html}
              bodyText={text}
              existingMedia={existingMedia}
              selectedImages={newImages}
            />

            {kind === "file" && <LicencePicker value={licence} onChange={setLicence} idPrefix="edit-licence" linkOnly={linksOnly} />}
            {kind === "file" && fileAssets.length > 0 && (
              <div className="card" style={{ marginTop: 14, padding: 12, background: "var(--bg)" }}>
                <p role="heading" aria-level={3} className="title" style={{ margin: "0 0 8px", fontSize: 15 }}>
                  {t(linksOnly ? "file.replace.titleLink" : "file.replace.title")}
                </p>
                {fileAssets.length > 1 && (
                  <>
                    <label className="field-label" htmlFor="edit-replace-asset">{t("file.replace.selectAsset")}</label>
                    <select
                      id="edit-replace-asset"
                      value={selectedAssetId}
                      onChange={(e) => setSelectedAssetId(e.target.value)}
                      style={{ marginBottom: 8 }}
                    >
                      {fileAssets.map((a) => (
                        <option key={a.id} value={a.id}>{a.label}</option>
                      ))}
                    </select>
                  </>
                )}
                {(() => {
                  const active = fileAssets.find((a) => a.id === selectedAssetId) ?? fileAssets[0];
                  return active ? (
                    <ReplaceFileForm
                      postId={id}
                      assetId={active.id}
                      assetLabel={active.label}
                      isGameOrApp={isGameOrApp || linksOnly}
                      linkOnlyPost={linksOnly}
                      idPrefix={"edit-replace-" + active.id}
                    />
                  ) : null;
                })()}
              </div>
            )}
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
