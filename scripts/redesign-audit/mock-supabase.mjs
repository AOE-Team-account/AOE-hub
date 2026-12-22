#!/usr/bin/env node
// Local stand-in Supabase server (Auth + PostgREST + RPC) for repeatable
// redesign audits. Runs only on 127.0.0.1 with made-up accounts and posts.
// Never connects to live Supabase or uses any real user data.
import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.MOCK_SUPABASE_PORT || 18787);

const USERS = {
  member: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "member@example.test",
    name: "Maya Lin",
    display_name: "Maya Lin",
    roles: ["verified"],
    account_status: "active",
    region: "world",
    language: "en",
    member_since: "2026-06-01T00:00:00Z",
    followers_count: 12,
    following_count: 5,
    files_count: 1,
    profile_frame: "none",
    profile_background: "none",
    post_font: "default",
    onboarding_experience: "homeschool",
    onboarding_reason: "community",
    age_verified: true,
    terms_version: "2026-12-01",
  },
  watcher: {
    id: "00000000-0000-4000-8000-000000000002",
    email: "watcher@example.test",
    name: "Samira Watcher",
    display_name: "Samira Watcher",
    roles: ["watcher"],
    account_status: "active",
    region: "world",
    language: "en",
    member_since: "2026-05-01T00:00:00Z",
    followers_count: 4,
    following_count: 3,
    files_count: 0,
    profile_frame: "none",
    profile_background: "none",
    post_font: "default",
    onboarding_experience: "homeschool",
    onboarding_reason: "community",
    age_verified: true,
    terms_version: "2026-12-01",
  },
  deacon: {
    id: "00000000-0000-4000-8000-000000000003",
    email: "deacon@example.test",
    name: "Daniel Deacon",
    display_name: "Daniel Deacon",
    roles: ["deacon"],
    account_status: "active",
    region: "world",
    language: "en",
    member_since: "2026-05-10T00:00:00Z",
    followers_count: 3,
    following_count: 2,
    files_count: 0,
    profile_frame: "none",
    profile_background: "none",
    post_font: "default",
    onboarding_experience: "homeschool",
    onboarding_reason: "community",
    age_verified: true,
    terms_version: "2026-12-01",
  },
  creator: {
    id: "00000000-0000-4000-8000-000000000004",
    email: "creator@example.test",
    name: "Clara Creator",
    display_name: "Clara Creator",
    roles: ["creator", "answerer", "verified"],
    account_status: "active",
    region: "world",
    language: "en",
    member_since: "2026-01-01T00:00:00Z",
    followers_count: 42,
    following_count: 8,
    files_count: 2,
    profile_frame: "none",
    profile_background: "none",
    post_font: "default",
    onboarding_experience: "homeschool",
    onboarding_reason: "community",
    age_verified: true,
    terms_version: "2026-12-01",
  },
};

function makeFakeJwt(user) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const payload = {
    aud: "authenticated",
    exp: now + 86400,
    iat: now,
    sub: user.id,
    email: user.email,
    role: "authenticated",
    aal: "aal2",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { name: user.name },
  };
  return `${b64(header)}.${b64(payload)}.localtestsignature`;
}

const USER_BY_ID = Object.fromEntries(Object.values(USERS).map((u) => [u.id, u]));
const USER_BY_EMAIL = Object.fromEntries(Object.values(USERS).map((u) => [u.email, u]));

function initialDb() {
  return {
    profiles: Object.values(USERS).map((u) => ({
      id: u.id,
      name: u.name,
      display_name: u.display_name,
      member_since: u.member_since,
      followers_count: u.followers_count,
      following_count: u.following_count,
      files_count: u.files_count,
      account_status: u.account_status,
      region: u.region,
      language: u.language,
      avatar_path: null,
      avatar_ring_path: null,
      profile_frame: u.profile_frame,
      profile_background: u.profile_background,
      post_font: u.post_font,
      onboarding_experience: u.onboarding_experience,
      onboarding_reason: u.onboarding_reason,
      age_verified: u.age_verified,
      terms_version: u.terms_version,
      digest_notice_seen_at: "2026-12-01T00:00:00Z",
      digest_opt_in: false,
      digest_countries: [],
    })),
    user_roles: Object.values(USERS).flatMap((u) =>
      u.roles.map((role) => ({ user_id: u.id, role, granted_at: "2026-06-01T00:00:00Z" }))
    ),
    experience_posts: [
      {
        id: "10000000-0000-4000-8000-000000000001",
        author_id: USERS.member.id,
        category: "starting-out",
        custom_kind: null,
        title: "What helped our first month of homeschooling feel calmer",
        body: "We started with a full timetable, then made room for morning walks, library afternoons, and fewer transitions between subjects. What rhythm worked for your family?",
        body_html: "<p>We started with a full timetable, then made room for morning walks, library afternoons, and fewer transitions between subjects. What rhythm worked for your family?</p>",
        body_format: "html",
        views: 48,
        likes_count: 6,
        pinned: false,
        is_announcement: false,
        created_at: "2026-12-20T10:00:00Z",
        deleted_at: null,
        made_with_ai: false,
        board: "experience",
        buzz_kind: null,
        country: null,
        sources: null,
        is_ai: false,
        link_url: null,
        link_platform: null,
      },
      {
        id: "10000000-0000-4000-8000-000000000002",
        author_id: USERS.creator.id,
        category: "question",
        custom_kind: null,
        title: "How do you keep track of learning outside formal lessons?",
        body: "So much real learning happens on walks, in the kitchen, or while building projects together. We would love simple notebook or folder ideas that stay easy to maintain over a whole year.",
        body_html: null,
        body_format: "markdown",
        views: 83,
        likes_count: 9,
        pinned: true,
        is_announcement: false,
        created_at: "2026-12-19T09:00:00Z",
        deleted_at: null,
        made_with_ai: false,
        board: "experience",
        buzz_kind: null,
        country: null,
        sources: null,
        is_ai: false,
        link_url: null,
        link_platform: null,
      },
      {
        id: "10000000-0000-4000-8000-000000000003",
        author_id: USERS.creator.id,
        category: "curriculum",
        custom_kind: null,
        title: "Welcome to the AOEhub community boards",
        body: "Share what actually worked for your family, ask kind questions, and keep every thread helpful for parents and educators.",
        body_html: null,
        body_format: "markdown",
        views: 120,
        likes_count: 14,
        pinned: true,
        is_announcement: true,
        created_at: "2026-12-15T08:00:00Z",
        deleted_at: null,
        made_with_ai: false,
        board: "experience",
        buzz_kind: null,
        country: null,
        sources: null,
        is_ai: false,
        link_url: null,
        link_platform: null,
      },
      {
        id: "10000000-0000-4000-8000-000000000004",
        author_id: USERS.creator.id,
        category: "other",
        custom_kind: null,
        title: "Manitoba updates annual homeschooling notification handbook",
        body: "Provincial education guidance clarifies annual notification dates and portfolio examples for home education families.",
        body_html: null,
        body_format: "markdown",
        views: 31,
        likes_count: 4,
        pinned: false,
        is_announcement: false,
        created_at: "2026-12-21T12:00:00Z",
        deleted_at: null,
        made_with_ai: false,
        board: "buzzora",
        buzz_kind: "regulation",
        country: "CA",
        sources: [{ title: "Education Manitoba", url: "https://example.org/mb-guidance" }],
        is_ai: true,
        link_url: null,
        link_platform: null,
      },
      {
        id: "10000000-0000-4000-8000-000000000005",
        author_id: USERS.creator.id,
        category: "other",
        custom_kind: null,
        title: "Public libraries expand free STEM lending kits for home learners",
        body: "Several regional library networks added robotics, microscopy, and nature-journaling kits available with a standard family library card.",
        body_html: null,
        body_format: "markdown",
        views: 25,
        likes_count: 7,
        pinned: false,
        is_announcement: false,
        created_at: "2026-12-20T15:00:00Z",
        deleted_at: null,
        made_with_ai: false,
        board: "buzzora",
        buzz_kind: "news",
        country: "US",
        sources: [{ title: "Library News", url: "https://example.org/library-stem" }],
        is_ai: false,
        link_url: null,
        link_platform: null,
      },
    ],
    file_posts: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        author_id: USERS.member.id,
        title: "Hands-On Kitchen Fraction Cards (Printable PDF)",
        description: "A 12-page printable card deck for practicing halves, thirds, quarters, and recipe doubling using real measuring cups.",
        description_html: "<p>A 12-page printable card deck for practicing halves, thirds, quarters, and recipe doubling using real measuring cups.</p>",
        description_format: "html",
        section: "printables",
        media_type: "document",
        authorship: "original",
        remix_of_post_id: null,
        views: 64,
        likes_count: 11,
        changelog: null,
        created_at: "2026-12-19T14:00:00Z",
        updated_at: null,
        made_with_ai: false,
        deleted_at: null,
        upload_status: "ready",
        licence: "CC-BY-4.0",
      },
      {
        id: "20000000-0000-4000-8000-000000000002",
        author_id: USERS.creator.id,
        title: "Weekly Nature Walk Observation Sheet",
        description: "Simple seasonal checklist for drawing birds, leaves, and weather patterns during weekly neighborhood walks.",
        description_html: null,
        description_format: "markdown",
        section: "curriculum",
        media_type: "image",
        authorship: "original",
        remix_of_post_id: null,
        views: 92,
        likes_count: 15,
        changelog: null,
        created_at: "2026-12-18T11:00:00Z",
        updated_at: null,
        made_with_ai: false,
        deleted_at: null,
        upload_status: "ready",
        licence: "CC0-1.0",
      },
    ],
    file_assets: [
      {
        id: "21000000-0000-4000-8000-000000000001",
        file_post_id: "20000000-0000-4000-8000-000000000001",
        label: "kitchen-fractions.pdf",
        mime_type: "application/pdf",
        downloads: 29,
        scan_status: "clean",
        size_bytes: 245000,
        is_link: false,
        link_url: null,
        is_game: false,
      },
      {
        id: "21000000-0000-4000-8000-000000000002",
        file_post_id: "20000000-0000-4000-8000-000000000002",
        label: "nature-walk-sheet.png",
        mime_type: "image/png",
        downloads: 41,
        scan_status: "clean",
        size_bytes: 180000,
        is_link: false,
        link_url: null,
        is_game: false,
      },
    ],
    file_post_updates: [],
    comments: [
      {
        id: "30000000-0000-4000-8000-000000000001",
        parent_type: "experience-post",
        parent_id: "10000000-0000-4000-8000-000000000001",
        parent_comment_id: null,
        author_id: USERS.creator.id,
        type: "comment",
        body: "Morning walks before math made the biggest difference for our week too!",
        body_html: "<p>Morning walks before math made the biggest difference for our week too!</p>",
        body_format: "html",
        created_at: "2026-12-20T12:30:00Z",
        updated_at: null,
        deleted_at: null,
      },
      {
        id: "30000000-0000-4000-8000-000000000002",
        parent_type: "file",
        parent_id: "20000000-0000-4000-8000-000000000001",
        parent_comment_id: null,
        author_id: USERS.creator.id,
        type: "comment",
        body: "Printed these on cardstock and used them while baking muffins — thank you!",
        body_html: null,
        body_format: "markdown",
        created_at: "2026-12-19T16:00:00Z",
        updated_at: null,
        deleted_at: null,
      },
    ],
    verified_pins: [
      {
        id: "40000000-0000-4000-8000-000000000001",
        board: "post",
        item_id: "10000000-0000-4000-8000-000000000002",
        pinner_id: USERS.creator.id,
        created_at: "2026-12-19T10:00:00Z",
      },
    ],
    likes: [],
    notifications: [
      {
        id: "50000000-0000-4000-8000-000000000001",
        user_id: USERS.member.id,
        kind: "comment",
        body: "Clara Creator commented on your post.",
        data: { post_id: "10000000-0000-4000-8000-000000000001", actor_name: "Clara Creator", href: "/experience/10000000-0000-4000-8000-000000000001" },
        read: false,
        read_at: null,
        created_at: "2026-12-20T12:31:00Z",
      },
      {
        id: "50000000-0000-4000-8000-000000000002",
        user_id: USERS.creator.id,
        kind: "report_filed",
        body: "A new report was filed for review.",
        data: { report_id: "60000000-0000-4000-8000-000000000001", href: "/creator?report=60000000-0000-4000-8000-000000000001" },
        read: false,
        read_at: null,
        created_at: "2026-12-21T08:00:00Z",
      },
    ],
    reports: [
      {
        id: "60000000-0000-4000-8000-000000000001",
        reporter_id: USERS.member.id,
        target_type: "experience-post",
        target_id: "10000000-0000-4000-8000-000000000001",
        reason: "off-topic",
        details: "Example test report for audit",
        status: "open",
        urgent: false,
        takedown_id: null,
        created_at: "2026-12-21T08:00:00Z",
      },
      {
        id: "60000000-0000-4000-8000-000000000002",
        reporter_id: USERS.deacon.id,
        target_type: "file",
        target_id: "20000000-0000-4000-8000-000000000001",
        reason: "other",
        details: "Example file report for watcher/creator audit",
        status: "open",
        urgent: false,
        takedown_id: null,
        created_at: "2026-12-21T09:00:00Z",
      },
    ],
    item_notices: [
      {
        id: "70000000-0000-4000-8000-000000000001",
        item_kind: "post",
        item_id: "10000000-0000-4000-8000-000000000001",
        tier: "watcher",
        body: "Sample community context notice for audit.",
        created_at: "2026-12-20T13:00:00Z",
      },
    ],
    moderation_reasons: [
      { code: "off-topic", label: "Off-topic or spam", level: "green", applies_to: ["post", "comment", "file", "user"], active: true, sort_order: 1 },
      { code: "unkind", label: "Unkind or disrespectful language", level: "yellow", applies_to: ["post", "comment", "file", "user"], active: true, sort_order: 2 },
    ],
    post_media: [],
    content_translations: [],
    restrictions: [],
    activity_log: [],
    approved_link_hosts: [{ host: "youtube.com", name: "YouTube" }],
    link_host_requests: [],
    ui_languages: [
      { code: "en", native_name: "English", status: "ready" },
      { code: "zh-CN", native_name: "简体中文", status: "ready" },
      { code: "zh-TW", native_name: "繁體中文", status: "ready" },
    ],
    ui_strings: [],
    hub_settings: [
      { key: "require_2fa_staff", value: false },
      { key: "upload_daily_files", value: 100 },
      { key: "upload_daily_bytes", value: 1073741824 },
      { key: "upload_max_file_bytes", value: 1073741824 },
      { key: "buzzora_enabled", value: true },
      { key: "buzzora_daily_cap", value: 5 },
    ],
    ai_key_help: [],
    takedown_notices: [],
    blocked_file_hashes: [],
    blocked_links: [],
  };
}

let db = initialDb();

function getUserFromAuthHeader(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || token.split(".").length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return USER_BY_ID[payload.sub] || null;
  } catch {
    return null;
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try { resolve(JSON.parse(raw)); } catch { resolve(raw); }
    });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    ...extraHeaders,
  });
  res.end(body);
}

function matchesCond(val, cond) {
  if (cond.startsWith("eq.")) return String(val ?? "") === cond.slice(3);
  if (cond.startsWith("neq.")) return String(val ?? "") !== cond.slice(4);
  if (cond.startsWith("is.")) {
    const target = cond.slice(3);
    if (target === "null") return val === null || val === undefined;
    if (target === "true") return val === true;
    if (target === "false") return val === false;
  }
  if (cond.startsWith("not.is.")) {
    const target = cond.slice(7);
    if (target === "null") return val !== null && val !== undefined;
  }
  if (cond.startsWith("in.(") && cond.endsWith(")")) {
    const list = cond.slice(4, -1).split(",").map((s) => s.replace(/^"|"$/g, ""));
    return list.includes(String(val ?? ""));
  }
  if (cond.startsWith("gt.")) return String(val ?? "") > cond.slice(3);
  if (cond.startsWith("gte.")) return String(val ?? "") >= cond.slice(4);
  if (cond.startsWith("lt.")) return String(val ?? "") < cond.slice(3);
  if (cond.startsWith("lte.")) return String(val ?? "") <= cond.slice(4);
  if (cond.startsWith("ilike.")) {
    const pat = cond.slice(6).replace(/^\*|\*$/g, "").replace(/^%|%$/g, "").toLowerCase();
    return String(val ?? "").toLowerCase().includes(pat);
  }
  return true;
}

function filterRows(rows, searchParams) {
  let out = [...rows];
  for (const [k, v] of searchParams.entries()) {
    if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
    if (k === "or" && v.startsWith("(") && v.endsWith(")")) {
      const clauses = v.slice(1, -1).split(",");
      out = out.filter((row) =>
        clauses.some((clause) => {
          const dot = clause.indexOf(".");
          if (dot === -1) return true;
          return matchesCond(row[clause.slice(0, dot)], clause.slice(dot + 1));
        })
      );
      continue;
    }
    out = out.filter((row) => matchesCond(row[k], v));
  }
  const order = searchParams.get("order");
  if (order) {
    const parts = order.split(",").map((p) => {
      const [col, dir] = p.split(".");
      return { col, desc: dir === "desc" };
    });
    out.sort((a, b) => {
      for (const { col, desc } of parts) {
        const av = a[col] ?? "";
        const bv = b[col] ?? "";
        if (av < bv) return desc ? 1 : -1;
        if (av > bv) return desc ? -1 : 1;
      }
      return 0;
    });
  }
  const total = out.length;
  const offset = Number(searchParams.get("offset") || 0);
  const limit = searchParams.has("limit") ? Number(searchParams.get("limit")) : null;
  if (offset) out = out.slice(offset);
  if (limit !== null && !Number.isNaN(limit)) out = out.slice(0, limit);
  return { rows: out, total };
}

function handleRpc(fnName, body, user) {
  switch (fnName) {
    case "my_profile":
      return user ? [db.profiles.find((p) => p.id === user.id)] : [];
    case "my_two_step_status":
      return { required_for_staff: false, aal2: true, has_totp: true };
    case "creator_status":
      return { is_creator: Boolean(user && user.roles.includes("creator")), unlocked: Boolean(user && user.roles.includes("creator")), keys_left: 5 };
    case "pending_terms":
      return [];
    case "get_hub_settings":
      return Object.fromEntries(db.hub_settings.map((s) => [s.key, s.value]));
    case "list_ai_key_help":
      return [];
    case "creator_security_events_list":
      return [];
    case "creator_account_queue":
      return db.profiles.map((p) => ({
        user_id: p.id,
        name: p.display_name || p.name,
        status: p.account_status,
        green: 0,
        yellow: p.id === USERS.member.id ? 1 : 0,
        red: 0,
        restricted: false,
      }));
    case "list_trash":
      return [];
    case "list_appeals":
      return [];
    case "list_canadian_notices":
      return [];
    case "copyright_strike_queue":
    case "list_copyright_strikes":
      return [];
    case "list_notifier_misuse":
      return [];
    case "list_role_invites":
      return [];
    case "warning_summaries":
      return db.profiles.map((p) => ({
        user_id: p.id,
        green: 0,
        yellow: p.id === USERS.member.id ? 1 : 0,
        red: 0,
        restricted: false,
        account_status: p.account_status,
      }));
    case "list_user_warnings":
      return body?.p_user_id === USERS.member.id
        ? [{ id: 1, level: "yellow", reason_code: "unkind", note: "Sample warning for audit", created_at: "2026-12-20T00:00:00Z" }]
        : [];
    case "find_people": {
      const q = String(body?.p_query || "").toLowerCase();
      return db.profiles
        .filter((p) => !q || (p.display_name || p.name).toLowerCase().includes(q))
        .map((p) => ({
          id: p.id,
          name: p.name,
          display_name: p.display_name,
          roles: USERS[Object.keys(USERS).find((k) => USERS[k].id === p.id)]?.roles || [],
          status: p.account_status,
        }));
    }
    case "record_view":
    case "dismiss_report":
    case "remove_notice":
    case "remove_warning":
    case "accept_role_invites":
      return { ok: true };
    case "member_upload_limit":
      return { daily_files: 100, daily_bytes: 1073741824, max_file_bytes: 1073741824, used_files: 0, used_bytes: 0 };
    case "get_user_ai_key":
      return { has_key: false, provider: null };
    case "blocked_link_check":
      return { blocked: false };
    case "my_can_participate":
      return Boolean(user);
    case "take_rate_limit":
      return true;
    default:
      return [];
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    });
    return res.end();
  }

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  const user = getUserFromAuthHeader(req);
  const body = await readBody(req);

  // Reset endpoint for repeatable test runs
  if (path === "/__reset" && req.method === "POST") {
    db = initialDb();
    return sendJson(res, 200, { ok: true });
  }

  // Auth endpoints
  if (path === "/auth/v1/token" && req.method === "POST") {
    const grantType = url.searchParams.get("grant_type");
    let targetUser = null;
    if (grantType === "password") {
      targetUser = USER_BY_EMAIL[String(body?.email || "").toLowerCase()] || null;
    } else if (grantType === "refresh_token") {
      const rt = String(body?.refresh_token || "");
      const roleKey = rt.replace(/^refresh-/, "");
      targetUser = USERS[roleKey] || USERS.member;
    }
    if (!targetUser) return sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials" });
    const roleKey = Object.keys(USERS).find((k) => USERS[k].id === targetUser.id) || "member";
    const now = Math.floor(Date.now() / 1000);
    return sendJson(res, 200, {
      access_token: makeFakeJwt(targetUser),
      token_type: "bearer",
      expires_in: 86400,
      expires_at: now + 86400,
      refresh_token: `refresh-${roleKey}`,
      user: {
        id: targetUser.id,
        aud: "authenticated",
        role: "authenticated",
        email: targetUser.email,
        email_confirmed_at: "2026-01-01T00:00:00Z",
        app_metadata: { provider: "email", providers: ["email"] },
        user_metadata: { name: targetUser.name },
        created_at: targetUser.member_since,
      },
    });
  }

  if (path === "/auth/v1/user" && req.method === "GET") {
    if (!user) return sendJson(res, 401, { message: "Invalid JWT" });
    return sendJson(res, 200, {
      id: user.id,
      aud: "authenticated",
      role: "authenticated",
      email: user.email,
      email_confirmed_at: "2026-01-01T00:00:00Z",
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: { name: user.name },
      created_at: user.member_since,
    });
  }

  if (path === "/auth/v1/logout" && req.method === "POST") {
    res.writeHead(204, { "access-control-allow-origin": "*" });
    return res.end();
  }

  // RPC endpoints
  if (path.startsWith("/rest/v1/rpc/")) {
    const fnName = path.slice("/rest/v1/rpc/".length);
    const result = handleRpc(fnName, body, user);
    return sendJson(res, 200, result);
  }

  // Table REST endpoints
  if (path.startsWith("/rest/v1/")) {
    const table = path.slice("/rest/v1/".length);
    if (!Object.hasOwn(db, table)) db[table] = [];
    const accept = req.headers.accept || "";
    const wantSingle = accept.includes("application/vnd.pgrst.object+json");

    if (req.method === "GET" || req.method === "HEAD") {
      const { rows, total } = filterRows(db[table], url.searchParams);
      const headers = { "content-range": `0-${Math.max(0, rows.length - 1)}/${total}` };
      if (req.method === "HEAD") {
        res.writeHead(200, { ...headers, "access-control-allow-origin": "*" });
        return res.end();
      }
      if (wantSingle) {
        if (rows.length === 0) return sendJson(res, 406, { code: "PGRST116", message: "No rows" }, headers);
        return sendJson(res, 200, rows[0], headers);
      }
      return sendJson(res, 200, rows, headers);
    }

    if (req.method === "POST") {
      const items = Array.isArray(body) ? body : [body || {}];
      const inserted = items.map((item) => {
        const row = {
          id: item.id || crypto.randomUUID(),
          created_at: item.created_at || new Date().toISOString(),
          ...item,
        };
        if (table === "experience_posts") {
          row.views = row.views ?? 0;
          row.likes_count = row.likes_count ?? 0;
          row.pinned = row.pinned ?? false;
          row.is_announcement = row.is_announcement ?? false;
          row.deleted_at = null;
          row.board = row.board ?? "experience";
        }
        if (table === "comments") {
          row.deleted_at = null;
        }
        db[table].push(row);
        if (table === "likes" && row.target_type === "experience-post") {
          const p = db.experience_posts.find((x) => x.id === row.target_id);
          if (p) p.likes_count = (p.likes_count || 0) + 1;
        }
        return row;
      });
      return sendJson(res, 201, wantSingle ? inserted[0] : inserted);
    }

    if (req.method === "PATCH") {
      const { rows } = filterRows(db[table], url.searchParams);
      for (const r of rows) Object.assign(r, body || {});
      return sendJson(res, 200, wantSingle ? (rows[0] || null) : rows);
    }

    if (req.method === "DELETE") {
      const { rows } = filterRows(db[table], url.searchParams);
      const toDel = new Set(rows);
      db[table] = db[table].filter((r) => !toDel.has(r));
      return sendJson(res, 200, rows);
    }
  }

  return sendJson(res, 404, { error: "not_found", path });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock-supabase listening on http://127.0.0.1:${PORT}`);
});
