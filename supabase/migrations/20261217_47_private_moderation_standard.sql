-- Migration 20261217_47: private moderation standard and private checker log (Dec 17, 2026).
-- The internal moderation standard is CONFIDENTIAL. Its text is NOT in this file and not anywhere in the
-- repository: it is loaded into private.moderation_standard by a separate SQL file kept outside git
-- (/home/box/projects/AOE-Hub/private/). If the table is empty, the checker uses its built-in safe fallback.
-- Both tables live in the private schema (not exposed by the API), have RLS on, no policies at all, and
-- are reachable only by the server (service role).
create table if not exists private.moderation_standard (
  id text primary key,
  version text not null,
  prompt text not null,
  updated_at timestamptz not null default now()
);
alter table private.moderation_standard enable row level security;
revoke all on private.moderation_standard from public, anon, authenticated;
grant select on private.moderation_standard to service_role;

-- Content decisions only: which item, what the checker decided, category, confidence, short internal reason
-- and the quoted evidence. No author identity and no inference about any person.
create table if not exists private.moderation_check_log (
  id bigint generated always as identity primary key,
  item_type text not null check (item_type in ('experience-post', 'comment', 'file')),
  item_id uuid not null,
  decision text not null check (decision in ('allow', 'flag', 'hide')),
  category text check (category is null or category in ('A', 'B', 'C', 'D', 'E', 'none')),
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  reason_internal text,
  evidence text,
  standard_version text,
  checked_at timestamptz not null default now()
);
create index if not exists moderation_check_log_item_idx on private.moderation_check_log (item_type, item_id);
alter table private.moderation_check_log enable row level security;
revoke all on private.moderation_check_log from public, anon, authenticated;
grant select, insert on private.moderation_check_log to service_role;

-- Server-only readers/writers (the API does not expose the private schema).
create or replace function public.moderation_standard_text()
returns table (version text, prompt text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query select s.version, s.prompt from private.moderation_standard s where s.id = 'current';
end;
$$;
revoke execute on function public.moderation_standard_text() from public, anon, authenticated;
grant execute on function public.moderation_standard_text() to service_role;

create or replace function public.moderation_log_decision(
  p_item_type text, p_item_id uuid, p_decision text, p_category text, p_confidence numeric,
  p_reason text, p_evidence text, p_version text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.require_server();
  insert into private.moderation_check_log (item_type, item_id, decision, category, confidence, reason_internal, evidence, standard_version)
  values (p_item_type, p_item_id, p_decision,
          case when p_category in ('A', 'B', 'C', 'D', 'E', 'none') then p_category end,
          case when p_confidence between 0 and 1 then round(p_confidence, 3) end,
          left(p_reason, 500), left(p_evidence, 500), left(p_version, 40));
end;
$$;
revoke execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.moderation_log_decision(text, uuid, text, text, numeric, text, text, text) to service_role;

-- The checker now also checks new file posts (title and description).
alter table public.auto_checks drop constraint if exists auto_checks_item_type_check;
alter table public.auto_checks add constraint auto_checks_item_type_check
  check (item_type in ('experience-post', 'comment', 'file'));
