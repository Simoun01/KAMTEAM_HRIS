-- =====================================================================
-- 0005  Reporting views, document storage, default settings
-- =====================================================================

-- --------------------------- reporting --------------------------------
-- security_invoker: a view returns only the rows the caller's policies
-- already allow, so reports cannot become a way around row level security.

create or replace view v_employee_directory with (security_invoker = true) as
  select e.id, e.employee_no, e.first_name, e.last_name,
         (e.first_name || ' ' || e.last_name) as full_name,
         e.email, e.phone, e.department, e.position, e.status,
         e.employee_category, e.hire_date, e.employment_type, e.leave_balance,
         m.first_name || ' ' || m.last_name as manager_name
    from employees e
    left join employees m on m.id = e.manager_id
   where e.archived_at is null;

create or replace view v_headcount_by_department with (security_invoker = true) as
  select department,
         count(*) as headcount,
         count(*) filter (where status = 'Active')        as active,
         count(*) filter (where status = 'On Leave')      as on_leave,
         count(*) filter (where status = 'Probationary')  as probationary,
         round(avg(salary), 2)                            as average_salary
    from employees
   where archived_at is null
   group by department
   order by headcount desc;

create or replace view v_attendance_daily with (security_invoker = true) as
  select a.work_date,
         count(*)                                              as records,
         count(*) filter (where a.status = 'Present')           as present,
         count(*) filter (where a.status = 'Late')              as late,
         count(*) filter (where a.status = 'Absent')            as absent,
         count(*) filter (where a.work_state = 'Work From Home') as work_from_home,
         round(sum(a.total_hours), 2)                          as total_hours,
         round(sum(a.overtime_hours), 2)                       as overtime_hours
    from attendance a
   where a.archived_at is null
   group by a.work_date
   order by a.work_date desc;

create or replace view v_payroll_period_totals with (security_invoker = true) as
  select p.period,
         count(*)                       as rows_count,
         round(sum(p.base_salary), 2)   as base_total,
         round(sum(p.overtime), 2)      as overtime_total,
         round(sum(p.bonus), 2)         as bonus_total,
         round(sum(p.deductions), 2)    as deduction_total,
         round(sum(p.benefits_total),2) as benefits_total,
         round(sum(p.final_salary), 2)  as net_total,
         count(*) filter (where p.status = 'Paid')            as paid_rows,
         count(*) filter (where p.portal_released)            as released_rows
    from payroll p
   where p.archived_at is null
   group by p.period
   order by p.period desc;

create or replace view v_leave_utilization with (security_invoker = true) as
  select e.id as employee_id, e.employee_no,
         e.first_name || ' ' || e.last_name as full_name,
         e.department, e.leave_balance,
         coalesce(sum(l.days) filter (where l.status = 'Approved'), 0) as days_approved,
         coalesce(sum(l.days) filter (where l.status = 'Pending'), 0)  as days_pending
    from employees e
    left join leave_requests l on l.employee_id = e.id and l.archived_at is null
   where e.archived_at is null
   group by e.id, e.employee_no, e.first_name, e.last_name, e.department, e.leave_balance;

create or replace view v_recruitment_funnel with (security_invoker = true) as
  select stage, count(*) as applicants,
         count(*) filter (where interview_date is not null) as with_interview
    from applicants
   where archived_at is null
   group by stage;

create or replace view v_document_expiry with (security_invoker = true) as
  select d.id, d.title, d.category, d.status, d.expiry_date, d.employee_id,
         e.first_name || ' ' || e.last_name as employee_name,
         (d.expiry_date - current_date) as days_remaining
    from documents d
    left join employees e on e.id = d.employee_id
   where d.archived_at is null and d.expiry_date is not null
   order by d.expiry_date;

grant select on
  v_employee_directory, v_headcount_by_department, v_attendance_daily,
  v_payroll_period_totals, v_leave_utilization, v_recruitment_funnel, v_document_expiry
to authenticated;

-- --------------------------- storage ----------------------------------
-- HR documents are private objects. The web app hands out short-lived
-- signed URLs; nothing is served from a public bucket.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hr-documents', 'hr-documents', false, 26214400, array[
  'application/pdf','image/png','image/jpeg','image/webp',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain','text/csv'
])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Object keys follow employees/<employee_id>/<uuid>-<filename> for personal
-- files and company/<uuid>-<filename> for everything else.
create policy "hr staff read documents" on storage.objects
  for select to authenticated
  using (bucket_id = 'hr-documents' and app.can('documents','read'));

create policy "employee reads own documents" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'hr-documents'
    and app.current_employee_id() is not null
    and (storage.foldername(name))[1] = 'employees'
    and (storage.foldername(name))[2] = app.current_employee_id()::text
    and exists (
      select 1 from public.documents d
       where d.storage_path = name
         and d.employee_id = app.current_employee_id()
         and d.status <> 'Draft' and d.archived_at is null
    )
  );

create policy "hr staff write documents" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'hr-documents' and app.can('documents','write'));

create policy "hr staff update documents" on storage.objects
  for update to authenticated
  using (bucket_id = 'hr-documents' and app.can('documents','write'))
  with check (bucket_id = 'hr-documents' and app.can('documents','write'));

create policy "hr staff delete documents" on storage.objects
  for delete to authenticated
  using (bucket_id = 'hr-documents' and app.can('documents','delete'));

-- ----------------------- default configuration ------------------------

insert into app_settings (key, value) values
  ('company', jsonb_build_object(
      'name','KAM TEAM',
      'legal_name','KAM TEAM Corporation',
      'timezone','Asia/Manila',
      'currency','PHP',
      'approval_workflow','Employee -> Manager -> HR Admin')),
  ('departments', '["Human Resources","Finance","Accounting","Operations","Sales","Marketing","IT","Legal","Customer Support","Administration"]'::jsonb),
  ('employee_statuses', '["Active","On Leave","Probationary","Resigned","Terminated","Contractual","Intern"]'::jsonb),
  ('leave_types', '["Vacation Leave","Sick Leave","Emergency Leave","Maternity Leave","Paternity Leave","Unpaid Leave"]'::jsonb),
  ('document_categories', '["Contract","Government ID","Certificate","Payslip","Policy","Memo","Clearance","General"]'::jsonb),
  ('security', jsonb_build_object(
      'password_min_length', 10,
      'login_window_minutes', 15,
      'max_failed_logins', 5,
      'session_hours', 8,
      'require_mfa_for_admins', false))
on conflict (key) do nothing;

-- The original rates, as the first version in force. Later changes are
-- added as new dated versions and never rewrite past payroll.
insert into payroll_rule_versions (effective_from, note, categories, created_by_email)
values (date '2000-01-01', 'Original compensation rules', app.default_payroll_categories(), 'system')
on conflict (effective_from) do nothing;
