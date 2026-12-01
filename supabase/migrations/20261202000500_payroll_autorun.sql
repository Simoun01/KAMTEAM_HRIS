-- =====================================================================
-- Payroll closes itself off while the system is in use.
--
-- The previous migration left generation waiting on an outside scheduler.
-- That means another thing to configure, another secret to keep, and a job
-- that silently stops if either drifts. This replaces it: the check runs
-- inside the application's own traffic.
--
-- Every HR tab already asks the server what has changed every few seconds,
-- to keep the screens live. That heartbeat is the trigger. When a period
-- has finished, the next poll from anybody closes it, and the rows appear
-- on the screen of whoever is looking — which is better than a nightly job
-- producing them at two in the morning with nobody there.
--
-- If nobody opens the system for a week, nothing is generated for a week,
-- and the moment somebody signs in the whole backlog is closed off. No
-- period is ever skipped: what decides is whether the rows exist, not
-- whether a particular minute was observed.
--
-- Two things stop this costing anything. A marker row records when the
-- question was last asked, and asking again inside the interval returns at
-- once without looking at payroll at all; and a transaction-level advisory
-- lock means that of a hundred simultaneous polls, one does the work and
-- ninety-nine step over it.
-- =====================================================================

-- When each background job last looked, and what it found. One row per
-- job. Not reachable by anyone signed in: the server reads it with the
-- service role and reports what it needs to.
create table if not exists job_runs (
  name            text primary key,
  last_checked_at timestamptz,
  last_ran_at     timestamptz,
  last_result     jsonb not null default '{}'::jsonb
);
alter table job_runs enable row level security;

insert into job_runs (name) values ('payroll_autorun') on conflict (name) do nothing;

-- ------------------------- the work, once -----------------------------

/**
 * Closes off every cadence that has finished and not yet been generated.
 *
 * Each cadence is considered on its own: a Saturday closes the week for
 * weekly staff while the monthly people are still mid-period, and the end
 * of the month closes theirs. A cadence nobody is tagged with is skipped,
 * so a company that pays everyone monthly never sees a weekly run.
 *
 * Checks nothing about the caller. public.payroll_autorun is the way in.
 */
create or replace function app.close_due_payroll(p_today date default current_date)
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
    return jsonb_build_object('ran', false, 'generated', 0,
                              'reason', 'automatic generation is switched off');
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
                                   last_period.label, 'automatic', cadence));
  end loop;

  return jsonb_build_object('ran', ran > 0, 'generated', ran, 'cadences', results);
end;
$$;

revoke all on function app.close_due_payroll(date) from public, anon, authenticated;

-- --------------------------- the heartbeat ----------------------------

/**
 * Called from ordinary traffic, as often as it likes.
 *
 * Returns immediately — without touching payroll — unless the interval
 * since the last check has passed, so putting this on a request that
 * happens every few seconds costs one indexed read of a one-row table.
 *
 * The advisory lock is transaction-scoped, so it is released whether this
 * commits or fails, and a request that cannot get it does nothing rather
 * than queueing behind one that is already doing the work.
 */
create or replace function public.payroll_autorun(p_interval_minutes int default 10)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  gap      interval := make_interval(mins => greatest(coalesce(p_interval_minutes, 10), 1));
  checked  timestamptz;
  outcome  jsonb;
begin
  select last_checked_at into checked from public.job_runs where name = 'payroll_autorun';
  if checked is not null and checked > now() - gap then
    return jsonb_build_object('checked', false, 'reason', 'checked recently');
  end if;

  -- One caller at a time. Everyone else is told to come back later, which
  -- for a job that runs on a heartbeat is no loss at all.
  if not pg_try_advisory_xact_lock(hashtext('payroll_autorun')) then
    return jsonb_build_object('checked', false, 'reason', 'another check is running');
  end if;

  -- Re-read under the lock: a caller that was waiting for it may have done
  -- the work while this one was deciding to ask.
  select last_checked_at into checked from public.job_runs where name = 'payroll_autorun';
  if checked is not null and checked > now() - gap then
    return jsonb_build_object('checked', false, 'reason', 'checked recently');
  end if;

  outcome := app.close_due_payroll(current_date);

  insert into public.job_runs (name, last_checked_at, last_ran_at, last_result)
  values ('payroll_autorun', now(),
          case when (outcome ->> 'ran')::boolean then now() end, outcome)
  on conflict (name) do update set
    last_checked_at = excluded.last_checked_at,
    last_ran_at     = coalesce(excluded.last_ran_at, public.job_runs.last_ran_at),
    last_result     = excluded.last_result;

  return jsonb_build_object('checked', true) || outcome;
end;
$$;

-- The server calls this on the application's behalf, with the service
-- role. It is not granted to a signed-in user: generating payroll on
-- demand is what public.generate_payroll is for, and that checks the
-- permission matrix first.
revoke all on function public.payroll_autorun(int) from public, anon, authenticated;
grant execute on function public.payroll_autorun(int) to service_role;

-- The outside scheduler this replaces. Dropped so there are not two ways
-- for payroll to generate itself, each with its own idea of when.
drop function if exists public.run_scheduled_payroll(date);
