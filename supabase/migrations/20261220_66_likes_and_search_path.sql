-- Migration 66: DB-backed Likes (Experience, Buzzora, Files) + search_path hygiene (Dec 20, 2026)
--   1. Create public.likes with unique (user_id, target_type, target_id) and owner-only RLS.
--   2. Add likes_count column on public.experience_posts and public.file_posts with explicit
--      column-level SELECT grants for anon and authenticated (Migration 50 partial-select tables).
--   3. Keep likes_count synced via private.sync_likes_count() trigger (SET search_path = '').
--   4. Fix private.redirector_in(text) missing SET search_path = '' from Migration 64.
-- Fully idempotent; safe to apply multiple times.

create table if not exists public.likes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  target_type text not null check (target_type in ('experience-post', 'file')),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  unique (user_id, target_type, target_id)
);

create index if not exists likes_target_idx on public.likes (target_type, target_id);
create index if not exists likes_user_idx on public.likes (user_id);

alter table public.likes enable row level security;

grant select, insert, delete on public.likes to authenticated;

drop policy if exists "likes readable by owner" on public.likes;
create policy "likes readable by owner"
  on public.likes for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "likes insertable by owner" on public.likes;
create policy "likes insertable by owner"
  on public.likes for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "likes deletable by owner" on public.likes;
create policy "likes deletable by owner"
  on public.likes for delete to authenticated
  using (auth.uid() = user_id);

alter table public.experience_posts
  add column if not exists likes_count integer not null default 0;

alter table public.file_posts
  add column if not exists likes_count integer not null default 0;

grant select (likes_count) on public.experience_posts to anon, authenticated;
grant select (likes_count) on public.file_posts to anon, authenticated;

create or replace function private.sync_likes_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    elsif new.target_type = 'file' then
      update public.file_posts
         set likes_count = likes_count + 1
       where id = new.target_id;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.target_type = 'experience-post' then
      update public.experience_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    elsif old.target_type = 'file' then
      update public.file_posts
         set likes_count = greatest(0, likes_count - 1)
       where id = old.target_id;
    end if;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_likes_count() from public, anon, authenticated;

drop trigger if exists likes_sync_count on public.likes;
create trigger likes_sync_count
  after insert or delete on public.likes
  for each row execute function private.sync_likes_count();

-- Fix missing SET search_path = '' on private.redirector_in from Migration 64
alter function private.redirector_in(text) set search_path = '';
