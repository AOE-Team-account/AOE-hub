-- Migration 68: lock table-level UPDATE grants on file_posts, experience_posts,
-- and comments, and allow authenticated INSERT of id on reports (Dec 20, 2026).
--
-- Why:
--   1. In Postgres, column-level REVOKE UPDATE (body_html, ...) (Migration 55)
--      is a no-op while table-level UPDATE remains granted (Supabase's default
--      grants give authenticated table-level UPDATE on public tables).
--      Explicitly revoking table-level UPDATE from anon, authenticated and
--      re-granting ONLY safe user-editable columns to authenticated prevents
--      any author from modifying protected columns (likes_count, views,
--      upload_status, deleted_at, deleted_by, deleted_reason, body_html,
--      description_html, author_id, is_ai, posted_by, etc.) via PostgREST.
--   2. /api/reports previously used .insert(...).select("id").single(), which
--      failed with RLS 42501 for regular users because public.reports SELECT
--      is strictly staff-only. Granting INSERT (id) on public.reports to
--      authenticated lets /api/reports pass a server-generated UUID id into
--      .insert({ id, ... }) WITHOUT .select("id"), keeping reports SELECT
--      strictly staff-only.
--
-- Safe to run more than once (idempotent REVOKE/GRANT).

revoke update on public.file_posts from anon, authenticated;
grant update (title, description, updated_at, licence)
  on public.file_posts to authenticated;

revoke update on public.experience_posts from anon, authenticated;
grant update (title, body, category, custom_kind)
  on public.experience_posts to authenticated;

revoke update on public.comments from anon, authenticated;
grant update (body, updated_at)
  on public.comments to authenticated;

grant insert (id) on public.reports to authenticated;
