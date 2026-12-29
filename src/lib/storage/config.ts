// Same "never crash the build without real credentials" principle as
// src/lib/supabase/config.ts — falls back to harmless placeholders so
// `next build` and pages that don't touch storage keep working before
// these accounts exist.

export const isR2Configured = Boolean(
  process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME
);

export const r2AccountId = process.env.R2_ACCOUNT_ID || "placeholder";
export const r2AccessKeyId = process.env.R2_ACCESS_KEY_ID || "placeholder";
export const r2SecretAccessKey = process.env.R2_SECRET_ACCESS_KEY || "placeholder";
export const r2BucketName = process.env.R2_BUCKET_NAME || "placeholder";
// R2's S3-compatible endpoint is always this shape — see
// https://developers.cloudflare.com/r2/api/s3/api/
export const r2Endpoint = `https://${r2AccountId}.r2.cloudflarestorage.com`;

// Backblaze B2: the private bucket for shared files. Separate bucket and key from the
// database backups (those use B2_* names in GitHub secrets).
// https://www.backblaze.com/docs/cloud-storage-s3-compatible-api
const b2RawEndpoint = (process.env.B2_FILES_ENDPOINT || "").trim().replace(/\/+$/, "");
export const b2Endpoint = b2RawEndpoint ? (/^https:\/\//i.test(b2RawEndpoint) ? b2RawEndpoint : `https://${b2RawEndpoint.replace(/^https?:\/\//i, "")}`) : "https://s3.placeholder.backblazeb2.com";
export const b2KeyId = process.env.B2_FILES_KEY_ID || "placeholder";
export const b2Secret = process.env.B2_FILES_APPLICATION_KEY || "placeholder";
export const b2BucketName = process.env.B2_FILES_BUCKET_NAME || "placeholder";
export const b2Region = process.env.B2_FILES_REGION || "placeholder";
export const isB2Configured = Boolean(
  process.env.B2_FILES_KEY_ID && process.env.B2_FILES_APPLICATION_KEY && process.env.B2_FILES_BUCKET_NAME && b2RawEndpoint && process.env.B2_FILES_REGION
);

// The Cloudflare Worker that serves downloads (workers/download-cdn). Until both are set,
// downloads keep using direct signed links.
export const cdnBaseUrl = /^https:\/\//i.test(process.env.CDN_DOWNLOAD_BASE_URL || "") ? (process.env.CDN_DOWNLOAD_BASE_URL || "").replace(/\/+$/, "") : "";
export const cdnPassSecret = process.env.CDN_PASS_SECRET || "";
export const isCdnConfigured = Boolean(cdnBaseUrl && cdnPassSecret.length >= 32);

// Where uploads wait, privately, while the virus scanner checks them. A separate
// bucket with a 7-day auto-delete rule (see docs/r2-staging-lifecycle.md).
export const r2StagingBucketName = process.env.R2_STAGING_BUCKET_NAME || "";
export const isStagingConfigured = isR2Configured && Boolean(r2StagingBucketName);

// The ClamAV scanner service (Google Cloud Run). The secret is shared with it.
export const scannerUrl = (process.env.SCANNER_URL || "").replace(/\/+$/, "");
export const scannerSecret = process.env.SCANNER_SECRET || "";
export const isScannerConfigured = Boolean(scannerUrl && scannerSecret.length >= 24);
