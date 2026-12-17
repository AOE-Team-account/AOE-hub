-- Migration 20261217_55: formatted (HTML) text from the new editor (Dec 17, 2026).
-- Experience posts, Buzzora news and announcements live in experience_posts (body); file
-- descriptions live in file_posts (description). Each gets an HTML copy and a format flag:
--   *_format 'markdown' (default, every old row) -> shown from the plain column with RichText, as before
--   *_format 'html'                             -> shown from *_html (cleaned on the server)
-- The plain columns stay filled (made from the HTML on the server), so moderation, translation,
-- search, previews and the blocked-links check keep working unchanged.
-- Members get NO insert or update right on the HTML columns: only the hub's server (service role),
-- after cleaning the HTML, writes them. A trigger refuses an HTML change from a member's session too.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists body_html text;
alter table public.experience_posts add column if not exists body_format text not null default 'markdown';
alter table public.file_posts add column if not exists description_html text;
alter table public.file_posts add column if not exists description_format text not null default 'markdown';

alter table public.experience_posts drop constraint if exists experience_posts_body_format_check;
alter table public.experience_posts add constraint experience_posts_body_format_check
  check (body_format in ('markdown', 'html') and ((body_format = 'html') = (body_html is not null)));
alter table public.experience_posts drop constraint if exists experience_posts_body_html_len;
alter table public.experience_posts add constraint experience_posts_body_html_len
  check (body_html is null or char_length(body_html) between 1 and 100000);

alter table public.file_posts drop constraint if exists file_posts_description_format_check;
alter table public.file_posts add constraint file_posts_description_format_check
  check (description_format in ('markdown', 'html') and ((description_format = 'html') = (description_html is not null)));
alter table public.file_posts drop constraint if exists file_posts_description_html_len;
alter table public.file_posts add constraint file_posts_description_html_len
  check (description_html is null or char_length(description_html) between 1 and 100000);

-- Everyone may read them (the pages clean the HTML again before showing it).
grant select (body_html, body_format) on public.experience_posts to anon, authenticated;
grant select (description_html, description_format) on public.file_posts to anon, authenticated;
-- No write rights for members (no insert or update grant on these columns), stated plainly:
revoke insert (body_html, body_format), update (body_html, body_format) on public.experience_posts from anon, authenticated;
revoke insert (description_html, description_format), update (description_html, description_format) on public.file_posts from anon, authenticated;

-- Second lock: even through a database function run for a member, the HTML can only be set by
-- the hub's server (service role, or no signed-in session at all, as in server jobs).
create or replace function private.html_only_from_server()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_changed boolean;
begin
  if tg_table_name = 'experience_posts' then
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

drop trigger if exists experience_posts_html_only_from_server on public.experience_posts;
create trigger experience_posts_html_only_from_server before insert or update on public.experience_posts
  for each row execute function private.html_only_from_server();
drop trigger if exists file_posts_html_only_from_server on public.file_posts;
create trigger file_posts_html_only_from_server before insert or update on public.file_posts
  for each row execute function private.html_only_from_server();

-- Blocked-links check also reads the HTML (link addresses live in href).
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
    when 'comments' then array['body']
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
