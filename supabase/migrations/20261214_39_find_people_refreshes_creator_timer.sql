-- Creator panel: searching for people counts as using the panel (Dec 14 2026).
--
-- find_people (the People search) checked the unlocked Creator panel with creator_unlocked(false), which does not
-- refresh the 30-minute idle timer, so a Creator who only searched for people could be locked out in the middle
-- of work. It now uses creator_unlocked(true), like every Creator action (role changes, restores, the case
-- queues and so on already do): each search by the unlocked Creator restarts the 30 minutes.
-- Nothing else changes: the idle limit stays 30 minutes in private.creator_unlocked, a locked panel is still
-- refused with the same message, and the passive reads that a page load makes (get_hub_settings, list_appeals,
-- warning_summaries ...) still do NOT refresh the timer. The function is no longer marked STABLE because it now
-- writes the last-used time (inside creator_unlocked). The body is the live one (read Dec 14 2026) with only
-- those two changes. The app shows the clear "locked after 30 minutes" message with an Unlock button by
-- asking creator_status, so no other database function needs a new error code.
-- Safe to run twice.

create or replace function public.find_people(p_query text)
 RETURNS TABLE(id uuid, name text, display_name text, email text, account_status text, roles text[], record text, has_two_step boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if char_length(v_q) < 2 then return; end if;
  return query
    select p.id, p.name, p.display_name, u.email::text, p.account_status,
           coalesce((select array_agg(r.role order by r.role) from public.user_roles r where r.user_id = p.id), '{}'::text[]),
           private.record_text(p.id),
           exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.name ilike '%' || v_q || '%' or p.display_name ilike '%' || v_q || '%' or u.email ilike '%' || v_q || '%'
     order by p.name
     limit 20;
end;
$function$;
