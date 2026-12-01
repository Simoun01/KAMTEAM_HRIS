-- =====================================================================
-- Pay frequency per employee.
--
-- One company-wide cadence was too blunt: the same payroll commonly pays
-- some people weekly, some on a fortnight and salaried staff monthly. The
-- cadence therefore belongs to the employee, and the setting in Settings
-- becomes the default a new employee is given rather than a rule binding
-- everyone.
--
-- Generation follows the tag: a weekly run builds rows for the people
-- tagged Weekly and leaves everyone else alone, so three cadences can sit
-- side by side in one payroll without colliding.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'pay_frequency') then
    create type pay_frequency as enum ('Weekly', 'Biweekly', 'Monthly');
  end if;
end $$;

alter table employees add column if not exists pay_frequency pay_frequency not null default 'Weekly';
create index if not exists employees_pay_frequency_idx
  on employees (pay_frequency) where archived_at is null;

-- The period a payroll row was built for. Stamped at generation, so a row
-- still says which cadence produced it after an employee is moved to
-- another one.
alter table payroll add column if not exists pay_frequency pay_frequency;

-- Everyone already on the books takes the cadence the company was set to
-- when this ran, so nothing changes for them on the first generation.
do $$
declare configured text;
begin
  select value ->> 'cadence' into configured from app_settings where key = 'payroll';
  update employees
     set pay_frequency = case lower(coalesce(configured, 'weekly'))
                           when 'monthly'  then 'Monthly'
                           when 'biweekly' then 'Biweekly'
                           else 'Weekly'
                         end::pay_frequency
   where pay_frequency = 'Weekly';
end $$;

-- ------------------------- period, per cadence ------------------------

/**
 * The payroll period a date falls in, for one cadence.
 *
 * The no-cadence form is kept: it answers for the company default, which
 * is what the Payroll screen offers when nothing more specific is asked
 * for. Both read the same week-ending day and fortnight anchor, so three
 * cadences stay aligned to the same calendar.
 */
create or replace function public.payroll_period_for(
  p_on date default current_date, p_cadence text default null
) returns table (period_start date, period_end date, label text)
language plpgsql stable security definer set search_path = '' as $$
declare
  conf    jsonb := app.payroll_settings();
  ends_on int   := least(greatest(coalesce((conf ->> 'week_ends_on')::int, 6), 0), 6);
  anchor  date  := coalesce((conf ->> 'anchor_date')::date, date '2026-01-04');
  cadence text  := lower(coalesce(p_cadence, conf ->> 'cadence', 'weekly'));
  -- Asking about no particular day means asking about today.
  on_date date  := coalesce(p_on, current_date);
  cycles  int;
begin
  if cadence = 'monthly' then
    period_start := date_trunc('month', on_date)::date;
    period_end   := (period_start + interval '1 month - 1 day')::date;
    label        := to_char(period_start, 'YYYY-MM');

  elsif cadence = 'biweekly' then
    -- Floor division, so a date before the anchor lands in the cycle
    -- before it rather than being rounded towards the anchor.
    cycles       := floor((on_date - anchor)::numeric / 14);
    period_start := anchor + (cycles * 14);
    period_end   := period_start + 13;
    label        := to_char(period_start, 'IYYY-"W"IW') || '/' || to_char(period_end, 'IW');

  else
    -- Weekly: the period ends on the next configured weekday, counting
    -- today as that day when it already is one.
    period_end   := on_date + ((ends_on - extract(dow from on_date)::int + 7) % 7);
    period_start := period_end - 6;
    label        := to_char(period_end, 'IYYY-"W"IW');
  end if;

  return next;
end;
$$;

create or replace function public.payroll_period(p_on date default current_date)
returns table (period_start date, period_end date, label text)
language sql stable security definer set search_path = '' as $$
  select * from public.payroll_period_for(p_on, null);
$$;

grant execute on function public.payroll_period_for(date, text) to authenticated;
grant execute on function public.payroll_period(date) to authenticated;

-- ------------------------ generation, per cadence ---------------------

/**
 * As before, but building rows only for the employees on one cadence.
 *
 * p_cadence null means every employee regardless of tag, which is what a
 * one-off generation over a chosen date range should do; the scheduled run
 * always names a cadence, so a weekly run never touches monthly staff.
 */
create or replace function app.generate_payroll_rows(
  p_from date, p_to date, p_period text, p_source text, p_cadence text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  created  int;
  covered  int;
  cadence  public.pay_frequency := case lower(coalesce(p_cadence, ''))
                                     when 'weekly'   then 'Weekly'
                                     when 'biweekly' then 'Biweekly'
                                     when 'monthly'  then 'Monthly'
                                     else null
                                   end;
begin
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'The period must end on or after it starts' using errcode = '22007';
  end if;
  if coalesce(p_period, '') = '' then
    raise exception 'The period needs a label' using errcode = '22023';
  end if;

  with worked as (
    select a.employee_id,
           sum(case when a.work_state = 'Work From Home' then a.total_hours else 0 end) as wfh,
           sum(case when a.work_state = 'Work From Home' then 0 else a.total_hours end) as onsite,
           sum(a.overtime_hours) as overtime,
           count(*) filter (where a.status in ('Present','Late','Half Day')) as paid_days
      from public.attendance a
     where a.work_date between p_from and p_to
       and a.archived_at is null
     group by a.employee_id
  ),
  due as (
    select e.id as employee_id, e.employee_category, e.pay_frequency,
           w.wfh, w.onsite, w.overtime, w.paid_days,
           -- Carried forward for the fixed-amount categories; the trigger
           -- ignores it for the ones paid by the hour or by the day.
           coalesce((select prev.manual_fixed_amount
                       from public.payroll prev
                      where prev.employee_id = e.id
                        and prev.archived_at is null
                        and prev.manual_fixed_amount > 0
                      order by prev.week_end desc nulls last, prev.created_at desc
                      limit 1), 0) as carried
      from public.employees e
      left join worked w on w.employee_id = e.id
     where e.archived_at is null
       and e.status in ('Active','Probationary','On Leave','Contractual','Intern')
       and (cadence is null or e.pay_frequency = cadence)
       and not exists (
             select 1 from public.payroll p
              where p.employee_id = e.id and p.period = p_period and p.archived_at is null)
  ),
  made as (
    insert into public.payroll (
      employee_id, period, week_start, week_end, employee_category, pay_frequency,
      wfh_hours_per_week, onsite_hours_per_week, overtime_hours,
      trainee_paid_days, manual_fixed_amount, status)
    select employee_id, p_period, p_from, p_to, employee_category, pay_frequency,
           round(coalesce(wfh, 0), 2),
           round(coalesce(onsite, 0), 2),
           round(coalesce(overtime, 0), 2),
           least(7, coalesce(paid_days, 0))::int,
           carried,
           'Draft'
      from due
    -- The partial unique index already forbids two live rows for the same
    -- employee and period; this makes two runs racing each other a
    -- no-operation rather than an error.
    on conflict (employee_id, period) where archived_at is null do nothing
    returning 1
  )
  select count(*) into created from made;

  select count(*) into covered from public.payroll
   where period = p_period and archived_at is null;

  perform app.write_audit(
    'GENERATE_PAYROLL', 'payroll', null,
    format('%s: %s row(s) created for %s', p_source, created, p_period),
    jsonb_build_object('period', p_period, 'from', p_from, 'to', p_to,
                       'cadence', cadence, 'created', created,
                       'rows_in_period', covered, 'source', p_source));

  return jsonb_build_object(
    'period', p_period, 'from', p_from, 'to', p_to, 'cadence', cadence,
    'created', created, 'rows_in_period', covered, 'source', p_source);
end;
$$;

revoke all on function app.generate_payroll_rows(date, date, text, text, text)
  from public, anon, authenticated;
drop function if exists app.generate_payroll_rows(date, date, text, text);

/** Generating a period by hand, from the Payroll screen. */
create or replace function public.generate_payroll(
  p_from date, p_to date, p_period text default null, p_cadence text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare label text := p_period;
begin
  perform app.require('payroll', 'write');
  if coalesce(label, '') = '' then
    select pp.label into label from public.payroll_period_for(p_to, p_cadence) pp;
  end if;
  return app.generate_payroll_rows(p_from, p_to, label, 'manual', p_cadence);
end;
$$;

drop function if exists public.generate_payroll(date, date, text);
grant execute on function public.generate_payroll(date, date, text, text) to authenticated;

-- --------------------------- scheduled run ----------------------------

/**
 * Closes off whatever has finished, for every cadence in use.
 *
 * Each cadence is considered on its own: a Saturday closes the week for
 * weekly staff while the monthly people are still mid-period, and the end
 * of the month closes theirs. A cadence nobody is tagged with is skipped,
 * so a company that pays everyone monthly never sees a weekly run.
 */
create or replace function public.run_scheduled_payroll(p_today date default current_date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  conf    jsonb := app.payroll_settings();
  grace   int   := greatest(coalesce((conf ->> 'generate_after_days')::int, 1), 0);
  results jsonb := '[]'::jsonb;
  ran     int   := 0;
  cadence text;
  current_period record;
  last_period    record;
  due_on  date;
begin
  if coalesce((conf ->> 'auto_generate')::boolean, false) is not true then
    return jsonb_build_object('ran', false, 'reason', 'automatic generation is switched off');
  end if;

  foreach cadence in array array['weekly', 'biweekly', 'monthly'] loop
    -- Nobody on this cadence: nothing to close, and no empty period to
    -- leave behind in the trail.
    if not exists (
         select 1 from public.employees
          where archived_at is null
            and pay_frequency = (initcap(cadence))::public.pay_frequency) then
      continue;
    end if;

    select * into current_period from public.payroll_period_for(p_today, cadence);
    -- The day before this period began belongs to the one before it, which
    -- is the most recent period of this cadence that has actually finished.
    select * into last_period from public.payroll_period_for(current_period.period_start - 1, cadence);

    due_on := last_period.period_end + grace;
    if p_today < due_on then
      results := results || jsonb_build_object(
        'cadence', cadence, 'ran', false, 'reason', 'the period is not due yet',
        'period', last_period.label, 'due_on', due_on);
      continue;
    end if;

    if exists (select 1 from public.payroll
                where period = last_period.label
                  and pay_frequency = (initcap(cadence))::public.pay_frequency
                  and archived_at is null) then
      results := results || jsonb_build_object(
        'cadence', cadence, 'ran', false, 'reason', 'already generated',
        'period', last_period.label);
      continue;
    end if;

    ran := ran + 1;
    results := results || (jsonb_build_object('cadence', cadence, 'ran', true)
      || app.generate_payroll_rows(last_period.period_start, last_period.period_end,
                                   last_period.label, 'scheduled', cadence));
  end loop;

  return jsonb_build_object('ran', ran > 0, 'generated', ran, 'cadences', results);
end;
$$;

revoke all on function public.run_scheduled_payroll(date) from public, anon, authenticated;
grant execute on function public.run_scheduled_payroll(date) to service_role;
