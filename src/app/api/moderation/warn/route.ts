import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { refuseCrossSite } from "@/lib/origin-guard";
import { isEmailConfigured, sendEmail } from "@/lib/email/send";
import { siteUrlForEmail } from "@/lib/site-private";
import { redEquivalentCount } from "@/lib/moderation/warning-counts";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_KINDS = new Set(["file", "post", "comment"]);

interface StaffEmailTarget {
  user_id: string;
  email: string;
  top_role: "creator" | "watcher" | "deacon";
}

async function resolveAuthorId(kind: string, id: string): Promise<string | null> {
  const svc = createServiceRoleClient();
  const table = kind === "file" ? "file_posts" : kind === "post" ? "experience_posts" : "comments";
  const { data } = await svc.from(table).select("author_id").eq("id", id).maybeSingle();
  return typeof data?.author_id === "string" ? data.author_id : null;
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    kind?: unknown;
    id?: unknown;
    reason?: unknown;
  };
  const kind = typeof body.kind === "string" ? body.kind : "";
  const id = typeof body.id === "string" ? body.id : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  if (!VALID_KINDS.has(kind) || !UUID_RE.test(id) || !reason) {
    return NextResponse.json({ error: "Invalid warning parameters." }, { status: 400 });
  }

  // Snapshot red-equivalent count before issuing the warning so we only email Creator on the first crossing of 5 Red.
  const svcPre = createServiceRoleClient();
  const preAuthorId = await resolveAuthorId(kind, id).catch(() => null);
  let redBefore = 0;
  if (preAuthorId) {
    const { data: beforeRows } = await svcPre
      .from("warnings")
      .select("level")
      .eq("user_id", preAuthorId)
      .is("withdrawn_at", null);
    redBefore = redEquivalentCount((beforeRows ?? []) as { level: string }[]);
  }

  // Run the existing SECURITY DEFINER RPC under the staff member's session so all role, 2FA, and self-warn checks run identically.
  const { error } = await supabase.rpc("warn_user", { p_kind: kind, p_id: id, p_reason: reason });
  if (error) {
    return NextResponse.json({ error: error.message || "Could not issue warning." }, { status: 400 });
  }

  // Best-effort warning email to the warned member + immediate Creator alert email on first crossing of 5 Red warnings.
  if (isEmailConfigured()) {
    try {
      const svc = createServiceRoleClient();
      const authorId = preAuthorId ?? (await resolveAuthorId(kind, id));
      if (authorId) {
        const [{ data: reasonRow }, { data: authUser }, { data: activeWarnings }] = await Promise.all([
          svc.from("moderation_reasons").select("label, level").eq("code", reason).maybeSingle(),
          svc.auth.admin.getUserById(authorId),
          svc.from("warnings").select("level").eq("user_id", authorId).is("withdrawn_at", null),
        ]);

        const base = siteUrlForEmail("warning email");
        const level = (reasonRow?.level as string | undefined) ?? "warning";
        const label = (reasonRow?.label as string | undefined) ?? reason;
        const memberEmail = authUser?.user?.email;

        if (memberEmail) {
          const subject = `[AOEhub] You received a ${level} warning`;
          const text = [
            `You received a ${level} warning on AOEhub.`,
            "",
            `Reason: ${label}`,
            "",
            base
              ? `If you believe this warning was a mistake, you can submit an appeal here: ${base}/appeal`
              : "If you believe this warning was a mistake, sign in to AOEhub and open the appeal page to submit an appeal.",
          ].join("\n");
          await sendEmail(memberEmail, subject, text).catch(() => false);
        }

        const red = redEquivalentCount((activeWarnings ?? []) as { level: string }[]);

        if (redBefore < 5 && red >= 5) {
          const { data: targets } = await svc.rpc("staff_report_email_targets");
          const creators = ((targets ?? []) as StaffEmailTarget[]).filter((t) => t.top_role === "creator");
          if (creators.length > 0) {
            const cSubject = "[AOEhub] Account reached 5 Red warnings";
            const cBody = [
              "An AOEhub account has reached 5 Red warnings and was automatically referred to the Creator.",
              "",
              `User ID: ${authorId}`,
              `Red warnings: ${red}`,
              "",
              base ? `Open the Creator panel: ${base}/creator` : "Sign in to AOEhub and open the Creator panel.",
            ].join("\n");
            await Promise.all(creators.map((c) => sendEmail(c.email, cSubject, cBody).catch(() => false)));
          }
        }
      }
    } catch (err) {
      console.error("Warning email notification failed:", err instanceof Error ? err.message : err);
    }
  }

  return NextResponse.json({ ok: true });
}
