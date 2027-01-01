import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmailMessageDetailed, isEmailConfigured } from "@/lib/email/send";
import { siteUrl } from "@/lib/site-private";
import { STATIC_TABLES } from "@/lib/i18n/server-tables";
import { isStaticLanguage, matchStaticLanguage, translateKey, type StaticLanguage, type UiKey } from "@/lib/i18n/strings";
import { reasonText } from "@/lib/i18n/reasons";
import { DIGEST_OFFICIAL_SITE } from "@/lib/digest/config";

export const DEACON_REPORT_TARGET_TYPES = new Set(["experience-post", "comment", "profile-picture"]);

export interface OpenReportRow {
  id: string;
  target_type: string;
  reason: string;
  urgent: boolean | null;
  created_at: string;
}

export interface StaffEmailTarget {
  user_id: string;
  email: string;
  language: string | null;
  top_role: "creator" | "watcher" | "deacon";
}

export interface UnresolvedReportsEmailResult {
  openReports: number;
  recipients: number;
  sent: number;
  skippedNoReports: number;
  skippedBadAddress: number;
  failed: number;
  dry: boolean;
}

const base = () => siteUrl() || DIGEST_OFFICIAL_SITE;

function langFor(code: string | null): StaticLanguage {
  if (code && isStaticLanguage(code)) return code;
  return (code && matchStaticLanguage(code)) || "en";
}

const tFor = (lang: StaticLanguage) => (key: UiKey, params?: Record<string, string | number>) =>
  translateKey(STATIC_TABLES[lang], key, params);

/** Filter open reports to the recipient role scope.
 *  Deacons receive posts, comments, and profile pictures ONLY — never files or accounts. */
export function filterReportsForRole(reports: readonly OpenReportRow[], role: StaffEmailTarget["top_role"]): OpenReportRow[] {
  if (role === "deacon") {
    return reports.filter((r) => DEACON_REPORT_TARGET_TYPES.has(r.target_type));
  }
  if (role === "watcher") {
    return reports.filter((r) => r.target_type !== "user");
  }
  return [...reports];
}

const KIND_KEY: Record<string, UiKey> = {
  file: "staff.kind.file",
  "experience-post": "staff.kind.post",
  comment: "staff.kind.comment",
  user: "staff.kind.user",
  "profile-picture": "staff.kind.picture",
};

export function renderUnresolvedReportsEmail(
  lang: StaticLanguage,
  reports: readonly OpenReportRow[],
  role: StaffEmailTarget["top_role"],
  origin: string
): { subject: string; text: string } {
  const t = tFor(lang);
  const panelUrl = origin + (role === "creator" ? "/creator" : "/mod");
  const lines = reports.slice(0, 30).map((r) => {
    const kindKey = KIND_KEY[r.target_type] ?? "staff.kind.post";
    const date = r.created_at.slice(0, 10);
    return "- " + t("reportEmail.item", {
      urgent: r.urgent ? t("reportEmail.urgentTag") : "",
      kind: t(kindKey),
      reason: reasonText(t, r.reason),
      date,
    });
  });
  const subject = t("reportEmail.subject", { n: reports.length });
  const text = [
    t("reportEmail.greeting"),
    "",
    t("reportEmail.intro", { n: reports.length }),
    "",
    ...lines,
    "",
    t("reportEmail.openPanel") + ": " + panelUrl,
    "",
    t("reportEmail.footer"),
  ].join("\n");
  return { subject, text };
}

export async function runUnresolvedReportsEmail(opts: { dry: boolean; budgetMs: number }): Promise<UnresolvedReportsEmailResult> {
  const db = createServiceRoleClient();
  const started = Date.now();
  const result: UnresolvedReportsEmailResult = {
    openReports: 0,
    recipients: 0,
    sent: 0,
    skippedNoReports: 0,
    skippedBadAddress: 0,
    failed: 0,
    dry: opts.dry,
  };

  // 1. Fetch open reports first. If there are 0 open reports, do NOT send any email.
  const { data: openRows, error: repErr } = await db
    .from("reports")
    .select("id, target_type, reason, urgent, created_at")
    .eq("status", "open")
    .order("urgent", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(500);
  if (repErr) throw new Error("Could not read open reports.");
  const openReports = (openRows ?? []) as OpenReportRow[];
  result.openReports = openReports.length;
  if (openReports.length === 0) return result;

  if (!opts.dry && (!isEmailConfigured() || !siteUrl())) throw new Error("not_configured");

  const { data: targetRows, error: tgtErr } = await db.rpc("staff_report_email_targets");
  if (tgtErr) throw new Error("Could not list staff recipients.");
  const targets = (targetRows ?? []) as StaffEmailTarget[];
  result.recipients = targets.length;

  const origin = base();
  for (const target of targets) {
    if (Date.now() - started > opts.budgetMs) break;
    const scoped = filterReportsForRole(openReports, target.top_role);
    if (scoped.length === 0) {
      result.skippedNoReports++;
      continue;
    }
    if (opts.dry) {
      result.sent++;
      continue;
    }
    const mail = renderUnresolvedReportsEmail(langFor(target.language), scoped, target.top_role, origin);
    const outcome = await sendEmailMessageDetailed(target.email, { subject: mail.subject, text: mail.text });
    if (outcome === "sent") result.sent++;
    else if (outcome === "bad_recipient") result.skippedBadAddress++;
    else result.failed++;
  }

  return result;
}
