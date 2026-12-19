-- Migration 63: Media placement (left/right/center text wrap), comment notifications
-- (Experience, Files, Buzzora — excluding self-comments), file post replacement updates/changelog,
-- and external link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present).
-- Fully idempotent; safe to run multiple times.

-- 1. Word/Pages-style image placement on post_media ('center' | 'left' | 'right')
alter table public.post_media
  add column if not exists placement text not null default 'center';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'post_media_placement_check'
      and conrelid = 'public.post_media'::regclass
  ) then
    alter table public.post_media
      add constraint post_media_placement_check
      check (placement in ('center', 'left', 'right'));
  end if;
end $$;

-- 2. Comment notifications to post/file/Buzzora owner (excluding self-comments)
create or replace function private.notify_comment_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_title text;
  v_board text;
  v_href text;
  v_target_kind text;
  v_target_label text;
  v_commenter text;
begin
  if new.parent_type = 'file' then
    select author_id, title
      into v_owner, v_title
      from public.file_posts
      where id = new.parent_id;
    v_href := '/files/' || new.parent_id::text;
    v_target_kind := 'file';
    v_target_label := 'file';
  elsif new.parent_type = 'experience-post' then
    select case when board = 'buzzora' then posted_by else author_id end, title, board
      into v_owner, v_title, v_board
      from public.experience_posts
      where id = new.parent_id;
    if v_board = 'buzzora' then
      v_href := '/buzzora/' || new.parent_id::text;
      v_target_kind := 'buzzora';
      v_target_label := 'Buzzora post';
    else
      v_href := '/experience/' || new.parent_id::text;
      v_target_kind := 'post';
      v_target_label := 'post';
    end if;
  else
    return new;
  end if;

  if v_owner is null or v_owner = new.author_id then
    return new;
  end if;

  select coalesce(nullif(btrim(display_name), ''), nullif(btrim(name), ''), 'Someone')
    into v_commenter
    from public.profiles
    where id = new.author_id;
  v_commenter := coalesce(v_commenter, 'Someone');

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_owner,
    v_commenter || ' commented on your ' || v_target_label ||
      case when coalesce(btrim(v_title), '') <> '' then ': "' || left(btrim(v_title), 80) || '"' else '.' end,
    'new-comment',
    jsonb_build_object(
      'commenter_name', v_commenter,
      'target_kind', v_target_kind,
      'target_id', new.parent_id,
      'comment_id', new.id,
      'title', left(coalesce(btrim(v_title), ''), 120),
      'href', v_href
    )
  );
  return new;
end;
$$;

drop trigger if exists comments_notify_owner on public.comments;
create trigger comments_notify_owner
  after insert on public.comments
  for each row execute function private.notify_comment_owner();

-- 3. File post replacement updates / changelog & asset replacement link
alter table public.file_assets
  add column if not exists replaces_asset_id uuid references public.file_assets(id) on delete set null;

create table if not exists public.file_post_updates (
  id uuid primary key default gen_random_uuid(),
  file_post_id uuid not null references public.file_posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  note text not null check (char_length(btrim(note)) between 1 and 2000),
  version text check (version is null or char_length(btrim(version)) <= 60),
  update_date date,
  old_file_name text,
  new_file_name text,
  created_at timestamptz not null default now()
);

create index if not exists file_post_updates_post_idx
  on public.file_post_updates (file_post_id, created_at desc);

alter table public.file_post_updates enable row level security;

drop policy if exists "file post updates are readable with their post" on public.file_post_updates;
create policy "file post updates are readable with their post"
  on public.file_post_updates for select
  using (
    exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
    )
  );

drop policy if exists "authors can record file post updates" on public.file_post_updates;
create policy "authors can record file post updates"
  on public.file_post_updates for insert
  to authenticated
  with check (
    auth.uid() = author_id
    and exists (
      select 1 from public.file_posts fp
      where fp.id = file_post_updates.file_post_id
        and fp.author_id = auth.uid()
    )
  );

grant select on public.file_post_updates to anon, authenticated;
grant insert on public.file_post_updates to authenticated;
grant all on public.file_post_updates to service_role;

-- 4. External link hosts for >50 MB Choice 2 (Google Drive, Dropbox, MEGA; GitHub already present)
insert into public.approved_link_hosts (host, name, active) values
  ('drive.google.com', 'Google Drive', true),
  ('dropbox.com', 'Dropbox', true),
  ('mega.nz', 'MEGA', true)
on conflict (host) do update set active = true;
