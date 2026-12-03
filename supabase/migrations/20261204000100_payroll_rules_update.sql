-- =====================================================================
-- Editing a compensation rate version
--
-- Versions could be added and deleted but never changed: there was no
-- update policy, so a mistyped rate meant deleting the version and saving
-- it again, and saving a second version on the same date (an upsert,
-- which updates on conflict) was refused outright. Whoever may write the
-- compensation rules may now also correct a version in place. The audit
-- trigger records the old and new values of every change.
-- =====================================================================

drop policy if exists payroll_rules_update on payroll_rule_versions;
create policy payroll_rules_update on payroll_rule_versions
  for update to authenticated
  using (app.can('payroll_rules','write'))
  with check (app.can('payroll_rules','write'));
