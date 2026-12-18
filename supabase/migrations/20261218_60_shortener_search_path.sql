-- Migration 20261218_60: fix the Supabase Security Advisor warning
-- function_search_path_mutable on private.shortener_in (from migration 59).
-- The function only calls private.normalize_link (already schema-qualified) and
-- built-in functions, so an empty search_path is safe.
-- Safe to run more than once. Mirrors supabase/schema.sql.

alter function private.shortener_in(text) set search_path = '';
