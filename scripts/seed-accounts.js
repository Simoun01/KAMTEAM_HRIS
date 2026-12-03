#!/usr/bin/env node
'use strict';
/**
 * Seeds the working accounts.
 *
 *   npm run seed:accounts
 *
 * Passwords belong to Supabase Auth, which hashes them with bcrypt, so no SQL
 * file can create a login that actually works — `supabase/seed.sql` seeds
 * records, this seeds people. It is safe to re-run: an account that already
 * exists has its password, name and role corrected rather than duplicated,
 * and its sessions are ended so the new password takes effect everywhere.
 *
 * Override the password for a real deployment:
 *   SEED_PASSWORD='…' npm run seed:accounts
 *
 * Flags:
 *   --force-change   require each account to choose a new password at first
 *                    sign-in (recommended once these leave a test system)
 *   --dry-run        print what would happen and change nothing
 */
const { adminClient } = require('../src/lib/supabase');

const PASSWORD = process.env.SEED_PASSWORD || 'Numbers20:20';
const forceChange = process.argv.includes('--force-change');
const dryRun = process.argv.includes('--dry-run');

/**
 * `usertype` is the label the organisation uses; `role` is what the database
 * enforces through role_permissions and every row level security policy.
 */
const ACCOUNTS = [
  {
    username: 'siedel1',
    email: 'siedel.cabrales@proton.me',
    full_name: 'Siedel Cabrales',
    usertype: 'systemadmin',
    role: 'HR Administrator'
  },
  {
    username: 'siedel',
    email: 'siedeljeremy.cabrales@gmail.com',
    full_name: 'Siedel Cabrales',
    usertype: 'Employee',
    role: 'Employee',
    employee_email: 'siedel.cabrales@kamteam.ph'
  },
  {
    username: 'michael',
    email: 'michael@kamteam.ph',
    full_name: 'Michael',
    usertype: 'systemadmin',
    role: 'HR Administrator'
  },
  {
    username: 'faith',
    email: 'faith@kamteam.ph',
    full_name: 'Faith',
    usertype: 'HRIS',
    role: 'HR Administrator'
  }
];

// The application's own policy, from src/lib/schemas.js. Reported, not
// enforced: whoever runs this holds the service-role key and is making a
// deliberate choice about the starting password.
const POLICY = [
  [value => value.length >= 10, 'at least 10 characters'],
  [value => /[a-z]/.test(value), 'a lowercase letter'],
  [value => /[A-Z]/.test(value), 'an uppercase letter'],
  [value => /\d/.test(value), 'a number'],
  [value => /[^A-Za-z0-9]/.test(value), 'a symbol']
];

const admin = adminClient();

/** supabase-js has no lookup by email, so page through until it turns up. */
async function findAuthUser(email) {
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Could not list accounts: ${error.message}`);
    const match = (data?.users || []).find(user => String(user.email).toLowerCase() === email);
    if (match) return match;
    if (!data?.users?.length || data.users.length < 200) return null;
  }
  return null;
}

async function provision(account) {
  const email = account.email.toLowerCase();
  const metadata = {
    hris_role: account.role,
    account_status: 'Active',
    usertype: account.usertype,
    username: account.username,
    provisioned_by: 'scripts/seed-accounts.js'
  };

  if (dryRun) return { email, action: 'would create or update' };

  const existing = await findAuthUser(email);
  let userId;
  let action;

  if (existing) {
    userId = existing.id;
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password: PASSWORD,
      email_confirm: true,
      app_metadata: metadata,
      user_metadata: { full_name: account.full_name }
    });
    if (error) throw new Error(`Could not update the sign-in for ${email}: ${error.message}`);
    action = 'updated';
  } else {
    // email_confirm: this account is provisioned by the organisation, not
    // signed up for, so there is no address to confirm.
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: metadata,
      user_metadata: { full_name: account.full_name }
    });
    if (error) throw new Error(`Could not create the sign-in for ${email}: ${error.message}`);
    userId = data.user.id;
    action = 'created';
  }

  let employeeId = null;
  if (account.employee_email) {
    const { data: employee, error: employeeError } = await admin
      .from('employees')
      .select('id')
      .eq('email', account.employee_email)
      .is('archived_at', null)
      .maybeSingle();
    if (employeeError) throw new Error(`Could not find the employee link for ${account.full_name}: ${employeeError.message}`);
    if (!employee) throw new Error(`Could not find employee record ${account.employee_email}`);
    employeeId = employee.id;
  }

  const profile = {
    id: userId,
    username: account.username,
    email,
    full_name: account.full_name,
    role: account.role,
    status: 'Active',
    employee_id: employeeId,
    must_change_password: forceChange,
    password_changed_at: forceChange ? null : new Date().toISOString()
  };
  // The username is unique, so a name held by some other account is moved
  // aside first rather than failing the upsert.
  await admin.from('profiles').update({ username: `old.${userId}`.slice(0, 40) })
    .eq('username', account.username).neq('id', userId);

  const { error: profileError } = await admin.from('profiles').upsert(profile, { onConflict: 'id' });
  if (profileError) {
    // Never leave a sign-in without a profile: it would authenticate and then
    // have no role at all.
    if (action === 'created') await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw new Error(`Could not write the profile for ${email}: ${profileError.message}`);
  }

  // The password changed, so every session opened with the old one must go.
  await admin.from('user_sessions')
    .update({ revoked_at: new Date().toISOString() })
    .eq('user_id', userId).is('revoked_at', null);
  await admin.auth.admin.signOut(userId, 'global').catch(() => {});

  await admin.rpc('record_security_event', {
    p_type: 'account_seeded',
    p_severity: 'medium',
    p_actor_email: email,
    p_detail: { role: account.role, usertype: account.usertype, action, source: 'scripts/seed-accounts.js' }
  }).catch(() => {});

  return { email, action, id: userId };
}

async function main() {
  const shortfalls = POLICY.filter(([test]) => !test(PASSWORD)).map(([, description]) => description);

  if (!dryRun) {
    const retired = await findAuthUser('siedel@kamteam.ph');
    if (retired) {
      await admin.auth.admin.deleteUser(retired.id);
      console.log('  Retired old sign-in siedel@kamteam.ph');
    }
  }

  console.log(`\nSeeding ${ACCOUNTS.length} accounts${dryRun ? ' (dry run — nothing will change)' : ''}`);
  if (shortfalls.length) {
    console.log('');
    console.log('  NOTE: this password does not meet the application\'s own policy.');
    console.log(`  It is missing ${shortfalls.join(', ')}.`);
    console.log('  The accounts will work, but neither holder can set this same');
    console.log('  password again from the Change password dialog, because that');
    console.log('  path enforces the policy. Use SEED_PASSWORD to set another.');
  }

  const results = [];
  for (const account of ACCOUNTS) {
    try {
      const result = await provision(account);
      results.push({ ...account, ...result, ok: true });
      console.log(`\n  ${result.action.padEnd(8)} ${account.username}  (${account.email})`);
      console.log(`           ${account.full_name} — ${account.usertype} → ${account.role}`);
    } catch (error) {
      results.push({ ...account, ok: false, message: error.message });
      console.log(`\n  FAILED   ${account.email}`);
      console.log(`           ${error.message}`);
    }
  }

  const failed = results.filter(result => !result.ok);
  if (!dryRun && !failed.length) {
    console.log('\n  Sign in at /login with the username above, not the email address.');
    if (forceChange) console.log('  Each account must choose a new password at first sign-in.');
  }
  if (failed.length) {
    console.error(`\n${failed.length} account(s) could not be seeded.\n`);
    process.exit(1);
  }
  console.log('');
}

main().catch(error => {
  console.error('\nSeeding failed:', error.message);
  console.error('Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env, and that the migrations have been applied.\n');
  process.exit(1);
});
