-- =====================================================================
-- Pay categories HR can create
--
-- The four categories (Regular, B-Trainee, P-Trainee, Team Leader) were a
-- fixed enum, so a new kind of worker meant a schema change. A category is
-- now a name in the compensation rules, paid one of three ways:
--
--   hourly  on-site, work-from-home and overtime rates per hour
--   daily   a daily rate, capped at a number of paid days a week
--   manual  a fixed amount entered on each payroll row
--
-- HR adds one from the Compensation rules screen. Regular must always be
-- there: it is what a new employee is paid as until told otherwise.
-- =====================================================================

-- ------------------- the category becomes plain text ------------------
-- The view and the column-specific trigger depend on the column, so they
-- come down while its type changes and go back up unchanged.

drop view if exists v_employee_directory;
drop trigger if exists employees_sync_category on employees;

alter table employees  alter column employee_category drop default;
alter table payroll    alter column employee_category drop default;
alter table employees  alter column employee_category type text using employee_category::text;
alter table attendance alter column employee_category type text using employee_category::text;
alter table payroll    alter column employee_category type text using employee_category::text;
alter table employees  alter column employee_category set default 'Regular';
alter table payroll    alter column employee_category set default 'Regular';

drop type if exists employee_category;

alter table employees drop constraint if exists employees_category_name_ck;
alter table employees add constraint employees_category_name_ck
  check (length(btrim(employee_category)) between 1 and 40);

create view v_employee_directory with (security_invoker = true) as
  select e.id, e.employee_no, e.first_name, e.last_name,
         (e.first_name || ' ' || e.last_name) as full_name,
         e.email, e.phone, e.department, e.position, e.status,
         e.employee_category, e.hire_date, e.employment_type, e.leave_balance,
         m.first_name || ' ' || m.last_name as manager_name
    from employees e
    left join employees m on m.id = e.manager_id
   where e.archived_at is null;
grant select on v_employee_directory to authenticated;

create trigger employees_sync_category
  after update of employee_category on employees
  for each row execute function app.sync_payroll_category();

-- --------------------- the rules hold any category --------------------

alter table payroll_rule_versions drop constraint if exists payroll_rules_categories_ck;
alter table payroll_rule_versions add constraint payroll_rules_categories_ck check (
  jsonb_typeof(categories) = 'object' and categories ? 'Regular'
);

-- An employee can only be put in a category the rules know how to pay.
create or replace function app.check_employee_category()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.employee_category is null or btrim(new.employee_category) = '' then
    new.employee_category := 'Regular';
  end if;
  if tg_op = 'UPDATE' and new.employee_category is not distinct from old.employee_category then
    return new;
  end if;
  if exists (select 1 from public.payroll_rule_versions) and not exists (
       select 1 from public.payroll_rule_versions v where v.categories ? new.employee_category) then
    raise exception 'There is no pay category called "%". Add it under Compensation rules first.',
      new.employee_category using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists employees_check_category on employees;
create trigger employees_check_category
  before insert or update of employee_category on employees
  for each row execute function app.check_employee_category();

-- ----------------------- how a row was calculated ---------------------
-- Screens and payslips used to guess the formula from the category's name
-- ("…Trainee" meant daily). With categories named by HR they read it here.

alter table payroll add column if not exists pay_basis text not null default 'hourly'
  check (pay_basis in ('hourly', 'daily', 'manual'));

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

  cat := coalesce(nullif(btrim(new.employee_category), ''), 'Regular');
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
    rule := v.categories -> cat;
    if rule is null then
      -- A category added after this period, or dropped before it: use the
      -- nearest version that defines it, the later one first.
      select x.categories -> cat into rule from public.payroll_rule_versions x
       where x.categories ? cat
       order by (x.effective_from < row_date), abs(x.effective_from - row_date)
       limit 1;
    end if;
    rule := coalesce(rule, app.default_payroll_categories() -> cat);
    new.payroll_rules_version := v.id;
    new.payroll_rules_effective_from := v.effective_from;
  end if;
  -- A category nobody can find a rate for is paid the amount on the row.
  rule := coalesce(rule, jsonb_build_object('type', 'manual'));
  new.pay_basis := case when rule ->> 'type' in ('hourly', 'daily') then rule ->> 'type' else 'manual' end;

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

  if new.pay_basis = 'hourly' then
    new.wfh_rate_per_hour    := coalesce((rule ->> 'wfh_rate')::numeric, 0);
    new.onsite_rate_per_hour := coalesce((rule ->> 'onsite_rate')::numeric, 0);
    new.overtime_rate_per_hour := case when (rule ->> 'overtime_enabled')::boolean is distinct from false
                                       then coalesce((rule ->> 'overtime_rate')::numeric, 0) else 0 end;
    new.trainee_daily_rate := 0;
    new.trainee_paid_days  := 0;
    new.base_salary := round(new.wfh_rate_per_hour * new.wfh_hours_per_week
                           + new.onsite_rate_per_hour * new.onsite_hours_per_week, 2);
    new.overtime := round(new.overtime_rate_per_hour * new.overtime_hours, 2);
  elsif new.pay_basis = 'daily' then
    new.trainee_daily_rate := coalesce((rule ->> 'daily_rate')::numeric, 0);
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

-- Stamp the basis on the rows already there (archived ones keep theirs:
-- the trigger leaves them alone, so set it directly from the category).
update payroll set pay_basis = case
    when employee_category in ('B-Trainee', 'P-Trainee') then 'daily'
    when employee_category = 'Team Leader' then 'manual'
    else 'hourly' end
 where archived_at is not null;
update payroll set updated_at = updated_at where archived_at is null;
