-- Migration 20261219_62: Upload lifecycle (no orphan posts + defer one-time lift) & Report dedupe + self-report DB guard
-- Idempotent (safe to run multiple times).

-- 1. Incomplete upload posts stay hidden until /api/upload/complete succeeds.
alter table public.file_posts
  add column if not exists upload_status text not null default 'ready';

alter table public.file_posts drop constraint if exists file_posts_upload_status_check;
alter table public.file_posts add constraint file_posts_upload_status_check
  check (upload_status in ('uploading', 'ready'));

alter table public.file_posts
  add column if not exists uses_one_time_lift boolean not null default false;

create index if not exists file_posts_upload_status_idx
  on public.file_posts (upload_status, created_at)
  where upload_status = 'uploading';

-- Update public read policy so incomplete uploads are visible only to their author.
drop policy if exists "file posts are publicly readable" on public.file_posts;
create policy "file posts are publicly readable" on public.file_posts
  for select
  using (
    deleted_at is null
    and private.author_is_active(author_id)
    and (upload_status = 'ready' or auth.uid() = author_id)
  );

-- Update create_file_post to accept upload_status and uses_one_time_lift (with safe defaults).
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text);
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean);
create or replace function public.create_file_post(
  p_author uuid,
  p_title text,
  p_description text,
  p_section text,
  p_media_type text,
  p_authorship text,
  p_remix_of uuid,
  p_made_with_ai boolean,
  p_licence text default 'cc-by-nc-4.0',
  p_upload_status text default 'ready',
  p_uses_one_time_lift boolean default false
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_status text := case when p_upload_status = 'uploading' then 'uploading' else 'ready' end;
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and upload_status = 'ready' and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (
    author_id, title, description, section, media_type, authorship, remix_of_post_id,
    made_with_ai, licence, upload_status, uses_one_time_lift
  )
  values (
    p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of,
    coalesce(p_made_with_ai, false), p_licence, v_status, coalesce(p_uses_one_time_lift, false)
  )
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text, text, boolean) to service_role;

-- Server-only cleanup of stale abandoned upload posts (older than p_max_age).
-- Returns deleted staging keys and multipart upload ids so cron can also purge R2 staging.
create or replace function public.purge_abandoned_uploads(p_max_age interval default interval '4 hours')
returns table (
  post_id uuid,
  author_id uuid,
  staging_key text,
  multipart_upload_id text,
  size_bytes bigint
)
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  return query
  with stale as (
    select fp.id, fp.author_id
      from public.file_posts fp
     where fp.upload_status = 'uploading'
       and fp.created_at < now() - p_max_age
  ),
  assets as (
    select fa.file_post_id, s.author_id, fa.staging_key, fa.multipart_upload_id, coalesce(fa.size_bytes, 0)::bigint as size_bytes
      from public.file_assets fa
      join stale s on s.id = fa.file_post_id
  ),
  removed as (
    delete from public.file_posts fp
     using stale s
     where fp.id = s.id
    returning fp.id
  )
  select s.id as post_id,
         s.author_id,
         a.staging_key,
         a.multipart_upload_id,
         coalesce(a.size_bytes, 0)::bigint as size_bytes
    from stale s
    left join assets a on a.file_post_id = s.id;
end;
$$;
revoke execute on function public.purge_abandoned_uploads(interval) from public, anon, authenticated;
grant execute on function public.purge_abandoned_uploads(interval) to service_role;

-- 2. Deduplicate open reports per (reported_by, target_type, target_id) + block self-reports in DB.
with ranked as (
  select id,
         row_number() over (partition by reported_by, target_type, target_id order by created_at asc, id asc) as rn
    from public.reports
   where status = 'open'
     and reported_by is not null
)
update public.reports r
   set status = 'dismissed'
  from ranked
 where r.id = ranked.id
   and ranked.rn > 1;

create unique index if not exists reports_open_unique_idx
  on public.reports (reported_by, target_type, target_id)
  where status = 'open' and reported_by is not null;

create or replace function private.block_self_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if new.reported_by is null then
    return new;
  end if;

  if new.target_type in ('user', 'profile-picture') then
    v_owner := new.target_id;
  elsif new.target_type = 'experience-post' then
    select author_id into v_owner from public.experience_posts where id = new.target_id;
  elsif new.target_type = 'file' then
    select author_id into v_owner from public.file_posts where id = new.target_id;
  elsif new.target_type = 'comment' then
    select author_id into v_owner from public.comments where id = new.target_id;
  end if;

  if v_owner is not null and v_owner = new.reported_by then
    raise exception 'You cannot report your own content.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;
revoke execute on function private.block_self_report() from public, anon, authenticated;

drop trigger if exists reports_block_self_report on public.reports;
create trigger reports_block_self_report
  before insert on public.reports
  for each row execute function private.block_self_report();
