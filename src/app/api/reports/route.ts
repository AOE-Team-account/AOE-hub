import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { refuseCrossSite } from "@/lib/origin-guard";
import { isEmailConfigured, sendEmail } from "@/lib/email/send";
import { siteUrl } from "@/lib/site-private";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = new Set(["file", "experience-post", "comment", "user", "profile-picture"]);
const VALID_REASONS = new Set(["scam", "off-topic", "inappropriate", "paywalled", "copyright", "other"]);

interface StaffEmailTarget {
  user_id: string;
  email: string;
  language: string | null;
  top_role: "creator" | "watcher" | "deacon";
}

async function notifyUrgentByEmail(reportId: string, targetType: string, reason: string, details: string | null) {
  if (!isEmailConfigured()) return;
  try {
    const svc = createServiceRoleClient();
    const { data: targets } = await svc.rpc("staff_report_email_targets");
    const rows = (targets ?? []) as StaffEmailTarget[];
    // Creator always gets urgent emails; Watchers get urgent emails for non-account reports.
    const recipients = rows.filter((r) =>
      r.top_role === "creator" || (r.top_role === "watcher" && targetType !== "user")
    );
    if (recipients.length === 0) return;

    const base = siteUrl() || "https://aoe.name";
    const subject = `[AOEhub] Urgent report (${targetType} · ${reason})`;
    const body = [
      "An URGENT report was just filed on AOEhub.",
      "",
      `Report ID: ${reportId}`,
      `Target type: ${targetType}`,
      `Reason: ${reason}`,
      details ? `Details: ${details.slice(0, 400)}` : null,
      "",
      `Open the review panel: ${base}/watcher`,
      `Creator panel: ${base}/creator`,
    ].filter((l) => l !== null).join("\n");

    await Promise.all(
      recipients.map((r) => sendEmail(r.email, subject, body).catch(() => false))
    );
  } catch (err) {
    console.error("Urgent report email failed:", err instanceof Error ? err.message : err);
  }
}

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

  const { data: inserted, error } = await supabase
    .from("reports")
    .insert({
      target_type: targetType,
      target_id: targetId,
      reason,
      details,
      reported_by: user.id,
      urgent,
    })
    .select("id")
    .single();

  if (error) {
    const msg = error.message ?? "";
    if (error.code === "23505" || /reports_open_unique_idx|duplicate key/i.test(msg)) {
      return NextResponse.json({ error: "You have already reported this item.", code: "duplicate-report" }, { status: 409 });
    }
    if (/cannot report your own/i.test(msg)) {
      return NextResponse.json({ error: "You cannot report your own content.", code: "self-report" }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not submit your report." }, { status: 400 });
  }

  if (urgent && inserted?.id) {
    await notifyUrgentByEmail(String(inserted.id), targetType, reason, details);
  }

  return NextResponse.json({ ok: true, id: inserted?.id ?? null });
}
