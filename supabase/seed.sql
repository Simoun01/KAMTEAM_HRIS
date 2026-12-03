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
-- Employees EMP-1006 to EMP-1012 and EMP-1014 to EMP-1016 each get an
-- Employee sign-in under the address on their own record — the username
-- is that address up to the @, e.g. james.lagatic. Nobody else does.
-- Siedel Cabrales is EMP-1017, signing in as `siedel` above.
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

-- An earlier version of this seed gave every active employee a sign-in,
-- the demonstration records included. Only the employees named below
-- should have one; these are retired. Only Employee sign-ins are touched.
delete from auth.users u
 where u.raw_app_meta_data ->> 'usertype' = 'Employee'
   and lower(u.email) in (
     'michael.reyes@example.com', 'joanna.cruz@example.com', 'derek.lim@example.com',
     'sheila.mendoza@example.com', 'paulo.santiago@example.com',
     'darlene.faith.fajardo.buates@kamteam.ph');

-- The demonstration employees are not part of this organisation. They are
-- removed by the fixed ids this seed gave them, so a real record can never
-- match; their attendance, leave, payroll, onboarding, reviews and requests
-- go with them (on delete cascade). The two rows that would otherwise be
-- left pointing at nobody are removed by id as well.
delete from public.documents where id = '77777777-7777-4777-8777-000000000001';
delete from public.tasks     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
delete from public.employees where id in (
  '11111111-1111-4111-8111-000000000001', '11111111-1111-4111-8111-000000000002',
  '11111111-1111-4111-8111-000000000003', '11111111-1111-4111-8111-000000000004',
  '11111111-1111-4111-8111-000000000005');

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
 -- Exactly the people on the Employees screen, and no one else.
 ('11111111-1111-4111-8111-000000000006','EMP-1006','James','Lagatic','james.lagatic@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000007','EMP-1007','Charles','Reyes','charles.reyes@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000008','EMP-1008','Tristan','Meran Dapapac','tristan.meran.dapapac@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000009','EMP-1009','Sandy','Vergara','sandy.vergara@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000010','EMP-1010','Reniel','Esplana','reniel.esplana@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000011','EMP-1011','Azriel','Cantos Salazar','azriel.cantos.salazar@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
 ('11111111-1111-4111-8111-000000000012','EMP-1012','Michael','Bolante','michael.bolante@kamteam.ph','','Administration','','Active','Regular',current_date,'Full Time','',0,10,'','',''),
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
-- Each employee named below gets their own account, as role Employee,
-- linked to their record: that link is what the self-service portal reads
-- to decide whose attendance, payslips and leave to show.
--
-- The sign-in is the address registered on the record, and the username is
-- that address up to the @ — james.lagatic@kamteam.ph signs in as
-- james.lagatic. Only the HR administrators above sign in under names of
-- their own.
--
-- Nobody outside the list is given a sign-in. An employee whose record is
-- already linked to a profile is passed over untouched, so a password
-- someone has since chosen is never reset here.

do $$
declare
  seed_password constant text := 'Numbers20:20';
  portal_employees constant text[] := array[
    'EMP-1006', 'EMP-1007', 'EMP-1008', 'EMP-1009', 'EMP-1010',
    'EMP-1011', 'EMP-1012', 'EMP-1014', 'EMP-1015', 'EMP-1016'];
  employee      record;
  base          text;
  candidate     text;
  suffix        int;
  user_id       uuid;
begin
  for employee in
    select e.id, e.employee_no, e.first_name, e.last_name, e.email::text as email
      from public.employees e
     where e.employee_no = any (portal_employees)
       and e.archived_at is null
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

insert into applicants (id, name, email, phone, position, stage, source, interview_date, notes)
values
 ('44444444-4444-4444-8444-000000000001','Maria Santos','maria@example.com','0917-555-2201','HR Generalist','New Applicant','Job Board',null,'Strong HR background.'),
 ('44444444-4444-4444-8444-000000000002','Nicole Tan','nicole@example.com','0917-555-2202','IT Support Specialist','Screening','LinkedIn', current_date + 3,'Initial screen scheduled.'),
 ('44444444-4444-4444-8444-000000000003','Andre Garcia','andre@example.com','0917-555-2203','Sales Supervisor','Interview','Referral', current_date + 5,'Panel interview.'),
 ('44444444-4444-4444-8444-000000000004','Patricia Wong','patricia@example.com','0917-555-2204','Legal Assistant','Offered','Agency',null,'Offer sent.')
on conflict (id) do nothing;

insert into documents (id, title, employee_id, owner, category, status, expiry_date, filename)
values
 ('77777777-7777-4777-8777-000000000002','Company Code of Conduct', null,'Company','Policy','Active', current_date + 300,'')
on conflict (id) do nothing;

insert into announcements (id, title, message, audience, publish_date, status)
values
 ('99999999-9999-4999-8999-000000000001','Payroll Cutoff Reminder','Please verify overtime and leave adjustments before Saturday 12:00 AM payroll processing.','All Departments', current_date,'Published'),
 ('99999999-9999-4999-8999-000000000002','Annual Physical Examination','Schedules for the company physical examination will be posted next week.','All Departments', current_date,'Published')
on conflict (id) do nothing;

insert into tasks (id, title, employee_id, assigned_to, priority, due_date, status, notes)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-000000000001','Review pending leave requests', null,'HR Administrator','Urgent', current_date + 1,'In Progress','Check all open requests.'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-000000000002','Prepare payroll handoff report', null,'Payroll Coordinator','High', current_date + 2,'Not Started','Coordinate with Finance.')
on conflict (id) do nothing;

-- ------------------------- sample night shift --------------------------
-- Two sample weeks for everyone on the books: five night shifts each,
-- 21:00 to 05:00, Monday evening through to Saturday morning. Eight hours
-- a night, so 40 on-site hours a week and no overtime.
--
-- Needs app.payroll_settings(): if this stops with "function
-- app.payroll_settings() does not exist", run migration
-- 20261203000200_payroll_settings_repair.sql first.
--
-- The weeks are the one in progress and the one before it. Shifts later
-- in the current week are dated ahead of today, as planned shifts; and
-- because that week already has its rows, Generate payroll and the
-- automatic run pass over it for these people. Each shift is recorded on
-- the day it starts (Monday to Friday); the attendance trigger reads the
-- 05:00 clock-out as the next morning.
--
-- The payroll rows are added directly, as Draft, with the same 40 hours
-- the attendance shows. Amounts are left to the payroll trigger, from the
-- rules in force. Anyone who already has a row for that period, or a
-- shift on one of those days, is left alone, so running this twice adds
-- nothing.

with sample_week as (
  select week.period_start, week.period_end, week.label,
         -- The Monday inside the period, whichever day the week ends on.
         week.period_start
           + ((8 - extract(isodow from week.period_start)::int) % 7) as monday
    from public.payroll_period_for(current_date, 'weekly') this_week
   cross join lateral (
     select * from public.payroll_period_for(this_week.period_start - 1, 'weekly')
     union all
     select this_week.period_start, this_week.period_end, this_week.label
   ) week
)
-- The hours are given as well as the times: the attendance trigger
-- (20261202000600_attendance_hours) works out the same eight, and where it is missing the
-- row still carries them rather than defaulting to zero.
insert into attendance (employee_id, work_date, clock_in, clock_out, total_hours, overtime_hours,
                        status, work_state, shift, notes)
select e.id, w.monday + night, '21:00', '05:00', 8, 0,
       'Present', 'Work On Site', 'Night Shift', 'Sample night shift.'
  from public.employees e
 cross join sample_week w
 cross join generate_series(0, 4) as night
 where e.archived_at is null
   and e.status in ('Active','Probationary','On Leave','Contractual','Intern')
on conflict do nothing;

with sample_week as (
  select week.period_start, week.period_end, week.label,
         -- The Monday inside the period, whichever day the week ends on.
         week.period_start
           + ((8 - extract(isodow from week.period_start)::int) % 7) as monday
    from public.payroll_period_for(current_date, 'weekly') this_week
   cross join lateral (
     select * from public.payroll_period_for(this_week.period_start - 1, 'weekly')
     union all
     select this_week.period_start, this_week.period_end, this_week.label
   ) week
)
insert into payroll (employee_id, period, week_start, week_end, employee_category, pay_frequency,
                     wfh_hours_per_week, onsite_hours_per_week, overtime_hours,
                     trainee_paid_days, manual_fixed_amount, status, notes)
select e.id, w.label, w.period_start, w.period_end, e.employee_category, e.pay_frequency,
       0, 40, 0, 5, 0, 'Draft', 'Sample: night shift 21:00-05:00, Monday evening to Saturday morning.'
  from public.employees e
 cross join sample_week w
 where e.archived_at is null
   and e.status in ('Active','Probationary','On Leave','Contractual','Intern')
on conflict do nothing;

-- ------------------------------ summary -------------------------------

do $$
declare account_count int; employee_count int;
begin
  select count(*) into account_count from public.profiles;
  select count(*) into employee_count from public.employees where archived_at is null;
  raise notice 'Seed complete: % account(s), % employee record(s). Sign in at /login with a username.',
    account_count, employee_count;
end $$;
