-- Update the notification written when a suspension is lifted.
-- Changes only the notification text in the current functions and keeps their permissions.
-- Previously saved notifications stay as they are; the site translates both versions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.

begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_fn text;
  v_oid oid;
  v_def text;
  v_old text := $old$'Your suspension was lifted. You can use your account again.'$old$;
  v_new text := $new$'Your suspension was lifted. You can use your account again. Past warnings stay on your record.'$new$;
begin
  foreach v_fn in array array[
    'public.undo_activity(bigint)',
    'public.set_account_status(uuid,text,text)',
    'public.lift_suspension(uuid,text)'
  ] loop
    v_oid := to_regprocedure(v_fn);
    if v_oid is null then
      raise exception 'Missing function %', v_fn;
    end if;
    v_def := pg_get_functiondef(v_oid);
    if strpos(v_def, v_old) > 0 then
      execute replace(v_def, v_old, v_new);
    elsif strpos(v_def, v_new) = 0 then
      raise exception 'Expected notification text not found in %', v_fn;
    end if;
  end loop;
end;
$migration$;

commit;
