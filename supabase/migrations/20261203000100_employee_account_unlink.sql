-- =====================================================================
-- 0012  Deleting an employee who has a portal account
--
-- profiles.employee_id is `on delete set null`, and an Employee account
-- must point at an employee record (profiles_employee_link_ck). Deleting a
-- record that someone signs in against therefore failed outright:
--
--   new row for relation "profiles" violates check constraint
--   "profiles_employee_link_ck"
--
-- The account is not deleted with the record — it is a sign-in, and its
-- history in the trail and the session log is worth keeping. It is closed
-- instead: disabled, its sessions ended, and taken off the Employee role,
-- since there is no longer an employee for it to be. An administrator can
-- delete it, or relink it, from the Accounts screen.
-- =====================================================================

create or replace function app.close_accounts_of_deleted_employee()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.user_sessions s
     set revoked_at = now()
   where s.revoked_at is null
     and s.user_id in (select p.id from public.profiles p where p.employee_id = old.id);

  update public.profiles p
     set employee_id = null,
         role   = case when p.role = 'Employee' then 'Viewer'::public.app_role else p.role end,
         status = case when p.role = 'Employee' then 'Disabled'::public.account_status else p.status end,
         updated_at = now()
   where p.employee_id = old.id;

  return old;
end;
$$;

revoke all on function app.close_accounts_of_deleted_employee() from public, anon, authenticated;

drop trigger if exists employees_close_accounts on public.employees;
create trigger employees_close_accounts
  before delete on public.employees
  for each row execute function app.close_accounts_of_deleted_employee();
