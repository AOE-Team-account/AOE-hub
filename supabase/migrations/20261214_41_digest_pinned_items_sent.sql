-- Weekly best-posts email: remember which pinned items each member has already been emailed (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch (src/lib/digest/run.ts).
-- Safe to run more than once. Needs migration 30 (the weekly email) first. Append to supabase/schema.sql when the branch is merged.
--  * digest_items_sent: one row per member and pinned item that was put in an email. Nobody can read or write it
--    through the site (row rules on, no rules added, rights removed); only the hub's server (service role) uses it.
--  * digest_sent_items(member): the items that member already got.   digest_mark_items_sent(member, boards, ids): record new ones.
--  * Nothing here changes who is emailed: the weekly email stays an UNTICKED opt-in and the policy version is not touched.

create table if not exists public.digest_items_sent (
  user_id uuid not null references public.profiles (id) on delete cascade,
  board text not null check (board in ('file', 'post')),
  item_id uuid not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, board, item_id)
);
alter table public.digest_items_sent enable row level security;
revoke all on table public.digest_items_sent from public, anon, authenticated;
grant select, insert, delete on table public.digest_items_sent to service_role;

create or replace function public.digest_sent_items(p_user uuid)
returns table (board text, item_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select s.board, s.item_id from public.digest_items_sent s where s.user_id = p_user;
$$;

create or replace function public.digest_mark_items_sent(p_user uuid, p_boards text[], p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.digest_items_sent (user_id, board, item_id)
  select p_user, b, i
    from unnest(coalesce(p_boards, '{}'), coalesce(p_ids, '{}')) as x(b, i)
   where b in ('file', 'post')
  on conflict do nothing;
$$;

revoke execute on function public.digest_sent_items(uuid) from public, anon, authenticated;
revoke execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) from public, anon, authenticated;
grant execute on function public.digest_sent_items(uuid) to service_role;
grant execute on function public.digest_mark_items_sent(uuid, text[], uuid[]) to service_role;
