-- Failed sign-in counters: clearing them by hand, and clearing them on a
-- successful sign-in.
--
-- The lockout is checked BEFORE the password is, so once an account is
-- locked every attempt is refused with the same message whether the
-- password is right or wrong. That is correct — it is what makes the
-- throttle worth having — but it leaves two rough edges this migration
-- smooths:
--
--   1. An administrator had no way to let someone back in early. A locked
--      account simply had to wait out the window.
--   2. Proving you know the password did not retire the failures that came
--      before it. Four mistypes, a successful sign-in, then two more
--      mistypes tomorrow would lock the account on the sixth attempt even
--      though the fifth had succeeded.
--
-- Examples, in the SQL editor:
--   select public.reset_login_attempts('faith');            -- username
--   select public.reset_login_attempts('faith@kamteam.ph'); -- or address
--   select public.reset_login_attempts(null, '203.0.113.10');
--   select public.reset_login_attempts();                   -- everyone

create or replace function public.reset_login_attempts(
  p_identifier text default null,
  p_ip inet default null
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  -- The server keys the throttle on the account's email address when the
  -- username is known and on 'username:<name>' when it is not, so an
  -- administrator typing either one has to clear both spellings.
  delete from public.login_attempts a
   where not a.succeeded
     and (p_identifier is null
          or lower(a.identifier::text) = lower(p_identifier)
          or lower(a.identifier::text) = lower('username:' || p_identifier)
          or exists (
               select 1 from public.profiles pr
                where (lower(pr.email::text) = lower(p_identifier)
                       or lower(pr.username::text) = lower(p_identifier))
                  and (lower(a.identifier::text) = lower(pr.email::text)
                       or lower(a.identifier::text) = lower('username:' || pr.username::text))
             ))
     and (p_ip is null or a.ip_address = p_ip);

  get diagnostics removed = row_count;

  insert into public.security_events (type, severity, actor_email, detail)
  values ('login_attempts_reset', 'medium', 'system',
          jsonb_build_object('identifier', p_identifier, 'ip_address', p_ip::text,
                             'removed_attempts', removed,
                             'source', 'public.reset_login_attempts'));

  return removed;
end;
$$;

-- Nobody signed in may call it: an account that can clear its own lockout
-- has no lockout. It is for the service role and the SQL editor only.
revoke execute on function public.reset_login_attempts(text, inet) from public, anon, authenticated;
grant  execute on function public.reset_login_attempts(text, inet) to service_role;

-- An earlier draft of this file took citext; drop it so two overloads do
-- not sit side by side and leave the call ambiguous.
drop function if exists public.reset_login_attempts(citext, inet);


-- A successful sign-in now retires the failures that came before it, so the
-- count always means 'failures since the last time this account proved it
-- knew the password' rather than 'failures in the last fifteen minutes,
-- whatever happened in between'.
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

    delete from public.login_attempts a
     where not a.succeeded
       and lower(a.identifier::text) = lower(p_identifier::text);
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
