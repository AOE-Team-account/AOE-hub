import "server-only";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { b2Endpoint, b2KeyId, b2Secret, b2BucketName, b2Region, isB2Configured } from "./config";

// Private Backblaze B2 bucket through B2's S3-compatible API.
// The bucket must use the lifecycle setting "Keep only the last version of the file",
// so a delete here really frees the space.
// Newer AWS SDKs add extra checksums by default; B2 is happier with only the required ones.
const client = new S3Client({
  region: b2Region,
  endpoint: b2Endpoint,
  credentials: { accessKeyId: b2KeyId, secretAccessKey: b2Secret },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

function bucket(): string {
  // Never pretend a delete worked when the B2 settings are missing: clean-up jobs must retry later.
  if (!isB2Configured) throw new Error("Backblaze B2 file storage is not set up.");
  return b2BucketName;
}

export async function uploadToB2(key: string, body: Buffer, contentType: string): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
}

/** Direct signed link, used only while the CDN is not set up. */
export async function getB2DownloadUrl(key: string, fileName?: string): Promise<string> {
  const safe = (fileName || key.split("/").pop() || "file").replace(/[\r\n"\\]/g, "_");
  const command = new GetObjectCommand({
    Bucket: bucket(),
    Key: key,
    ResponseContentDisposition: `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
    ResponseContentType: "application/octet-stream",
  });
  return getSignedUrl(client, command, { expiresIn: 300 });
}

export async function deleteFromB2(key: string): Promise<void> {
  await client.send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}

export async function headB2(key: string): Promise<number | null> {
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
    return Number(res.ContentLength ?? 0);
  } catch (err) {
    if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

export async function measureB2(): Promise<{ bytes: number; objects: number }> {
  const Bucket = bucket();
  let bytes = 0;
  let objects = 0;
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket, ContinuationToken: token }));
    for (const o of page.Contents ?? []) {
      bytes += Number(o.Size ?? 0);
      objects++;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return { bytes, objects };
}

/**
 * A short-lived link for playing a scanned-clean video inside the page.
 * Unlike the download link, it is served inline with the video's own type, so a
 * <video> element can play it. Only the video route uses it, and only for MP4/WebM.
 * Download links keep their forced attachment + application/octet-stream headers.
 */
export async function getB2PlaybackUrl(key: string, contentType: "video/mp4" | "video/webm"): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: bucket(),
    Key: key,
    ResponseContentDisposition: "inline",
    ResponseContentType: contentType,
  });
  return getSignedUrl(client, command, { expiresIn: 6 * 60 * 60 });
}
