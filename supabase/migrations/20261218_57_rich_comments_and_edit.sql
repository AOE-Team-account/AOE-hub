-- Migration 20261218_57: rich-text HTML comments and author comment editing (Dec 18, 2026).
-- Mirrors migration 55 for public.comments:
--   * body_format 'markdown' (default, every old comment) -> shown from body with RichText
--   * body_format 'html'                                  -> shown from body_html (cleaned on the server)
--   * updated_at tracks when the author edited a comment or reply.
-- Plain text stays in body so translation, moderation, search, and blocked-links checks keep working.
-- Members can update their own active comments' body/updated_at via RLS (active & not restricted),
-- while body_html and body_format remain server-only (revoked column grants + trigger guard).
-- Blocked-links trigger also checks comments.body_html.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.comments add column if not exists body_html text;
alter table public.comments add column if not exists body_format text not null default 'markdown';
alter table public.comments add column if not exists updated_at timestamptz;

alter table public.comments drop constraint if exists comments_body_format_check;
alter table public.comments add constraint comments_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.comments drop constraint if exists comments_body_html_len;
alter table public.comments add constraint comments_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 50000);

grant select (body_html, body_format, updated_at) on public.comments to anon, authenticated;
grant update (body, updated_at) on public.comments to authenticated;
revoke insert (body_html, body_format, updated_at), update (body_html, body_format) on public.comments from anon, authenticated;

drop policy if exists "authors can edit own comments" on public.comments;
create policy "authors can edit own comments" on public.comments
  for update
  using (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()))
  with check (auth.uid() = author_id and deleted_at is null and private.can_participate(auth.uid()));

create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name in ('experience_posts', 'comments') then
    v_changed := case when tg_op = 'INSERT' then new.body_html is not null or new.body_format <> 'markdown'
                      else new.body_html is distinct from old.body_html or new.body_format is distinct from old.body_format end;
  else
    v_changed := case when tg_op = 'INSERT' then new.description_html is not null or new.description_format <> 'markdown'
                      else new.description_html is distinct from old.description_html or new.description_format is distinct from old.description_format end;
  end if;
  if v_changed and v_role in ('anon', 'authenticated') then
    raise exception 'Formatted text can only be saved through the hub.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function private.html_only_from_server() from public, anon, authenticated;

drop trigger if exists comments_html_only_from_server on public.comments;
create trigger comments_html_only_from_server before insert or update on public.comments
  for each row execute function private.html_only_from_server();

create or replace function private.refuse_blocked_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  v_cols text[];
  v_text text;
  v_old_text text;
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind', 'body_html']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'changelog', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
