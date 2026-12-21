import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Data for the reviewer panels. Everything is read with the reviewer's own
// session, so row-level security decides what a Watcher, a Deacon or the
// Creator may see (reports and content by kind). Nothing here is cached.

export type ItemKind = "file" | "post" | "comment";

export interface ReviewItem {
  kind: ItemKind;
  id: string;
  /** The item's own title; empty when it has none (the panel then names its kind). */
  title: string;
  titleKind: "file" | "announcement" | "post" | "comment";
  excerpt: string;
  authorId: string;
  authorName: string;
  createdAt: string;
  href: string;
  notice: { tier: "watcher" | "deacon" | "creator"; body: string } | null;
  mine: boolean;
}

export interface ReviewReport {
  id: string;
  targetType: "file" | "experience-post" | "comment" | "user" | "profile-picture";
  targetId: string;
  reason: string;
  details: string | null;
  createdAt: string;
  urgent: boolean;
  item: ReviewItem | null;
  userName?: string;
  /** The formal copyright notice behind this report, when there is one. */
  takedown?: { name: string; email: string; address: string | null; rightsHolder: string | null; original: string; url: string; signature: string };
}

export interface Summary {
  green: number;
  yellow: number;
  red: number;
  restricted: boolean;
  status: string;
}

export interface Reason {
  code: string;
  label: string;
  level: "green" | "yellow" | "red" | null;
  appliesTo: string[];
}

export interface AppealRow {
  id: string;
  appellant: string;
  kind: "warning" | "restriction" | "other";
  message: string;
  status: string;
  createdAt: string;
  reasonCode: string | null;
  level: string | null;
  itemTitle: string | null;
  endsAt: string | null;
}

export interface ReviewData {
  viewerId: string;
  appeals: AppealRow[];
  kinds: ItemKind[];
  reports: ReviewReport[];
  browse: ReviewItem[];
  summaries: Record<string, Summary>;
  reasons: Reason[];
}

const PER_KIND = 30;
const cut = (s: string | null | undefined, n = 2000) => (s ?? "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);

type Row = Record<string, unknown>;

export async function loadReviewData(supabase: SupabaseClient, viewerId: string, kinds: ItemKind[]): Promise<ReviewData> {
  const { data: reportRows } = await supabase
    .from("reports")
    .select("id, target_type, target_id, reason, details, created_at, urgent, takedown_id")
    .eq("status", "open")
    .order("urgent", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(100);
  // Only reports about items this panel covers. Same mapping as the database function private.report_kind
  // (experience-post -> post, profile-picture -> picture). A Deacon's panel has no "file" kind, so file reports
  // are dropped here and never counted in the Reports tab. Reports about accounts ("user") are left as they are.
  const reports = ((reportRows ?? []) as Row[]).filter((r) => {
    const t = r.target_type as string;
    const kind = t === "experience-post" ? "post" : t === "profile-picture" ? "picture" : t;
    return kind !== "file" || kinds.includes("file");
  });

  const want = { file: new Set<string>(), post: new Set<string>(), comment: new Set<string>(), user: new Set<string>() };
  const pictureOwners = new Set<string>();
  for (const r of reports) {
    const t = r.target_type as string;
    const id = r.target_id as string;
    if (t === "file") want.file.add(id);
    else if (t === "experience-post") want.post.add(id);
    else if (t === "comment") want.comment.add(id);
    else if (t === "user") want.user.add(id);
    else if (t === "profile-picture") { want.user.add(id); pictureOwners.add(id); }
  }

  const files: Row[] = [];
  const posts: Row[] = [];
  const comments: Row[] = [];

  if (kinds.includes("file")) {
    const ids = [...want.file];
    const [recent, wanted] = await Promise.all([
      supabase.from("file_posts").select("id, title, description, author_id, created_at").order("created_at", { ascending: false }).limit(PER_KIND),
      ids.length ? supabase.from("file_posts").select("id, title, description, author_id, created_at").in("id", ids) : { data: [] },
    ]);
    files.push(...((recent.data ?? []) as Row[]), ...((wanted.data ?? []) as Row[]));
  }
  {
    const ids = [...want.post];
    const [recent, wanted] = await Promise.all([
      supabase.from("experience_posts").select("id, title, body, author_id, created_at, is_announcement").order("created_at", { ascending: false }).limit(PER_KIND),
      ids.length ? supabase.from("experience_posts").select("id, title, body, author_id, created_at, is_announcement").in("id", ids) : { data: [] },
    ]);
    posts.push(...((recent.data ?? []) as Row[]), ...((wanted.data ?? []) as Row[]));
  }
  {
    const ids = [...want.comment];
    const [recent, wanted] = await Promise.all([
      supabase.from("comments").select("id, body, author_id, parent_type, parent_id, created_at").order("created_at", { ascending: false }).limit(PER_KIND),
      ids.length ? supabase.from("comments").select("id, body, author_id, parent_type, parent_id, created_at").in("id", ids) : { data: [] },
    ]);
    comments.push(...((recent.data ?? []) as Row[]), ...((wanted.data ?? []) as Row[]));
  }

  // People: authors and any reported accounts.
  const personIds = new Set<string>([...want.user]);
  for (const r of [...files, ...posts, ...comments]) personIds.add(r.author_id as string);
  const { data: people } = personIds.size
    ? await supabase.from("profiles").select("id, name, display_name").in("id", [...personIds])
    : { data: [] as Row[] };
  const names = new Map<string, string>(((people ?? []) as Row[]).map((p) => [p.id as string, ((p.display_name as string) || (p.name as string)) ?? ""]));

  const noticeRows: Row[] = [];
  for (const [kind, list] of [["file", files], ["post", posts], ["comment", comments]] as const) {
    const ids = [...new Set(list.map((r) => r.id as string))];
    if (ids.length) {
      const { data } = await supabase.from("item_notices").select("item_kind, item_id, body, tier").eq("item_kind", kind).in("item_id", ids);
      noticeRows.push(...((data ?? []) as Row[]));
    }
  }
  const notices = new Map<string, ReviewItem["notice"]>(
    noticeRows.map((n) => [`${n.item_kind}:${n.item_id}`, { tier: n.tier as "watcher" | "deacon" | "creator", body: n.body as string }])
  );

  const build = (kind: ItemKind, r: Row): ReviewItem => {
    const authorId = r.author_id as string;
    let title = "";
    let titleKind: ReviewItem["titleKind"] = "comment";
    let excerpt = "";
    let href = "/";
    if (kind === "file") {
      title = (r.title as string) || "";
      titleKind = "file";
      excerpt = cut(r.description as string);
      href = `/files/${r.id}`;
    } else if (kind === "post") {
      title = (r.title as string) || "";
      titleKind = r.is_announcement ? "announcement" : "post";
      excerpt = cut(r.body as string);
      href = `/experience/${r.id}`;
    } else {
      titleKind = "comment";
      excerpt = cut(r.body as string);
      href = r.parent_type === "file" ? `/files/${r.parent_id}` : `/experience/${r.parent_id}`;
    }
    return {
      kind,
      id: r.id as string,
      title,
      titleKind,
      excerpt,
      authorId,
      authorName: names.get(authorId) ?? "",
      createdAt: r.created_at as string,
      href,
      notice: notices.get(`${kind}:${r.id}`) ?? null,
      mine: authorId === viewerId,
    };
  };

  const byKey = new Map<string, ReviewItem>();
  const addAll = (kind: ItemKind, rows: Row[]) => {
    for (const r of rows) {
      const key = `${kind}:${r.id}`;
      if (!byKey.has(key)) byKey.set(key, build(kind, r));
    }
  };
  addAll("file", files);
  addAll("post", posts);
  addAll("comment", comments);

  const kindOfType = (t: string): ItemKind | null => (t === "file" ? "file" : t === "experience-post" ? "post" : t === "comment" ? "comment" : null);

  const takedownIds = reports.map((r) => r.takedown_id as string | null).filter((x): x is string => Boolean(x));
  const takedowns = new Map<string, ReviewReport["takedown"]>();
  if (takedownIds.length) {
    const { data: td } = await supabase
      .from("takedown_notices")
      .select("id, claimant_name, claimant_email, claimant_address, rights_holder, original_work, infringing_url, signature")
      .in("id", takedownIds);
    for (const t of (td ?? []) as Row[]) {
      takedowns.set(t.id as string, {
        name: t.claimant_name as string, email: t.claimant_email as string, address: (t.claimant_address as string | null) ?? null,
        rightsHolder: (t.rights_holder as string | null) ?? null, original: t.original_work as string, url: t.infringing_url as string, signature: t.signature as string,
      });
    }
  }

  const reportList: ReviewReport[] = reports.map((r) => {
    const k = kindOfType(r.target_type as string);
    return {
      id: r.id as string,
      targetType: r.target_type as ReviewReport["targetType"],
      targetId: r.target_id as string,
      reason: r.reason as string,
      details: (r.details as string | null) ?? null,
      createdAt: r.created_at as string,
      urgent: Boolean(r.urgent),
      takedown: r.takedown_id ? takedowns.get(r.takedown_id as string) : undefined,
      item: k ? byKey.get(`${k}:${r.target_id}`) ?? null : null,
      userName: r.target_type === "user" || r.target_type === "profile-picture" ? names.get(r.target_id as string) : undefined,
    };
  });

  const reportedKeys = new Set(reportList.filter((r) => r.item).map((r) => `${kindOfType(r.targetType)}:${r.targetId}`));
  const browse = [...byKey.entries()]
    .filter(([key]) => !reportedKeys.has(key) || true)
    .map(([, item]) => item)
    .filter((i) => kinds.includes(i.kind))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Authors of the items shown, plus the accounts that reports are about (so an account report shows its record and status).
  const authorIds = [...new Set([...[...byKey.values()].map((i) => i.authorId), ...want.user])];
  const summaries: Record<string, Summary> = {};
  if (authorIds.length) {
    const { data } = await supabase.rpc("warning_summaries", { p_user_ids: authorIds });
    for (const s of (data ?? []) as Row[]) {
      summaries[s.user_id as string] = {
        green: s.green as number,
        yellow: s.yellow as number,
        red: s.red as number,
        restricted: s.restricted as boolean,
        status: s.account_status as string,
      };
    }
  }

  const { data: reasonRows } = await supabase
    .from("moderation_reasons")
    .select("code, label, level, applies_to, sort_order")
    .eq("active", true)
    .order("sort_order");
  const reasons: Reason[] = ((reasonRows ?? []) as Row[]).map((r) => ({
    code: r.code as string,
    label: r.label as string,
    level: (r.level as Reason["level"]) ?? null,
    appliesTo: (r.applies_to as string[]) ?? [],
  }));

  const { data: appealRows } = await supabase.rpc("list_appeals");
  const appeals: AppealRow[] = ((appealRows ?? []) as Row[]).map((a) => ({
    id: a.id as string, appellant: (a.appellant as string) ?? "", kind: a.kind as AppealRow["kind"], message: a.message as string, status: a.status as string,
    createdAt: a.created_at as string, reasonCode: (a.reason_code as string | null) ?? null, level: (a.level as string | null) ?? null,
    itemTitle: (a.item_title as string | null) ?? null, endsAt: (a.ends_at as string | null) ?? null,
  }));

  return { viewerId, appeals, kinds, reports: reportList, browse, summaries, reasons };
}
