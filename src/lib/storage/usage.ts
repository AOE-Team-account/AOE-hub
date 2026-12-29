import "server-only";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { r2Endpoint, r2AccessKeyId, r2SecretAccessKey, r2BucketName } from "./config";
import { measureB2 } from "./b2";

/** AOEhub's own budget for the B2 file bucket (B2's caps cover the whole account, backups included). */
export const B2_LIMIT_BYTES = 100e9;
export const B2_LEVELS_BYTES = [80e9, 90e9, 100e9];

export function b2Level(bytes: number): number {
  return B2_LEVELS_BYTES.filter((l) => bytes >= l).length;
}

/** How much the B2 file bucket holds right now, counted on its own. */
export async function measureB2Bucket(): Promise<{ bytes: number; objects: number }> {
  return measureB2();
}

const client = new S3Client({
  region: "auto",
  endpoint: r2Endpoint,
  credentials: { accessKeyId: r2AccessKeyId, secretAccessKey: r2SecretAccessKey },
});

/** How much the main R2 bucket holds right now (adds up every stored object). */
export async function measureMainBucket(): Promise<{ bytes: number; objects: number }> {
  let bytes = 0;
  let objects = 0;
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: r2BucketName, ContinuationToken: token }));
    for (const o of page.Contents ?? []) {
      bytes += Number(o.Size ?? 0);
      objects++;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return { bytes, objects };
}
