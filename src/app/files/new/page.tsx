"use client";

import { LicencePicker } from "@/components/files/LicencePicker";
import { DEFAULT_LICENCE, LICENCE_URL, type Licence } from "@/lib/files/licences";
import { HtmlEditor } from "@/components/ui/HtmlEditorLazy";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useRequireAuthPage } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { formatBytes } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { UiKey } from "@/lib/i18n/strings";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { BackLink } from "@/components/ui/BackLink";
import { Button } from "@/components/ui/Button";
import { DEFAULT_MAX_FILE_BYTES, isLinkOnly } from "@/lib/upload-rules";
import { youtubeVideoId } from "@/lib/links/youtube";
import { pickedFileProblem, uploadCodeKey } from "@/lib/files/upload-messages";
import { checkLinkSafety } from "@/lib/links/safety";
import { MyLinkSites } from "@/components/files/MyLinkSites";
import { YouTubePreview } from "@/components/files/YouTubePreview";
import { PreviewPicker } from "@/components/ui/PreviewPicker";
import { PostPreviewToggle } from "@/components/ui/PostPreviewToggle";
import { MEDIA_LIMITS, type SelectedImage } from "@/lib/media";
import { uploadPreviews } from "@/lib/media-client";
import { sendFile, type SentPart, type UploadInstruction } from "@/lib/upload-client";
import { CONTACT_EMAIL } from "@/lib/site";
import { ChipRow } from "@/components/ui/ChipRow";
import { Segmented } from "@/components/ui/Segmented";
import { PinOnPostOption, pinAfterPost, useCanPin } from "@/components/profile/PinOnPost";
import type { Authorship, FileSection, MediaType } from "@/lib/types";

const MEDIA_TYPES: { value: MediaType; key: UiKey }[] = [
  { value: "document", key: "files.media.document" },
  { value: "image", key: "files.media.image" },
  { value: "audio", key: "files.media.audio" },
  { value: "video", key: "files.media.video" },
  { value: "game", key: "files.media.gameOnly" },
  { value: "app", key: "files.media.app" },
  { value: "webapp", key: "files.media.webapp" },
  { value: "code", key: "files.media.code" },
  { value: "skill", key: "files.media.skill" },
  { value: "other", key: "files.media.other" },
];

const SECTIONS: { value: FileSection; key: UiKey }[] = [
  { value: "curriculum", key: "files.section.curriculum" },
  { value: "games", key: "files.section.games" },
  { value: "books", key: "files.section.books" },
  { value: "cards", key: "files.section.cards" },
  { value: "songs", key: "files.section.songs" },
  { value: "art", key: "files.section.art" },
  { value: "printables", key: "files.section.printables" },
  { value: "apps", key: "files.section.apps" },
  { value: "other", key: "files.section.other" },
];

const AUTHORSHIP_OPTIONS: { value: Authorship; key: UiKey }[] = [
  { value: "original", key: "upload.authorship.original" },
  { value: "remix", key: "upload.authorship.remix" },
  { value: "notmine", key: "upload.authorship.notmine" },
];

interface FileRow {
  kind: "file" | "link";
  label: string;
  file: File | null;
  url: string;
}

const newRow = (kind: "file" | "link" = "file"): FileRow => ({ kind, label: "", file: null, url: "" });
const usable = (r: FileRow) => (r.kind === "file" ? !!r.file : r.url.trim().length > 0);

/** The same link-safety check the submit and the server use, shown under the link while typing. */
function linkWarningKey(url: string): UiKey | null {
  const text = url.trim();
  if (!text) return null;
  const safety = checkLinkSafety(text);
  if (safety.ok) return null;
  if (safety.reason === "https_required") return "error.httpsRequired";
  return safety.reason === "shortener_blocked" ? "error.shortenerBlocked" : "error.redirectorBlocked";
}

export default function UploadFilePage() {
  const { t } = useLanguage();
  const ready = useRequireAuthPage("/files");
  const router = useRouter();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionHtml, setDescriptionHtml] = useState("");
  const [mediaType, setMediaType] = useState<MediaType>("document");
  const [section, setSection] = useState<FileSection>("curriculum");
  const [authorship, setAuthorship] = useState<Authorship>("original");
  const [rows, setRows] = useState<FileRow[]>([newRow()]);
  const [madeWithAi, setMadeWithAi] = useState(false);
  const [pinIt, setPinIt] = useState(false);
  const canPin = useCanPin();
  const [previewImages, setPreviewImages] = useState<SelectedImage[]>([]);
  const [maxBytes, setMaxBytes] = useState(DEFAULT_MAX_FILE_BYTES);
  const [canSetCurriculum, setCanSetCurriculum] = useState(false);
  const [aoeCurriculum, setAoeCurriculum] = useState(false);
  const [offerLink, setOfferLink] = useState<number | null>(null);
  const [previewVideos, setPreviewVideos] = useState<File[]>([]);
  const [hosts, setHosts] = useState<{ host: string; name: string }[]>([]);
  const { user, hydrated } = useAuth();
  const [acknowledged, setAcknowledged] = useState(false);
  const [licence, setLicence] = useState<Licence>(DEFAULT_LICENCE);
  const [submitting, setSubmitting] = useState(false);
  // True once the post is published: the button stays disabled so a second click can't post it twice.
  const [posted, setPosted] = useState(false);
  // Blocks a second submit that starts before React has re-drawn the disabled button.
  const inFlight = useRef(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileTypeWarning, setFileTypeWarning] = useState<string | null>(null);
  const fileInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    createClient()
      .from("approved_link_hosts")
      .select("host, name")
      .order("name")
      .then(({ data }) => setHosts((data ?? []) as { host: string; name: string }[]));
  }, []);

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    let live = true;
    fetch("/api/upload/options")
      .then((res) => (res.ok ? res.json() : null))
      .then((o) => {
        if (!live || !o) return;
        if (Number(o.maxBytes) > 0) setMaxBytes(Number(o.maxBytes));
        setCanSetCurriculum(o.canSetCurriculum === true);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [userId]);

  if (!hydrated) return <p className="muted">{t("common.loading")}</p>;
  if (!ready) return null;

  const linkOnly = isLinkOnly(mediaType, section);
  // Link wording when the post will hold only links (no uploaded file picked).
  const linksOnlyPost = !rows.some((r) => r.kind === "file" && r.file) && (linkOnly || rows.some((r) => r.kind === "link"));
  const previewLinks = rows.filter((r) => r.kind === "link" && youtubeVideoId(r.url.trim())).map((r) => r.url.trim());
  const licenceUrl = LICENCE_URL[licence];
  const canSubmit = acknowledged && title.trim() && description.trim() && description.length <= 10000 && rows.some(usable);

  function chooseKind(nextMedia: MediaType, nextSection: FileSection) {
    setMediaType(nextMedia);
    setSection(nextSection);
    if (isLinkOnly(nextMedia, nextSection)) {
      setRows((prev) => prev.map((r) => (r.kind === "file" ? { kind: "link", label: r.label, file: null, url: r.url } : r)));
      setFileTypeWarning(null);
      setOfferLink(null);
    }
  }

  function updateRow(i: number, patch: Partial<FileRow>) {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  async function submit() {
    if (inFlight.current || posted) return;
    const fileRows = rows.filter((r) => r.kind === "file" && r.file);
    const linkRows = rows.filter((r) => r.kind === "link" && r.url.trim());
    if (!title.trim() || !description.trim() || fileRows.length + linkRows.length === 0) return;

    // Early, friendly check in the browser; the server checks every link again.
    for (const r of linkRows) {
      const safety = checkLinkSafety(r.url.trim());
      if (!safety.ok && safety.reason !== "https_required") {
        setError(t(safety.reason === "shortener_blocked" ? "error.shortenerBlocked" : "error.redirectorBlocked"));
        return;
      }
    }

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setStatusMessage(t("upload.scanning"));
    const fail = (message: string) => {
      inFlight.current = false;
      setError(message);
      setSubmitting(false);
      setStatusMessage(null);
    };
    const contactEmail = CONTACT_EMAIL ?? "";

    let createdPostId: string | null = null;
    const cleanupPendingPost = async () => {
      if (!createdPostId) return;
      const idToClean = createdPostId;
      createdPostId = null;
      await fetch("/api/upload/abort", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ postId: idToClean }),
      }).catch(() => undefined);
    };
    try {
      // 1. Tell the hub what is coming; it checks everything and hands back private upload addresses.
      const res = await fetch("/api/upload/init", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          descriptionHtml,
          section,
          mediaType,
          authorship,
          madeWithAi,
          licence,
          aoeCurriculum: canSetCurriculum && aoeCurriculum && fileRows.length > 0,
          labels: fileRows.map((r) => r.label || r.file!.name),
          files: fileRows.map((r) => ({ name: r.file!.name, size: r.file!.size, type: r.file!.type })),
          links: linkRows.map((r) => ({ label: r.label, url: r.url.trim() })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "blocked-type") return fail(t("upload.blockedType"));
        const codeKey = uploadCodeKey(data.code);
        if (codeKey) return fail(t(codeKey, { size: formatBytes(Number(data.max) || maxBytes) }));
        if (data.code === "link-host") return fail(t("upload.linkBadHost"));
        if (data.code === "link-invalid") return fail(t("upload.linkInvalid"));
        if (data.code === "link-blocked") return fail(t("upload.linkBlocked"));
        if (data.code === "daily-limit") {
          return fail(
            data.filesLeft > 0 && data.bytesLeft > 0
              ? t("upload.limitReached", { files: data.filesLeft, size: formatBytes(data.bytesLeft) })
              : t("upload.limitNone")
          );
        }
        return fail(res.status === 429 ? friendlyError(t, "", { status: 429 }) : t("upload.sendFailed", { email: contactEmail }));
      }

      createdPostId = typeof data.postId === "string" ? data.postId : null;

      // 2. Send each file straight to private storage.
      const instructions = data.files as UploadInstruction[];
      // Send up to 3 files at the same time instead of one after another.
      // Every file still goes through the same send and, later, the same server checks.
      const sentParts: { assetId: string; parts: SentPart[] }[] = new Array(instructions.length);
      let nextFile = 0;
      let sendError: unknown = null;
      // One steady overall progress for all files together. It never jumps backwards:
      // a retried part or another file starting cannot lower the shown percentage.
      const totalBytes = instructions.reduce((n, _ins, i) => n + (fileRows[i].file?.size ?? 0), 0);
      const sentBytes: number[] = new Array(instructions.length).fill(0);
      const finished: boolean[] = new Array(instructions.length).fill(false);
      let shownPercent = 0;
      const showOverall = () => {
        const sent = sentBytes.reduce((n, v) => n + v, 0);
        const percent = totalBytes > 0 ? Math.min(100, Math.floor((sent / totalBytes) * 100)) : 100;
        shownPercent = Math.max(shownPercent, percent);
        const done = finished.filter(Boolean).length;
        setStatusMessage(t("upload.sendingOverall", { done: Math.min(instructions.length, done + (done < instructions.length ? 1 : 0)), total: instructions.length, percent: shownPercent }));
      };
      const sendWorker = async () => {
        for (;;) {
          const i = nextFile++;
          if (i >= instructions.length || sendError) return;
          const file = fileRows[i].file!;
          try {
            showOverall();
            const parts = await sendFile(file, instructions[i], (bytes) => {
              sentBytes[i] = Math.max(sentBytes[i], Math.min(file.size, bytes));
              showOverall();
            });
            sentBytes[i] = file.size;
            finished[i] = true;
            showOverall();
            sentParts[i] = { assetId: instructions[i].assetId, parts };
          } catch (err) {
            sendError = err ?? new Error("send failed");
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, instructions.length) }, () => sendWorker()));
      if (sendError) throw sendError;

      // 3. Say they have all arrived; the hub starts the virus scan.
      if (instructions.length > 0) {
        setStatusMessage(t("upload.checkingFiles"));
        const done = await fetch("/api/upload/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ postId: data.postId, files: sentParts }),
        });
        const doneData = await done.json().catch(() => ({}));
        const failed = ((doneData.results ?? []) as { status: string; code?: string; error?: string }[]).find((r) => r.status === "failed");
        if (!done.ok || failed) {
          await cleanupPendingPost();
          if (failed?.code === "archive") return fail(t("upload.archiveRefused"));
          if (failed?.code === "file-blocked") return fail(t("upload.fileBlocked"));
          if (failed?.code === "blocked-type") return fail(t("upload.blockedType"));
          return fail(t("upload.sendFailed", { email: contactEmail }));
        }
        createdPostId = null;
      }

      const previews = [...previewImages, ...previewVideos];
      if (previews.length > 0) {
        const failedPreviews = await uploadPreviews("file", data.postId, previews, (done, total) =>
          setStatusMessage(t("previews.uploading", { done, total }))
        );
        if (failedPreviews > 0) window.alert(t("previews.failedSome", { n: failedPreviews }));
      }
      // Answerers and Verified members can pin the new file to the top of the board (after it was sent and scanned).
      if (canPin && pinIt && !(await pinAfterPost("file", data.postId as string))) window.alert(t("pins.notPinned"));
      // Keep the button disabled and say it worked while the new post's page loads.
      setPosted(true);
      setStatusMessage(t("upload.posted"));
      router.push(`/files/${data.postId}`);
    } catch {
      await cleanupPendingPost();
      fail(t("upload.sendFailed", { email: contactEmail }));
    }
  }

  return (
    <>
      <BackLink href="/files" label={t("common.cancel")} />
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 14 }}>{t(linksOnlyPost ? "upload.titleLink" : "upload.title")}</p>

      <label className="field-label">{t("upload.titleLabel")}</label>
      <input placeholder={t("upload.titlePlaceholder")} value={title} onChange={(e) => setTitle(e.target.value)} />

      <label className="field-label" id="file-description-label">{t("upload.description")}</label>
      <HtmlEditor labelledBy="file-description-label" placeholder={t("upload.descriptionPlaceholder")} value={descriptionHtml} onChange={(html, text) => { setDescriptionHtml(html); setDescription(text); }} maxChars={10000} minHeight={110} />

      <label className="field-label">{t("upload.mediaType")}</label>
      <ChipRow options={MEDIA_TYPES.map((o) => ({ value: o.value, label: t(o.key) }))} value={mediaType} onChange={(v) => chooseKind(v, section)} />

      <label className="field-label">{t("upload.section")}</label>
      <select value={section} onChange={(e) => chooseKind(mediaType, e.target.value as FileSection)}>
        {SECTIONS.map((s) => (
          <option key={s.value} value={s.value}>{t(s.key)}</option>
        ))}
      </select>

      <label className="field-label">{t("upload.originalQ")}</label>
      <Segmented options={AUTHORSHIP_OPTIONS.map((o) => ({ value: o.value, label: t(o.key) }))} value={authorship} onChange={setAuthorship} />
      {authorship === "remix" && (
        <div style={{ marginTop: 10 }}>
          <input placeholder={t("upload.remixPlaceholder")} />
        </div>
      )}

      <label className="field-label">{t(linksOnlyPost ? "upload.links" : "upload.files")}</label>
      <p className="tiny" style={{ marginBottom: 8 }}>
        {t(linksOnlyPost ? "upload.linksHelp" : "upload.filesHelp")}
      </p>
      {rows.map((row, i) => (
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }} key={i}>
          <select
            value={row.kind}
            onChange={(e) => {
              const kind = e.target.value as "file" | "link";
              // Switching between File and Link: the old file's warning (e.g. a refused .zip) no longer applies.
              if (offerLink === i) {
                setFileTypeWarning(null);
                setOfferLink(null);
              }
              updateRow(i, kind === "link" ? { kind, file: null } : { kind });
            }}
            style={{ width: "auto" }}
            aria-label={t(linksOnlyPost ? "upload.links" : "upload.files")}
          >
            {!linkOnly && <option value="file">{t("upload.rowFile")}</option>}
            <option value="link">{t("upload.rowLink")}</option>
          </select>
          <input
            placeholder={t("upload.labelPlaceholder")}
            style={{ flex: 1, minWidth: 160 }}
            value={row.label}
            onChange={(e) => updateRow(i, { label: e.target.value })}
          />
          {row.kind === "file" ? (
            <>
              <input
                ref={(el) => {
                  fileInputRefs.current[i] = el;
                }}
                type="file"
                style={{ display: "none" }}
                onChange={(e) => {
                  const picked = e.target.files?.[0] ?? null;
                  const problem = picked ? pickedFileProblem(picked, maxBytes, mediaType) : null;
                  if (picked && problem) {
                    updateRow(i, { file: null });
                    setFileTypeWarning(`${picked.name}: ${t(problem.key, { size: formatBytes(maxBytes) })}`);
                    setOfferLink(i);
                    e.target.value = "";
                    return;
                  }
                  setFileTypeWarning(null);
                  setOfferLink(null);
                  updateRow(i, { file: picked });
                }}
              />
              <button className="btn small" type="button" onClick={() => fileInputRefs.current[i]?.click()}>
                {row.file ? row.file.name.slice(0, 20) : t("upload.chooseFile")}
              </button>
            </>
          ) : (
            <input
              placeholder={t("upload.linkUrl")}
              style={{ flex: 2, minWidth: 220 }}
              value={row.url}
              inputMode="url"
              onChange={(e) => updateRow(i, { url: e.target.value })}
              aria-invalid={linkWarningKey(row.url) ? true : undefined}
            />
          )}
          {row.kind === "link" && linkWarningKey(row.url) && (
            <p className="muted" role="alert" style={{ flexBasis: "100%", color: "#b5471f", margin: "4px 0 0" }}>
              {t(linkWarningKey(row.url)!)}
            </p>
          )}
          {row.kind === "link" && row.url.trim() && (
            <div style={{ flexBasis: "100%" }}>
              <YouTubePreview url={row.url.trim()} />
            </div>
          )}
          {rows.length > 1 && (
            <button className="btn small" type="button" onClick={() => { setRows((r) => r.filter((_, idx) => idx !== i)); setOfferLink(null); setFileTypeWarning(null); }}>
              {t("upload.linkRemove")}
            </button>
          )}
        </div>
      ))}
      <button className="btn small" type="button" onClick={() => setRows((r) => [...r, newRow(linkOnly ? "link" : "file")])}>
        {t(linksOnlyPost ? "upload.addAnotherLink" : "upload.addAnother")}
      </button>
      {fileTypeWarning && (
        <p className="tiny" role="alert" style={{ color: "#b5471f", marginTop: 8 }}>
          {fileTypeWarning}
        </p>
      )}
      {fileTypeWarning && offerLink !== null && !linkOnly && (
        <Button
          size="small"
          style={{ marginTop: 8 }}
          onClick={() => {
            updateRow(offerLink, { kind: "link", file: null, url: "" });
            setFileTypeWarning(null);
            setOfferLink(null);
          }}
        >
          {t("upload.useLinkInstead")}
        </Button>
      )}
      {linkOnly && (
        <p className="tiny" style={{ marginTop: 10 }}>{t("upload.linkOnly")}</p>
      )}
      {rows.some((r) => r.kind === "link") && (
        <div style={{ marginTop: 10 }}>
          <p className="tiny">{t("upload.linkHelp", { sites: hosts.map((h) => h.name).join(", ") || "—" })}</p>
          <MyLinkSites />
        </div>
      )}

      <PreviewPicker allowVideos maxImages={MEDIA_LIMITS.fileImages} images={previewImages} videos={previewVideos} onChange={(i, v) => { setPreviewImages(i); setPreviewVideos(v); }} />
      <PostPreviewToggle title={title} bodyHtml={descriptionHtml} bodyText={description} selectedImages={previewImages} selectedVideos={previewVideos} linkUrls={previewLinks} />

      <label className="check-item" style={{ alignItems: "flex-start", marginTop: 16 }}>
        <input type="checkbox" checked={madeWithAi} onChange={(e) => setMadeWithAi(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span>
          {t("upload.madeWithAi")}
          <br />
          <span className="tiny">{t("upload.madeWithAiHelp")}</span>
        </span>
      </label>

      {canSetCurriculum && !linkOnly && (
        <label className="check-item" style={{ alignItems: "flex-start", marginTop: 12 }}>
          <input type="checkbox" role="switch" checked={aoeCurriculum} onChange={(e) => setAoeCurriculum(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
          <span>
            {t("upload.curriculum")}
            <br />
            <span className="tiny">{t("upload.curriculumHelp")}</span>
          </span>
        </label>
      )}

      <PinOnPostOption checked={pinIt} onChange={setPinIt} />

      <LicencePicker value={licence} onChange={setLicence} idPrefix="upload-licence" linkOnly={linksOnlyPost} />

      <div className="card" style={{ background: "var(--bg)", borderStyle: "dashed", marginTop: 18 }}>
        <p className="muted" style={{ marginBottom: 10 }}>
          {t(linksOnlyPost ? "upload.freeNoticeLink" : "upload.freeNotice")}
        </p>
        {/* The licence link follows the licence chosen above; "All rights reserved" has no licence page. */}
        {licenceUrl && (
          <p className="tiny" style={{ marginBottom: 10 }}>
            <a href={licenceUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-link)" }}>{licenceUrl}</a>
          </p>
        )}
        <Button onClick={() => setAcknowledged(true)} disabled={acknowledged}>
          {acknowledged ? t("upload.acknowledged") : t("upload.aware")}
        </Button>
      </div>

      {statusMessage && (
        <p className="muted" style={{ marginTop: 10 }}>
          {statusMessage}
        </p>
      )}
      {error && (
        <p className="muted" style={{ color: "#b5471f", marginTop: 10 }}>
          {error}
        </p>
      )}

      <Button variant="primary" style={{ width: "100%", marginTop: 14 }} disabled={!canSubmit || submitting || posted} onClick={submit}>
        {posted ? t("upload.posted") : submitting ? t("upload.uploading") : t("upload.post")}
      </Button>
      {!submitting && !canSubmit && (() => {
        const missing: string[] = [];
        if (!title.trim()) missing.push(t("upload.missingTitle"));
        if (!description.trim()) missing.push(t("upload.missingDescription"));
        if (!rows.some(usable)) missing.push(t(linksOnlyPost ? "upload.missingLink" : "upload.missingFile"));
        if (!acknowledged) missing.push(t(rows.some((r) => r.kind === "link") && !rows.some((r) => r.kind === "file" && r.file) ? "upload.missingNoticeLink" : "upload.missingNotice"));
        return missing.length > 0 ? (
          <p className="tiny muted" style={{ marginTop: 6 }}>
            {t(linksOnlyPost ? "upload.missingPrefixLink" : "upload.missingPrefix", { items: missing.join(" · ") })}
          </p>
        ) : null;
      })()}
    </>
  );
}
