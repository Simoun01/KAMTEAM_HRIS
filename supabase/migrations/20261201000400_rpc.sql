-- =====================================================================
-- 0004  Callable operations (RPC)
-- =====================================================================
-- Anything that has to be all-or-nothing, or that an employee may do to
-- their own record but not by writing the table directly, lives here.
-- Every function re-checks the caller; SECURITY DEFINER is never a way in.
-- ---------------------------------------------------------------------

create or replace function app.ph_today()
returns date language sql stable as $$ select (now() at time zone 'Asia/Manila')::date $$;

create or replace function app.ph_time()
returns text language sql stable as $$ select to_char(now() at time zone 'Asia/Manila', 'HH24:MI') $$;

-- Resolves the calling employee, or raises. Used by every portal function.
create or replace function app.require_employee()
returns public.employees
language plpgsql stable security definer set search_path = '' as $$
declare e public.employees; p public.profiles;
begin
  select * into p from public.profiles where id = auth.uid();
  if not found or p.status <> 'Active' then
    raise exception 'Account is not active' using errcode = '42501';
  end if;
  if p.role <> 'Employee' then
    raise exception 'Employee account required' using errcode = '42501';
  end if;
  select * into e from public.employees
   where id = p.employee_id
     and archived_at is null
     and status not in ('Resigned','Terminated');
  if not found then
    raise exception 'Employee access disabled or not linked' using errcode = '42501';
  end if;
  return e;
end;
$$;

create or replace function app.require(p_module text, p_action text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.can(p_module, p_action) then
    raise exception 'Permission denied for % on %', p_action, p_module using errcode = '42501';
  end if;
end;
$$;

-- ------------------- employee self-service: attendance ---------------

create or replace function public.portal_clock_in(p_work_state work_state)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.employees; today date := app.ph_today(); rec public.attendance;
begin
  e := app.require_employee();
  if exists (select 1 from public.attendance a
              where a.employee_id = e.id and a.work_date = today and a.archived_at is null) then
    raise exception 'Attendance already recorded for today; request a correction if necessary'
      using errcode = '23505';
  end if;
  insert into public.attendance (employee_id, work_date, clock_in, status, work_state, portal_clock_at)
  values (e.id, today, app.ph_time(), 'Present', p_work_state, now())
  returning * into rec;
  perform app.write_audit('PORTAL_CLOCK_IN','attendance', rec.id::text, e.employee_no);
  return to_jsonb(rec);
end;
$$;

create or replace function public.portal_clock_out()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.employees; rec public.attendance; worked numeric;
begin
  e := app.require_employee();
  select * into rec from public.attendance
   where employee_id = e.id and archived_at is null
     and portal_clock_at is not null and coalesce(clock_out,'') = ''
   order by portal_clock_at desc limit 1;
  if not found then
    raise exception 'No open clock-in' using errcode = '22023';
  end if;
  worked := extract(epoch from (now() - rec.portal_clock_at)) / 3600;
  if worked < 0 or worked > 24 then
    raise exception 'Shift duration requires HR correction' using errcode = '22023';
  end if;
  update public.attendance
     set clock_out = app.ph_time(),
         total_hours = round(worked, 2),
         portal_clock_out_at = now()
   where id = rec.id
  returning * into rec;
  perform app.write_audit('PORTAL_CLOCK_OUT','attendance', rec.id::text, e.employee_no);
  return to_jsonb(rec);
end;
$$;

-- ---------------------- employee self-service: leave ------------------

create or replace function public.portal_request_leave(
  p_type text, p_start date, p_end date, p_reason text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  e public.employees; rec public.leave_requests;
  n_days numeric; pending numeric; allowed text[];
begin
  e := app.require_employee();
  select coalesce(array_agg(value::text), array[]::text[]) into allowed
    from public.app_settings s, jsonb_array_elements_text(s.value) as value
   where s.key = 'leave_types';
  if array_length(allowed,1) is null then
    allowed := array['Vacation Leave','Sick Leave','Emergency Leave','Maternity Leave','Paternity Leave','Unpaid Leave'];
  end if;
  if not (p_type = any(allowed)) then
    raise exception 'Unknown leave type' using errcode = '22023';
  end if;
  if p_start < app.ph_today() or p_end < p_start then
    raise exception 'Leave dates must start today or later and end on or after the start date'
      using errcode = '22023';
  end if;
  n_days := (p_end - p_start) + 1;
  if exists (select 1 from public.leave_requests l
              where l.employee_id = e.id and l.archived_at is null
                and l.status in ('Pending','Approved')
                and l.start_date <= p_end and l.end_date >= p_start) then
    raise exception 'Overlapping leave request' using errcode = '23505';
  end if;
  if p_type <> 'Unpaid Leave' then
    select coalesce(sum(days),0) into pending from public.leave_requests l
     where l.employee_id = e.id and l.status = 'Pending'
       and l.archived_at is null and l.type <> 'Unpaid Leave';
    if n_days + pending > e.leave_balance then
      raise exception 'Insufficient leave balance' using errcode = '22023';
    end if;
  end if;
  insert into public.leave_requests (employee_id, type, start_date, end_date, days, reason, status, portal_submitted)
  values (e.id, p_type, p_start, p_end, n_days, left(coalesce(p_reason,''), 2000), 'Pending', true)
  returning * into rec;
  perform app.write_audit('PORTAL_LEAVE_REQUEST','leave', rec.id::text, e.employee_no);
  return to_jsonb(rec);
end;
$$;

-- -------------------- employee self-service: other --------------------

create or replace function public.portal_submit_request(p_type request_type, p_details text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.employees; rec public.portal_requests;
begin
  e := app.require_employee();
  if coalesce(btrim(p_details),'') = '' then
    raise exception 'Request details are required' using errcode = '22023';
  end if;
  insert into public.portal_requests (employee_id, type, details)
  values (e.id, p_type, left(btrim(p_details), 2000))
  returning * into rec;
  perform app.write_audit('PORTAL_REQUEST','portal_requests', rec.id::text, p_type::text);
  return to_jsonb(rec);
end;
$$;

create or replace function public.portal_task_review(p_task uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.employees; rec public.tasks;
begin
  e := app.require_employee();
  update public.tasks set status = 'Review'
   where id = p_task and employee_id = e.id and archived_at is null
     and status in ('Not Started','In Progress')
  returning * into rec;
  if not found then
    raise exception 'Task unavailable' using errcode = '22023';
  end if;
  perform app.write_audit('PORTAL_TASK_REVIEW','tasks', rec.id::text, rec.title);
  return to_jsonb(rec);
end;
$$;

-- ------------------------- HR: leave decision -------------------------
-- Approving paid leave and charging the balance happen in one statement,
-- so a balance can never be spent twice by two concurrent approvals.

create or replace function public.decide_leave(
  p_leave uuid, p_status leave_status, p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rec public.leave_requests; e public.employees; charge numeric := 0;
begin
  perform app.require('leave','write');
  if p_status not in ('Approved','Rejected','Cancelled') then
    raise exception 'Decision must be Approved, Rejected or Cancelled' using errcode = '22023';
  end if;

  select * into rec from public.leave_requests where id = p_leave for update;
  if not found or rec.archived_at is not null then
    raise exception 'Leave request not found' using errcode = 'P0002';
  end if;
  if rec.status <> 'Pending' then
    raise exception 'Leave request already decided' using errcode = '23505';
  end if;

  select * into e from public.employees where id = rec.employee_id for update;
  if not found or e.archived_at is not null or e.status in ('Resigned','Terminated') then
    raise exception 'Employee is not active' using errcode = '22023';
  end if;

  if p_status = 'Approved' and rec.type <> 'Unpaid Leave' then
    if e.leave_balance < rec.days then
      raise exception 'Insufficient leave balance' using errcode = '22023';
    end if;
    charge := rec.days;
    update public.employees set leave_balance = leave_balance - charge where id = e.id;
  end if;

  update public.leave_requests
     set status = p_status, decided_by = auth.uid(), decided_at = now(),
         balance_charged = charge,
         reason = case when coalesce(btrim(p_note),'') = '' then reason
                       else reason || E'\n[HR] ' || left(btrim(p_note), 500) end
   where id = rec.id
  returning * into rec;

  perform app.write_audit('LEAVE_' || upper(p_status::text), 'leave', rec.id::text,
                          e.employee_no || ' ' || rec.type || ' ' || rec.days || 'd');
  return to_jsonb(rec);
end;
$$;

-- ------------------------ HR: payslip release -------------------------

create or replace function public.release_payslip(p_payroll uuid, p_release boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rec public.payroll;
begin
  perform app.require('payroll','write');
  select * into rec from public.payroll where id = p_payroll for update;
  if not found or rec.archived_at is not null then
    raise exception 'Payroll row not found' using errcode = 'P0002';
  end if;
  if p_release and rec.status not in ('Ready','Sent to Finance','Paid') then
    raise exception 'Payroll must be Ready, Sent to Finance or Paid before release'
      using errcode = '23505';
  end if;
  update public.payroll
     set portal_released = p_release,
         portal_release_key = null,        -- restamped by the payroll trigger
         released_by = case when p_release then auth.uid() else null end,
         released_at = case when p_release then now() else null end
   where id = rec.id
  returning * into rec;
  perform app.write_audit(case when p_release then 'PAYSLIP_RELEASE' else 'PAYSLIP_WITHDRAW' end,
                          'payroll', rec.id::text, rec.period);
  return to_jsonb(rec);
end;
$$;

-- --------------------- archive / restore / purge ----------------------
-- The desktop edition offered archive, restore, permanent delete and
-- module reset. Same operations, with a permission check and an audit
-- entry on each, and purge limited to the HR Administrator.

create or replace function app.module_table(p_module text)
returns text language sql immutable as $$
  select case p_module
    when 'employees'   then 'employees'
    when 'attendance'  then 'attendance'
    when 'leave'       then 'leave_requests'
    when 'applicants'  then 'applicants'
    when 'onboarding'  then 'onboarding'
    when 'payroll'     then 'payroll'
    when 'documents'   then 'documents'
    when 'performance' then 'performance_reviews'
    when 'announcements' then 'announcements'
    when 'tasks'       then 'tasks'
    when 'attendance_weekly_summaries' then 'attendance_weekly_summaries'
    when 'payroll_weekly_summaries'    then 'payroll_weekly_summaries'
  end;
$$;

create or replace function public.set_archived(p_module text, p_id uuid, p_archived boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare tbl text := app.module_table(p_module); affected int;
begin
  if tbl is null then raise exception 'Unknown module %', p_module using errcode = '22023'; end if;
  perform app.require(p_module, 'write');
  execute format('update public.%I set archived_at = %s where id = $1', tbl,
                 case when p_archived then 'now()' else 'null' end)
    using p_id;
  get diagnostics affected = row_count;
  if affected = 0 then raise exception 'Record not found' using errcode = 'P0002'; end if;
  perform app.write_audit(case when p_archived then 'ARCHIVE' else 'RESTORE' end || '_' || upper(p_module),
                          p_module, p_id::text);
  return jsonb_build_object('ok', true, 'module', p_module, 'id', p_id, 'archived', p_archived);
end;
$$;

create or replace function public.purge_record(p_module text, p_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare tbl text := app.module_table(p_module); affected int;
begin
  if tbl is null then raise exception 'Unknown module %', p_module using errcode = '22023'; end if;
  perform app.require(p_module, 'delete');
  execute format('delete from public.%I where id = $1', tbl) using p_id;
  get diagnostics affected = row_count;
  if affected = 0 then raise exception 'Record not found' using errcode = 'P0002'; end if;
  perform app.write_audit('PERMANENT_DELETE_' || upper(p_module), p_module, p_id::text,
                          'permanent deletion');
  return jsonb_build_object('ok', true, 'module', p_module, 'id', p_id);
end;
$$;

create or replace function public.reset_module(p_module text, p_confirm text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare tbl text := app.module_table(p_module); removed int;
begin
  if tbl is null then raise exception 'Unknown module %', p_module using errcode = '22023'; end if;
  if not app.is_hr_admin() then
    raise exception 'Only the HR Administrator may reset a module' using errcode = '42501';
  end if;
  -- Typing the module name is the confirmation; nothing resets by accident.
  if p_confirm is distinct from p_module then
    raise exception 'Confirmation does not match the module name' using errcode = '22023';
  end if;
  execute format('delete from public.%I', tbl);
  get diagnostics removed = row_count;
  perform app.write_audit('RESET_' || upper(p_module), p_module, null, removed || ' records removed');
  return jsonb_build_object('ok', true, 'module', p_module, 'removed', removed);
end;
$$;

-- ------------------------- security operations ------------------------

create or replace function public.resolve_security_event(p_event bigint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rec public.security_events;
begin
  perform app.require('security','write');
  update public.security_events set resolved_at = now(), resolved_by = auth.uid()
   where id = p_event and resolved_at is null
  returning * into rec;
  if not found then raise exception 'Event not found or already resolved' using errcode = 'P0002'; end if;
  perform app.write_audit('SECURITY_EVENT_RESOLVED','security', rec.id::text, rec.type);
  return to_jsonb(rec);
end;
$$;

-- Called by the web server with the service-role key, before and after a
-- sign-in attempt. Not reachable with a user token.
create or replace function public.login_guard(p_identifier citext, p_ip inet)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  policy        jsonb;
  max_failed    int;
  window_mins   int;
  window_start  timestamptz;
  by_identity   int;
  by_ip         int;
  last_fail     timestamptz;
begin
  -- The thresholds live in app_settings so the policy is configurable and
  -- the server and the database cannot drift apart.
  select value into policy from public.app_settings where key = 'security';
  max_failed  := coalesce((policy ->> 'max_failed_logins')::int, 5);
  window_mins := coalesce((policy ->> 'login_window_minutes')::int, 15);
  window_start := now() - make_interval(mins => window_mins);

  select count(*), max(attempted_at) into by_identity, last_fail
    from public.login_attempts
   where lower(identifier::text) = lower(p_identifier::text)
     and not succeeded and attempted_at > window_start;
  select count(*) into by_ip
    from public.login_attempts
   where p_ip is not null and ip_address = p_ip
     and not succeeded and attempted_at > window_start;

  if by_identity >= max_failed or by_ip >= max_failed * 4 then
    return jsonb_build_object(
      'allowed', false,
      'reason', case when by_identity >= max_failed then 'account_locked' else 'ip_throttled' end,
      'retry_after_seconds',
        greatest(1, ceil(extract(epoch from (last_fail + make_interval(mins => window_mins) - now()))))::int,
      'failures', by_identity);
  end if;
  return jsonb_build_object('allowed', true, 'failures', by_identity, 'allowance', max_failed);
end;
$$;

create or replace function public.record_login_attempt(
  p_identifier citext, p_ip inet, p_success boolean, p_user_agent text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  policy      jsonb;
  max_failed  int;
  window_mins int;
  recent      int;
begin
  insert into public.login_attempts (identifier, ip_address, succeeded, user_agent)
  values (p_identifier, p_ip, p_success, left(coalesce(p_user_agent, ''), 400));

  if p_success then
    update public.profiles set last_login_at = now(), last_login_ip = p_ip
     where lower(email::text) = lower(p_identifier::text);
    return;
  end if;

  select value into policy from public.app_settings where key = 'security';
  max_failed  := coalesce((policy ->> 'max_failed_logins')::int, 5);
  window_mins := coalesce((policy ->> 'login_window_minutes')::int, 15);

  select count(*) into recent from public.login_attempts
   where lower(identifier::text) = lower(p_identifier::text)
     and not succeeded
     and attempted_at > now() - make_interval(mins => window_mins);

  -- Raise a finding the moment the account crosses the threshold, not on
  -- every attempt after it.
  if recent = max_failed then
    insert into public.security_events (type, severity, actor_email, ip_address, detail)
    values ('login_lockout', 'high', p_identifier::text, p_ip,
            jsonb_build_object('failures', recent, 'window_minutes', window_mins));
  end if;
end;
$$;

create or replace function public.record_security_event(
  p_type text, p_severity severity_level default 'info', p_actor_email text default null,
  p_ip inet default null, p_user_agent text default null, p_detail jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.security_events (type, severity, actor_email, ip_address, user_agent, detail)
  values (p_type, p_severity, p_actor_email, p_ip, left(coalesce(p_user_agent,''), 400), coalesce(p_detail,'{}'::jsonb));
end;
$$;

-- --------------------------- grants -----------------------------------
-- Signed-in users may call the self-service and HR operations; the
-- server-only helpers are reachable with the service-role key alone.

revoke all on function
  public.portal_clock_in(work_state), public.portal_clock_out(),
  public.portal_request_leave(text,date,date,text),
  public.portal_submit_request(request_type,text), public.portal_task_review(uuid),
  public.decide_leave(uuid,leave_status,text), public.release_payslip(uuid,boolean),
  public.set_archived(text,uuid,boolean), public.purge_record(text,uuid),
  public.reset_module(text,text), public.resolve_security_event(bigint),
  public.login_guard(citext,inet), public.record_login_attempt(citext,inet,boolean,text),
  public.record_security_event(text,severity_level,text,inet,text,jsonb)
from public, anon, authenticated;

grant execute on function
  public.portal_clock_in(work_state), public.portal_clock_out(),
  public.portal_request_leave(text,date,date,text),
  public.portal_submit_request(request_type,text), public.portal_task_review(uuid),
  public.decide_leave(uuid,leave_status,text), public.release_payslip(uuid,boolean),
  public.set_archived(text,uuid,boolean), public.purge_record(text,uuid),
  public.reset_module(text,text), public.resolve_security_event(bigint)
to authenticated;

grant execute on function
  public.login_guard(citext,inet), public.record_login_attempt(citext,inet,boolean,text),
  public.record_security_event(text,severity_level,text,inet,text,jsonb)
to service_role;
