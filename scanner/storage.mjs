import { Readable } from "node:stream";
import {
  S3Client, GetObjectCommand, CopyObjectCommand, HeadObjectCommand, PutObjectCommand,
  CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";

// Reads from R2 (staging and main), from the private B2 file bucket, or through the CDN
// for re-checks. Writes clean files to R2 main or B2.

const accountId = process.env.R2_ACCOUNT_ID || "";
export const stagingBucket = process.env.R2_STAGING_BUCKET_NAME || "";
export const mainBucket = process.env.R2_BUCKET_NAME || "";

const r2 = new S3Client({
  region: "auto",
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID || "", secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "" },
});

const b2Bucket = process.env.B2_FILES_BUCKET_NAME || "";
const rawB2 = (process.env.B2_FILES_ENDPOINT || "").trim().replace(/\/+$/, "");
const b2 = rawB2 && b2Bucket && process.env.B2_FILES_KEY_ID && process.env.B2_FILES_APPLICATION_KEY
  ? new S3Client({
      region: process.env.B2_FILES_REGION || "",
      endpoint: rawB2.startsWith("https://") ? rawB2 : `https://${rawB2}`,
      credentials: { accessKeyId: process.env.B2_FILES_KEY_ID, secretAccessKey: process.env.B2_FILES_APPLICATION_KEY },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    })
  : null;
export const isB2Ready = Boolean(b2);

function place(source) {
  if (source === "b2") {
    if (!b2) throw new Error("B2 is not set up on the scanner.");
    return { client: b2, Bucket: b2Bucket };
  }
  return { client: r2, Bucket: source === "main" ? mainBucket : stagingBucket };
}

// Only this CDN host is ever fetched, whatever address a request carries.
const cdnBase = (process.env.CDN_DOWNLOAD_BASE_URL || "").replace(/\/+$/, "");
export function allowedCdnUrl(raw) {
  if (!raw || !cdnBase.startsWith("https://")) return null;
  try {
    const u = new URL(String(raw));
    const base = new URL(cdnBase);
    return u.protocol === "https:" && u.host === base.host && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

const normEtag = (e) => String(e ?? "").replace(/^W\//, "").replace(/"/g, "");
const ifMatch = (etag) => (etag ? `"${etag}"` : undefined);

async function cdnFetch(url, init = {}) {
  const res = await fetch(url, { ...init, redirect: "error" });
  if (res.status === 404) { const e = new Error("NotFound"); e.name = "NotFound"; throw e; }
  if (!res.ok) throw new Error(`CDN answered ${res.status}`);
  return res;
}

/** Size and ETag (fingerprint) of a file. `cdn` is an optional checked CDN address. */
export async function sourceHead(source, key, cdn) {
  if (cdn) {
    const res = await cdnFetch(cdn, { method: "HEAD" });
    return { size: Number(res.headers.get("content-length") ?? 0), etag: normEtag(res.headers.get("etag")) };
  }
  const { client, Bucket } = place(source);
  const head = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
  return { size: Number(head.ContentLength ?? 0), etag: normEtag(head.ETag) };
}

export async function sourceSize(source, key) {
  return (await sourceHead(source, key)).size;
}

/** The file as an async iterable of Buffers. */
export async function readSource(source, key, etag, cdn) {
  if (cdn) return Readable.fromWeb((await cdnFetch(cdn)).body);
  const { client, Bucket } = place(source);
  const res = await client.send(new GetObjectCommand({ Bucket, Key: key, IfMatch: ifMatch(etag) }));
  return res.Body; // a Node Readable
}

/** Bytes start..end (inclusive) of the file, as a Buffer. */
export async function readSourceRange(source, key, start, end, etag, cdn) {
  const Range = `bytes=${start}-${end}`;
  if (cdn) {
    const res = await cdnFetch(cdn, { headers: { Range } });
    if (res.status !== 206) { await res.body?.cancel(); throw new Error("CDN ignored the range."); }
    return Buffer.from(await res.arrayBuffer()).subarray(0, end - start + 1);
  }
  const { client, Bucket } = place(source);
  const res = await client.send(new GetObjectCommand({ Bucket, Key: key, Range, IfMatch: ifMatch(etag) }));
  return Buffer.from(await res.Body.transformToByteArray());
}

/** Copies the scanned file to the main bucket, only if it is still exactly the scanned one (AOE-SEC-01). */
export async function copyToMain(stagingKey, finalKey, etag) {
  await r2.send(
    new CopyObjectCommand({
      Bucket: mainBucket,
      Key: finalKey,
      CopySource: `${stagingBucket}/${encodeURIComponent(stagingKey).replace(/%2F/g, "/")}`,
      CopySourceIfMatch: ifMatch(etag),
    })
  );
}

const PART = 16 * 1024 * 1024;

/** Copies the scanned file to the private B2 bucket in 16 MB pieces, pinned to the scanned bytes. */
export async function copyToB2(stagingKey, finalKey, contentType, size, etag) {
  if (!b2) throw new Error("B2 is not set up on the scanner.");
  const target = { Bucket: b2Bucket, Key: finalKey };
  const ContentType = contentType || "application/octet-stream";
  const read = async (start, end) => {
    const buf = await readSourceRange("staging", stagingKey, start, end, etag);
    if (buf.length !== end - start + 1) throw new Error("Short read from staging.");
    return buf;
  };
  if (size <= PART) {
    await b2.send(new PutObjectCommand({ ...target, Body: await read(0, size - 1), ContentType, ContentLength: size }));
    return;
  }
  const { UploadId } = await b2.send(new CreateMultipartUploadCommand({ ...target, ContentType }));
  try {
    const Parts = [];
    for (let start = 0, n = 1; start < size; start += PART, n++) {
      const Body = await read(start, Math.min(size, start + PART) - 1);
      const { ETag } = await b2.send(new UploadPartCommand({ ...target, UploadId, PartNumber: n, Body, ContentLength: Body.length }));
      Parts.push({ PartNumber: n, ETag });
    }
    await b2.send(new CompleteMultipartUploadCommand({ ...target, UploadId, MultipartUpload: { Parts } }));
  } catch (err) {
    await b2.send(new AbortMultipartUploadCommand({ ...target, UploadId })).catch(() => undefined);
    throw err;
  }
}
