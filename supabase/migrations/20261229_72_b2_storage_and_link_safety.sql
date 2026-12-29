-- Migration 72 (Dec 29, 2026): Backblaze B2 storage, 512 MB everywhere, the Creator-only
-- "AOE Curriculum" switch, and automatic checks for members' own websites.
-- Safe to run more than once. Apply BEFORE deploying the code that uses it.

-- ---------------------------------------------------------------- 1. Storage places
alter table public.file_assets drop constraint if exists file_assets_storage_backend_check;
alter table public.file_assets add constraint file_assets_storage_backend_check
  check (storage_backend in ('r2', 'b2', 'internet-archive'));
alter table public.file_assets drop constraint if exists file_assets_final_backend_check;
alter table public.file_assets add constraint file_assets_final_backend_check
  check (final_backend is null or final_backend in ('r2', 'b2', 'internet-archive'));

-- Code, skills and web apps can be posted (as links only).
alter table public.file_posts drop constraint if exists file_posts_media_type_check;
alter table public.file_posts add constraint file_posts_media_type_check
  check (media_type in ('document', 'image', 'audio', 'video', 'game', 'app', 'webapp', 'code', 'skill', 'other'));

-- ---------------------------------------------------------------- 2. 512 MB for everyone
insert into public.hub_settings (key, value) values ('upload_max_file_bytes', to_jsonb(536870912::bigint))
on conflict (key) do update set value = excluded.value, updated_at = now()
  where jsonb_typeof(public.hub_settings.value) <> 'number' or (public.hub_settings.value)::numeric > 536870912;

update public.member_upload_limits set one_time_max_file_bytes = 536870912, updated_at = now()
  where one_time_max_file_bytes > 536870912;
alter table public.member_upload_limits drop constraint if exists member_upload_limits_one_time_max_file_bytes_check;
alter table public.member_upload_limits add constraint member_upload_limits_one_time_max_file_bytes_check
  check (one_time_max_file_bytes is null or (one_time_max_file_bytes > 0 and one_time_max_file_bytes <= 536870912));

CREATE OR REPLACE FUNCTION public.get_upload_max_file(p_user uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'normal', least(536870912, coalesce((select case when jsonb_typeof(value) = 'number' then (value)::numeric::bigint end from public.hub_settings where key = 'upload_max_file_bytes'), 536870912)),
    'once', (select case when one_time_max_file_bytes is null then null else least(one_time_max_file_bytes, 536870912) end from public.member_upload_limits where user_id = p_user),
    'unlimited', private.has_role(p_user, 'creator')
  );
$function$;

CREATE OR REPLACE FUNCTION public.set_hub_setting(p_key text, p_value jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if p_key = 'require_2fa_staff' then
    if jsonb_typeof(p_value) <> 'boolean' then raise exception 'That setting is on or off.'; end if;
  elsif p_key = 'upload_daily_files' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 1000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a whole number of files between 0 and 1,000,000.';
    end if;
  elsif p_key = 'upload_daily_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 0 or (p_value)::numeric > 10000000000000 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 0 and 10 TB.';
    end if;
  elsif p_key = 'upload_max_file_bytes' then
    if jsonb_typeof(p_value) <> 'number' or (p_value)::numeric < 1048576 or (p_value)::numeric > 536870912 or (p_value)::numeric <> trunc((p_value)::numeric) then
      raise exception 'Use a size between 1 MB and 512 MB.';
    end if;
  else
    raise exception 'Unknown setting.';
  end if;
  insert into public.hub_settings (key, value, updated_by) values (p_key, p_value, auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
                               jsonb_build_object('key', p_key, 'value', p_value));
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_member_one_time_max(p_user_id uuid, p_bytes bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'No such member.'; end if;
  if p_bytes is not null and (p_bytes <= 0 or p_bytes > 536870912) then raise exception 'A one-time lift can be at most 512 MB.'; end if;
  insert into public.member_upload_limits (user_id, one_time_max_file_bytes) values (p_user_id, p_bytes)
  on conflict (user_id) do update set one_time_max_file_bytes = excluded.one_time_max_file_bytes, updated_at = now();
  perform private.log_activity(auth.uid(), 'setting-changed', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('key', 'one_time_max_file', 'bytes', p_bytes));
end;
$function$;

-- ---------------------------------------------------------------- 3. AOE Curriculum switch
-- No grant on this column to anon or members, so only the server reads it.
alter table public.file_posts add column if not exists aoe_curriculum boolean not null default false;
revoke select (aoe_curriculum), insert (aoe_curriculum), update (aoe_curriculum) on public.file_posts from anon, authenticated;

create or replace function private.guard_aoe_curriculum()
returns trigger language plpgsql set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.aoe_curriculum)
     or (tg_op = 'UPDATE' and new.aoe_curriculum is distinct from old.aoe_curriculum) then
    if coalesce(current_setting('aoe.curriculum_switch', true), '') <> 'on' then
      raise exception 'Only the Creator can use the AOE Curriculum switch.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_aoe_curriculum() from public, anon, authenticated;
drop trigger if exists file_posts_guard_aoe_curriculum on public.file_posts;
create trigger file_posts_guard_aoe_curriculum before insert or update on public.file_posts
  for each row execute function private.guard_aoe_curriculum();

-- Called with the Creator's own sign-in, right after the post is made and before any file is recorded.
create or replace function public.set_aoe_curriculum(p_post uuid, p_on boolean default true)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Unlock the Creator panel first.' using errcode = '42501';
  end if;
  perform 1 from public.file_posts where id = p_post and author_id = auth.uid() and upload_status = 'uploading' for update;
  if not found then raise exception 'That post cannot be changed now.'; end if;
  if exists (select 1 from public.file_assets where file_post_id = p_post) then
    raise exception 'That post cannot be changed now.';
  end if;
  perform set_config('aoe.curriculum_switch', 'on', true);
  update public.file_posts set aoe_curriculum = coalesce(p_on, false) where id = p_post;
  perform set_config('aoe.curriculum_switch', 'off', true);
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null,
    jsonb_build_object('key', 'aoe_curriculum', 'post_id', p_post, 'on', coalesce(p_on, false)));
  return true;
end $$;
revoke all on function public.set_aoe_curriculum(uuid, boolean) from public, anon;
grant execute on function public.set_aoe_curriculum(uuid, boolean) to authenticated, service_role;

-- Once only: the card files already kept on R2 before this change are AOE Curriculum.
do $$
begin
  if not exists (select 1 from public.hub_settings where key = 'aoe_curriculum_backfill') then
    perform set_config('aoe.curriculum_switch', 'on', true);
    update public.file_posts p set aoe_curriculum = true
     where exists (select 1 from public.file_assets a
                    where a.file_post_id = p.id and a.storage_backend = 'r2' and not a.is_link
                      and (p.section = 'cards' or coalesce(a.original_name, a.storage_path, '') ~* '\.apkg$'));
    perform set_config('aoe.curriculum_switch', 'off', true);
    insert into public.hub_settings (key, value) values ('aoe_curriculum_backfill', 'true'::jsonb);
  end if;
end $$;

-- ---------------------------------------------------------------- 4. B2 budget
create or replace function public.b2_bytes_in_use()
returns bigint language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return coalesce((select sum(coalesce(size_bytes, 0)) from public.file_assets
    where (storage_backend = 'b2' and storage_path is not null)
       or (final_backend = 'b2' and scan_status in ('uploading', 'pending'))), 0)::bigint;
end $$;
revoke all on function public.b2_bytes_in_use() from public, anon, authenticated;
grant execute on function public.b2_bytes_in_use() to service_role;
create index if not exists file_assets_b2_idx on public.file_assets (coalesce(storage_backend, final_backend))
  where storage_backend = 'b2' or final_backend = 'b2';

create or replace function public.notify_creators_server(p_body text, p_kind text, p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  perform private.notify_creators(left(p_body, 2000), p_kind, p_data);
end $$;
revoke all on function public.notify_creators_server(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.notify_creators_server(text, text, jsonb) to service_role;

-- ---------------------------------------------------------------- 5. Approved sites and shared hosts
insert into public.approved_link_hosts (host, name, active) values ('youtube.com', 'YouTube', true), ('youtu.be', 'YouTube (short links)', true)
on conflict (host) do update set active = true;

create table if not exists private.shared_link_hosts (host text primary key);
alter table private.shared_link_hosts enable row level security;
revoke all on table private.shared_link_hosts from public, anon, authenticated;
insert into private.shared_link_hosts (host) values
  ('r2.dev'), ('pages.dev'), ('workers.dev'), ('trycloudflare.com'), ('vercel.app'), ('now.sh'), ('netlify.app'), ('netlify.com'),
  ('github.io'), ('githubusercontent.com'), ('gitlab.io'), ('bitbucket.io'), ('glitch.me'), ('herokuapp.com'), ('herokussl.com'), ('web.app'),
  ('firebaseapp.com'), ('appspot.com'), ('blogspot.com'), ('run.app'), ('a.run.app'), ('cloudfunctions.net'), ('storage.googleapis.com'), ('amazonaws.com'),
  ('cloudfront.net'), ('amazonaws.cn'), ('amplifyapp.com'), ('elasticbeanstalk.com'), ('awsapprunner.com'), ('on.aws'), ('azurewebsites.net'), ('azurestaticapps.net'),
  ('azureedge.net'), ('windows.net'), ('core.windows.net'), ('blob.core.windows.net'), ('web.core.windows.net'), ('cloudapp.net'), ('cloudapp.azure.com'), ('ondigitalocean.app'),
  ('digitaloceanspaces.com'), ('fly.dev'), ('onrender.com'), ('railway.app'), ('up.railway.app'), ('replit.app'), ('replit.dev'), ('repl.co'),
  ('surge.sh'), ('deno.dev'), ('deno.net'), ('pythonanywhere.com'), ('ngrok.io'), ('ngrok.app'), ('ngrok-free.app'), ('ngrok.dev'),
  ('ngrok-free.dev'), ('loca.lt'), ('duckdns.org'), ('no-ip.org'), ('ddns.net'), ('hopto.org'), ('zapto.org'), ('sytes.net'),
  ('dyndns.org'), ('dynu.net'), ('freeddns.org'), ('dpdns.org'), ('us.kg'), ('eu.org'), ('pp.ua'), ('co.com'),
  ('us.com'), ('uk.com'), ('eu.com'), ('cn.com'), ('de.com'), ('com.de'), ('js.org'), ('carrd.co'),
  ('wixsite.com'), ('wixstudio.io'), ('weebly.com'), ('wordpress.com'), ('webflow.io'), ('framer.app'), ('framer.website'), ('framer.ai'),
  ('notion.site'), ('super.site'), ('hashnode.dev'), ('substack.com'), ('medium.com'), ('gitbook.io'), ('readthedocs.io'), ('neocities.org'),
  ('cargo.site'), ('mystrikingly.com'), ('jimdosite.com'), ('square.site'), ('myshopify.com'), ('bubbleapps.io'), ('lovable.app'), ('lovableproject.com'),
  ('bolt.host'), ('streamlit.app'), ('hf.space'), ('gradio.live'), ('codesandbox.io'), ('csb.app'), ('stackblitz.io'), ('webcontainer.io'),
  ('canva.site'), ('my.canva.site'), ('godaddysites.com'), ('b-cdn.net'), ('fastly.net'), ('akamaized.net'), ('edgekey.net'), ('backblazeb2.com'),
  ('wasabisys.com'), ('linodeobjects.com'), ('supabase.in'), ('on.fleek.co'), ('ipfs.io'), ('dweb.link'), ('codeberg.page'), ('srht.site'),
  ('kinsta.cloud'), ('translate.goog'), ('ngrok.pizza'), ('ply.gg'), ('serveo.net'), ('serveo.app'), ('nip.io'), ('sslip.io'),
  ('xip.io'), ('lvh.me'), ('localtest.me'), ('traefik.me'), ('rbndr.us'), ('1u.ms'), ('co.uk'), ('org.uk'),
  ('ac.uk'), ('gov.uk'), ('me.uk'), ('com.au'), ('net.au'), ('org.au'), ('edu.au'), ('co.nz'),
  ('org.nz'), ('co.jp'), ('ne.jp'), ('or.jp'), ('ac.jp'), ('co.kr'), ('or.kr'), ('com.cn'),
  ('net.cn'), ('org.cn'), ('edu.cn'), ('gov.cn'), ('com.tw'), ('org.tw'), ('edu.tw'), ('idv.tw'),
  ('com.hk'), ('org.hk'), ('edu.hk'), ('com.sg'), ('edu.sg'), ('com.my'), ('com.br'), ('com.mx'),
  ('com.ar'), ('co.in'), ('org.in'), ('co.za'), ('com.tr'), ('com.ru'), ('qc.ca'), ('on.ca'),
  ('bc.ca'), ('mb.ca'), ('ab.ca'), ('cloudflarestorage.com'), ('r2.cloudflarestorage.com')
on conflict (host) do nothing;

-- Same rules as src/lib/links/shared-hosts.ts.
create or replace function private.is_shared_link_host(p_host text)
returns boolean language plpgsql stable set search_path = public as $$
declare
  v text := regexp_replace(rtrim(lower(btrim(coalesce(p_host, ''))), '.'), '^www\.', '');
begin
  if v ~ '^(s3|s3-website|execute-api|compute)([.-][a-z0-9-]+)*\.amazonaws\.com(\.cn)?$'
     or v ~ '^(s3|f[0-9]{3})(\.[a-z0-9-]+)?\.backblazeb2\.com$'
     or v ~ '^[a-z0-9-]+\.r2\.cloudflarestorage\.com$'
     or v ~ '^(co|com|org|net|gov|edu|ac|gob|mil)\.[a-z]{2}$'
     or v ~ '^blogspot\.[a-z.]{2,6}$' then
    return true;
  end if;
  return exists (select 1 from private.shared_link_hosts s where s.host = v or right(s.host, char_length(v) + 1) = '.' || v);
end $$;
revoke all on function private.is_shared_link_host(text) from public, anon, authenticated;

create or replace function private.host_touches_approved(p_host text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.approved_link_hosts h
    where h.active and (p_host = h.host or right(p_host, char_length(h.host) + 1) = '.' || h.host
                        or right(h.host, char_length(p_host) + 1) = '.' || p_host));
$$;
revoke all on function private.host_touches_approved(text) from public, anon, authenticated;

-- Rows approved before today (github.io, itch.io) stay as they are.
CREATE OR REPLACE FUNCTION public.add_link_host(p_host text, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_host text := lower(btrim(coalesce(p_host, '')));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Unlock the Creator panel first.'; end if;
  v_host := regexp_replace(v_host, '^https?://', '');
  v_host := regexp_replace(v_host, '/.*$', '');
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' or position('.' in v_host) = 0 then raise exception 'Use just the website name, like itch.io.'; end if;
  -- Same address with or without "www.": "www.r2.dev" is still r2.dev.
  if private.is_shared_link_host(v_host)
     and not exists (select 1 from public.approved_link_hosts h where h.host = v_host) then
    raise exception 'Lots of different people have sites under %. Please add just one person''s own address there instead of the whole thing.', v_host;
  end if;
  insert into public.approved_link_hosts (host, name, active) values (v_host, left(btrim(coalesce(nullif(p_name, ''), v_host)), 80), true)
  on conflict (host) do update set name = excluded.name, active = true;
  perform private.log_activity(auth.uid(), 'setting-changed', null, null, null, null, jsonb_build_object('key', 'link_host_added', 'host', v_host));
end;
$function$;

-- ---------------------------------------------------------------- 6. Threat feeds
CREATE OR REPLACE FUNCTION public.sync_blocked_links_feed(p_source text, p_domains text[], p_reason text DEFAULT 'Public phishing/malware blocklist feed'::text)
 RETURNS TABLE(inserted_count integer, removed_count integer, total_source_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d)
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
$function$;

create or replace function public.sync_blocked_links_feed_entries(p_source text, p_domains text[], p_urls text[], p_reason text default 'Public phishing/malware blocklist feed')
returns table(inserted_count integer, removed_count integer, total_source_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_domains text[];
  v_urls text[];
  v_reason text := left(btrim(coalesce(nullif(p_reason, ''), 'Public phishing/malware blocklist feed')), 300);
  v_inserted integer := 0;
  v_more integer := 0;
  v_removed integer := 0;
  v_total integer := 0;
begin
  perform private.require_server();
  if p_source not in ('urlhaus', 'openphish') then
    raise exception 'Feed source must be urlhaus or openphish.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then v_reason := 'Public phishing/malware blocklist feed'; end if;

  -- Never a whole approved site (or a domain above one), and never a whole shared host.
  select coalesce(array_agg(distinct d), array[]::text[]) into v_domains
  from unnest(coalesce(p_domains, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as d) n
  where d is not null
    and char_length(d) between 3 and 253
    and d !~ '\s' and d !~ '/'
    and d ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
    and not private.host_touches_approved(d)
    and not private.is_shared_link_host(d);

  select coalesce(array_agg(distinct u), array[]::text[]) into v_urls
  from unnest(coalesce(p_urls, array[]::text[])) as raw(val)
  cross join lateral (select private.normalize_link(val) as u) n
  where u is not null
    and char_length(u) between 3 and 300
    and u !~ '\s'
    and u ~ '^[^/]+/.+';

  if coalesce(array_length(v_domains, 1), 0) + coalesce(array_length(v_urls, 1), 0) = 0 then
    select count(*) into v_total from public.blocked_links b where b.source = p_source;
    return query select 0, 0, v_total;
    return;
  end if;

  delete from public.blocked_links b
  where b.source = p_source
    and not (b.pattern = any(case when b.kind = 'url' then v_urls else v_domains end));
  get diagnostics v_removed = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select d, 'domain', v_reason, null, p_source from unnest(v_domains) as d
  on conflict (pattern) do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.blocked_links (pattern, kind, reason, added_by, source)
  select u, 'url', v_reason, null, p_source from unnest(v_urls) as u
  on conflict (pattern) do nothing;
  get diagnostics v_more = row_count;

  select count(*) into v_total from public.blocked_links b where b.source = p_source;
  return query select v_inserted + v_more, v_removed, v_total;
end;
$$;
revoke all on function public.sync_blocked_links_feed_entries(text, text[], text[], text) from public, anon, authenticated;
grant execute on function public.sync_blocked_links_feed_entries(text, text[], text[], text) to service_role;

-- Earlier feed rows that shut a whole approved site.
delete from public.blocked_links where source <> 'manual' and kind = 'domain' and private.host_touches_approved(pattern);

-- ---------------------------------------------------------------- 7. Members' own websites
create table if not exists public.member_link_sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  host text not null check (char_length(host) between 3 and 200 and host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$'),
  status text not null default 'pending' check (status in ('pending', 'active', 'blocked', 'removed')),
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  removed_by uuid references public.profiles (id) on delete set null,
  removed_at timestamptz,
  digested_at timestamptz,
  unique (user_id, host)
);
create index if not exists member_link_sites_removed_by_idx on public.member_link_sites (removed_by) where removed_by is not null;
alter table public.member_link_sites enable row level security;
revoke all on table public.member_link_sites from public, anon, authenticated;
grant select on table public.member_link_sites to authenticated;
grant all on table public.member_link_sites to service_role;
drop policy if exists "members see their own link sites" on public.member_link_sites;
create policy "members see their own link sites" on public.member_link_sites for select to authenticated
  using ((select auth.uid()) = user_id);

alter table public.file_assets add column if not exists member_site_id uuid references public.member_link_sites (id) on delete set null;
alter table public.file_assets add column if not exists link_status text not null default 'ok';
alter table public.file_assets add column if not exists link_hidden_reason text;
alter table public.file_assets add column if not exists link_checked_at timestamptz;
alter table public.file_assets drop constraint if exists file_assets_link_status_check;
alter table public.file_assets add constraint file_assets_link_status_check check (link_status in ('ok', 'pending', 'hidden'));
create index if not exists file_assets_member_site_idx on public.file_assets (member_site_id) where member_site_id is not null;
create index if not exists file_assets_links_idx on public.file_assets (link_checked_at nulls first) where is_link;
grant select (link_status) on public.file_assets to anon, authenticated;

-- Waiting and hidden links are seen only by their author and by reviewers.
drop policy if exists "only cleared links are public" on public.file_assets;
create policy "only cleared links are public" on public.file_assets as restrictive for select to public
  using (
    link_status = 'ok'
    or exists (select 1 from public.file_posts p where p.id = file_assets.file_post_id and p.author_id = (select auth.uid()))
    or private.reviewer_can((select auth.uid()), 'file', 'view')
  );

-- A new stored file: right place, right size, never for link-only kinds.
-- A new member-site link: only by the member that site belongs to.
create or replace function private.guard_file_asset_rules()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_post record;
  v_site public.member_link_sites;
begin
  select author_id, media_type, section, aoe_curriculum into v_post from public.file_posts where id = new.file_post_id;
  if not found then return new; end if;

  if not new.is_link and new.scan_status in ('uploading', 'pending') then
    if v_post.media_type in ('game', 'app', 'webapp', 'code', 'skill') or v_post.section in ('games', 'apps') then
      raise exception 'Games, apps, code and skills are shared as links.' using errcode = 'P0001';
    end if;
    if coalesce(new.size_bytes, 0) > 536870912 then
      raise exception 'This file is over 512 MB. Please share a link instead.' using errcode = 'P0001';
    end if;
    if new.final_backend = 'internet-archive'
       or (new.final_backend = 'r2' and not v_post.aoe_curriculum)
       or (new.final_backend = 'b2' and v_post.aoe_curriculum) then
      raise exception 'That storage place does not fit this post.' using errcode = '42501';
    end if;
  end if;

  if new.is_link then
    if new.member_site_id is not null then
      select * into v_site from public.member_link_sites where id = new.member_site_id;
      if v_site.id is null or v_site.user_id <> v_post.author_id
         or v_site.host <> regexp_replace(lower(coalesce(new.link_host, '')), '^www\.', '')
         or v_site.status not in ('pending', 'active') then
        raise exception 'That website cannot be used here.' using errcode = '42501';
      end if;
      if v_site.status = 'pending' then new.link_status := 'pending'; end if;
      if new.link_status = 'ok' and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.file_post_id and r.status = 'open') then
        new.link_status := 'hidden'; new.link_hidden_reason := 'reported';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_file_asset_rules() from public, anon, authenticated;
drop trigger if exists file_assets_guard_rules on public.file_assets;
create trigger file_assets_guard_rules before insert on public.file_assets
  for each row execute function private.guard_file_asset_rules();

-- May this member use this site? Returns { ok, id?, status?, code? }.
create or replace function public.claim_member_link_site(p_user uuid, p_host text, p_verdict text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_host text := regexp_replace(lower(btrim(coalesce(p_host, ''))), '^www\.', '');
  v_created timestamptz;
  v_site public.member_link_sites;
  v_count integer;
begin
  perform private.require_server();
  if p_verdict not in ('ok', 'pending') then raise exception 'Unknown verdict.'; end if;
  select created_at into v_created from public.profiles where id = p_user;
  if v_created is null or not private.can_participate(p_user) then
    return jsonb_build_object('ok', false, 'code', 'site-not-allowed');
  end if;
  if v_created > now() - interval '7 days' then
    return jsonb_build_object('ok', false, 'code', 'site-too-new');
  end if;
  if v_host !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$' or v_host ~ '(^|\.)xn--' or char_length(v_host) > 200
     or private.is_shared_link_host(v_host) or private.shortener_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-unsafe-host');
  end if;
  if private.blocked_link_in(v_host) is not null then
    return jsonb_build_object('ok', false, 'code', 'link-blocked');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('member_link_sites:' || p_user::text, 0));
  select * into v_site from public.member_link_sites where user_id = p_user and host = v_host for update;
  if found then
    if v_site.status in ('blocked', 'removed') then
      return jsonb_build_object('ok', false, 'code', 'link-blocked');
    end if;
    if p_verdict = 'ok' then
      update public.member_link_sites set status = 'active', checked_at = now() where id = v_site.id returning * into v_site;
    end if;
    return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
  end if;
  select count(*) into v_count from public.member_link_sites where user_id = p_user and status in ('pending', 'active');
  if v_count >= 3 then
    return jsonb_build_object('ok', false, 'code', 'site-limit');
  end if;
  insert into public.member_link_sites (user_id, host, status, checked_at)
  values (p_user, v_host, case when p_verdict = 'ok' then 'active' else 'pending' end, case when p_verdict = 'ok' then now() end)
  returning * into v_site;
  return jsonb_build_object('ok', true, 'id', v_site.id, 'status', v_site.status);
end $$;
revoke all on function public.claim_member_link_site(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_member_link_site(uuid, text, text) to service_role;

-- Status a cleared link should have right now.
create or replace function private.cleared_link_hold(p_post uuid, p_site uuid)
returns boolean language sql stable set search_path = public as $$
  select p_site is not null and exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = p_post and r.status = 'open');
$$;
revoke all on function private.cleared_link_hold(uuid, uuid) from public, anon, authenticated;

-- The server records a re-check of one link: 'ok' or a reason to hide it.
create or replace function public.record_link_check(p_asset uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_a public.file_assets;
  v_author uuid;
begin
  perform private.require_server();
  select * into v_a from public.file_assets where id = p_asset and is_link for update;
  if not found then return; end if;
  if p_result = 'ok' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    if v_a.link_status = 'pending' or (v_a.link_status = 'hidden' and v_a.link_hidden_reason in ('blocked', 'dns')) then
      if v_a.member_site_id is not null and not exists (select 1 from public.member_link_sites s where s.id = v_a.member_site_id and s.status = 'active') then
        return;
      end if;
      if private.blocked_link_in(v_a.link_url) is not null then return; end if;
      if private.cleared_link_hold(v_a.file_post_id, v_a.member_site_id) then
        update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported' where id = p_asset;
      else
        update public.file_assets set link_status = 'ok', link_hidden_reason = null where id = p_asset;
        if v_a.link_status = 'pending' then
          select author_id into v_author from public.file_posts where id = v_a.file_post_id;
          insert into public.notifications (user_id, body, kind, data)
          values (v_author, 'Good news! Your link to ' || coalesce(v_a.link_host, 'that site') || ' passed its safety check and is up now.',
                  'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
        end if;
      end if;
    end if;
    return;
  end if;
  if v_a.link_status = 'hidden' and v_a.link_hidden_reason = 'removed' then
    update public.file_assets set link_checked_at = now() where id = p_asset;
    return;
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = left(p_result, 40), link_checked_at = now() where id = p_asset;
  if v_a.link_hidden_reason is distinct from left(p_result, 40) then
    select author_id into v_author from public.file_posts where id = v_a.file_post_id;
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Sorry! We tucked away your link to ' || coalesce(v_a.link_host, 'that site') || ' because it did not pass a safety check.',
            'link-check', jsonb_build_object('post_id', v_a.file_post_id, 'asset_id', v_a.id, 'href', '/files/' || v_a.file_post_id));
  end if;
end $$;
revoke all on function public.record_link_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_link_check(uuid, text) to service_role;

create or replace function public.record_member_site_check(p_site uuid, p_result text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform private.require_server();
  update public.member_link_sites
     set status = case when p_result = 'ok' then 'active' else 'blocked' end, checked_at = now()
   where id = p_site and status <> 'removed';
  if found and p_result <> 'ok' then
    perform public.record_link_check(a.id, 'dns') from public.file_assets a where a.member_site_id = p_site;
  end if;
end $$;
revoke all on function public.record_member_site_check(uuid, text) from public, anon, authenticated;
grant execute on function public.record_member_site_check(uuid, text) to service_role;

-- Which posted links are on the block list right now, in one query.
create or replace function public.blocked_posted_links()
returns table(asset_id uuid, pattern text) language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_server();
  return query
    select a.id, x.hit from public.file_assets a
    cross join lateral (select private.blocked_link_in(a.link_url) as hit) x
    where a.is_link and a.link_url is not null and x.hit is not null;
end $$;
revoke all on function public.blocked_posted_links() from public, anon, authenticated;
grant execute on function public.blocked_posted_links() to service_role;

-- A reported post's member-site links wait out of sight until the report is reviewed.
create or replace function private.hold_links_on_report()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.target_type <> 'file' then return new; end if;
  if new.status = 'open' then
    update public.file_assets set link_status = 'hidden', link_hidden_reason = 'reported'
     where file_post_id = new.target_id and is_link and member_site_id is not null and link_status = 'ok';
  elsif tg_op = 'UPDATE' and old.status = 'open' and not exists (select 1 from public.reports r where r.target_type = 'file' and r.target_id = new.target_id and r.status = 'open') then
    update public.file_assets a set link_status = 'ok', link_hidden_reason = null
     where a.file_post_id = new.target_id and a.link_hidden_reason = 'reported'
       and exists (select 1 from public.member_link_sites s where s.id = a.member_site_id and s.status = 'active')
       and private.blocked_link_in(a.link_url) is null;
    -- Anything still held now waits for the next automatic check.
    update public.file_assets set link_status = 'pending', link_hidden_reason = null
     where file_post_id = new.target_id and link_hidden_reason = 'reported';
  end if;
  return new;
end $$;
revoke all on function private.hold_links_on_report() from public, anon, authenticated;
drop trigger if exists reports_hold_links on public.reports;
create trigger reports_hold_links after insert or update of status on public.reports
  for each row execute function private.hold_links_on_report();

-- Watchers and the Creator: see and remove member sites.
create or replace function public.list_member_link_sites()
returns table(id uuid, user_id uuid, member_name text, host text, status text, created_at timestamptz, checked_at timestamptz, links integer, held integer)
language plpgsql security definer set search_path = public as $$
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can see this.' using errcode = '42501'; end if;
  return query
    select s.id, s.user_id, coalesce(nullif(btrim(p.display_name), ''), p.name, ''), s.host, s.status, s.created_at, s.checked_at,
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id),
           (select count(*)::integer from public.file_assets a where a.member_site_id = s.id and a.link_status = 'hidden')
      from public.member_link_sites s join public.profiles p on p.id = s.user_id
     order by (s.status = 'removed'), s.created_at desc
     limit 300;
end $$;
revoke all on function public.list_member_link_sites() from public, anon;
grant execute on function public.list_member_link_sites() to authenticated, service_role;

create or replace function public.remove_member_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_site public.member_link_sites;
begin
  if not private.can_manage_blocklist() then raise exception 'Only a Watcher or the Creator can do this.' using errcode = '42501'; end if;
  update public.member_link_sites set status = 'removed', removed_by = auth.uid(), removed_at = now()
   where id = p_site and status <> 'removed' returning * into v_site;
  if not found then return; end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  perform private.log_activity(auth.uid(), 'blocklist-add', null, null, v_site.user_id, null,
    jsonb_build_object('kind', 'member-site', 'host', v_site.host, 'site_id', v_site.id), null);
end $$;
revoke all on function public.remove_member_link_site(uuid) from public, anon;
grant execute on function public.remove_member_link_site(uuid) to authenticated, service_role;

-- A member tidies away one of their own sites (its links go out of sight too).
create or replace function public.drop_my_link_site(p_site uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in required.'; end if;
  perform 1 from public.member_link_sites where id = p_site and user_id = auth.uid() and status in ('pending', 'active') for update;
  if not found then return; end if;
  if exists (select 1 from public.file_assets where member_site_id = p_site and link_hidden_reason = 'reported') then
    raise exception 'This website is being looked at right now. Please try again later.';
  end if;
  update public.file_assets set link_status = 'hidden', link_hidden_reason = 'removed' where member_site_id = p_site;
  delete from public.member_link_sites where id = p_site;
end $$;
revoke all on function public.drop_my_link_site(uuid) from public, anon;
grant execute on function public.drop_my_link_site(uuid) to authenticated, service_role;

-- Once a day: tell the Creator about new member sites. Returns how many were new.
create or replace function public.send_member_sites_digest()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_list text;
  v_ids uuid[];
begin
  perform private.require_server();
  select coalesce(array_agg(id), '{}'), count(*)::integer,
         string_agg(host || case when status = 'active' then '' else ' (' || status || ')' end, ', ' order by created_at)
    into v_ids, v_n, v_list
    from public.member_link_sites where digested_at is null;
  if v_n = 0 then return 0; end if;
  perform private.notify_creators(
    'New member websites today (' || v_n || '): ' || left(v_list, 1500) || case when char_length(v_list) > 1500 then '...' else '' end,
    'member-sites-digest', jsonb_build_object('count', v_n, 'href', '/creator'));
  update public.member_link_sites set digested_at = now() where id = any(v_ids);
  return v_n;
end $$;
revoke all on function public.send_member_sites_digest() from public, anon, authenticated;
grant execute on function public.send_member_sites_digest() to service_role;
