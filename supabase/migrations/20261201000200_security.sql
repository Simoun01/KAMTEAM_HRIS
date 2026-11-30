-- =====================================================================
-- 0002  Security: role claims, permission matrix, row level security
-- =====================================================================
-- Access is decided by Postgres, not by the web server. The web server
-- holds a service-role key for a short list of privileged jobs (creating
-- accounts, writing the audit trail, releasing payslips), but every read
-- and write made on a user's behalf goes through a client carrying that
-- user's JWT, so these policies are the real boundary.
-- ---------------------------------------------------------------------

-- ----------------------- claims & identity ---------------------------

-- The caller's HRIS role: out of the JWT when the access-token hook has
-- stamped it, otherwise read from profiles. SECURITY DEFINER so policies on
-- profiles cannot recurse into themselves. Named hris_role, not current_role,
-- because CURRENT_ROLE is a reserved word in SQL.
create or replace function app.hris_role()
returns public.app_role
language plpgsql stable security definer set search_path = '' as $$
declare
  claim text;
  found_role public.app_role;
begin
  if auth.uid() is null then return null; end if;
  claim := nullif(auth.jwt() -> 'app_metadata' ->> 'hris_role', '');
  if claim is not null and exists (select 1 from pg_enum e
      join pg_type t on t.oid = e.enumtypid
      where t.typname = 'app_role' and e.enumlabel = claim) then
    return claim::public.app_role;
  end if;
  select p.role into found_role from public.profiles p where p.id = auth.uid();
  return found_role;
end;
$$;

create or replace function app.is_active_account()
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'Active'
  );
$$;

create or replace function app.current_employee_id()
returns uuid
language sql stable security definer set search_path = '' as $$
  select p.employee_id from public.profiles p where p.id = auth.uid();
$$;

create or replace function app.is_hr_admin()
returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_active_account() and app.hris_role() = 'HR Administrator';
$$;

create or replace function app.is_employee_account()
returns boolean
language sql stable security definer set search_path = '' as $$
  select app.hris_role() = 'Employee';
$$;

-- Copies the HRIS role and employee link into every freshly issued access
-- token. Register under Authentication -> Hooks -> Custom Access Token.
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  meta   jsonb := coalesce(claims -> 'app_metadata', '{}'::jsonb);
  p      public.profiles;
begin
  select * into p from public.profiles where id = (event ->> 'user_id')::uuid;
  if found then
    meta := meta
      || jsonb_build_object('hris_role', p.role::text)
      || jsonb_build_object('account_status', p.status::text)
      || jsonb_build_object('employee_id', coalesce(p.employee_id::text, null));
  end if;
  return jsonb_set(event, '{claims,app_metadata}', meta, true);
end;
$$;

grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook(jsonb) from authenticated, anon, public;

-- ------------------------ permission matrix --------------------------
-- The desktop edition had two levels (owner-admin or not). This keeps the
-- same effect for HR Administrator while giving the other roles the access
-- their job actually needs, in a table an auditor can read.

create table role_permissions (
  role       app_role not null,
  module     text     not null,
  can_read   boolean  not null default false,
  can_write  boolean  not null default false,
  can_delete boolean  not null default false,
  primary key (role, module)
);

insert into role_permissions (role, module, can_read, can_write, can_delete) values
  -- HR Administrator: full control of every module.
  ('HR Administrator','employees',true,true,true),
  ('HR Administrator','attendance',true,true,true),
  ('HR Administrator','leave',true,true,true),
  ('HR Administrator','applicants',true,true,true),
  ('HR Administrator','onboarding',true,true,true),
  ('HR Administrator','payroll',true,true,true),
  ('HR Administrator','payroll_rules',true,true,true),
  ('HR Administrator','documents',true,true,true),
  ('HR Administrator','performance',true,true,true),
  ('HR Administrator','announcements',true,true,true),
  ('HR Administrator','tasks',true,true,true),
  ('HR Administrator','portal_requests',true,true,true),
  ('HR Administrator','settings',true,true,true),
  ('HR Administrator','accounts',true,true,true),
  ('HR Administrator','audit',true,false,false),
  ('HR Administrator','security',true,true,false),
  ('HR Administrator','reports',true,false,false),
  -- HR Manager: day-to-day HR operations, no account or rule administration.
  ('HR Manager','employees',true,true,false),
  ('HR Manager','attendance',true,true,true),
  ('HR Manager','leave',true,true,false),
  ('HR Manager','applicants',true,true,false),
  ('HR Manager','onboarding',true,true,false),
  ('HR Manager','payroll',true,false,false),
  ('HR Manager','payroll_rules',true,false,false),
  ('HR Manager','documents',true,true,false),
  ('HR Manager','performance',true,true,false),
  ('HR Manager','announcements',true,true,false),
  ('HR Manager','tasks',true,true,false),
  ('HR Manager','portal_requests',true,true,false),
  ('HR Manager','settings',true,false,false),
  ('HR Manager','reports',true,false,false),
  ('HR Manager','audit',true,false,false),
  -- Recruitment Officer: hiring pipeline only.
  ('Recruitment Officer','employees',true,false,false),
  ('Recruitment Officer','applicants',true,true,true),
  ('Recruitment Officer','onboarding',true,true,false),
  ('Recruitment Officer','documents',true,true,false),
  ('Recruitment Officer','tasks',true,true,false),
  ('Recruitment Officer','announcements',true,false,false),
  ('Recruitment Officer','reports',true,false,false),
  -- Payroll Coordinator: attendance input and payroll output.
  ('Payroll Coordinator','employees',true,false,false),
  ('Payroll Coordinator','attendance',true,true,false),
  ('Payroll Coordinator','leave',true,false,false),
  ('Payroll Coordinator','payroll',true,true,false),
  ('Payroll Coordinator','payroll_rules',true,false,false),
  ('Payroll Coordinator','tasks',true,true,false),
  ('Payroll Coordinator','reports',true,false,false),
  -- Compliance Officer: read everything, resolve security findings.
  ('Compliance Officer','employees',true,false,false),
  ('Compliance Officer','attendance',true,false,false),
  ('Compliance Officer','leave',true,false,false),
  ('Compliance Officer','applicants',true,false,false),
  ('Compliance Officer','onboarding',true,false,false),
  ('Compliance Officer','payroll',true,false,false),
  ('Compliance Officer','payroll_rules',true,false,false),
  ('Compliance Officer','documents',true,false,false),
  ('Compliance Officer','performance',true,false,false),
  ('Compliance Officer','announcements',true,false,false),
  ('Compliance Officer','tasks',true,false,false),
  ('Compliance Officer','portal_requests',true,false,false),
  ('Compliance Officer','settings',true,false,false),
  ('Compliance Officer','audit',true,false,false),
  ('Compliance Officer','security',true,true,false),
  ('Compliance Officer','reports',true,false,false),
  -- Viewer: read-only HR data, no payroll amounts, no audit trail.
  ('Viewer','employees',true,false,false),
  ('Viewer','attendance',true,false,false),
  ('Viewer','leave',true,false,false),
  ('Viewer','applicants',true,false,false),
  ('Viewer','onboarding',true,false,false),
  ('Viewer','documents',true,false,false),
  ('Viewer','performance',true,false,false),
  ('Viewer','announcements',true,false,false),
  ('Viewer','tasks',true,false,false),
  ('Viewer','reports',true,false,false);
-- The Employee role gets nothing here on purpose: self-service reads are
-- granted row by row in the policies below, and self-service writes go
-- through the SECURITY DEFINER functions in 0004.

create or replace function app.can(p_module text, p_action text default 'read')
returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_active_account() and exists (
    select 1 from public.role_permissions rp
    where rp.role = app.hris_role()
      and rp.module = p_module
      and case p_action
            when 'read'   then rp.can_read
            when 'write'  then rp.can_write
            when 'delete' then rp.can_delete
            else false
          end
  );
$$;

grant execute on function
  app.hris_role(), app.is_active_account(), app.current_employee_id(),
  app.is_hr_admin(), app.is_employee_account(), app.can(text, text)
to authenticated;

-- ------------------------------ RLS ----------------------------------
-- Default deny everywhere; nothing below grants access to anon.

alter table employees                   enable row level security;
alter table profiles                    enable row level security;
alter table attendance                  enable row level security;
alter table leave_requests              enable row level security;
alter table applicants                  enable row level security;
alter table onboarding                  enable row level security;
alter table payroll                     enable row level security;
alter table payroll_rule_versions       enable row level security;
alter table attendance_weekly_summaries enable row level security;
alter table payroll_weekly_summaries    enable row level security;
alter table documents                   enable row level security;
alter table performance_reviews         enable row level security;
alter table announcements               enable row level security;
alter table tasks                       enable row level security;
alter table portal_requests             enable row level security;
alter table app_settings                enable row level security;
alter table audit_logs                  enable row level security;
alter table security_events             enable row level security;
alter table login_attempts              enable row level security;
alter table user_sessions               enable row level security;
alter table role_permissions            enable row level security;

-- Belt and braces: even a leaked anon key reaches no table.
revoke all on all tables in schema public from anon;
grant usage on schema public to authenticated;

-- profiles -------------------------------------------------------------
create policy profiles_self_read on profiles
  for select to authenticated
  using (id = auth.uid());
create policy profiles_admin_read on profiles
  for select to authenticated
  using (app.can('accounts','read'));
create policy profiles_admin_write on profiles
  for update to authenticated
  using (app.can('accounts','write'))
  with check (app.can('accounts','write'));
-- Inserting a profile means creating an account: service role only
-- (see app.provision_account in 0004).

-- role_permissions -----------------------------------------------------
create policy role_permissions_read on role_permissions
  for select to authenticated using (app.is_active_account());

-- employees ------------------------------------------------------------
create policy employees_staff_read on employees
  for select to authenticated using (app.can('employees','read'));
create policy employees_self_read on employees
  for select to authenticated using (id = app.current_employee_id());
create policy employees_staff_insert on employees
  for insert to authenticated with check (app.can('employees','write'));
create policy employees_staff_update on employees
  for update to authenticated
  using (app.can('employees','write')) with check (app.can('employees','write'));
create policy employees_staff_delete on employees
  for delete to authenticated using (app.can('employees','delete'));

-- attendance -----------------------------------------------------------
create policy attendance_staff_read on attendance
  for select to authenticated using (app.can('attendance','read'));
create policy attendance_self_read on attendance
  for select to authenticated using (employee_id = app.current_employee_id());
create policy attendance_staff_insert on attendance
  for insert to authenticated with check (app.can('attendance','write'));
create policy attendance_staff_update on attendance
  for update to authenticated
  using (app.can('attendance','write')) with check (app.can('attendance','write'));
create policy attendance_staff_delete on attendance
  for delete to authenticated using (app.can('attendance','delete'));

-- leave ----------------------------------------------------------------
create policy leave_staff_read on leave_requests
  for select to authenticated using (app.can('leave','read'));
create policy leave_self_read on leave_requests
  for select to authenticated using (employee_id = app.current_employee_id());
create policy leave_staff_insert on leave_requests
  for insert to authenticated with check (app.can('leave','write'));
create policy leave_staff_update on leave_requests
  for update to authenticated
  using (app.can('leave','write')) with check (app.can('leave','write'));
create policy leave_staff_delete on leave_requests
  for delete to authenticated using (app.can('leave','delete'));

-- applicants -----------------------------------------------------------
create policy applicants_staff_read on applicants
  for select to authenticated using (app.can('applicants','read'));
create policy applicants_staff_insert on applicants
  for insert to authenticated with check (app.can('applicants','write'));
create policy applicants_staff_update on applicants
  for update to authenticated
  using (app.can('applicants','write')) with check (app.can('applicants','write'));
create policy applicants_staff_delete on applicants
  for delete to authenticated using (app.can('applicants','delete'));

-- onboarding -----------------------------------------------------------
create policy onboarding_staff_read on onboarding
  for select to authenticated using (app.can('onboarding','read'));
create policy onboarding_self_read on onboarding
  for select to authenticated using (employee_id = app.current_employee_id());
create policy onboarding_staff_insert on onboarding
  for insert to authenticated with check (app.can('onboarding','write'));
create policy onboarding_staff_update on onboarding
  for update to authenticated
  using (app.can('onboarding','write')) with check (app.can('onboarding','write'));
create policy onboarding_staff_delete on onboarding
  for delete to authenticated using (app.can('onboarding','delete'));

-- payroll --------------------------------------------------------------
create policy payroll_staff_read on payroll
  for select to authenticated using (app.can('payroll','read'));
-- An employee sees a payslip only once HR has released that exact figure.
create policy payroll_self_read on payroll
  for select to authenticated
  using (
    employee_id = app.current_employee_id()
    and portal_released = true
    and status in ('Ready','Sent to Finance','Paid')
    and archived_at is null
  );
create policy payroll_staff_insert on payroll
  for insert to authenticated with check (app.can('payroll','write'));
create policy payroll_staff_update on payroll
  for update to authenticated
  using (app.can('payroll','write')) with check (app.can('payroll','write'));
create policy payroll_staff_delete on payroll
  for delete to authenticated using (app.can('payroll','delete'));

create policy payroll_rules_read on payroll_rule_versions
  for select to authenticated using (app.can('payroll_rules','read'));
create policy payroll_rules_insert on payroll_rule_versions
  for insert to authenticated with check (app.can('payroll_rules','write'));
create policy payroll_rules_delete on payroll_rule_versions
  for delete to authenticated using (app.can('payroll_rules','delete'));

create policy attendance_summary_read on attendance_weekly_summaries
  for select to authenticated
  using (app.can('attendance','read') or employee_id = app.current_employee_id());
create policy attendance_summary_write on attendance_weekly_summaries
  for all to authenticated
  using (app.can('attendance','write')) with check (app.can('attendance','write'));

create policy payroll_summary_read on payroll_weekly_summaries
  for select to authenticated using (app.can('payroll','read'));
create policy payroll_summary_write on payroll_weekly_summaries
  for all to authenticated
  using (app.can('payroll','write')) with check (app.can('payroll','write'));

-- documents ------------------------------------------------------------
create policy documents_staff_read on documents
  for select to authenticated using (app.can('documents','read'));
create policy documents_self_read on documents
  for select to authenticated
  using (employee_id = app.current_employee_id() and status <> 'Draft' and archived_at is null);
create policy documents_staff_insert on documents
  for insert to authenticated with check (app.can('documents','write'));
create policy documents_staff_update on documents
  for update to authenticated
  using (app.can('documents','write')) with check (app.can('documents','write'));
create policy documents_staff_delete on documents
  for delete to authenticated using (app.can('documents','delete'));

-- performance ----------------------------------------------------------
create policy performance_staff_read on performance_reviews
  for select to authenticated using (app.can('performance','read'));
create policy performance_self_read on performance_reviews
  for select to authenticated
  using (employee_id = app.current_employee_id() and status = 'Completed' and archived_at is null);
create policy performance_staff_insert on performance_reviews
  for insert to authenticated with check (app.can('performance','write'));
create policy performance_staff_update on performance_reviews
  for update to authenticated
  using (app.can('performance','write')) with check (app.can('performance','write'));
create policy performance_staff_delete on performance_reviews
  for delete to authenticated using (app.can('performance','delete'));

-- announcements --------------------------------------------------------
create policy announcements_staff_read on announcements
  for select to authenticated using (app.can('announcements','read'));
create policy announcements_published_read on announcements
  for select to authenticated
  using (
    app.is_active_account()
    and status = 'Published'
    and publish_date <= (now() at time zone 'Asia/Manila')::date
    and archived_at is null
  );
create policy announcements_staff_insert on announcements
  for insert to authenticated with check (app.can('announcements','write'));
create policy announcements_staff_update on announcements
  for update to authenticated
  using (app.can('announcements','write')) with check (app.can('announcements','write'));
create policy announcements_staff_delete on announcements
  for delete to authenticated using (app.can('announcements','delete'));

-- tasks ----------------------------------------------------------------
create policy tasks_staff_read on tasks
  for select to authenticated using (app.can('tasks','read'));
create policy tasks_self_read on tasks
  for select to authenticated
  using (employee_id = app.current_employee_id() and archived_at is null);
create policy tasks_staff_insert on tasks
  for insert to authenticated with check (app.can('tasks','write'));
create policy tasks_staff_update on tasks
  for update to authenticated
  using (app.can('tasks','write')) with check (app.can('tasks','write'));
create policy tasks_staff_delete on tasks
  for delete to authenticated using (app.can('tasks','delete'));

-- portal requests ------------------------------------------------------
create policy portal_requests_staff_read on portal_requests
  for select to authenticated using (app.can('portal_requests','read'));
create policy portal_requests_self_read on portal_requests
  for select to authenticated using (employee_id = app.current_employee_id());
create policy portal_requests_staff_update on portal_requests
  for update to authenticated
  using (app.can('portal_requests','write')) with check (app.can('portal_requests','write'));

-- settings -------------------------------------------------------------
create policy settings_read on app_settings
  for select to authenticated using (app.is_active_account());
create policy settings_write on app_settings
  for all to authenticated
  using (app.can('settings','write')) with check (app.can('settings','write'));

-- audit & security -----------------------------------------------------
-- Read-only for the roles entitled to it, and no insert/update/delete
-- policy for anyone: the trail can only be appended to by the triggers and
-- helpers that run as the service role.
create policy audit_read on audit_logs
  for select to authenticated using (app.can('audit','read'));
create policy security_events_read on security_events
  for select to authenticated using (app.can('security','read'));
create policy security_events_resolve on security_events
  for update to authenticated
  using (app.can('security','write')) with check (app.can('security','write'));
create policy login_attempts_read on login_attempts
  for select to authenticated using (app.can('security','read'));
create policy user_sessions_self_read on user_sessions
  for select to authenticated using (user_id = auth.uid() or app.can('accounts','read'));
create policy user_sessions_admin_revoke on user_sessions
  for update to authenticated
  using (user_id = auth.uid() or app.can('accounts','write'))
  with check (user_id = auth.uid() or app.can('accounts','write'));
