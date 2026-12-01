-- =====================================================================
-- Working hours and overtime are worked out, not typed.
--
-- A day is eight paid hours. Anything past the eighth hour is overtime,
-- counted separately — payroll pays the two at different rates, so the
-- eight and the overtime must never overlap or an hour would be paid
-- twice. Until now both figures were typed in beside the clock times and
-- nothing checked that they agreed with them: the hours that drive pay
-- were whatever somebody keyed.
--
-- The screen fills the boxes in as the times are entered (app/js/hours.js)
-- and this has the last word, so the figures are the same whether a row
-- arrives from the HR screen, from an employee clocking out in the portal,
-- from an import, or from psql.
-- =====================================================================

create or replace function app.clock_minutes(p_time text)
returns int language sql immutable set search_path = '' as $$
  -- 'HH:MM' as minutes past midnight. Anything else is not a time.
  select case
           when p_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]' then
             (split_part(p_time, ':', 1))::int * 60 + (left(split_part(p_time, ':', 2), 2))::int
         end;
$$;

/**
 * Splits a shift into paid hours and overtime, before the row is written.
 *
 * Leaves both figures alone when there is nothing to work from: a day
 * recorded without clock times is a judgement somebody made, not a gap to
 * overwrite with zeroes.
 */
create or replace function app.attendance_hours()
returns trigger language plpgsql set search_path = '' as $$
declare
  started int := app.clock_minutes(new.clock_in);
  ended   int := app.clock_minutes(new.clock_out);
  worked  numeric;
begin
  -- A day nobody worked is zero, whatever the clock says.
  if new.status = 'Absent' then
    new.total_hours := 0;
    new.overtime_hours := 0;
    return new;
  end if;

  if started is null or ended is null then
    return new;
  end if;

  -- A clock-out earlier than the clock-in is a shift that crossed
  -- midnight, not a mistake, so it runs on into the next day.
  worked := least((case when ended >= started then ended - started
                        else ended + 1440 - started end)::numeric / 60, 24);

  new.total_hours    := round(least(worked, 8), 2);
  new.overtime_hours := round(greatest(worked - 8, 0), 2);
  return new;
end;
$$;

drop trigger if exists attendance_compute_hours on public.attendance;
create trigger attendance_compute_hours
  before insert or update on public.attendance
  for each row execute function app.attendance_hours();

-- The portal's clock-out set total_hours itself, from the two timestamps.
-- The trigger now owns both figures, so it stops: one rule, in one place,
-- and an employee's own clock-out splits into overtime like any other day.
create or replace function public.portal_clock_out()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.employees; rec public.attendance; worked numeric;
begin
  e := app.require_employee();
  select * into rec from public.attendance
   where employee_id = e.id and archived_at is null
     and portal_clock_at is not null and coalesce(clock_out,'') = ''
   order by portal_clock_at desc limit 1;
  if not found then
    raise exception 'No open clock-in' using errcode = '22023';
  end if;
  worked := extract(epoch from (now() - rec.portal_clock_at)) / 3600;
  if worked < 0 or worked > 24 then
    raise exception 'Shift duration requires HR correction' using errcode = '22023';
  end if;
  update public.attendance
     set clock_out = app.ph_time(),
         portal_clock_out_at = now()
   where id = rec.id
  returning * into rec;
  perform app.write_audit('PORTAL_CLOCK_OUT','attendance', rec.id::text, e.employee_no);
  return to_jsonb(rec);
end;
$$;

-- Rows already recorded keep their figures: they are what people were
-- paid on, and rewriting history to match a rule introduced today would
-- change past payslips. From here, every new row follows the rule.
