-- Migration 20261217_54: a "Custom" kind of Experience post (Dec 17, 2026).
-- Adds category 'custom' and a short custom_kind (1 to 30 characters, trimmed,
-- plain text: no < or >, no line breaks or control characters). custom_kind is
-- set exactly when category is 'custom'. The custom kind is checked by the same
-- blocked-links list as the other post text. Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.

alter table public.experience_posts add column if not exists custom_kind text;

alter table public.experience_posts drop constraint if exists experience_posts_category_check;
alter table public.experience_posts add constraint experience_posts_category_check
  check (category in ('philosophy', 'starting-out', 'milestones', 'struggles', 'curriculum-reviews', 'reflections', 'just-sharing', 'question', 'videos', 'custom'));

create or replace function private.clean_custom_kind()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.custom_kind is not null then
    new.custom_kind := btrim(regexp_replace(new.custom_kind, '\s+', ' ', 'g'));
    if new.custom_kind = '' then new.custom_kind := null; end if;
  end if;
  if new.category is distinct from 'custom' then new.custom_kind := null; end if;
  return new;
end;
$$;
revoke execute on function private.clean_custom_kind() from public, anon, authenticated;

drop trigger if exists experience_posts_clean_custom_kind on public.experience_posts;
create trigger experience_posts_clean_custom_kind before insert or update on public.experience_posts
  for each row execute function private.clean_custom_kind();

alter table public.experience_posts drop constraint if exists experience_posts_custom_kind_check;
alter table public.experience_posts add constraint experience_posts_custom_kind_check
  check (
    (category = 'custom' and custom_kind is not null
      and char_length(custom_kind) between 1 and 30
      and custom_kind = btrim(custom_kind)
      and custom_kind !~ '[<>[:cntrl:]]')
    or (category is distinct from 'custom' and custom_kind is null)
  );

-- Members may write the custom kind when they create a post; everyone may read it.
grant insert (custom_kind) on public.experience_posts to authenticated;
grant select (custom_kind) on public.experience_posts to anon, authenticated;

-- Blocked-links check also reads the custom kind.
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
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources', 'custom_kind']
    when 'comments' then array['body']
    when 'file_posts' then array['title', 'description', 'changelog']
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
