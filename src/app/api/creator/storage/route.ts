import { NextResponse } from "next/server";
import { requireCreator } from "@/lib/ai/server/creator-guard";
import { checkStorage, readStorageState, FREE_ALLOWANCE_BYTES, checkB2Storage, readB2StorageState, B2_LIMIT_BYTES, type StorageState } from "@/lib/storage/watch";
import { isB2Configured } from "@/lib/storage/config";

const b2View = (state: StorageState | null, failed = false) => ({
  configured: isB2Configured,
  limit: B2_LIMIT_BYTES,
  failed,
  state: state ? { bytes: state.bytes, objects: state.objects, checked_at: state.checked_at, level: state.level } : null,
});
import { isAlertEmailConfigured } from "@/lib/email/alert";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";
export const maxDuration = 120;

// The Creator panel's "Storage" card: the last measurement, and "Check now".
export async function GET() {
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  return NextResponse.json({ state: await readStorageState(), free: FREE_ALLOWANCE_BYTES, emailOn: isAlertEmailConfigured, b2: b2View(await readB2StorageState()) });
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  try {
    const [r, b2] = await Promise.all([
      checkStorage(),
      checkB2Storage().then((s) => b2View(s), async (err) => {
        console.error("B2 storage check failed:", err instanceof Error ? err.message : err);
        return b2View(await readB2StorageState(), true);
      }),
    ]);
    return NextResponse.json({ state: { bytes: r.bytes, objects: r.objects, checked_at: r.checked_at, level: r.level }, free: FREE_ALLOWANCE_BYTES, emailOn: isAlertEmailConfigured, b2 });
  } catch (err) {
    console.error("Storage check failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The storage check failed." }, { status: 500 });
  }
}
