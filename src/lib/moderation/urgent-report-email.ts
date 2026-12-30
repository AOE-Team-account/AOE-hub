import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { isEmailConfigured, sendEmail } from "@/lib/email/send";
import { siteUrlForEmail } from "@/lib/site-private";

interface StaffEmailTarget {
  user_id: string;
  email: string;
  language: string | null;
  top_role: "creator" | "watcher" | "deacon";
}

export function urgentReportPanelUrl(base: string, role: StaffEmailTarget["top_role"], targetType: string, reportId: string): string {
  const path = role === "creator" || targetType === "user" ? "/creator" : "/mod";
  return `${base}${path}?report=${encodeURIComponent(reportId)}`;
}

/**
 * Send immediate email notification to staff for urgent reports (child safety / danger to life).
 * Creator always receives urgent emails; Watchers receive urgent emails for non-account reports.
 * Never throws: email failures must not break report creation or auto-check runs.
 */
export async function notifyUrgentByEmail(
  reportId: string,
  targetType: string,
  reason: string,
  details: string | null
): Promise<void> {
  if (!isEmailConfigured()) return;
  try {
    const svc = createServiceRoleClient();
    const { data: targets } = await svc.rpc("staff_report_email_targets");
    const rows = (targets ?? []) as StaffEmailTarget[];
    // Creator always gets urgent emails; Watchers get urgent emails for non-account reports.
    const recipients = rows.filter(
      (r) => r.top_role === "creator" || (r.top_role === "watcher" && targetType !== "user")
    );
    if (recipients.length === 0) return;

    const base = siteUrlForEmail("urgent report email");
    const subject = `[AOEhub] Urgent report (${targetType} · ${reason})`;

    await Promise.all(
      recipients.map((r) => {
        const panelUrl = base ? urgentReportPanelUrl(base, r.top_role, targetType, reportId) : null;
        const body = [
          "An URGENT report was just filed on AOEhub.",
          "",
          `Report ID: ${reportId}`,
          `Target type: ${targetType}`,
          `Reason: ${reason}`,
          details ? `Details: ${details.slice(0, 400)}` : null,
          "",
          panelUrl ? `Open the review panel: ${panelUrl}` : "Sign in to AOEhub and open the review panel.",
        ]
          .filter((l) => l !== null)
          .join("\n");
        return sendEmail(r.email, subject, body).catch(() => false);
      })
    );
  } catch (err) {
    console.error("Urgent report email failed:", err instanceof Error ? err.message : err);
  }
}
