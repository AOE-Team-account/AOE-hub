-- Block list for banned files and links (owner's choice, Dec 14 2026).
--
-- Two lists that a Watcher (after two-step sign-in) or the Creator (panel unlocked) can add to and remove from:
--   public.blocked_file_hashes  the SHA-256 fingerprint of a file that must never be uploaded again
--   public.blocked_links        a whole site (kind 'domain', also blocks its sub-sites) or one exact address (kind 'url')
-- Each entry keeps a reason, who added it and when. Nobody writes the tables directly: the functions
-- add_blocklist_entry, remove_blocklist_entry and block_files_of_post do it and write the activity log.
-- Checks:
--   * uploads: the server computes the SHA-256 of every uploaded file (api/upload/complete), saves it in the
--     new column file_assets.sha256, and refuses the file if the fingerprint is on the list;
--   * posts, comments, file pages and file links: a trigger refuses new or changed text that contains a
--     blocked site or address (the message names the block list; the app shows a friendly message).
--     Edits that do not change the text (for example a soft delete) are never refused.
-- Safe to run twice.

-- 1. Tables ---------------------------------------------------------------------------------------------
create table if not exists public.blocked_file_hashes (
  sha256     text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.blocked_links (
  pattern    text primary key check (char_length(pattern) between 3 and 300 and pattern = lower(pattern) and pattern !~ '\s'),
  kind       text not null check (kind in ('domain', 'url')),
  reason     text not null check (char_length(btrim(reason)) between 3 and 300),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.file_assets add column if not exists sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$');
create index if not exists file_assets_sha256_idx on public.file_assets (sha256) where sha256 is not null;

-- 2. Who may manage the lists ------------------------------------------------------------------------------
create or replace function private.can_manage_blocklist()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(false) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function private.can_manage_blocklist() from public, anon;
grant execute on function private.can_manage_blocklist() to authenticated;

alter table public.blocked_file_hashes enable row level security;
alter table public.blocked_links enable row level security;
revoke all on public.blocked_file_hashes, public.blocked_links from anon, authenticated;
grant select on public.blocked_file_hashes, public.blocked_links to authenticated;
grant all on public.blocked_file_hashes, public.blocked_links to service_role;

drop policy if exists "watchers and the creator read the file block list" on public.blocked_file_hashes;
create policy "watchers and the creator read the file block list" on public.blocked_file_hashes
  for select using (private.can_manage_blocklist());
drop policy if exists "watchers and the creator read the link block list" on public.blocked_links;
create policy "watchers and the creator read the link block list" on public.blocked_links
  for select using (private.can_manage_blocklist());

-- 3. Link helpers ---------------------------------------------------------------------------------------
-- One written form for every address: lower case, no "https://", no "www.", no trailing slash.
create or replace function private.normalize_link(p_text text)
returns text
language sql
immutable
as $$
  select nullif(rtrim(regexp_replace(regexp_replace(lower(btrim(coalesce(p_text, ''))), '^[a-z][a-z0-9+.-]*://', ''), '^www\.', ''), '/'), '');
$$;

-- The first blocked site or address found in a piece of text, or null.
create or replace function private.blocked_link_in(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_link text;
  v_host text;
  v_hit text;
begin
  if p_text is null or p_text = '' or not exists (select 1 from public.blocked_links) then return null; end if;
  for v_link in
    select private.normalize_link(m[1])
      from regexp_matches(p_text, '((?:[a-z][a-z0-9+.-]*://)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"'')\]]*)?)', 'gi') as m
  loop
    continue when v_link is null;
    v_host := split_part(split_part(v_link, '/', 1), ':', 1);
    select b.pattern into v_hit from public.blocked_links b
     where (b.kind = 'domain' and (v_host = b.pattern or right(v_host, char_length(b.pattern) + 1) = '.' || b.pattern))
        or (b.kind = 'url' and (v_link = b.pattern
             or (starts_with(v_link, b.pattern) and substr(v_link, char_length(b.pattern) + 1, 1) in ('/', '?', '#'))))
     limit 1;
    if v_hit is not null then return v_hit; end if;
  end loop;
  return null;
end;
$$;
revoke execute on function private.blocked_link_in(text) from public, anon, authenticated;

-- 4. The trigger on posts, comments, file pages and file links -------------------------------------------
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
    when 'experience_posts' then array['title', 'body', 'link_url', 'sources']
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

drop trigger if exists experience_posts_refuse_blocked_links on public.experience_posts;
create trigger experience_posts_refuse_blocked_links before insert or update on public.experience_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists comments_refuse_blocked_links on public.comments;
create trigger comments_refuse_blocked_links before insert or update on public.comments
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_posts_refuse_blocked_links on public.file_posts;
create trigger file_posts_refuse_blocked_links before insert or update on public.file_posts
  for each row execute function private.refuse_blocked_links();
drop trigger if exists file_assets_refuse_blocked_links on public.file_assets;
create trigger file_assets_refuse_blocked_links before insert or update on public.file_assets
  for each row execute function private.refuse_blocked_links();

-- 5. Managing the lists -------------------------------------------------------------------------------
-- p_kind: 'file' (a SHA-256 fingerprint, 64 letters and digits), 'domain' (a site) or 'url' (one address).
create or replace function public.add_blocklist_entry(p_kind text, p_value text, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_value text;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'blocklist-add' and created_at > now() - interval '1 hour') >= 50 then
    raise exception 'Too many block list changes in the last hour. Please wait.';
  end if;
  if p_kind = 'file' then
    v_value := lower(btrim(coalesce(p_value, '')));
    if v_value !~ '^[0-9a-f]{64}$' then raise exception 'A file fingerprint must be 64 letters and digits (SHA-256).'; end if;
    insert into public.blocked_file_hashes (sha256, reason, added_by) values (v_value, v_reason, v_uid)
    on conflict (sha256) do nothing;
  elsif p_kind in ('domain', 'url') then
    v_value := private.normalize_link(p_value);
    if p_kind = 'domain' then v_value := split_part(split_part(coalesce(v_value, ''), '/', 1), ':', 1); end if;
    if v_value is null or char_length(v_value) > 300 or v_value ~ '\s'
       or (p_kind = 'domain' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}
      raise exception 'That does not look like a web address.';
    end if;
    insert into public.blocked_links (pattern, kind, reason, added_by) values (v_value, p_kind, v_reason, v_uid)
    on conflict (pattern) do nothing;
  else
    raise exception 'Unknown block list.';
  end if;
  perform private.log_activity(v_uid, 'blocklist-add', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', v_value, 'reason', v_reason), null);
  return v_value;
end;
$$;

create or replace function public.remove_blocklist_entry(p_kind text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if p_kind = 'file' then
    delete from public.blocked_file_hashes where sha256 = lower(btrim(coalesce(p_value, '')));
  elsif p_kind in ('domain', 'url') then
    delete from public.blocked_links where pattern = p_value and kind = p_kind;
  else
    raise exception 'Unknown block list.';
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'That entry is not on the block list.'; end if;
  perform private.log_activity(v_uid, 'blocklist-remove', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', p_value), null);
end;
$$;

-- Block the fingerprints of every file uploaded with one file page (used from the review panel).
-- Returns how many fingerprints were added. Files uploaded before migration 35 have no fingerprint.
create or replace function public.block_files_of_post(p_post_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  insert into public.blocked_file_hashes (sha256, reason, added_by)
  select distinct a.sha256, v_reason, v_uid from public.file_assets a
   where a.file_post_id = p_post_id and a.sha256 is not null
  on conflict (sha256) do nothing;
  get diagnostics v_n = row_count;
  perform private.log_activity(v_uid, 'blocklist-add', 'file', p_post_id, private.item_author('file', p_post_id), null,
                               jsonb_build_object('kind', 'file', 'post_id', p_post_id, 'added', v_n, 'reason', v_reason), null);
  return v_n;
end;
$$;

revoke execute on function public.add_blocklist_entry(text, text, text) from public, anon;
revoke execute on function public.remove_blocklist_entry(text, text) from public, anon;
revoke execute on function public.block_files_of_post(uuid, text) from public, anon;
grant execute on function public.add_blocklist_entry(text, text, text) to authenticated;
grant execute on function public.remove_blocklist_entry(text, text) to authenticated;
grant execute on function public.block_files_of_post(uuid, text) to authenticated;
)
       or (p_kind = 'url' and v_value !~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:[/?#]|$)') then
      raise exception 'That does not look like a web address.';
    end if;
    insert into public.blocked_links (pattern, kind, reason, added_by) values (v_value, p_kind, v_reason, v_uid)
    on conflict (pattern) do nothing;
  else
    raise exception 'Unknown block list.';
  end if;
  perform private.log_activity(v_uid, 'blocklist-add', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', v_value, 'reason', v_reason), null);
  return v_value;
end;
$$;

create or replace function public.remove_blocklist_entry(p_kind text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if p_kind = 'file' then
    delete from public.blocked_file_hashes where sha256 = lower(btrim(coalesce(p_value, '')));
  elsif p_kind in ('domain', 'url') then
    delete from public.blocked_links where pattern = p_value and kind = p_kind;
  else
    raise exception 'Unknown block list.';
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'That entry is not on the block list.'; end if;
  perform private.log_activity(v_uid, 'blocklist-remove', 'blocklist', null, null, null,
                               jsonb_build_object('kind', p_kind, 'value', p_value), null);
end;
$$;

-- Block the fingerprints of every file uploaded with one file page (used from the review panel).
-- Returns how many fingerprints were added. Files uploaded before migration 35 have no fingerprint.
create or replace function public.block_files_of_post(p_post_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_n integer;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can change the block list.'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 300 then raise exception 'Write a reason (3 to 300 characters).'; end if;
  insert into public.blocked_file_hashes (sha256, reason, added_by)
  select distinct a.sha256, v_reason, v_uid from public.file_assets a
   where a.file_post_id = p_post_id and a.sha256 is not null
  on conflict (sha256) do nothing;
  get diagnostics v_n = row_count;
  perform private.log_activity(v_uid, 'blocklist-add', 'file', p_post_id, private.item_author('file', p_post_id), null,
                               jsonb_build_object('kind', 'file', 'post_id', p_post_id, 'added', v_n, 'reason', v_reason), null);
  return v_n;
end;
$$;

revoke execute on function public.add_blocklist_entry(text, text, text) from public, anon;
revoke execute on function public.remove_blocklist_entry(text, text) from public, anon;
revoke execute on function public.block_files_of_post(uuid, text) from public, anon;
grant execute on function public.add_blocklist_entry(text, text, text) to authenticated;
grant execute on function public.remove_blocklist_entry(text, text) to authenticated;
grant execute on function public.block_files_of_post(uuid, text) to authenticated;

-- For the upload route (server only): the first blocked site or address in a piece of text, or null,
-- so a file page with a blocked link is refused with a clear message before anything is stored.
create or replace function public.blocked_link_check(p_text text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select private.blocked_link_in(p_text);
$$;
revoke execute on function public.blocked_link_check(text) from public, anon, authenticated;
grant execute on function public.blocked_link_check(text) to service_role;
