#!/usr/bin/env node
'use strict';
/**
 * Creates the first HR Administrator.
 *
 * Supabase Auth holds the password, so an administrator cannot be created by
 * SQL or by the seed file. Run this once after applying the migrations:
 *
 *   npm run bootstrap
 *
 * It reads BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD from .env, or
 * takes them as arguments:
 *
 *   node scripts/bootstrap-admin.js admin@company.com 'a-strong-password'
 *
 * With no password given, one is generated and printed once. The account is
 * marked as needing a password change at first sign-in.
 */
const crypto = require('crypto');
const config = require('../src/config/env');
const { adminClient } = require('../src/lib/supabase');

const PASSWORD_RULES = [
  [/[a-z]/, 'a lowercase letter'],
  [/[A-Z]/, 'an uppercase letter'],
  [/\d/, 'a number'],
  [/[^A-Za-z0-9]/, 'a symbol']
];

function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+';
  let password = '';
  while (!PASSWORD_RULES.every(([pattern]) => pattern.test(password)) || password.length < 18) {
    password = Array.from(crypto.randomBytes(18))
      .map(byte => alphabet[byte % alphabet.length])
      .join('');
  }
  return password;
}

function validate(password) {
  const problems = [];
  if (password.length < 10) problems.push('at least 10 characters');
  for (const [pattern, description] of PASSWORD_RULES) {
    if (!pattern.test(password)) problems.push(description);
  }
  return problems;
}

/**
 * The name this account will sign in with. Derived from the address, since
 * the script is given one, and made unique if it is already taken.
 */
async function freeUsername(admin, email) {
  let base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!/^[a-z0-9]/.test(base)) base = `user${base}`;
  while (base.length < 3) base += '0';
  base = base.slice(0, 40);

  for (let suffix = 1; suffix <= 50; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base.slice(0, 38)}${suffix}`;
    const { data } = await admin.from('profiles').select('id').eq('username', candidate).maybeSingle();
    if (!data) return candidate;
  }
  throw new Error(`Could not find a free username based on ${base}`);
}

async function main() {
  const email = (process.argv[2] || config.bootstrap.adminEmail || '').trim().toLowerCase();
  const givenPassword = process.argv[3] || config.bootstrap.adminPassword || '';
  const name = config.bootstrap.adminName || 'HR Administrator';

  if (!email) {
    console.error('Give an email address: node scripts/bootstrap-admin.js admin@company.com');
    process.exit(1);
  }
  const password = givenPassword || generatePassword();
  const problems = validate(password);
  if (problems.length) {
    console.error(`That password needs ${problems.join(', ')}.`);
    process.exit(1);
  }

  const admin = adminClient();

  const { data: existing, error: lookupError } = await admin
    .from('profiles').select('id, username, email, role, status').eq('email', email).maybeSingle();
  if (lookupError) {
    console.error('Could not reach the database:', lookupError.message);
    console.error('Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and that the migrations have been applied.');
    process.exit(1);
  }

  if (existing) {
    // Already there: make sure it is an active administrator and reset the
    // password only if one was given explicitly.
    const updates = {};
    if (existing.role !== 'HR Administrator') updates.role = 'HR Administrator';
    if (existing.status !== 'Active') updates.status = 'Active';
    if (Object.keys(updates).length) {
      const { error } = await admin.from('profiles').update(updates).eq('id', existing.id);
      if (error) { console.error('Could not update the profile:', error.message); process.exit(1); }
    }
    if (givenPassword) {
      const { error } = await admin.auth.admin.updateUserById(existing.id, { password });
      if (error) { console.error('Could not set the password:', error.message); process.exit(1); }
      await admin.from('profiles')
        .update({ must_change_password: false, password_changed_at: new Date().toISOString() })
        .eq('id', existing.id);
      console.log(`Password updated for ${email}.`);
    }
    await admin.auth.admin.updateUserById(existing.id, {
      app_metadata: { hris_role: 'HR Administrator', account_status: 'Active' }
    }).catch(() => {});
    console.log(`${email} is an active HR Administrator. It signs in as ${existing.username}.`);
    return;
  }

  // Reserved before the sign-in is made, so the profile insert cannot fail
  // on a name another account already holds.
  const username = await freeUsername(admin, email);

  const created = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
    app_metadata: { hris_role: 'HR Administrator', account_status: 'Active', username, provisioned_by: 'bootstrap' },
    user_metadata: { full_name: name }
  });
  if (created.error) {
    console.error('Could not create the sign-in:', created.error.message);
    process.exit(1);
  }

  const { error: profileError } = await admin.from('profiles').insert({
    id: created.data.user.id,
    username, email, full_name: name, role: 'HR Administrator', status: 'Active',
    must_change_password: !givenPassword
  });
  if (profileError) {
    await admin.auth.admin.deleteUser(created.data.user.id).catch(() => {});
    console.error('Could not create the profile:', profileError.message);
    process.exit(1);
  }

  await admin.rpc('record_security_event', {
    p_type: 'bootstrap_admin_created', p_severity: 'medium', p_actor_email: email,
    p_detail: { source: 'scripts/bootstrap-admin.js' }
  }).catch(() => {});

  console.log('\nHR Administrator created.');
  console.log(`  username  ${username}`);
  console.log(`  email     ${email}`);
  if (givenPassword) {
    console.log('  password  (the one you supplied)');
  } else {
    console.log(`  password  ${password}`);
    console.log('\nThis is the only time that password is shown. Sign in and change it.');
  }
  console.log('');
}

main().catch(error => {
  console.error('Bootstrap failed:', error.message);
  process.exit(1);
});
