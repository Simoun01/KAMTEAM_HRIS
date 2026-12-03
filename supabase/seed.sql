-- =====================================================================
-- Seed: accounts and records. Safe to re-run — every statement is keyed,
-- and an account that already exists is corrected rather than duplicated.
--
-- Run it whole, either way:
--   supabase db reset                 (applies the migrations, then this)
--   Supabase dashboard -> SQL editor  (paste and run)
--
-- It creates three sign-ins. Sign in with the USERNAME, not the email
-- address: the address stays on the profile so HR can reach the person,
-- and it is what Supabase Auth holds the password against, but the form
-- asks for the username.
--
--   siedel1          siedel.cabrales@proton.me    Siedel Cabrales
--                    systemadmin -> HR Administrator
--   siedel           siedeljeremy.cabrales@gmail.com
--                    Siedel Cabrales -> Employee
--   michael          michael@kamteam.ph           Michael
--                    systemadmin -> HR Administrator
--   faith            faith@kamteam.ph             Faith
--                    HRIS        -> HR Administrator
--
-- The role on the right is what role_permissions and every policy in
-- migration 0002 enforce; the label on the left is the job title it was
-- asked for under, kept in the account's app_metadata.
--
-- CHANGE THE PASSWORD BELOW before this holds real records. It is in the
-- repository, so anyone who can read the repository knows it.
-- =====================================================================

-- crypt() and gen_salt() come from pgcrypto, which Supabase installs into
-- the extensions schema; a local stack may have it in public.
set search_path = public, extensions, pg_catalog;

-- These sign-ins replace earlier seed addresses for the same people.
-- This account was seeded as Darlene Buates before it was renamed to
-- Faith. Her sign-in was keyed on the old address, so it is retired here
-- rather than left behind as a second account nobody uses. The profile
-- goes with it: profiles.id cascades from auth.users. Harmless to run on
-- a database that never had it.
delete from auth.users where email = 'darlene.buates@kamteam.ph';
delete from auth.users where email = 'siedel@kamteam.ph';

-- ------------------------------ accounts ------------------------------
-- Supabase Auth owns auth.users, and this writes to it directly so the
-- whole seed is one thing you can execute. `npm run seed:accounts` does
-- the same job through the Auth Admin API, which does not depend on
-- GoTrue's internal table shape — prefer it if this block ever fails
-- after a Supabase upgrade.

do $$
declare
  -- The starting password for all three accounts.
  seed_password constant text := 'Numbers20:20';
  account       record;
  existing_id   uuid;
  user_id       uuid;
begin
  for account in
    select * from (values
      ('siedel1', 'siedel.cabrales@proton.me',          'Siedel Cabrales', 'systemadmin', 'HR Administrator', null),
      ('siedel',  'siedeljeremy.cabrales@gmail.com',   'Siedel Cabrales', 'Employee',     'Employee',        'siedel.cabrales@kamteam.ph'),
      ('michael', 'michael@kamteam.ph',                  'Michael',         'systemadmin', 'HR Administrator', null),
      ('faith',   'faith@kamteam.ph',                    'Faith',           'HRIS',        'HR Administrator', null)
    ) as t(username, email, full_name, usertype, role, employee_email)
  loop
    select id into existing_id from auth.users u where u.email = account.email;

    if existing_id is null then
      user_id := gen_random_uuid();

      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password,
        email_confirmed_at, created_at, updated_at,
        raw_app_meta_data, raw_user_meta_data,
        confirmation_token, recovery_token, email_change_token_new, email_change
      ) values (
        '00000000-0000-0000-0000-000000000000', user_id, 'authenticated', 'authenticated',
        account.email, crypt(seed_password, gen_salt('bf')),
        now(), now(), now(),
        jsonb_build_object(
          'provider', 'email',
          'providers', jsonb_build_array('email'),
          'hris_role', account.role,
          'account_status', 'Active',
          'usertype', account.usertype,
          'username', account.username
        ),
        jsonb_build_object('full_name', account.full_name),
        '', '', '', ''
      );

      -- Without an identity row the email provider has nothing to match on
      -- and the sign-in fails even though the password is correct.
      insert into auth.identities (
        id, user_id, provider_id, identity_data, provider,
        last_sign_in_at, created_at, updated_at
      ) values (
        gen_random_uuid(), user_id, user_id::text,
        jsonb_build_object(
          'sub', user_id::text,
          'email', account.email,
          'email_verified', true,
          'phone_verified', false
        ),
        'email', now(), now(), now()
      );
    else
      user_id := existing_id;
      update auth.users u set
        encrypted_password = crypt(seed_password, gen_salt('bf')),
        email_confirmed_at = coalesce(u.email_confirmed_at, now()),
        raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
          'hris_role', account.role,
          'account_status', 'Active',
          'usertype', account.usertype,
          'username', account.username
        ),
        raw_user_meta_data = coalesce(u.raw_user_meta_data, '{}'::jsonb)
          || jsonb_build_object('full_name', account.full_name),
        updated_at = now()
      where u.id = user_id;

      -- The password changed, so sessions opened with the old one must go.
      delete from auth.refresh_tokens rt where rt.user_id = existing_id::text;
      update public.user_sessions set revoked_at = now()
       where user_sessions.user_id = existing_id and revoked_at is null;
    end if;

    -- A username already held by another account would fail the unique
    -- index, so it is released first: this seed owns these three names.
    update public.profiles p set username = left('old.' || p.id::text, 40)
     where p.username = account.username and p.id <> user_id;

    insert into public.profiles (id, username, email, full_name, role, employee_id, status, must_change_password, password_changed_at)
    values (
      user_id,
      account.username,
      account.email,
      account.full_name,
      case when account.employee_email is null then account.role::app_role else 'Viewer'::app_role end,
      null,
      'Active',
      false,
      now()
    )
    on conflict (id) do update set
      username = excluded.username,
      email = excluded.email,
      full_name = excluded.full_name,
      role = excluded.role,
      employee_id = excluded.employee_id,
      status = 'Active';
  end loop;
end $$;

-- Re-running the seed restores the seeded accounts and clears their failed
-- sign-in counters, so a stale lockout cannot prevent an account from being
-- used after provisioning. Successful login history is kept.
select public.reset_login_attempts('siedel1');
select public.reset_login_attempts('siedel');
select public.reset_login_attempts('michael');
select public.reset_login_attempts('faith');

insert into security_events (type, severity, actor_email, detail)
select 'accounts_seeded', 'medium', 'system',
       jsonb_build_object('accounts', count(*), 'source', 'supabase/seed.sql')
  from profiles where role in ('HR Administrator', 'HR Manager');

-- ------------------------------ records -------------------------------

insert into employees (id, employee_no, first_name, last_name, email, phone, department, position,
                       status, employee_category, hire_date, employment_type, salary_grade,
                       salary, leave_balance, emergency_contact, address, notes)
values
 ('11111111-1111-4111-8111-000000000001','EMP-1001','Michael','Reyes','michael.reyes@example.com','0917-555-0101','Operations','Operations Supervisor','Active','Regular','2024-02-12','Full Time','SG-12',42000,12,'Ana Reyes 0917-555-0190','Quezon City','Shift lead for the morning team.'),
 ('11111111-1111-4111-8111-000000000002','EMP-1002','Joanna','Cruz','joanna.cruz@example.com','0917-555-0102','Human Resources','HR Generalist','Active','Regular','2023-08-01','Full Time','SG-11',38000,15,'Luis Cruz 0917-555-0191','Pasig City',''),
 ('11111111-1111-4111-8111-000000000003','EMP-1003','Derek','Lim','derek.lim@example.com','0917-555-0103','IT','Support Engineer','Active','Team Leader','2022-05-16','Full Time','SG-14',55000,18,'Mia Lim 0917-555-0192','Makati City','Team leader, fixed monthly rate.'),
 ('11111111-1111-4111-8111-000000000004','EMP-1004','Sheila','Mendoza','sheila.mendoza@example.com','0917-555-0104','Sales','Sales Associate','Probationary','B-Trainee','2026-10-05','Probationary','SG-08',0,5,'Rico Mendoza 0917-555-0193','Taguig City','Under training allowance.'),
 ('11111111-1111-4111-8111-000000000005','EMP-1005','Paulo','Santiago','paulo.santiago@example.com','0917-555-0105','Customer Support','Support Associate','Active','P-Trainee','2026-09-14','Contractual','SG-09',0,5,'Rina Santiago 0917-555-0194','Mandaluyong City',''),
 ('11111111-1111-4111-8111-000000000006','EMP-1006','James','Lagatic','james.lagatic@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000007','EMP-1007','Charles','Reyes','charles.reyes@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000008','EMP-1008','Tristan','Meran Dapapac','tristan.meran.dapapac@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000009','EMP-1009','Sandy','Vergara','sandy.vergara@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000010','EMP-1010','Reniel','Esplana','reniel.esplana@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000011','EMP-1011','Azriel','Cantos Salazar','azriel.cantos.salazar@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000012','EMP-1012','Michael','Bolante','michael.bolante@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000013','EMP-1013','Darlene Faith','Fajardo Buates','darlene.faith.fajardo.buates@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000014','EMP-1014','Shaina Mae','Belista','shaina.mae.belista@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000015','EMP-1015','Rica Jane','Nimo','rica.jane.nimo@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000016','EMP-1016','Jasmin','Cordovilla','jasmin.cordovilla@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000017','EMP-1017','Siedel','Cabrales','siedel.cabrales@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','','')
on conflict (id) do nothing;

update public.profiles p
set employee_id = e.id,
    role = 'Employee'::app_role,
    status = 'Active'
from public.employees e
where p.username = 'siedel'
  and e.email = 'siedel.cabrales@kamteam.ph'
  and e.archived_at is null;

-- ------------------------ employee sign-ins ---------------------------
-- Every live employee gets their own account, as role Employee, linked to
-- their record: that link is what the self-service portal reads to decide
-- whose attendance, payslips and leave to show. The username is the local
-- part of the work address, numbered if two addresses collide, matching
-- what migration 0006 did for the accounts that came before.
--
-- An employee whose record is already linked to a profile is passed over
-- untouched, so a password someone has since chosen is never reset here.

do $$
declare
  seed_password constant text := 'Numbers20:20';
  employee      record;
  base          text;
  candidate     text;
  suffix        int;
  user_id       uuid;
begin
  for employee in
    select e.id, e.employee_no, e.first_name, e.last_name, e.email::text as email
      from public.employees e
     where e.archived_at is null
       and e.status = 'Active'
       and not exists (select 1 from public.profiles p where p.employee_id = e.id)
       and not exists (select 1 from auth.users u where u.email = e.email::text)
     order by e.employee_no
  loop
    base := lower(regexp_replace(split_part(employee.email, '@', 1), '[^A-Za-z0-9._-]', '', 'g'));
    if base !~ '^[a-z0-9]' then base := 'user' || base; end if;
    base := left(base, 40);
    while length(base) < 3 loop base := base || '0'; end loop;

    candidate := base;
    suffix := 1;
    while exists (select 1 from public.profiles p where p.username = candidate) loop
      suffix := suffix + 1;
      candidate := left(base, 38) || suffix::text;
    end loop;

    user_id := gen_random_uuid();

    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at,
      raw_app_meta_data, raw_user_meta_data,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', user_id, 'authenticated', 'authenticated',
      employee.email, crypt(seed_password, gen_salt('bf')),
      now(), now(), now(),
      jsonb_build_object(
        'provider', 'email',
        'providers', jsonb_build_array('email'),
        'hris_role', 'Employee',
        'account_status', 'Active',
        'usertype', 'Employee',
        'username', candidate
      ),
      jsonb_build_object('full_name', btrim(employee.first_name || ' ' || employee.last_name)),
      '', '', '', ''
    );

    -- Without an identity row the email provider has nothing to match on
    -- and the sign-in fails even though the password is correct.
    insert into auth.identities (
      id, user_id, provider_id, identity_data, provider,
      last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), user_id, user_id::text,
      jsonb_build_object(
        'sub', user_id::text,
        'email', employee.email,
        'email_verified', true,
        'phone_verified', false
      ),
      'email', now(), now(), now()
    );

    insert into public.profiles (id, username, email, full_name, role, employee_id, status, must_change_password, password_changed_at)
    values (
      user_id, candidate, employee.email,
      btrim(employee.first_name || ' ' || employee.last_name),
      'Employee'::app_role, employee.id, 'Active', false, now()
    )
    on conflict (employee_id) do nothing;

    -- A record that gained an account between the scan above and this insert
    -- keeps the one it has; the sign-in just made would then have no profile,
    -- and a sign-in without a profile authenticates into no role at all.
    if not found then
      delete from auth.users where id = user_id;
    end if;
  end loop;
end $$;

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

-- ------------------------------ summary -------------------------------

do $$
declare account_count int; employee_count int;
begin
  select count(*) into account_count from public.profiles;
  select count(*) into employee_count from public.employees where archived_at is null;
  raise notice 'Seed complete: % account(s), % employee record(s). Sign in at /login with a username.',
    account_count, employee_count;
end $$;
