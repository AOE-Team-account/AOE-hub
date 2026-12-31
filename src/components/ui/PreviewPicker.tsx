"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { formatBytes } from "@/lib/format";
import { IMAGE_ACCEPT, MEDIA_LIMITS, VIDEO_ACCEPT, type MediaPlacement, type SelectedImage } from "@/lib/media";
import { videoSeconds } from "@/lib/media-client";
import { PictureTooBigError, PICTURE_ORIGINAL_MAX_BYTES, shrinkPictureForUpload } from "@/lib/picture-shrink";

const PLACEMENTS: MediaPlacement[] = ["left", "center", "right"];

/**
 * Optional pictures (up to 4 on Experience, Buzzora, and File descriptions, auto-resized to
 * <=1200x1200 px and <=1 MB) with simple Word/Pages-style placement controls (Left / Center / Right),
 * plus up to 2 short videos (<=5 min, <=50 MB) on File descriptions when allowVideos is true.
 */
export function PreviewPicker({
  allowVideos = false,
  maxImages = MEDIA_LIMITS.experienceImages,
  images,
  videos = [],
  onChange,
}: {
  allowVideos?: boolean;
  maxImages?: number;
  images: SelectedImage[];
  videos?: File[];
  onChange: (images: SelectedImage[], videos: File[]) => void;
}) {
  const { t } = useLanguage();
  const [error, setError] = useState<string | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);

  const previews = useMemo(
    () => images.map((img) => ({ img, url: URL.createObjectURL(img.file) })),
    [images]
  );
  useEffect(() => {
    return () => {
      for (const p of previews) URL.revokeObjectURL(p.url);
    };
  }, [previews]);

  async function addImages(list: FileList | null) {
    setError(null);
    if (!list) return;
    const chosen = Array.from(list);
    if (imageInput.current) imageInput.current.value = "";
    const next = [...images];
    for (const original of chosen) {
      if (!/^image\/(jpeg|png|webp|gif)$/.test(original.type)) {
        setError(t("previews.imageType"));
        continue;
      }
      if (next.length >= maxImages) {
        setError(t("previews.tooManyImages", { images: maxImages }));
        break;
      }
      // Big pictures are shrunk here, before upload, as the note promises.
      let f = original;
      try {
        f = await shrinkPictureForUpload(original);
      } catch (err) {
        if (err instanceof PictureTooBigError) {
          setError(t("previews.imageTooBig", { size: formatBytes(original.size > PICTURE_ORIGINAL_MAX_BYTES ? PICTURE_ORIGINAL_MAX_BYTES : MEDIA_LIMITS.imageInputBytes) }));
          continue;
        }
        throw err;
      }
      next.push({ file: f, placement: "center" });
    }
    onChange(next, videos);
  }

  async function addVideo(list: FileList | null) {
    setError(null);
    const f = list?.[0];
    if (videoInput.current) videoInput.current.value = "";
    if (!f) return;
    if (!/^video\/(mp4|webm)$/.test(f.type)) return setError(t("previews.videoType"));
    if (f.size > MEDIA_LIMITS.videoBytes) return setError(t("previews.videoTooBig", { size: formatBytes(MEDIA_LIMITS.videoBytes) }));
    if (videos.length >= MEDIA_LIMITS.fileVideos) return setError(t("previews.tooMany", { images: maxImages, videos: MEDIA_LIMITS.fileVideos }));
    const secs = await videoSeconds(f);
    if (Number.isFinite(secs) && secs > MEDIA_LIMITS.videoSeconds + 1) return setError(t("previews.videoTooLong", { minutes: MEDIA_LIMITS.videoSeconds / 60 }));
    onChange(images, [...videos, f]);
  }

  function setPlacement(idx: number, placement: MediaPlacement) {
    const next = images.map((item, i) => (i === idx ? { ...item, placement } : item));
    onChange(next, videos);
  }

  return (
    <div style={{ marginTop: 16 }}>
      <label className="field-label">{allowVideos ? t("previews.title") : t("previews.picturesTitle")}</label>
      <p className="tiny" style={{ marginBottom: 6 }}>
        {t("previews.imageRules", { count: maxImages })}
      </p>
      {allowVideos && (
        <p className="tiny" style={{ marginBottom: 8 }}>
          {t("previews.videoRules", {
            videos: MEDIA_LIMITS.fileVideos,
            minutes: MEDIA_LIMITS.videoSeconds / 60,
            size: formatBytes(MEDIA_LIMITS.videoBytes),
          })}
        </p>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <input ref={imageInput} type="file" accept={IMAGE_ACCEPT} multiple style={{ display: "none" }} onChange={(e) => addImages(e.target.files)} />
        <button className="btn small" type="button" disabled={images.length >= maxImages} onClick={() => imageInput.current?.click()}>
          {t("previews.addImages")} ({images.length}/{maxImages})
        </button>
        {allowVideos && (
          <>
            <input ref={videoInput} type="file" accept={VIDEO_ACCEPT} style={{ display: "none" }} onChange={(e) => addVideo(e.target.files)} />
            <button className="btn small" type="button" disabled={videos.length >= MEDIA_LIMITS.fileVideos} onClick={() => videoInput.current?.click()}>
              {t("previews.addVideo")} ({videos.length}/{MEDIA_LIMITS.fileVideos})
            </button>
          </>
        )}
      </div>

      {previews.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
          {previews.map(({ img, url }, i) => (
            <div key={img.file.name + i} className="card" style={{ padding: 10, margin: 0, background: "var(--bg)" }}>
              <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border)" }} />
                <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                  <p className="tiny" style={{ margin: "0 0 6px", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {img.file.name} ({formatBytes(img.file.size)})
                  </p>
                  <div className="row wrap" style={{ gap: 6, alignItems: "center" }}>
                    <span className="tiny">{t("previews.placementLabel")}:</span>
                    {PLACEMENTS.map((pl) => (
                      <button
                        key={pl}
                        type="button"
                        className={`btn small${img.placement === pl ? " primary" : ""}`}
                        aria-pressed={img.placement === pl}
                        onClick={() => setPlacement(i, pl)}
                      >
                        {t(`previews.placement.${pl}` as const)}
                      </button>
                    ))}
                  </div>
                </div>
                <button className="btn small" type="button" onClick={() => onChange(images.filter((_, j) => j !== i), videos)}>
                  {t("previews.remove")}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {videos.length > 0 && (
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          {videos.map((f, i) => (
            <span key={f.name + i} className="chip" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {f.name} ({formatBytes(f.size)})
              <button
                type="button"
                aria-label={t("previews.remove")}
                onClick={() => onChange(images, videos.filter((_, j) => j !== i))}
                style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", color: "inherit" }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {error && <p className="tiny" style={{ color: "#b5471f", marginTop: 6 }}>{error}</p>}
    </div>
  );
}
