import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

register("./ts-alias-loader.mjs", import.meta.url);

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const { planPictureShrink, PICTURE_ORIGINAL_MAX_BYTES } = await import("../../src/lib/picture-shrink.ts");
const { videoTypeFor } = await import("../../src/lib/video-type.ts");
const MB = 1024 * 1024;

test("picture shrink plan: small pictures kept, big ones shrunk, over 60 MB refused", () => {
  assert.deepEqual(planPictureShrink(1 * MB, 1200, 800, "image/png"), { action: "keep" });
  // 10 MB 4000x1000 PNG: big in bytes, so it is shrunk (kept at 4000 long side).
  assert.deepEqual(planPictureShrink(10 * MB, 4000, 1000, "image/png"), { action: "shrink", width: 4000, height: 1000 });
  // 48 MB 8000x6000 JPG: shrunk to 4000x3000, keeping 4:3.
  assert.deepEqual(planPictureShrink(48 * MB, 8000, 6000, "image/jpeg"), { action: "shrink", width: 4000, height: 3000 });
  assert.deepEqual(planPictureShrink(PICTURE_ORIGINAL_MAX_BYTES + 1, 8000, 6000, "image/jpeg"), { action: "refuse" });
  // Small animated GIF stays a GIF.
  assert.deepEqual(planPictureShrink(2 * MB, 6000, 6000, "image/gif"), { action: "keep" });
});

test("preview picker shrinks big pictures before upload instead of refusing at 15 MB", () => {
  const src = read("src/components/ui/PreviewPicker.tsx");
  assert.match(src, /shrinkPictureForUpload\(original\)/);
  assert.doesNotMatch(src, /if \(f\.size > MEDIA_LIMITS\.imageInputBytes\)/);
});

test("experience publish never hangs: timeouts, error shown, only failed pictures retried", () => {
  const page = read("src/app/experience/new/page.tsx");
  assert.match(page, /signal: AbortSignal\.timeout\(60_000\)/);
  assert.match(page, /uploadPreviewsDetailed\("experience"/);
  assert.match(page, /setError\(t\("previews\.failedSome"/);
  assert.match(page, /pendingPictures\.current = failedItems/);
  assert.match(page, /if \(savedPostId\.current\) \{\s*await finishWithPictures/);
  const client = read("src/lib/media-client.ts");
  assert.match(client, /const UPLOAD_BUDGET_MS = 60_000;/);
});

test("picture display keeps each picture's own aspect ratio", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /object-fit: contain;/);
  assert.match(css, /\.media-item-center img \{\s*width: auto;\s*height: auto;/);
  const gallery = read("src/components/ui/MediaGallery.tsx");
  assert.doesNotMatch(gallery, /objectFit: "cover"/);
});

test("multi-file upload progress is overall and never goes backwards", () => {
  const page = read("src/app/files/new/page.tsx");
  assert.match(page, /upload\.sendingOverall/);
  assert.match(page, /shownPercent = Math\.max\(shownPercent, percent\)/);
  assert.match(page, /sentBytes\[i\] = Math\.max\(sentBytes\[i\]/);
  assert.match(page, /setStatusMessage\(t\("upload\.checkingFiles"\)\)/);
  const client = read("src/lib/upload-client.ts");
  assert.match(client, /withRetries/);
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    assert.ok(d["upload.sendingOverall"].includes("{percent}"), lang);
    assert.ok(d["upload.checkingFiles"], lang);
  }
});

test("clean MP4/WebM file posts get an inline player from a separate playback route", () => {
  assert.equal(videoTypeFor("clip.mp4", ""), "video/mp4");
  assert.equal(videoTypeFor("clip", "video/webm"), "video/webm");
  assert.equal(videoTypeFor("notes.pdf", "application/pdf"), null);
  assert.equal(videoTypeFor("page.html", "text/html"), null);
  const route = read("src/app/api/video/[assetId]/route.ts");
  assert.match(route, /scan_status !== "clean"/);
  assert.match(route, /if \(!viewerId\)/);
  assert.match(route, /nosniff/);
  const page = read("src/app/files/[fileId]/page.tsx");
  assert.match(page, /<video[\s\S]*src=\{"\/api\/video\/" \+ asset\.id\}[\s\S]*controls[\s\S]*preload="metadata"/);
  // Download links keep forced attachment + octet-stream.
  for (const f of ["src/lib/storage/r2.ts", "src/lib/storage/b2.ts"]) {
    assert.match(read(f), /ResponseContentDisposition: `attachment;/);
    assert.match(read(f), /ResponseContentType: "application\/octet-stream"/);
  }
  assert.match(read("workers/download-cdn/src/core.mjs"), /"content-type": "application\/octet-stream"/);
});
