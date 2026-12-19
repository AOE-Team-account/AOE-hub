"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useLanguage } from "@/contexts/LanguageContext";

const VIEW_SIZE = 240;
const EXPORT_SIZE = 320;

interface Props {
  file: File | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (croppedFile: File) => void;
}

// Interactive circular avatar cropper: drag to reposition (mouse or touch) + zoom slider,
// exporting a clean 320x320 square WebP/PNG using HTML5 <canvas>.
export function AvatarCropModal({ file, busy = false, onCancel, onConfirm }: Props) {
  const { t } = useLanguage();
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false, startX: 0, startY: 0, origX: 0, origY: 0,
  });

  useEffect(() => {
    if (!file) {
      setImgUrl(null);
      setNatural(null);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      return;
    }
    const url = URL.createObjectURL(file);
    setImgUrl(url);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const baseScale = natural ? Math.max(VIEW_SIZE / natural.w, VIEW_SIZE / natural.h) : 1;
  const drawW = natural ? natural.w * baseScale * zoom : VIEW_SIZE;
  const drawH = natural ? natural.h * baseScale * zoom : VIEW_SIZE;

  function clampOffset(nx: number, ny: number, z = zoom) {
    if (!natural) return { x: 0, y: 0 };
    const w = natural.w * baseScale * z;
    const h = natural.h * baseScale * z;
    const maxX = Math.max(0, (w - VIEW_SIZE) / 2);
    const maxY = Math.max(0, (h - VIEW_SIZE) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, nx)),
      y: Math.min(maxY, Math.max(-maxY, ny)),
    };
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, origX: offset.x, origY: offset.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d.active) return;
    const next = clampOffset(d.origX + (e.clientX - d.startX), d.origY + (e.clientY - d.startY));
    setOffset(next);
  }

  function onPointerUp() {
    dragRef.current.active = false;
  }

  function handleZoomChange(nextZoom: number) {
    setZoom(nextZoom);
    setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom));
  }

  async function saveCrop() {
    const img = imgRef.current;
    if (!img || !natural) return;
    const canvas = document.createElement("canvas");
    canvas.width = EXPORT_SIZE;
    canvas.height = EXPORT_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const ratio = EXPORT_SIZE / VIEW_SIZE;
    const w = drawW * ratio;
    const h = drawH * ratio;
    const dx = (EXPORT_SIZE - w) / 2 + offset.x * ratio;
    const dy = (EXPORT_SIZE - h) / 2 + offset.y * ratio;
    ctx.drawImage(img, dx, dy, w, h);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => {
        if (b) return resolve(b);
        canvas.toBlob((png) => resolve(png), "image/png");
      }, "image/webp", 0.9);
    });
    if (!blob) return;
    const ext = blob.type === "image/webp" ? "webp" : "png";
    onConfirm(new File([blob], `avatar.${ext}`, { type: blob.type }));
  }

  return (
    <Modal open={Boolean(file)} onClose={busy ? () => {} : onCancel} ariaLabelledBy="avatar-crop-title">
      <p id="avatar-crop-title" role="heading" aria-level={2} className="title" style={{ marginBottom: 6 }}>
        {t("profile.cropTitle")}
      </p>
      <p className="tiny" style={{ marginBottom: 12 }}>{t("profile.cropHelp")}</p>

      <div className="avatar-crop-stage-wrap">
        <div
          className="avatar-crop-stage"
          style={{ width: VIEW_SIZE, height: VIEW_SIZE }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {imgUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={imgRef}
              src={imgUrl}
              alt=""
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                setNatural({ w: el.naturalWidth || 1, h: el.naturalHeight || 1 });
              }}
              style={{
                width: drawW,
                height: drawH,
                transform: `translate(${offset.x}px, ${offset.y}px)`,
                userSelect: "none",
                pointerEvents: "none",
                maxWidth: "none",
              }}
            />
          )}
          <div className="avatar-crop-ring-guide" aria-hidden="true" />
        </div>
      </div>

      <label className="field-label" htmlFor="avatar-crop-zoom" style={{ marginTop: 12 }}>
        {t("profile.cropZoom")} ({Math.round(zoom * 100)}%)
      </label>
      <input
        id="avatar-crop-zoom"
        type="range"
        min={1}
        max={3}
        step={0.02}
        value={zoom}
        onChange={(e) => handleZoomChange(Number(e.target.value))}
      />

      <div className="row between wrap" style={{ gap: 8, marginTop: 14 }}>
        <Button size="small" type="button" disabled={busy} onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }}>
          {t("profile.cropReset")}
        </Button>
        <div className="row" style={{ gap: 8 }}>
          <Button type="button" disabled={busy} onClick={onCancel}>{t("common.cancel")}</Button>
          <Button variant="primary" type="button" disabled={busy || !natural} onClick={saveCrop}>
            {busy ? t("common.saving") : t("profile.cropSave")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
