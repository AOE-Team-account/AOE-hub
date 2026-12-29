import type { Metadata } from "next";
import Link from "next/link";
import { getServerT } from "@/lib/i18n/server";
import { createClient } from "@/lib/supabase/server";
import { checkClick, type ClickVerdict } from "@/lib/links/recheck";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "AOEhub", robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function look(id: string): Promise<{ verdict: ClickVerdict; back: string }> {
  if (!UUID.test(id)) return { verdict: { ok: false, why: "gone" }, back: "/files" };
  try {
    const supabase = await createClient();
    // The visitor's own view of the link decides whether they may follow it.
    const { data: seen } = await supabase.from("file_assets").select("id, file_post_id").eq("id", id).maybeSingle();
    const back = seen ? `/files/${seen.file_post_id}` : "/files";
    const verdict = await checkClick(id.toLowerCase());
    if (verdict.ok && !seen) return { verdict: { ok: false, why: "gone" }, back };
    return { verdict, back };
  } catch (err) {
    console.error("link check failed:", err instanceof Error ? err.message : err);
    return { verdict: { ok: false, why: "wait" }, back: "/files" };
  }
}

export default async function GoPage({ params }: { params: Promise<{ linkId: string }> }) {
  const { linkId } = await params;
  const [{ t }, { verdict, back }] = await Promise.all([getServerT(), look(linkId)]);

  if (!verdict.ok) {
    const title = verdict.why === "gone" ? "go.goneTitle" : verdict.why === "unsafe" ? "go.unsafeTitle" : "go.waitTitle";
    const body = verdict.why === "gone" ? "go.gone" : verdict.why === "unsafe" ? "go.unsafe" : "go.wait";
    return (
      <div className="card" style={{ maxWidth: 560, margin: "32px auto" }}>
        <h1 className="title" style={{ marginBottom: 8 }}>{t(title)}</h1>
        <p className="muted">{t(body)}</p>
        <Link className="btn primary" href={back} style={{ marginTop: 12 }}>{t("go.back")}</Link>
      </div>
    );
  }

  return (
    <div className="card" style={{ maxWidth: 560, margin: "32px auto" }}>
      <h1 className="title" style={{ marginBottom: 8 }}>{t("go.title")}</h1>
      <p className="muted">{t("go.body")}</p>
      <div style={{ margin: "14px 0", padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 12, background: "var(--bg)", overflowWrap: "anywhere" }}>
        <p style={{ fontWeight: 600, fontSize: 18, margin: 0 }}>{verdict.host}</p>
        <p className="tiny" style={{ margin: "4px 0 0" }}>{verdict.url}</p>
      </div>
      <p className="tiny">{t(verdict.memberSite ? "go.memberNote" : "go.note")}</p>
      <div className="row wrap" style={{ gap: 8, marginTop: 14 }}>
        <a className="btn primary" href={verdict.url} rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" style={{ overflowWrap: "anywhere" }}>
          {t("go.continue", { host: verdict.host })}
        </a>
        <Link className="btn" href={back}>{t("go.back")}</Link>
      </div>
    </div>
  );
}
