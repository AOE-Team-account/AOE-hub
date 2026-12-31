"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth, useRequireAuthPage } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";
import { friendlyWriteMessage } from "@/lib/i18n/friendly-error";
import { PreviewPicker } from "@/components/ui/PreviewPicker";
import { PostPreviewToggle } from "@/components/ui/PostPreviewToggle";
import { MEDIA_LIMITS, type SelectedImage } from "@/lib/media";
import { uploadPreviewsDetailed, type UploadablePreview } from "@/lib/media-client";
import { rememberJustPostedPreviews } from "@/lib/media-handoff";
import { BackLink } from "@/components/ui/BackLink";
import { Button } from "@/components/ui/Button";
import { HtmlEditor } from "@/components/ui/HtmlEditorLazy";
import { PinOnPostOption, pinAfterPost, useCanPin } from "@/components/profile/PinOnPost";
import type { ExperienceCategory } from "@/lib/types";
import { validCustomKind, CUSTOM_KIND_MAX } from "@/lib/posts/custom-kind";

const CATEGORIES: { value: ExperienceCategory; key: UiKey }[] = [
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

export default function NewExperiencePostPage() {
  const { t } = useLanguage();
  const ready = useRequireAuthPage("/experience");
  const { user, hydrated } = useAuth();
  const router = useRouter();
  const [acknowledged, setAcknowledged] = useState(false);
  const [category, setCategory] = useState<ExperienceCategory>("starting-out");
  const [customKind, setCustomKind] = useState("");
  const customBad = category === "custom" && !validCustomKind(customKind);
  // What the editor holds: HTML for saving, plain text for the checks on this page.
  const [title, setTitle] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [body, setBody] = useState("");
  const [madeWithAi, setMadeWithAi] = useState(false);
  const [pinIt, setPinIt] = useState(false);
  const canPin = useCanPin();
  const [previewImages, setPreviewImages] = useState<SelectedImage[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  const inFlight = useRef(false);
  const savedPostId = useRef<string | null>(null);
  const picturesDone = useRef(false);
  const pendingPictures = useRef<SelectedImage[] | null>(null);
  const uploadedPictures = useRef<SelectedImage[]>([]);
  const currentPictures = useRef<SelectedImage[]>([]);

  if (!hydrated) return <p className="muted">{t("common.loading")}</p>;
  if (!ready) return null;

  async function submit() {
    if (!user || !body.trim() || customBad || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    // The post was already saved on an earlier try whose pictures failed: only retry the pictures.
    if (savedPostId.current) {
      await finishWithPictures(savedPostId.current);
      return;
    }
    // Saved through the hub's server (Dec 17, 2026), which cleans the formatting first.
    const res = await fetch("/api/experience/post", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category, customKind: category === "custom" ? customKind : undefined, title: title.trim() || undefined, html: bodyHtml, madeWithAi }),
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => ({}))) as { id?: string; error?: string; code?: string }) : { error: "network" };
    const created = res?.ok && answer.id ? { id: answer.id } : null;
    if (!created) {
      inFlight.current = false;
      setSubmitting(false);
      setError(friendlyWriteMessage(t, { code: answer.code, message: answer.error }, { status: res?.status, writer: user ?? undefined }));
      return;
    }
    savedPostId.current = created.id;
    await finishWithPictures(created.id);
  }

  // Current choices that have not been added to the post yet. Changing the placement
  // keeps the same File, so an already uploaded picture is not sent again.
  function remainingPictures(images: SelectedImage[]): SelectedImage[] {
    const uploaded = uploadedPictures.current.map((image) => image.file);
    return images.filter((image) => {
      const index = uploaded.indexOf(image.file);
      if (index === -1) return true;
      uploaded.splice(index, 1);
      return false;
    });
  }

  // Sends the pictures, then opens the new post. Never stays on "Posting…": every
  // picture upload has a timeout, and a failure shows a message and brings the button back.
  async function finishWithPictures(postId: string) {
    let pictureProblem = false;
    try {
      if (previewImages.length > 0 && !picturesDone.current) {
        const toSend = pendingPictures.current !== null ? remainingPictures(previewImages) : previewImages;
        const { failed, failedItems } = await uploadPreviewsDetailed("experience", postId, toSend);
        const unmatched: UploadablePreview[] = [...failedItems];
        for (const item of toSend) {
          const index = unmatched.indexOf(item);
          if (index === -1) uploadedPictures.current.push(item);
          else unmatched.splice(index, 1);
        }
        // Only the pictures that failed are sent again on the next try, so none is added twice.
        pendingPictures.current = failedItems as SelectedImage[];
        // Adding a picture can finish after its file has been shrunk, while an upload is running.
        if (currentPictures.current !== previewImages) {
          const remaining = remainingPictures(currentPictures.current);
          pendingPictures.current = remaining;
          if (remaining.length > 0 || failed > 0) {
            pictureProblem = true;
            savedPostId.current = postId;
            setError(t("previews.failedSome", { n: remaining.length || failed }));
            return;
          }
        }
        if (failed > 0) {
          pictureProblem = true;
          savedPostId.current = postId;
          setError(t("previews.failedSome", { n: failed }));
          return;
        }
        picturesDone.current = true;
        // Keep small local copies so the author sees the pictures at once on the new post page,
        // while the virus check is still running (only checked pictures come from the server).
        await rememberJustPostedPreviews(postId, previewImages);
      }
      // Answerers and Verified members can pin the new post to the top of the board.
      if (canPin && pinIt && !(await pinAfterPost("post", postId))) window.alert(t("pins.notPinned"));
      setPosted(true);
      router.push(`/experience/${postId}`);
    } catch {
      pictureProblem = true;
      setError(t("previews.failedSome", { n: previewImages.length }));
    } finally {
      if (pictureProblem) {
        inFlight.current = false;
        setSubmitting(false);
      }
    }
  }

  const missingExp: string[] = [];
  if (customBad) missingExp.push(t("xnew.missingCustomKind"));
  if (!body.trim()) missingExp.push(t("xnew.missingStory"));
  if (!acknowledged) missingExp.push(t("xnew.missingNotice"));

  return (
    <>
      <BackLink href="/experience" label={t("common.cancel")} />
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 14 }}>{t("xnew.title")}</p>

      <label className="field-label">{t("xnew.kind")}</label>
      <select value={category} onChange={(e) => setCategory(e.target.value as ExperienceCategory)}>
        {CATEGORIES.map((c) => (
          <option key={c.value} value={c.value}>{t(c.key)}</option>
        ))}
      </select>
      {category === "custom" && (
        <>
          <label className="field-label" htmlFor="custom-kind">{t("xnew.customKind")}</label>
          <input id="custom-kind" value={customKind} maxLength={CUSTOM_KIND_MAX} placeholder={t("xnew.customKindPh")} onChange={(e) => setCustomKind(e.target.value)} aria-describedby="custom-kind-help" />
          <p id="custom-kind-help" className="tiny">{t("xnew.customKindHelp")}</p>
        </>
      )}

      <label className="field-label" htmlFor="exp-title">{t("xnew.postTitle")}</label>
      <input id="exp-title" value={title} maxLength={300} placeholder={t("xnew.postTitlePh")} onChange={(e) => setTitle(e.target.value)} />
      <label className="field-label" id="xnew-story-label">{t("xnew.story")}</label>
      <HtmlEditor labelledBy="xnew-story-label" placeholder={t("xnew.storyPlaceholder")} value={bodyHtml} onChange={(html, text) => { setBodyHtml(html); setBody(text); }} maxChars={20000} />

      <PreviewPicker
        maxImages={MEDIA_LIMITS.experienceImages}
        images={previewImages}
        onChange={(i) => {
          currentPictures.current = i;
          setPreviewImages(i);
          if (pendingPictures.current !== null) pendingPictures.current = remainingPictures(i);
        }}
      />
      <PostPreviewToggle title={title} bodyHtml={bodyHtml} bodyText={body} selectedImages={previewImages} />

      <label className="check-item" style={{ alignItems: "flex-start", marginTop: 14 }}>
        <input type="checkbox" checked={madeWithAi} onChange={(e) => setMadeWithAi(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span>
          {t("upload.madeWithAi")}
          <br />
          <span className="tiny">{t("upload.madeWithAiHelp")}</span>
        </span>
      </label>

      <PinOnPostOption checked={pinIt} onChange={setPinIt} />

      <div className="card" style={{ background: "var(--bg)", borderStyle: "dashed", marginTop: 18 }}>
        <p className="muted" style={{ marginBottom: 10 }}>
          {t("xnew.publicNotice")}
        </p>
        <Button onClick={() => setAcknowledged(true)} disabled={acknowledged}>
          {acknowledged ? t("upload.acknowledged") : t("upload.aware")}
        </Button>
      </div>

      {error && (
        <p className="muted" style={{ color: "#b5471f", marginTop: 10 }}>
          {error}
        </p>
      )}

      <Button
        variant="primary"
        style={{ width: "100%", marginTop: 14 }}
        disabled={!acknowledged || !body.trim() || body.length > 20000 || customBad || submitting || posted}
        onClick={submit}
      >
        {posted ? t("upload.posted") : submitting ? t("discussion.posting") : t("xnew.post")}
      </Button>
      {!submitting && missingExp.length > 0 && (
        <p className="tiny muted" style={{ marginTop: 6 }}>
          {t("xnew.missingPrefix", { items: missingExp.join(" · ") })}
        </p>
      )}
    </>
  );
}
