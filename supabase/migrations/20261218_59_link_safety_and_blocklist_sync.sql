-- Migration 20261218_59: Free link-safety upgrade (https:// only, URL shorteners blocked,
-- and source-tagged public phishing/malware feed sync into public.blocked_links).
--
-- Rules:
--   1. public.blocked_links gets a source column ('manual' | 'urlhaus' | 'openphish'), default 'manual'.
--   2. private.refuse_blocked_links() rejects:
--        - plain http:// links (while keeping mailto: and https:// allowed)
--        - common opaque URL shorteners (bit.ly, tinyurl.com, t.co, etc.)
--        - any domain/URL in public.blocked_links (manual or synced feed)
--   3. public.sync_blocked_links_feed(p_source, p_domains, p_reason) is service_role-only,
--      replaces ONLY stale rows for that feed source, and NEVER touches or overwrites 'manual' rows.

alter table public.blocked_links
  add column if not exists source text not null default 'manual';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.blocked_links'::regclass
       and conname = 'blocked_links_source_check'
  ) then
    alter table public.blocked_links
      add constraint blocked_links_source_check
      check (source in ('manual', 'urlhaus', 'openphish'));
  end if;
end $$;

create index if not exists blocked_links_source_idx on public.blocked_links (source);

create or replace function private.shortener_in(p_text text)
returns text
language plpgsql
immutable
as $$
declare
  v_shorteners constant text[] := array[
    'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly',
    'cutt.ly', 'rb.gy', 'shorturl.at', 'rebrand.ly', 'tiny.cc', 'v.gd',
    'bit.do', 's.id', 'lnkd.in', 't.ly', 'clck.ru', 'adf.ly', 'short.io',
    'bl.ink', 'snip.ly'
  ];
  v_link text;
  v_host text;
  v_s text;
begin
  if p_text is null or p_text = '' then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    foreach v_s in array v_shorteners loop
      if v_host = v_s or right(v_host, char_length(v_s) + 1) = '.' || v_s then
        return v_s;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;
revoke execute on function private.shortener_in(text) from public, anon, authenticated;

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
  v_text text := '';
  v_old_text text := '';
begin
  v_cols := case tg_table_name
    when 'experience_posts' then array['title', 'body', 'body_html', 'link_url']
    when 'comments' then array['body', 'body_html']
    when 'file_posts' then array['title', 'description', 'description_html']
    when 'file_assets' then array['link_url']
    else array[]::text[] end;
  select string_agg(coalesce(v_new ->> c, ''), ' ') into v_text from unnest(v_cols) c;
  if v_old is not null then
    select string_agg(coalesce(v_old ->> c, ''), ' ') into v_old_text from unnest(v_cols) c;
    if v_text is not distinct from v_old_text then return new; end if;
  end if;

  -- 1. Reject plain http:// links (https:// and mailto: remain allowed).
  if v_text ~* 'http://[^\s<>"'')\]]+' then
    raise exception 'Only https:// links are allowed here. Please change http:// to https://.' using errcode = 'P0001';
  end if;

  -- 2. Reject common opaque URL shorteners.
  if private.shortener_in(v_text) is not null then
    raise exception 'Shortened links are not allowed here. Please paste the full https:// link.' using errcode = 'P0001';
  end if;

  -- 3. Reject any domain or URL on the hub's block list (manual or synced feeds).
  if private.blocked_link_in(v_text) is not null then
    raise exception 'This contains a link that is on the hub''s block list, so it cannot be posted.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.refuse_blocked_links() from public, anon, authenticated;

-- Sync one public threat feed ('urlhaus' or 'openphish') into public.blocked_links.
-- Replaces ONLY stale rows for p_source, never touches or overwrites 'manual' entries or other feeds.
create or replace function public.sync_blocked_links_feed(
  p_source text,
  p_domains text[],
  p_reason text default 'Public phishing/malware blocklist feed'
)
returns table (inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    v_reason := 'Public phishing/malware blocklist feed';
  end if;

  select coalesce(array_agg(distinct d), array[]::text[])
    into v_clean
    from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
    cross join lateral (select private.normalize_link(val) as d) n
   where d is not null
     and char_length(d) between 3 and 253
     and d !~ '\s'
     and d !~ '/'
     and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$';

  -- Guard: never wipe a feed if caller accidentally passed an empty list.
  if coalesce(array_length(v_clean, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links where source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links
   where source = p_source
     and not (pattern = any(v_clean));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source
    from unnest(v_clean) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.blocked_links where source = p_source;
  return query select v_inserted, v_removed, v_total;
end;
$$;
revoke execute on function public.sync_blocked_links_feed(text, text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed(text, text[], text) to service_role;
