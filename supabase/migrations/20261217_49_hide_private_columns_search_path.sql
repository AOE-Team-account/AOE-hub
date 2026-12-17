-- Migration 49 (Dec 17, 2026): hide a few private columns from visitors and members,
-- and give private.role_granted_body a fixed search_path.
--   * experience_posts.posted_by (which staff member posted as AOEhub),
--     deleted_by and deleted_reason
--   * moderation_reasons.note (internal notes)
--   * user_roles.granted_by (who granted a role)
-- A column revoke does nothing while the role has SELECT on the whole table, so
-- table SELECT is taken away and SELECT is given back on the other columns only.
-- The app reads posts with a named column list (never select("*")), and the
-- trash list comes from the security-definer function list_trash, so the app
-- keeps working. The server (service_role) is not changed.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.experience_posts from anon, authenticated;
grant select (id, author_id, category, title, body, views, pinned, is_announcement, created_at,
              deleted_at, made_with_ai, board, buzz_kind, country, sources, is_ai, link_url, link_platform)
  on public.experience_posts to anon, authenticated;

revoke select on public.moderation_reasons from anon, authenticated;
grant select (code, label, level, applies_to, section, sort_order, active)
  on public.moderation_reasons to anon, authenticated;

revoke select on public.user_roles from anon, authenticated;
grant select (user_id, role, granted_at)
  on public.user_roles to anon, authenticated;

alter function private.role_granted_body(text, text) set search_path = public;

-- Check (expect f, f, f, f, f for the hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.experience_posts', 'posted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.experience_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.moderation_reasons', 'note', 'select'),
--        has_column_privilege('anon', 'public.user_roles', 'granted_by', 'select'),
--        has_column_privilege('anon', 'public.experience_posts', 'body', 'select');
