import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { refuseCrossSite } from "@/lib/origin-guard";
import { notifyUrgentByEmail } from "@/lib/moderation/urgent-report-email";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = new Set(["file", "experience-post", "comment", "user", "profile-picture"]);
const VALID_REASONS = new Set(["scam", "off-topic", "inappropriate", "paywalled", "copyright", "other"]);

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    targetType?: string;
    targetId?: string;
    reason?: string;
    details?: string | null;
    urgent?: boolean;
  };

  const targetType = typeof body.targetType === "string" ? body.targetType : "";
  const targetId = typeof body.targetId === "string" ? body.targetId : "";
  const reason = targetType === "profile-picture" ? "inappropriate" : (typeof body.reason === "string" ? body.reason : "");
  const details = typeof body.details === "string" ? body.details.trim().slice(0, 1000) || null : null;
  const urgent = body.urgent === true;

  if (!VALID_TYPES.has(targetType) || !UUID_RE.test(targetId) || !VALID_REASONS.has(reason)) {
    return NextResponse.json({ error: "Invalid report fields." }, { status: 400 });
  }

  // Generate the UUID server-side and insert without selecting/returning the row so public.reports
  // SELECT RLS remains strictly staff-only (regular users can INSERT but never SELECT).
  const reportId = randomUUID();
  const { error } = await supabase
    .from("reports")
    .insert({
      id: reportId,
      target_type: targetType,
      target_id: targetId,
      reason,
      details,
      reported_by: user.id,
      urgent,
    });

  if (error) {
    const msg = error.message ?? "";
    if (error.code === "23505" || /reports_open_unique_idx|duplicate key/i.test(msg)) {
      return NextResponse.json({ error: "You have already reported this item.", code: "duplicate-report" }, { status: 409 });
    }
    if (/cannot report your own/i.test(msg)) {
      return NextResponse.json({ error: "You cannot report your own content.", code: "self-report" }, { status: 400 });
    }
    console.error("Report insert failed:", error.code ?? "", msg);
    return NextResponse.json({ error: "Could not submit your report." }, { status: 400 });
  }

  if (urgent) {
    await notifyUrgentByEmail(reportId, targetType, reason, details);
  }

  return NextResponse.json({ ok: true, id: reportId });
}
