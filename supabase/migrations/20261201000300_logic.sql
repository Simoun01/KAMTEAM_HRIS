-- =====================================================================
-- 0003  Business logic that must not depend on the client
-- =====================================================================
-- Payroll amounts, leave balances and the audit trail are computed and
-- written inside the database. A compromised or simply out-of-date client
-- cannot post its own salary figures or approve its own leave.
-- ---------------------------------------------------------------------

-- ------------------------- payroll engine ----------------------------
-- Mirrors backend/services/payrollRulesService.js from the desktop edition:
--   Regular    hourly  -> onsite_rate, wfh_rate, overtime_rate
--   B-Trainee  daily   -> daily_rate capped at max_paid_days
--   P-Trainee  daily   -> daily_rate capped at max_paid_days
--   Team Leader manual -> fixed amount entered on the row

create or replace function app.default_payroll_categories()
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'Regular',     jsonb_build_object('type','hourly','label','Regular','onsite_rate',75,'wfh_rate',18.75,'overtime_rate',40,'wfh_weekdays_only',true,'overtime_enabled',true,'description',''),
    'B-Trainee',   jsonb_build_object('type','daily','label','B-Trainee','daily_rate',150,'max_paid_days',5,'weekdays_only',true,'onsite_only',true,'description',''),
    'P-Trainee',   jsonb_build_object('type','daily','label','P-Trainee','daily_rate',250,'max_paid_days',5,'weekdays_only',true,'onsite_only',true,'description',''),
    'Team Leader', jsonb_build_object('type','manual','label','Team Leader','description','')
  );
$$;

-- Pay-period date of a row: week end if known, else week start, else the
-- period string (YYYY-MM-DD or YYYY-MM), else today.
create or replace function app.payroll_row_date(p_period text, p_week_start date, p_week_end date)
returns date language plpgsql immutable as $$
begin
  if p_week_end is not null then return p_week_end; end if;
  if p_week_start is not null then return p_week_start; end if;
  if p_period ~ '^\d{4}-\d{2}-\d{2}$' then return p_period::date; end if;
  if p_period ~ '^\d{4}-\d{2}$'       then return (p_period || '-01')::date; end if;
  return (now() at time zone 'Asia/Manila')::date;
end;
$$;

create or replace function app.payroll_version_for(p_date date)
returns public.payroll_rule_versions
language sql stable security definer set search_path = '' as $$
  select v.* from public.payroll_rule_versions v
  where v.effective_from <= p_date
  order by v.effective_from desc
  limit 1;
$$;

-- Fingerprint of the amounts an employee was shown. A released payslip is
-- pinned to this value, so any later change to the figures withdraws it.
create or replace function app.payslip_key(p public.payroll)
returns text language sql immutable as $$
  select md5(concat_ws('|', p.employee_id, p.period, p.base_salary, p.overtime,
                       p.bonus, p.deductions, p.benefits_total, p.final_salary, p.status));
$$;

create or replace function app.payroll_apply_rules()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v          public.payroll_rule_versions;
  rule       jsonb;
  cat        text;
  row_date   date;
  total_ben  numeric(12,2);
begin
  -- Archived payroll is history: it keeps the amounts it was paid with even
  -- if the rules change later.
  if new.archived_at is not null then return new; end if;

  cat := coalesce(new.employee_category::text, 'Regular');
  row_date := app.payroll_row_date(new.period, new.week_start, new.week_end);
  v := app.payroll_version_for(row_date);

  if v.id is null then
    -- No version in force on or before this date: use the earliest one.
    select * into v from public.payroll_rule_versions order by effective_from asc limit 1;
  end if;
  if v.id is null then
    rule := app.default_payroll_categories() -> cat;
    new.payroll_rules_version := null;
    new.payroll_rules_effective_from := null;
  else
    rule := coalesce(v.categories -> cat, app.default_payroll_categories() -> cat);
    new.payroll_rules_version := v.id;
    new.payroll_rules_effective_from := v.effective_from;
  end if;

  -- Statutory contributions: ticked lines count; with nothing ticked, any
  -- amounts entered count; failing that, the plain "benefits" figure.
  total_ben :=
      (case when new.benefit_sss_selected        then new.benefit_sss        else 0 end)
    + (case when new.benefit_pagibig_selected    then new.benefit_pagibig    else 0 end)
    + (case when new.benefit_philhealth_selected then new.benefit_philhealth else 0 end);
  if total_ben = 0 then
    total_ben := new.benefit_sss + new.benefit_pagibig + new.benefit_philhealth;
  end if;
  if total_ben = 0 then total_ben := new.benefits; end if;
  new.benefits_total := round(total_ben, 2);

  if (rule ->> 'type') = 'hourly' then
    new.wfh_rate_per_hour    := (rule ->> 'wfh_rate')::numeric;
    new.onsite_rate_per_hour := (rule ->> 'onsite_rate')::numeric;
    new.overtime_rate_per_hour := case when (rule ->> 'overtime_enabled')::boolean is distinct from false
                                       then (rule ->> 'overtime_rate')::numeric else 0 end;
    new.trainee_daily_rate := 0;
    new.trainee_paid_days  := 0;
    new.base_salary := round(new.wfh_rate_per_hour * new.wfh_hours_per_week
                           + new.onsite_rate_per_hour * new.onsite_hours_per_week, 2);
    new.overtime := round(new.overtime_rate_per_hour * new.overtime_hours, 2);
  elsif (rule ->> 'type') = 'daily' then
    new.trainee_daily_rate := (rule ->> 'daily_rate')::numeric;
    new.trainee_paid_days  := least(greatest(new.trainee_paid_days, 0), coalesce((rule ->> 'max_paid_days')::int, 5));
    new.base_salary := round(new.trainee_daily_rate * new.trainee_paid_days, 2);
    new.wfh_rate_per_hour := 0; new.onsite_rate_per_hour := 0;
    new.overtime_rate_per_hour := 0; new.overtime_hours := 0; new.overtime := 0;
  else
    new.base_salary := round(new.manual_fixed_amount, 2);
    new.wfh_rate_per_hour := 0; new.onsite_rate_per_hour := 0; new.trainee_daily_rate := 0;
    new.overtime_rate_per_hour := 0; new.overtime_hours := 0; new.overtime := 0;
    new.trainee_paid_days := 0;
  end if;

  new.final_salary := round(new.base_salary + new.overtime + new.bonus
                            - new.deductions - new.benefits_total, 2);

  -- Releasing a payslip pins it to the figures released; any later change
  -- to those figures withdraws it from the employee portal automatically.
  if new.portal_released then
    if new.portal_release_key is null then
      new.portal_release_key := app.payslip_key(new);
      new.released_at := coalesce(new.released_at, now());
    elsif new.portal_release_key is distinct from app.payslip_key(new) then
      new.portal_released := false;
      new.portal_release_key := null;
      new.released_at := null;
      new.released_by := null;
    end if;
  else
    new.portal_release_key := null;
  end if;

  return new;
end;
$$;

create trigger payroll_apply_rules
  before insert or update on payroll
  for each row execute function app.payroll_apply_rules();

-- Changing the employee's category keeps their live payroll rows in step,
-- the way enforceOvertimeRatePolicy() did on every save.
create or replace function app.sync_payroll_category()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.employee_category is distinct from old.employee_category then
    update public.payroll set employee_category = new.employee_category
      where employee_id = new.id and archived_at is null;
    update public.attendance set employee_category = new.employee_category
      where employee_id = new.id and archived_at is null;
  end if;
  return new;
end;
$$;
create trigger employees_sync_category
  after update of employee_category on employees
  for each row execute function app.sync_payroll_category();

-- Attendance rows carry the category they were worked under.
create or replace function app.stamp_attendance_category()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.employee_category is null then
    select e.employee_category into new.employee_category
      from public.employees e where e.id = new.employee_id;
  end if;
  return new;
end;
$$;
create trigger attendance_stamp_category
  before insert on attendance
  for each row execute function app.stamp_attendance_category();

-- --------------------------- audit trail -----------------------------

create or replace function app.actor_email()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p.email::text from public.profiles p where p.id = auth.uid()),
    nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'email', ''),
    'system');
$$;

create or replace function app.write_audit(
  p_action text, p_module text default null, p_record_id text default null,
  p_details text default '', p_changes jsonb default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_logs (actor_id, actor_email, actor_role, action, module, record_id, details, changes)
  values (auth.uid(), app.actor_email(), app.hris_role(), p_action, p_module, p_record_id, p_details, p_changes);
end;
$$;
grant execute on function app.write_audit(text,text,text,text,jsonb) to authenticated;

-- Row-level trail for every HR module. TG_ARGV[0] is the module name used
-- by the API and by the permission matrix.
create or replace function app.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  module text := tg_argv[0];
  rec_id text;
  changed jsonb;
  label text;
begin
  if tg_op = 'DELETE' then
    rec_id := old.id::text;
    changed := jsonb_build_object('before', to_jsonb(old));
  elsif tg_op = 'INSERT' then
    rec_id := new.id::text;
    changed := jsonb_build_object('after', to_jsonb(new));
  else
    rec_id := new.id::text;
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

do $$
declare r record;
begin
  for r in select * from (values
      ('employees','employees'), ('attendance','attendance'), ('leave_requests','leave'),
      ('applicants','applicants'), ('onboarding','onboarding'), ('payroll','payroll'),
      ('documents','documents'), ('performance_reviews','performance'),
      ('announcements','announcements'), ('tasks','tasks'),
      ('portal_requests','portal_requests'), ('profiles','accounts'),
      ('payroll_rule_versions','payroll_rules'), ('app_settings','settings')
    ) as t(tbl, module)
  loop
    execute format(
      'create trigger %I after insert or update or delete on public.%I for each row execute function app.audit_row(%L)',
      r.tbl || '_audit', r.tbl, r.module);
  end loop;
end $$;

-- Stamp who made the change, without trusting the client to say so.
create or replace function app.stamp_actor()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  else
    new.updated_by := coalesce(auth.uid(), new.updated_by);
    new.created_by := old.created_by;
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'employees','attendance','leave_requests','applicants','onboarding',
    'payroll','documents','performance_reviews','announcements','tasks'
  ] loop
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function app.stamp_actor()',
      t || '_actor', t);
  end loop;
end $$;
