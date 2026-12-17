-- Migration 20261217_46: licence chosen for each uploaded file (Dec 17, 2026).
-- Members choose one of four licences when they upload (default CC BY-NC 4.0). Existing files get CC BY-NC 4.0.
-- The owner may change the licence later; every licence a file has had stays in file_licence_history,
-- so a CC licence that was once given stays on record.
alter table public.file_posts add column if not exists licence text not null default 'cc-by-nc-4.0';
update public.file_posts set licence = 'cc-by-nc-4.0' where licence is null;
alter table public.file_posts drop constraint if exists file_posts_licence_check;
alter table public.file_posts add constraint file_posts_licence_check
  check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0'));

create table if not exists public.file_licence_history (
  id bigint generated always as identity primary key,
  file_post_id uuid not null references public.file_posts (id) on delete cascade,
  licence text not null check (licence in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0')),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists file_licence_history_post_idx on public.file_licence_history (file_post_id, changed_at);
alter table public.file_licence_history enable row level security;
-- The owner of the file (and reviewers) may read its history; nobody writes it except the trigger below.
drop policy if exists "owner reads own licence history" on public.file_licence_history;
create policy "owner reads own licence history" on public.file_licence_history
  for select using (
    exists (select 1 from public.file_posts p where p.id = file_post_id and p.author_id = auth.uid())
    or private.is_reviewer(auth.uid())
  );
revoke all on public.file_licence_history from anon, authenticated;
grant select on public.file_licence_history to authenticated;

create or replace function private.record_file_licence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.licence is distinct from old.licence then
    insert into public.file_licence_history (file_post_id, licence, changed_by)
    values (new.id, new.licence, coalesce(auth.uid(), new.author_id));
  end if;
  return new;
end;
$$;
revoke execute on function private.record_file_licence() from public, anon, authenticated;
drop trigger if exists file_posts_licence_history on public.file_posts;
create trigger file_posts_licence_history after insert or update of licence on public.file_posts
  for each row execute function private.record_file_licence();

-- Files that already exist: record their starting licence once.
insert into public.file_licence_history (file_post_id, licence, changed_by, changed_at)
select p.id, p.licence, p.author_id, p.created_at from public.file_posts p
 where not exists (select 1 from public.file_licence_history h where h.file_post_id = p.id);

-- The upload route (server only) passes the chosen licence when it creates the file post.
drop function if exists public.create_file_post(uuid, text, text, text, text, text, uuid, boolean);
create or replace function public.create_file_post(
  p_author uuid, p_title text, p_description text, p_section text, p_media_type text,
  p_authorship text, p_remix_of uuid, p_made_with_ai boolean, p_licence text default 'cc-by-nc-4.0'
)
returns setof public.file_posts
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  if not private.can_participate(p_author) then
    raise exception 'This account cannot post right now.' using errcode = '42501';
  end if;
  if (select count(*) from public.file_posts where author_id = p_author and created_at > now() - interval '1 day') >= 30 then
    raise exception 'You can share up to 30 file posts a day. Please try again tomorrow.';
  end if;
  if p_licence is null or p_licence not in ('all-rights-reserved', 'cc-by-nc-4.0', 'cc-by-4.0', 'cc0-1.0') then
    p_licence := 'cc-by-nc-4.0';
  end if;
  return query
  insert into public.file_posts (author_id, title, description, section, media_type, authorship, remix_of_post_id, made_with_ai, licence)
  values (p_author, p_title, p_description, p_section, p_media_type, p_authorship, p_remix_of, coalesce(p_made_with_ai, false), p_licence)
  returning *;
end;
$$;
revoke execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.create_file_post(uuid, text, text, text, text, text, uuid, boolean, text) to service_role;
