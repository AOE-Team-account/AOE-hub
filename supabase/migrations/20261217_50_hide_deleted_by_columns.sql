-- Migration 50 (Dec 17, 2026): hide who deleted a comment or file, and why, from
-- visitors and members:
--   * comments.deleted_by, comments.deleted_reason
--   * file_posts.deleted_by, file_posts.deleted_reason
-- Same method as migration 49: a column revoke does nothing while the role has
-- SELECT on the whole table, so table SELECT is taken away and SELECT is given
-- back on the other columns only.
-- The app reads comments and file posts with a named column list (never
-- select("*")). The Creator's trash list comes from the security-definer
-- function list_trash, and uploads create file posts through the
-- security-definer function create_file_post on the server, so staff and
-- Creator views keep working. The server (service_role) is not changed.
-- DEPLOY THE NEW APP CODE BEFORE (OR WITH) THIS MIGRATION: the older code reads
-- these tables with select("*"), which is refused once this runs.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

revoke select on public.comments from anon, authenticated;
grant select (id, parent_type, parent_id, parent_comment_id, author_id, type, body, created_at, deleted_at)
  on public.comments to anon, authenticated;

revoke select on public.file_posts from anon, authenticated;
grant select (id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views,
              changelog, created_at, updated_at, made_with_ai, deleted_at, licence)
  on public.file_posts to anon, authenticated;

-- Check (expect f for the four hidden columns and t for a public one):
-- select has_column_privilege('anon', 'public.comments', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.comments', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'deleted_by', 'select'),
--        has_column_privilege('authenticated', 'public.file_posts', 'deleted_reason', 'select'),
--        has_column_privilege('anon', 'public.file_posts', 'title', 'select');
