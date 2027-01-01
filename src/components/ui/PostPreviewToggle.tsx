"use client";

import { useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import type { MediaPlacement, MediaRef, SelectedImage } from "@/lib/media";
import { YouTubePreview } from "@/components/files/YouTubePreview";

/**
 * Simple "Preview" button with Computer (desktop) and Phone (375px) toggle for
 * Experience posts, Buzzora posts, and File descriptions (new & edit forms).
 */
export function PostPreviewToggle({
  title,
  bodyHtml,
  bodyText,
  selectedImages = [],
  selectedVideos = [],
  existingMedia = [],
  linkUrls = [],
}: {
  title?: string;
  bodyHtml?: string;
  bodyText?: string;
  selectedImages?: SelectedImage[];
  selectedVideos?: File[];
  existingMedia?: MediaRef[];
  /** YouTube links in the post: the preview shows the same same-origin picture as the published post. */
  linkUrls?: string[];
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"desktop" | "phone">("desktop");

  const localUrls = useMemo(
    () => selectedImages.map((img) => ({ url: URL.createObjectURL(img.file), placement: img.placement })),
    [selectedImages]
  );
  useEffect(() => {
    return () => {
      for (const item of localUrls) URL.revokeObjectURL(item.url);
    };
  }, [localUrls]);

  const localVideoUrls = useMemo(
    () => selectedVideos.map((vid) => ({ url: URL.createObjectURL(vid), name: vid.name })),
    [selectedVideos]
  );
  useEffect(() => {
    return () => {
      for (const item of localVideoUrls) URL.revokeObjectURL(item.url);
    };
  }, [localVideoUrls]);

  const allImages: { key: string; src: string; placement: MediaPlacement }[] = [
    ...existingMedia
      .filter((m) => m.kind === "image")
      .map((m) => ({ key: "ex-" + m.id, src: "/api/media/" + m.id, placement: m.placement ?? ("center" as MediaPlacement) })),
    ...localUrls.map((u, i) => ({ key: "loc-" + i, src: u.url, placement: u.placement })),
  ];

  const allVideos: { key: string; src: string; name: string }[] = [
    ...existingMedia
      .filter((m) => m.kind === "video")
      .map((m) => ({ key: "ex-v-" + m.id, src: "/api/media/" + m.id, name: "" })),
    ...localVideoUrls.map((v, i) => ({ key: "loc-v-" + i, src: v.url, name: v.name })),
  ];

  const floated = allImages.filter((i) => i.placement === "left" || i.placement === "right");
  const centered = allImages.filter((i) => i.placement === "center");
  const [safeHtml, setSafeHtml] = useState("");
  useEffect(() => {
    if (!open || !bodyHtml) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSafeHtml("");
      return;
    }
    let cancelled = false;
    import("@/lib/html/sanitize")
      .then(({ cleanHtml }) => {
        if (!cancelled) setSafeHtml(cleanHtml(bodyHtml));
      })
      .catch(() => {
        if (!cancelled) setSafeHtml("");
      });
    return () => {
      cancelled = true;
    };
  }, [open, bodyHtml]);

  return (
    <div style={{ marginTop: 14 }}>
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <button
          type="button"
          className={`btn small${open ? " primary" : ""}`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? t("preview.hide") : t("preview.open")}
        </button>
        {open && (
          <div className="row" style={{ gap: 6 }} role="group" aria-label={t("preview.modeLabel")}>
            <button
              type="button"
              className={`btn small${mode === "desktop" ? " primary" : ""}`}
              aria-pressed={mode === "desktop"}
              onClick={() => setMode("desktop")}
            >
              {t("preview.desktop")}
            </button>
            <button
              type="button"
              className={`btn small${mode === "phone" ? " primary" : ""}`}
              aria-pressed={mode === "phone"}
              onClick={() => setMode("phone")}
            >
              {t("preview.phone")}
            </button>
          </div>
        )}
      </div>

      {open && (
        <div className="post-preview-box">
          <p className="tiny" style={{ margin: "0 0 8px", opacity: 0.78 }}>
            {mode === "phone" ? t("preview.phoneNote") : t("preview.desktopNote")}
          </p>
          <div className={mode === "phone" ? "post-preview-phone" : "card"} style={mode === "desktop" ? { margin: 0 } : undefined}>
            {title && title.trim() && (
              <p className="title" style={{ margin: "0 0 8px", fontSize: 19, fontWeight: 700 }}>{title}</p>
            )}
            <div className="media-flow-body">
              {floated.map((img) => (
                <figure key={img.key} className={img.placement === "left" ? "media-item-left" : "media-item-right"}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.src} alt="" />
                </figure>
              ))}
              {safeHtml ? (
                <div className="rich-body muted" dangerouslySetInnerHTML={{ __html: safeHtml }} />
              ) : bodyText && bodyText.trim() ? (
                <p className="muted" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{bodyText}</p>
              ) : (
                <p className="tiny" style={{ opacity: 0.7 }}>{t("preview.empty")}</p>
              )}
              {centered.length > 0 && (
                <div style={{ clear: "both", marginTop: 10 }}>
                  {centered.map((img) => (
                    <figure key={img.key} className="media-item-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.src} alt="" />
                    </figure>
                  ))}
                </div>
              )}
              {linkUrls.length > 0 && (
                <div style={{ clear: "both", marginTop: 10 }}>
                  {linkUrls.map((u, i) => (
                    <YouTubePreview key={i + u} url={u} />
                  ))}
                </div>
              )}
              {allVideos.length > 0 && (
                <div style={{ clear: "both", marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                  {allVideos.map((vid) => (
                    <figure key={vid.key} style={{ margin: 0 }}>
                      <video
                        src={vid.src}
                        controls
                        playsInline
                        preload="metadata"
                        style={{
                          width: "100%",
                          maxHeight: mode === "phone" ? 220 : 340,
                          borderRadius: 10,
                          background: "#000",
                          display: "block",
                        }}
                      />
                      {vid.name && (
                        <figcaption className="tiny" style={{ marginTop: 4, opacity: 0.78 }}>{vid.name}</figcaption>
                      )}
                    </figure>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
