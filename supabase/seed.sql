-- =====================================================================
-- Seed records. Safe to re-run: every insert is keyed and idempotent.
--
-- Accounts are NOT seeded here, and cannot be: Supabase Auth holds the
-- passwords (bcrypt), so a login created by SQL would have no usable
-- password. Seed the people with:
--
--     npm run seed:accounts
--
-- which provisions, as set out in scripts/seed-accounts.js:
--
--   siedel.cabrales@kamteam.ph   Siedel Cabrales
--                                systemadmin -> HR Administrator
--   michael@kamteam.ph           Michael
--                                systemadmin -> HR Administrator
--   darlene.buates@kamteam.ph    Darlene Buates
--                                HRIS        -> HR Manager
--
-- The role on the right is what role_permissions and every policy in
-- migration 0002 actually enforce; the label on the left is the job title
-- it was asked for under.
-- =====================================================================

insert into employees (id, employee_no, first_name, last_name, email, phone, department, position,
                       status, employee_category, hire_date, employment_type, salary_grade,
                       salary, leave_balance, emergency_contact, address, notes)
values
 ('11111111-1111-4111-8111-000000000001','EMP-1001','Michael','Reyes','michael.reyes@example.com','0917-555-0101','Operations','Operations Supervisor','Active','Regular','2024-02-12','Full Time','SG-12',42000,12,'Ana Reyes 0917-555-0190','Quezon City','Shift lead for the morning team.'),
 ('11111111-1111-4111-8111-000000000002','EMP-1002','Joanna','Cruz','joanna.cruz@example.com','0917-555-0102','Human Resources','HR Generalist','Active','Regular','2023-08-01','Full Time','SG-11',38000,15,'Luis Cruz 0917-555-0191','Pasig City',''),
 ('11111111-1111-4111-8111-000000000003','EMP-1003','Derek','Lim','derek.lim@example.com','0917-555-0103','IT','Support Engineer','Active','Team Leader','2022-05-16','Full Time','SG-14',55000,18,'Mia Lim 0917-555-0192','Makati City','Team leader, fixed monthly rate.'),
 ('11111111-1111-4111-8111-000000000004','EMP-1004','Sheila','Mendoza','sheila.mendoza@example.com','0917-555-0104','Sales','Sales Associate','Probationary','B-Trainee','2026-10-05','Probationary','SG-08',0,5,'Rico Mendoza 0917-555-0193','Taguig City','Under training allowance.'),
 ('11111111-1111-4111-8111-000000000005','EMP-1005','Paulo','Santiago','paulo.santiago@example.com','0917-555-0105','Customer Support','Support Associate','Active','P-Trainee','2026-09-14','Contractual','SG-09',0,5,'Rina Santiago 0917-555-0194','Mandaluyong City','')
on conflict (id) do nothing;

update employees set manager_id = '11111111-1111-4111-8111-000000000003'
 where employee_no in ('EMP-1004','EMP-1005') and manager_id is null;

insert into attendance (id, employee_id, work_date, clock_in, clock_out, total_hours, overtime_hours, status, work_state, shift)
values
 ('22222222-2222-4222-8222-000000000001','11111111-1111-4111-8111-000000000001', current_date - 1, '08:02','17:05',8.5,1.5,'Present','Work On Site','Day Shift'),
 ('22222222-2222-4222-8222-000000000002','11111111-1111-4111-8111-000000000002', current_date - 1, '09:14','18:00',8.0,0,'Late','Work From Home','Day Shift'),
 ('22222222-2222-4222-8222-000000000003','11111111-1111-4111-8111-000000000004', current_date - 1, '08:00','17:00',8.0,0,'Present','Work On Site','Day Shift')
on conflict (id) do nothing;

insert into leave_requests (id, employee_id, type, start_date, end_date, days, reason, status, portal_submitted)
values
 ('33333333-3333-4333-8333-000000000001','11111111-1111-4111-8111-000000000002','Vacation Leave', current_date + 7, current_date + 9, 3,'Family trip.','Pending', true),
 ('33333333-3333-4333-8333-000000000002','11111111-1111-4111-8111-000000000001','Sick Leave',     current_date - 5, current_date - 5, 1,'Medical certificate submitted.','Approved', false)
on conflict (id) do nothing;

insert into applicants (id, name, email, phone, position, stage, source, interview_date, notes)
values
 ('44444444-4444-4444-8444-000000000001','Maria Santos','maria@example.com','0917-555-2201','HR Generalist','New Applicant','Job Board',null,'Strong HR background.'),
 ('44444444-4444-4444-8444-000000000002','Nicole Tan','nicole@example.com','0917-555-2202','IT Support Specialist','Screening','LinkedIn', current_date + 3,'Initial screen scheduled.'),
 ('44444444-4444-4444-8444-000000000003','Andre Garcia','andre@example.com','0917-555-2203','Sales Supervisor','Interview','Referral', current_date + 5,'Panel interview.'),
 ('44444444-4444-4444-8444-000000000004','Patricia Wong','patricia@example.com','0917-555-2204','Legal Assistant','Offered','Agency',null,'Offer sent.')
on conflict (id) do nothing;

insert into onboarding (id, employee_id, start_date, owner, status, tasks, notes)
values
 ('55555555-5555-4555-8555-000000000001','11111111-1111-4111-8111-000000000004', current_date - 20,'HR Team','In Progress',
  '[{"name":"Documents submitted","done":true},{"name":"Contract signed","done":true},{"name":"Account setup","done":false},{"name":"Orientation scheduled","done":false},{"name":"Policy acknowledged","done":false}]'::jsonb,
  'Pending IT account creation.')
on conflict (id) do nothing;

-- Amounts are deliberately left out: the payroll trigger computes them
-- from the rules in force for the period.
insert into payroll (id, employee_id, period, week_start, week_end, employee_category,
                     wfh_hours_per_week, onsite_hours_per_week, overtime_hours,
                     trainee_paid_days, manual_fixed_amount, bonus, deductions,
                     benefit_sss, benefit_sss_selected, benefit_philhealth, benefit_philhealth_selected, status)
values
 ('66666666-6666-4666-8666-000000000001','11111111-1111-4111-8111-000000000001', to_char(current_date,'YYYY-MM'), date_trunc('week', current_date)::date, (date_trunc('week', current_date) + interval '6 days')::date,'Regular', 8, 32, 4, 0, 0, 1000, 0, 675, true, 450, true,'Ready'),
 ('66666666-6666-4666-8666-000000000002','11111111-1111-4111-8111-000000000003', to_char(current_date,'YYYY-MM'), date_trunc('week', current_date)::date, (date_trunc('week', current_date) + interval '6 days')::date,'Team Leader', 0, 0, 0, 0, 13750, 0, 0, 900, true, 0, false,'Draft'),
 ('66666666-6666-4666-8666-000000000003','11111111-1111-4111-8111-000000000004', to_char(current_date,'YYYY-MM'), date_trunc('week', current_date)::date, (date_trunc('week', current_date) + interval '6 days')::date,'B-Trainee', 0, 0, 0, 5, 0, 0, 0, 0, false, 0, false,'Draft')
on conflict (id) do nothing;

insert into documents (id, title, employee_id, owner, category, status, expiry_date, filename)
values
 ('77777777-7777-4777-8777-000000000001','Employment Contract','11111111-1111-4111-8111-000000000001','Michael Reyes','Contract','Signed',null,''),
 ('77777777-7777-4777-8777-000000000002','Company Code of Conduct', null,'Company','Policy','Active', current_date + 300,'')
on conflict (id) do nothing;

insert into performance_reviews (id, employee_id, period, score, goals_completed, goals_total, status, reviewer, notes)
values
 ('88888888-8888-4888-8888-000000000001','11111111-1111-4111-8111-000000000001','2026-H1',88,7,8,'Completed','Derek Lim','Consistent delivery; coach on reporting.'),
 ('88888888-8888-4888-8888-000000000002','11111111-1111-4111-8111-000000000002','2026-H1',0,0,6,'Scheduled','HR Administrator','')
on conflict (id) do nothing;

insert into announcements (id, title, message, audience, publish_date, status)
values
 ('99999999-9999-4999-8999-000000000001','Payroll Cutoff Reminder','Please verify overtime and leave adjustments before Saturday 12:00 AM payroll processing.','All Departments', current_date,'Published'),
 ('99999999-9999-4999-8999-000000000002','Annual Physical Examination','Schedules for the company physical examination will be posted next week.','All Departments', current_date,'Published')
on conflict (id) do nothing;

insert into tasks (id, title, employee_id, assigned_to, priority, due_date, status, notes)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-000000000001','Review pending leave requests', null,'HR Administrator','Urgent', current_date + 1,'In Progress','Check all open requests.'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-000000000002','Prepare payroll handoff report', null,'Payroll Coordinator','High', current_date + 2,'Not Started','Coordinate with Finance.'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-000000000003','Submit updated government IDs','11111111-1111-4111-8111-000000000004','Sheila Mendoza','Normal', current_date + 5,'Not Started','Needed to complete onboarding.')
on conflict (id) do nothing;

insert into portal_requests (id, employee_id, type, details, status)
values
 ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001','11111111-1111-4111-8111-000000000001','Attendance Correction','Clocked out late on the previous shift; please correct to 17:05.','Pending')
on conflict (id) do nothing;
