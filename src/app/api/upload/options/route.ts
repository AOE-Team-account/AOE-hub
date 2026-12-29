import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { uploadLimitsFrom } from "@/lib/upload-rules";

export const runtime = "nodejs";

// What the upload forms need to know for this member.
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const info = (await createServiceRoleClient().rpc("get_upload_max_file", { p_user: user.id })).data as { normal?: number; once?: number | null; unlimited?: boolean } | null;
  const limits = uploadLimitsFrom(info);
  let canSetCurriculum = false;
  if (limits.unlimited) {
    const { data: status } = await supabase.rpc("creator_status");
    canSetCurriculum = status?.is_creator === true && status.unlocked === true;
  }
  return NextResponse.json(
    { maxBytes: limits.effectiveMax, replaceMaxBytes: limits.unlimited ? limits.effectiveMax : limits.normalMax, canSetCurriculum },
    { headers: { "cache-control": "private, no-store" } }
  );
}
