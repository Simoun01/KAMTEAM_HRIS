-- =====================================================================
-- KAM TEAM HRIS - Web Edition
-- 0001  Core schema: enums, tables, indexes, generic triggers
-- =====================================================================
-- Everything the desktop edition kept in data/hr-system.json and
-- storage/employees.json lives here instead. Module names used by the API
-- map 1:1 to these tables (leave -> leave_requests, performance ->
-- performance_reviews).
-- ---------------------------------------------------------------------

create extension if not exists "pgcrypto";
create extension if not exists "citext";

create schema if not exists app;
comment on schema app is 'Internal HRIS helper functions and triggers. Not exposed over the REST API.';

revoke all on schema app from anon, authenticated;
grant usage on schema app to authenticated, service_role;

-- ------------------------------ enums --------------------------------

create type app_role as enum (
  'HR Administrator',
  'HR Manager',
  'Recruitment Officer',
  'Payroll Coordinator',
  'Compliance Officer',
  'Viewer',
  'Employee'
);

create type account_status      as enum ('Active','Disabled','Locked');
create type employee_status     as enum ('Active','On Leave','Probationary','Resigned','Terminated','Contractual','Intern');
create type employee_category   as enum ('Regular','B-Trainee','P-Trainee','Team Leader');
create type attendance_status   as enum ('Present','Late','Absent','Half Day','Holiday','Rest Day');
create type work_state          as enum ('Work On Site','Work From Home');
create type leave_status        as enum ('Pending','Approved','Rejected','Cancelled');
create type hiring_stage        as enum ('New Applicant','Screening','Interview','Assessment','Offered','Hired','Rejected');
create type payroll_status      as enum ('Draft','Ready','Sent to Finance','Paid','On Hold');
create type document_status     as enum ('Draft','Active','Signed','Expired','Archived');
create type review_status       as enum ('Scheduled','In Progress','Completed','Cancelled');
create type announcement_status as enum ('Draft','Published','Expired');
create type task_priority       as enum ('Low','Normal','High','Urgent');
create type task_status         as enum ('Not Started','In Progress','Review','Completed','Blocked');
create type request_type        as enum ('HR Inquiry','Attendance Correction','Overtime','Schedule','Profile Update','Document','Training');
create type request_status      as enum ('Pending','Approved','Rejected');
create type onboarding_status   as enum ('Not Started','In Progress','Completed','On Hold');
create type severity_level      as enum ('info','low','medium','high','critical');

-- --------------------------- employees -------------------------------

create table employees (
  id                uuid primary key default gen_random_uuid(),
  employee_no       text not null,
  first_name        text not null check (length(btrim(first_name)) between 1 and 120),
  last_name         text not null check (length(btrim(last_name))  between 1 and 120),
  email             citext not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone             text default '',
  department        text not null default 'Administration',
  position          text not null default '',
  status            employee_status not null default 'Active',
  employee_category employee_category not null default 'Regular',
  hire_date         date not null default current_date,
  employment_type   text not null default 'Full Time',
  salary_grade      text default '',
  salary            numeric(12,2) not null default 0 check (salary >= 0),
  leave_balance     numeric(6,2)  not null default 10 check (leave_balance >= 0),
  emergency_contact text default '',
  address           text default '',
  notes             text default '',
  manager_id        uuid references employees(id) on delete set null,
  archived_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid,
  updated_by        uuid
);
-- Archived rows keep their number/email so history stays readable; only live
-- records must stay unique.
create unique index employees_employee_no_live_key on employees (employee_no) where archived_at is null;
create unique index employees_email_live_key       on employees (email)       where archived_at is null;
create index employees_department_idx on employees (department) where archived_at is null;
create index employees_status_idx     on employees (status)     where archived_at is null;

-- --------------------------- profiles --------------------------------
-- One row per Supabase Auth user. The HRIS role lives here and is copied
-- into the JWT by the access-token hook in 0002.

create table profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  email                citext not null unique,
  full_name            text not null default '',
  role                 app_role not null default 'Viewer',
  status               account_status not null default 'Active',
  employee_id          uuid unique references employees(id) on delete set null,
  must_change_password boolean not null default false,
  password_changed_at  timestamptz,
  last_login_at        timestamptz,
  last_login_ip        inet,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  -- An Employee account is only meaningful when it points at an employee record.
  constraint profiles_employee_link_ck check (role <> 'Employee' or employee_id is not null)
);
create index profiles_role_idx on profiles (role) where status = 'Active';

-- -------------------------- attendance -------------------------------

create table attendance (
  id                  uuid primary key default gen_random_uuid(),
  employee_id         uuid not null references employees(id) on delete cascade,
  work_date           date not null,
  clock_in            text default '',
  clock_out           text default '',
  total_hours         numeric(6,2) not null default 0 check (total_hours between 0 and 24),
  overtime_hours      numeric(6,2) not null default 0 check (overtime_hours between 0 and 24),
  status              attendance_status not null default 'Present',
  work_state          work_state not null default 'Work On Site',
  shift               text default 'Day Shift',
  notes               text default '',
  employee_category   employee_category,
  portal_clock_at     timestamptz,
  portal_clock_out_at timestamptz,
  archived_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  created_by          uuid,
  updated_by          uuid,
  constraint attendance_dates_ck check (work_date >= date '2000-01-01')
);
-- One live attendance row per employee per day: the portal clock-in and the
-- HR editor both relied on this and used to enforce it in JavaScript only.
create unique index attendance_employee_day_key on attendance (employee_id, work_date) where archived_at is null;
create index attendance_work_date_idx on attendance (work_date desc);

-- ----------------------------- leave ---------------------------------

create table leave_requests (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references employees(id) on delete cascade,
  type             text not null,
  start_date       date not null,
  end_date         date not null,
  days             numeric(5,2) not null check (days > 0),
  reason           text default '',
  status           leave_status not null default 'Pending',
  portal_submitted boolean not null default false,
  decided_by       uuid references profiles(id) on delete set null,
  decided_at       timestamptz,
  balance_charged  numeric(5,2) not null default 0,
  archived_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  created_by       uuid,
  updated_by       uuid,
  constraint leave_range_ck check (end_date >= start_date)
);
create index leave_employee_idx on leave_requests (employee_id, start_date desc);
create index leave_status_idx   on leave_requests (status) where archived_at is null;

-- -------------------------- recruitment ------------------------------

create table applicants (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(btrim(name)) between 1 and 160),
  email          citext not null,
  phone          text default '',
  position       text not null default '',
  stage          hiring_stage not null default 'New Applicant',
  source         text default 'Direct',
  interview_date date,
  notes          text default '',
  hired_employee_id uuid references employees(id) on delete set null,
  archived_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid,
  updated_by     uuid
);
create index applicants_stage_idx on applicants (stage) where archived_at is null;

create table onboarding (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  start_date  date not null default current_date,
  owner       text not null default 'HR Team',
  status      onboarding_status not null default 'In Progress',
  tasks       jsonb not null default '[]'::jsonb,
  notes       text default '',
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  updated_by  uuid,
  constraint onboarding_tasks_ck check (jsonb_typeof(tasks) = 'array')
);
create index onboarding_employee_idx on onboarding (employee_id);

-- ---------------------------- payroll --------------------------------
-- Compensation rules are versioned by effective date, exactly as the desktop
-- edition stored them in settings.payroll_rules.

create table payroll_rule_versions (
  id             uuid primary key default gen_random_uuid(),
  effective_from date not null unique,
  note           text default '',
  categories     jsonb not null,
  created_by     uuid,
  created_by_email text default 'system',
  created_at     timestamptz not null default now(),
  constraint payroll_rules_categories_ck check (
    categories ? 'Regular' and categories ? 'B-Trainee'
    and categories ? 'P-Trainee' and categories ? 'Team Leader'
  )
);

create table payroll (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references employees(id) on delete cascade,
  period                text not null,
  week_start            date,
  week_end              date,
  employee_category     employee_category not null default 'Regular',
  -- inputs
  wfh_hours_per_week    numeric(6,2) not null default 0 check (wfh_hours_per_week    >= 0),
  onsite_hours_per_week numeric(6,2) not null default 0 check (onsite_hours_per_week >= 0),
  overtime_hours        numeric(6,2) not null default 0 check (overtime_hours        >= 0),
  trainee_paid_days     integer      not null default 0 check (trainee_paid_days between 0 and 7),
  manual_fixed_amount   numeric(12,2) not null default 0 check (manual_fixed_amount >= 0),
  bonus                 numeric(12,2) not null default 0 check (bonus      >= 0),
  deductions            numeric(12,2) not null default 0 check (deductions >= 0),
  -- statutory benefits (employee contributions, deducted from net)
  benefit_sss                numeric(12,2) not null default 0 check (benefit_sss        >= 0),
  benefit_sss_selected       boolean not null default false,
  benefit_pagibig            numeric(12,2) not null default 0 check (benefit_pagibig    >= 0),
  benefit_pagibig_selected   boolean not null default false,
  benefit_philhealth         numeric(12,2) not null default 0 check (benefit_philhealth >= 0),
  benefit_philhealth_selected boolean not null default false,
  benefits              numeric(12,2) not null default 0 check (benefits >= 0), -- fallback "other benefits"
  benefits_total        numeric(12,2) not null default 0, -- computed: statutory contributions actually deducted
  -- computed by app.payroll_apply_rules() (see 0004): never trusted from a client
  wfh_rate_per_hour      numeric(10,2) not null default 0,
  onsite_rate_per_hour   numeric(10,2) not null default 0,
  overtime_rate_per_hour numeric(10,2) not null default 0,
  trainee_daily_rate     numeric(10,2) not null default 0,
  base_salary            numeric(12,2) not null default 0,
  overtime               numeric(12,2) not null default 0,
  final_salary           numeric(12,2) not null default 0,
  payroll_rules_version  uuid references payroll_rule_versions(id) on delete set null,
  payroll_rules_effective_from date,
  status                payroll_status not null default 'Draft',
  notes                 text default '',
  -- employee self-service release
  portal_released       boolean not null default false,
  portal_release_key    text,
  released_by           uuid references profiles(id) on delete set null,
  released_at           timestamptz,
  archived_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  created_by            uuid,
  updated_by            uuid,
  constraint payroll_week_ck check (week_end is null or week_start is null or week_end >= week_start)
);
-- The desktop edition deduplicated payroll rows in JavaScript on every load.
create unique index payroll_employee_period_key on payroll (employee_id, period) where archived_at is null;
create index payroll_status_idx on payroll (status) where archived_at is null;

create table attendance_weekly_summaries (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  week_start  date not null,
  week_end    date not null,
  total_hours     numeric(8,2) not null default 0,
  overtime_hours  numeric(8,2) not null default 0,
  days_present    integer not null default 0,
  payload     jsonb not null default '{}'::jsonb,
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index attendance_weekly_key on attendance_weekly_summaries (employee_id, week_start) where archived_at is null;

create table payroll_weekly_summaries (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  week_start  date not null,
  week_end    date not null,
  gross_pay   numeric(12,2) not null default 0,
  net_pay     numeric(12,2) not null default 0,
  payload     jsonb not null default '{}'::jsonb,
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index payroll_weekly_key on payroll_weekly_summaries (employee_id, week_start) where archived_at is null;

-- --------------------------- documents -------------------------------

create table documents (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(btrim(title)) between 1 and 200),
  employee_id  uuid references employees(id) on delete set null,
  owner        text not null default 'Company',
  category     text not null default 'General',
  status       document_status not null default 'Active',
  expiry_date  date,
  filename     text default '',
  storage_path text,                       -- object key inside the private 'hr-documents' bucket
  mime_type    text,
  file_size    bigint check (file_size is null or file_size between 0 and 26214400),
  checksum     text,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index documents_employee_idx on documents (employee_id) where archived_at is null;
create index documents_expiry_idx   on documents (expiry_date) where archived_at is null;

-- -------------------------- performance ------------------------------

create table performance_reviews (
  id              uuid primary key default gen_random_uuid(),
  employee_id     uuid not null references employees(id) on delete cascade,
  period          text not null,
  score           numeric(5,2) not null default 0 check (score between 0 and 100),
  goals_completed integer not null default 0 check (goals_completed >= 0),
  goals_total     integer not null default 0 check (goals_total >= 0),
  status          review_status not null default 'Scheduled',
  reviewer        text default '',
  notes           text default '',
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid,
  updated_by      uuid,
  constraint performance_goals_ck check (goals_completed <= goals_total or goals_total = 0)
);
create index performance_employee_idx on performance_reviews (employee_id, period);

-- ------------------------- announcements -----------------------------

create table announcements (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(btrim(title)) between 1 and 200),
  message      text not null default '',
  audience     text not null default 'All Departments',
  publish_date date not null default current_date,
  status       announcement_status not null default 'Draft',
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index announcements_published_idx on announcements (publish_date desc) where status = 'Published';

-- ----------------------------- tasks ---------------------------------

create table tasks (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(btrim(title)) between 1 and 200),
  employee_id  uuid references employees(id) on delete set null,
  assigned_to  text not null default 'HR Team',
  priority     task_priority not null default 'Normal',
  due_date     date,
  status       task_status not null default 'Not Started',
  notes        text default '',
  completed_at timestamptz,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);
create index tasks_status_idx   on tasks (status) where archived_at is null;
create index tasks_employee_idx on tasks (employee_id) where archived_at is null;

-- ----------------------- employee self-service -----------------------

create table portal_requests (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  type        request_type not null,
  details     text not null check (length(btrim(details)) between 1 and 2000),
  status      request_status not null default 'Pending',
  response    text default '',
  decided_by  uuid references profiles(id) on delete set null,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index portal_requests_employee_idx on portal_requests (employee_id, created_at desc);
create index portal_requests_pending_idx  on portal_requests (status) where status = 'Pending';

-- --------------------------- settings --------------------------------

create table app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- ------------------------ audit & security ---------------------------
-- Append-only. No update or delete policy exists for any role, and the
-- service role inserts through app.write_audit() only.

create table audit_logs (
  id          bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id    uuid,
  actor_email text not null default 'system',
  actor_role  app_role,
  action      text not null,
  module      text,
  record_id   text,
  details     text default '',
  changes     jsonb,
  ip_address  inet,
  user_agent  text
);
create index audit_logs_occurred_idx on audit_logs (occurred_at desc);
create index audit_logs_module_idx   on audit_logs (module, occurred_at desc);
create index audit_logs_actor_idx    on audit_logs (actor_email, occurred_at desc);

create table security_events (
  id          bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  type        text not null,
  severity    severity_level not null default 'info',
  actor_email text,
  ip_address  inet,
  user_agent  text,
  detail      jsonb not null default '{}'::jsonb,
  resolved_at timestamptz,
  resolved_by uuid references profiles(id) on delete set null
);
create index security_events_occurred_idx on security_events (occurred_at desc);
create index security_events_open_idx     on security_events (severity, occurred_at desc) where resolved_at is null;

-- Login throttling is recorded in the database so a lockout survives a
-- restart and holds across every instance of the web app.
create table login_attempts (
  id           bigint generated always as identity primary key,
  identifier   citext not null,
  ip_address   inet,
  succeeded    boolean not null default false,
  attempted_at timestamptz not null default now(),
  user_agent   text
);
create index login_attempts_recent_idx on login_attempts (identifier, attempted_at desc);
create index login_attempts_ip_idx     on login_attempts (ip_address, attempted_at desc);

-- Server-side session register: lets an administrator revoke a signed-in
-- session, and a password change invalidate every other session.
create table user_sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles(id) on delete cascade,
  issued_at    timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  ip_address   inet,
  user_agent   text
);
create index user_sessions_user_idx on user_sessions (user_id) where revoked_at is null;

-- --------------------------- timestamps ------------------------------

create or replace function app.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'employees','profiles','attendance','leave_requests','applicants','onboarding',
    'payroll','documents','performance_reviews','announcements','tasks',
    'portal_requests','attendance_weekly_summaries','payroll_weekly_summaries'
  ] loop
    execute format(
      'create trigger %I before update on public.%I for each row execute function app.touch_updated_at()',
      t || '_touch', t);
  end loop;
end $$;
