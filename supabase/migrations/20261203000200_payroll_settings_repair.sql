-- =====================================================================
-- Payroll settings, restored where the schedule migration did not land
--
-- A database was found with 20261202000400_pay_frequency in place but
-- without app.payroll_settings() from 20261202000300_payroll_schedule.
-- Every payroll function reads its cadence through that one helper, so
-- without it the period lookup, Generate payroll and the automatic run
-- all failed:
--
--   ERROR: function app.payroll_settings() does not exist
--
-- The schedule migration stopped at its first statement because of the
-- audit trigger, fixed first below. Re-running that migration whole is
-- still not the cure: later migrations replaced most of it, and running
-- it again would bring back the old generate_payroll beside the new one,
-- making every call ambiguous. This restores only what it alone provides
-- — the helper and the default settings row — and changes nothing where
-- they already exist.
-- =====================================================================

-- ------------------------- the audit trigger --------------------------
-- The real reason the schedule migration never landed. app.audit_row()
-- records every change against the row's `id`, but app_settings is keyed
-- by `key` and has no id, so any write to it stopped with:
--
--   ERROR: record "new" has no field "id"
--
-- That failed the schedule migration at its first statement, and it fails
-- every settings save in the application — the Settings screen and the
-- Auto-generate button on Payroll included. The row's identifier is now
-- read by name from the row as JSON: `id` where the table has one, `key`
-- where it does not. Nothing else about the trail changes.

create or replace function app.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  module text := tg_argv[0];
  rec_id text;
  changed jsonb;
  label text;
begin
  if tg_op = 'DELETE' then
    rec_id := coalesce(to_jsonb(old) ->> 'id', to_jsonb(old) ->> 'key');
    changed := jsonb_build_object('before', to_jsonb(old));
  elsif tg_op = 'INSERT' then
    rec_id := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'key');
    changed := jsonb_build_object('after', to_jsonb(new));
  else
    rec_id := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'key');
    -- Only the fields that actually moved, so the trail stays readable.
    select jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value))
      into changed
      from jsonb_each(to_jsonb(new)) n
      join jsonb_each(to_jsonb(old)) o on o.key = n.key
     where n.value is distinct from o.value and n.key not in ('updated_at','updated_by');
    if changed is null then return null; end if;
  end if;

  label := case tg_op when 'INSERT' then 'CREATE' when 'UPDATE' then 'UPDATE' else 'DELETE' end
           || '_' || upper(module);
  insert into public.audit_logs (actor_id, actor_email, actor_role, action, module, record_id, details, changes)
  values (auth.uid(), app.actor_email(), app.hris_role(), label, module, rec_id,
          coalesce(changed #>> '{after,title}', changed #>> '{after,period}', ''), changed);
  return null;
end;
$$;

-- ------------------------- payroll settings ---------------------------

insert into public.app_settings (key, value) values
  ('payroll', jsonb_build_object(
      'cadence', 'weekly',
      'week_ends_on', 6,
      'anchor_date', '2026-01-04',
      'auto_generate', false,
      'generate_after_days', 1))
on conflict (key) do nothing;

create or replace function app.payroll_settings()
returns jsonb language sql stable security definer set search_path = '' as $$
  -- Defaults on the left are overridden by whatever is stored, so a
  -- half-filled settings row can never leave the maths without a value.
  select jsonb_build_object(
           'cadence', 'weekly', 'week_ends_on', 6, 'anchor_date', '2026-01-04',
           'auto_generate', false, 'generate_after_days', 1)
         || coalesce((select value from public.app_settings where key = 'payroll'), '{}'::jsonb);
$$;
