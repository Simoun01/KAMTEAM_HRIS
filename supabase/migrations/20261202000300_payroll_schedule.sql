-- =====================================================================
-- Automatic payroll generation.
--
-- Until now a payroll period existed only when somebody pressed "Generate
-- from attendance", and that button did its work in the browser: it read
-- attendance, grouped it in JavaScript and posted one row per employee,
-- one request at a time. Close the tab halfway and the period was half
-- finished; past a thousand attendance rows it quietly worked from a
-- partial set; and an employee with no attendance — anyone on fixed pay —
-- was left out of the period altogether.
--
-- This moves the whole job into the database, where it is one statement
-- in one transaction, and puts a schedule in front of it.
--
-- Three pieces:
--   public.payroll_period(date)      which period a date falls in
--   public.generate_payroll(...)     create the Draft rows for a period
--   public.run_scheduled_payroll()   do it by itself when a period closes
-- =====================================================================

-- ------------------------------ settings ------------------------------
-- cadence            weekly | biweekly | monthly
-- week_ends_on       0=Sunday .. 6=Saturday, for weekly and biweekly
-- anchor_date        the first day of one biweekly cycle; every other
--                    cycle is counted from it in steps of fourteen days
-- auto_generate      whether the scheduled run creates anything at all
-- generate_after_days  days to wait after a period ends before
--                    generating, so late corrections are included
insert into app_settings (key, value) values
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

-- --------------------------- period maths -----------------------------

/**
 * The payroll period a date falls in, under the configured cadence.
 *
 * Weekly and biweekly periods are whole weeks ending on the configured
 * day; biweekly ones are counted from the anchor so the fortnight never
 * drifts. A monthly period is the calendar month. The label is what goes
 * in payroll.period, and it sorts in date order.
 */
create or replace function public.payroll_period(p_on date default current_date)
returns table (period_start date, period_end date, label text)
language plpgsql stable security definer set search_path = '' as $$
declare
  conf     jsonb := app.payroll_settings();
  cadence  text  := conf ->> 'cadence';
  ends_on  int   := least(greatest(coalesce((conf ->> 'week_ends_on')::int, 6), 0), 6);
  anchor   date  := coalesce((conf ->> 'anchor_date')::date, date '2026-01-04');
  cycles   int;
begin
  if cadence = 'monthly' then
    period_start := date_trunc('month', p_on)::date;
    period_end   := (period_start + interval '1 month - 1 day')::date;
    label        := to_char(period_start, 'YYYY-MM');

  elsif cadence = 'biweekly' then
    -- floor division, so a date before the anchor lands in the cycle
    -- before it rather than being rounded towards the anchor.
    cycles       := floor((p_on - anchor)::numeric / 14);
    period_start := anchor + (cycles * 14);
    period_end   := period_start + 13;
    label        := to_char(period_start, 'IYYY-"W"IW') || '/' || to_char(period_end, 'IW');

  else
    -- Weekly: the period ends on the next configured weekday, counting
    -- today as that day when it already is one.
    period_end   := p_on + ((ends_on - extract(dow from p_on)::int + 7) % 7);
    period_start := period_end - 6;
    label        := to_char(period_end, 'IYYY-"W"IW');
  end if;

  return next;
end;
$$;

-- ------------------------------ generate ------------------------------

/**
 * Creates the Draft payroll rows for one period. Does the work; checks
 * nothing. public.generate_payroll and public.run_scheduled_payroll are
 * the two ways in, and each decides for itself who may ask.
 *
 * Every employee on the books gets a row, not only those with attendance:
 * a trainee who was out all week and a team leader on a fixed amount both
 * belong in the period, and a missing row is far easier to overlook than
 * a zero one. For a fixed-amount category the last amount paid to that
 * person is carried forward, so the usual case needs no typing at all.
 *
 * An employee who already has a live row for the period is skipped, which
 * is what makes this safe to run twice — and safe to run on a schedule
 * that may fire again after a retry.
 */
create or replace function app.generate_payroll_rows(
  p_from date, p_to date, p_period text, p_source text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  created int;
  covered int;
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
    select e.id as employee_id, e.employee_category, w.wfh, w.onsite, w.overtime, w.paid_days,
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
       and not exists (
             select 1 from public.payroll p
              where p.employee_id = e.id and p.period = p_period and p.archived_at is null)
  ),
  made as (
    insert into public.payroll (
      employee_id, period, week_start, week_end, employee_category,
      wfh_hours_per_week, onsite_hours_per_week, overtime_hours,
      trainee_paid_days, manual_fixed_amount, status)
    select employee_id, p_period, p_from, p_to, employee_category,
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
                       'created', created, 'rows_in_period', covered, 'source', p_source));

  return jsonb_build_object(
    'period', p_period, 'from', p_from, 'to', p_to,
    'created', created, 'rows_in_period', covered, 'source', p_source);
end;
$$;

-- Nobody calls this directly: it is the shared body, not an entry point.
revoke all on function app.generate_payroll_rows(date, date, text, text)
  from public, anon, authenticated;

/** Generating a period by hand, from the Payroll screen. */
create or replace function public.generate_payroll(
  p_from date, p_to date, p_period text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare label text := p_period;
begin
  perform app.require('payroll', 'write');
  if coalesce(label, '') = '' then
    select pp.label into label from public.payroll_period(p_to) pp;
  end if;
  return app.generate_payroll_rows(p_from, p_to, label, 'manual');
end;
$$;

grant execute on function public.payroll_period(date) to authenticated;
grant execute on function public.generate_payroll(date, date, text) to authenticated;

-- ------------------------------ schedule ------------------------------

/**
 * The scheduled run, called once a day by the host's cron.
 *
 * It generates nothing until a period has actually finished, and then
 * waits out the configured grace days so a correction made the morning
 * after still lands in the period it belongs to. Running twice in a day,
 * or catching up after a missed day, creates nothing extra: the rows
 * already exist and are skipped.
 *
 * Only the service role may call it. It is not reachable by a signed-in
 * user, who would otherwise be able to generate payroll without the
 * permission that public.generate_payroll checks.
 */
create or replace function public.run_scheduled_payroll(p_today date default current_date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  conf    jsonb := app.payroll_settings();
  grace   int   := greatest(coalesce((conf ->> 'generate_after_days')::int, 1), 0);
  current_period record;
  last_period    record;
  due_on  date;
begin
  if coalesce((conf ->> 'auto_generate')::boolean, false) is not true then
    return jsonb_build_object('ran', false, 'reason', 'automatic generation is switched off');
  end if;

  select * into current_period from public.payroll_period(p_today);
  -- The day before this period began belongs to the one before it, which
  -- is the most recent period that has actually finished.
  select * into last_period from public.payroll_period(current_period.period_start - 1);

  due_on := last_period.period_end + grace;
  if p_today < due_on then
    return jsonb_build_object(
      'ran', false, 'reason', 'the period is not due yet',
      'period', last_period.label, 'due_on', due_on);
  end if;

  if exists (select 1 from public.payroll
              where period = last_period.label and archived_at is null) then
    return jsonb_build_object('ran', false, 'reason', 'already generated',
                              'period', last_period.label);
  end if;

  return jsonb_build_object('ran', true) || app.generate_payroll_rows(
    last_period.period_start, last_period.period_end, last_period.label, 'scheduled');
end;
$$;

revoke all on function public.run_scheduled_payroll(date) from public, anon, authenticated;
grant execute on function public.run_scheduled_payroll(date) to service_role;
