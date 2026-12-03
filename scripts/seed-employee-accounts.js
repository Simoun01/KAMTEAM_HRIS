#!/usr/bin/env node
'use strict';
/**
 * Gives employees their own sign-in.
 *
 *   npm run seed:employees                 the employees listed in PORTAL_EMPLOYEES
 *   npm run seed:employees -- EMP-1006 …   only the ones named
 *
 * An employee record and an account are two different things: the record is
 * what HR keeps, the account is what the person signs in with. This creates
 * the second for each of the first, as role Employee, linked to the record —
 * which is what the self-service portal reads to decide whose attendance,
 * payslips and leave it shows.
 *
 * The sign-in is the address registered on the employee record, and the
 * username is that address up to the @: james.lagatic@kamteam.ph signs in
 * as james.lagatic. Only HR administrators (scripts/seed-accounts.js) sign
 * in under names of their own.
 *
 * It is safe to re-run. An employee who already has an account is left
 * exactly as they are, password included, and reported as already done;
 * nothing here can quietly reset a password someone has since chosen.
 *
 * Arguments may be employee numbers (EMP-1006) or work email addresses.
 *
 * Override the starting password for a real deployment:
 *   SEED_PASSWORD='…' npm run seed:employees
 *
 * Flags:
 *   --force-change   require each account to choose a new password at first
 *                    sign-in (recommended once these leave a test system)
 *   --dry-run        print what would happen and change nothing
 */
const { adminClient } = require('../src/lib/supabase');

/**
 * Who gets a portal sign-in. Kept in step with the list in supabase/seed.sql:
 * the people on the Employees screen, and nobody else. Siedel Cabrales
 * (EMP-1017) is not here: scripts/seed-accounts.js already provides the
 * `siedel` sign-in, linked to that record.
 */
const PORTAL_EMPLOYEES = [
  'EMP-1006', 'EMP-1007', 'EMP-1008', 'EMP-1009', 'EMP-1010',
  'EMP-1011', 'EMP-1012', 'EMP-1014', 'EMP-1015', 'EMP-1016'
];

const PASSWORD = process.env.SEED_PASSWORD || 'Numbers20:20';
const FLAGS = new Set(process.argv.slice(2).filter(argument => argument.startsWith('--')));
const NAMED = process.argv.slice(2)
  .filter(argument => !argument.startsWith('--'))
  .map(argument => argument.trim().toLowerCase());
const TARGETS = NAMED.length ? NAMED : PORTAL_EMPLOYEES.map(number => number.toLowerCase());

const forceChange = FLAGS.has('--force-change');
const dryRun = FLAGS.has('--dry-run');

const admin = adminClient();

/**
 * profiles.username is checked against ^[a-z0-9][a-z0-9._-]{2,39}$ and is
 * unique, so the local part of the work address is cleaned to that shape and
 * numbered if it is already spoken for. `taken` carries the names handed out
 * earlier in this same run, which are not in the database yet.
 */
function usernameFor(email, taken) {
  let base = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!/^[a-z0-9]/.test(base)) base = `user${base}`;
  base = base.slice(0, 40);
  while (base.length < 3) base += '0';

  let candidate = base;
  let suffix = 1;
  while (taken.has(candidate)) {
    suffix += 1;
    candidate = `${base.slice(0, 38)}${suffix}`;
  }
  return candidate;
}

/** supabase-js has no lookup by email, so page through until it turns up. */
async function findAuthUser(email) {
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list accounts: ${error.message}`);
    const match = (data?.users || []).find(user => String(user.email).toLowerCase() === email);
    if (match) return match;
    if (!data?.users?.length || data.users.length < 200) return null;
  }
  return null;
}

async function provision(employee, username) {
  const email = String(employee.email).toLowerCase();
  const fullName = `${employee.first_name} ${employee.last_name}`.trim();
  const metadata = {
    hris_role: 'Employee',
    account_status: 'Active',
    usertype: 'Employee',
    username,
    provisioned_by: 'scripts/seed-employee-accounts.js'
  };

  // An address may already have a sign-in without a profile pointing at this
  // record — a half-finished earlier attempt. Adopt it rather than failing on
  // the duplicate, and leave its password alone.
  const existing = await findAuthUser(email);
  let userId;
  let action;

  if (existing) {
    userId = existing.id;
    const { error } = await admin.auth.admin.updateUserById(userId, {
      email_confirm: true,
      app_metadata: metadata,
      user_metadata: { full_name: fullName }
    });
    if (error) throw new Error(`Could not update the sign-in for ${email}: ${error.message}`);
    action = 'adopted';
  } else {
    // email_confirm: the organisation is provisioning this, not the person
    // signing up, so there is no address to confirm.
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: metadata,
      user_metadata: { full_name: fullName }
    });
    if (error) throw new Error(`Could not create the sign-in for ${email}: ${error.message}`);
    userId = data.user.id;
    action = 'created';
  }

  const profile = {
    id: userId,
    username,
    email,
    full_name: fullName,
    role: 'Employee',
    status: 'Active',
    employee_id: employee.id,
    must_change_password: forceChange,
    password_changed_at: forceChange ? null : new Date().toISOString()
  };

  const { error: profileError } = await admin.from('profiles').upsert(profile, { onConflict: 'id' });
  if (profileError) {
    // Never leave a sign-in without a profile: it would authenticate and then
    // have no role, and no employee record, at all.
    if (action === 'created') await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw new Error(`Could not write the profile for ${email}: ${profileError.message}`);
  }

  await admin.rpc('record_security_event', {
    p_type: 'account_seeded',
    p_severity: 'medium',
    p_actor_email: email,
    p_detail: { role: 'Employee', usertype: 'Employee', action, source: 'scripts/seed-employee-accounts.js' }
  }).catch(() => {});

  return { action, username, id: userId };
}

async function main() {
  const { data: employees, error } = await admin
    .from('employees')
    .select('id, employee_no, first_name, last_name, email, status')
    .is('archived_at', null)
    .order('employee_no');
  if (error) throw new Error(`Could not read the employee list: ${error.message}`);

  const chosen = employees.filter(employee =>
    TARGETS.includes(employee.employee_no.toLowerCase()) ||
    TARGETS.includes(String(employee.email).toLowerCase()));

  const missed = TARGETS.filter(target => !chosen.some(employee =>
    employee.employee_no.toLowerCase() === target || String(employee.email).toLowerCase() === target));
  for (const target of missed) console.log(`  SKIPPED  ${target} — no live employee record matches`);

  const { data: profiles, error: profileError } = await admin
    .from('profiles')
    .select('username, employee_id');
  if (profileError) throw new Error(`Could not read the existing accounts: ${profileError.message}`);

  const linked = new Set(profiles.map(profile => profile.employee_id).filter(Boolean));
  const taken = new Set(profiles.map(profile => String(profile.username).toLowerCase()));

  const pending = chosen.filter(employee => !linked.has(employee.id));
  const already = chosen.length - pending.length;

  console.log(`\n${chosen.length} employee(s) in scope — ${already} already have access, ${pending.length} to provision${dryRun ? ' (dry run — nothing will change)' : ''}`);

  const failed = [];
  for (const employee of pending) {
    const username = usernameFor(employee.email, taken);
    taken.add(username);
    const name = `${employee.first_name} ${employee.last_name}`.trim();

    if (dryRun) {
      console.log(`\n  would add  ${username.padEnd(28)} ${employee.employee_no}  ${name}`);
      continue;
    }

    try {
      const result = await provision(employee, username);
      console.log(`\n  ${result.action.padEnd(8)} ${username.padEnd(28)} ${employee.employee_no}  ${name}`);
    } catch (problem) {
      failed.push(employee);
      console.log(`\n  FAILED   ${employee.email}`);
      console.log(`           ${problem.message}`);
    }
  }

  if (!dryRun && pending.length && !failed.length) {
    console.log('\n  Each person signs in at /login with the username above and the');
    console.log('  starting password, not with their email address.');
    if (forceChange) console.log('  Each must choose a new password at first sign-in.');
  }
  if (failed.length) {
    console.error(`\n${failed.length} account(s) could not be created.\n`);
    process.exit(1);
  }
  console.log('');
}

main().catch(problem => {
  console.error('\nProvisioning failed:', problem.message);
  console.error('Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env, and that the migrations have been applied.\n');
  process.exit(1);
});
