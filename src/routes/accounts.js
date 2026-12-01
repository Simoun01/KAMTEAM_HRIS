'use strict';
/**
 * Account administration: who may sign in, as what role, and for which
 * employee. Creating a login means creating a Supabase Auth user, which the
 * service-role key does; everything else is an ordinary RLS-checked write.
 */
const express = require('express');
const { adminClient } = require('../lib/supabase');
const { requireAuth, requirePermission, invalidateProfile, sessionCache } = require('../middleware/auth');
const { validateBody, requireUuidParam } = require('../middleware/validate');
const { writeLimiter } = require('../middleware/security');
const { asyncRoute, unwrap, clientIp } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { recordAudit, recordSecurityEvent } = require('../lib/audit');
const schemas = require('../lib/schemas');

const router = express.Router();
router.use(requireAuth);

const PROFILE_FIELDS =
  'id, username, email, full_name, role, status, employee_id, must_change_password, password_changed_at, last_login_at, created_at';

/** The username is what gets typed at sign-in, so a clash has to be caught. */
async function assertUsernameFree(username, exceptId = null) {
  let query = adminClient().from('profiles').select('id').eq('username', username);
  if (exceptId) query = query.neq('id', exceptId);
  const taken = unwrap(await query.maybeSingle(), 'Could not check existing usernames');
  if (taken) throw new HttpError(409, `The username "${username}" is already taken`);
}

/** Ends every live session for an account, here and at Supabase. */
async function revokeAllSessions(userId) {
  await adminClient().from('user_sessions')
    .update({ revoked_at: new Date().toISOString() })
    .eq('user_id', userId).is('revoked_at', null);
  sessionCache.clear();
  invalidateProfile(userId);
  // Ends refresh tokens so an open tab cannot quietly renew its session.
  await adminClient().auth.admin.signOut(userId, 'global').catch(() => {});
}

// ------------------------------- listing ------------------------------

router.get('/', requirePermission('accounts', 'read'), asyncRoute(async (req, res) => {
  const accounts = unwrap(
    await req.auth.db.from('profiles')
      .select(`${PROFILE_FIELDS}, employee:employees(id, employee_no, first_name, last_name, department, status)`)
      .order('role').order('email'),
    'Could not list accounts'
  );
  res.json({ data: accounts });
}));

router.get('/sessions', requirePermission('accounts', 'read'), asyncRoute(async (req, res) => {
  const sessions = unwrap(
    await req.auth.db.from('user_sessions')
      .select('id, user_id, issued_at, last_seen_at, expires_at, revoked_at, ip_address, user_agent')
      .is('revoked_at', null)
      .order('issued_at', { ascending: false }).limit(200),
    'Could not list sessions'
  );
  res.json({ data: sessions });
}));

// ------------------------------- create -------------------------------

router.post('/', writeLimiter, requirePermission('accounts', 'write'),
  validateBody(schemas.account), asyncRoute(async (req, res) => {
    const {
      username, email, full_name: fullName, role, password,
      employee_id: employeeId, must_change_password: mustChange
    } = req.body;
    const admin = adminClient();

    await assertUsernameFree(username);
    const existing = unwrap(
      await admin.from('profiles').select('id').eq('email', email).maybeSingle(),
      'Could not check existing accounts'
    );
    if (existing) throw new HttpError(409, 'An account with that email address already exists');

    if (employeeId) {
      const employee = unwrap(
        await admin.from('employees').select('id, first_name, last_name, status, archived_at').eq('id', employeeId).maybeSingle(),
        'Could not load that employee'
      );
      if (!employee || employee.archived_at || ['Resigned', 'Terminated'].includes(employee.status)) {
        throw new HttpError(400, 'Select an active employee record to link this account to');
      }
      const linked = unwrap(
        await admin.from('profiles').select('id, email').eq('employee_id', employeeId).maybeSingle(),
        'Could not check existing links'
      );
      if (linked) throw new HttpError(409, `That employee already has an account (${linked.email})`);
    }

    // email_confirm: this is an HR-provisioned account, not a self sign-up.
    const created = await admin.auth.admin.createUser({
      email, password, email_confirm: true,
      app_metadata: { hris_role: role, username, provisioned_by: req.auth.email },
      user_metadata: { full_name: fullName }
    });
    if (created.error) throw new HttpError(400, `Could not create the sign-in: ${created.error.message}`);

    const userId = created.data.user.id;
    try {
      const profile = unwrap(
        await admin.from('profiles').insert({
          id: userId, username, email, full_name: fullName, role,
          employee_id: employeeId || null, status: 'Active', must_change_password: mustChange
        }).select(PROFILE_FIELDS).single(),
        'Could not create the profile'
      );
      await recordAudit(req, 'ACCOUNT_CREATED', { module: 'accounts', recordId: userId, details: `${username} (${email}) as ${role}` });
      res.status(201).json({ data: profile });
    } catch (error) {
      // Never leave a sign-in without a profile: it would be an account that
      // can authenticate but has no role.
      await admin.auth.admin.deleteUser(userId).catch(() => {});
      throw error;
    }
  }));

// ------------------------------- update -------------------------------

router.put('/:id', writeLimiter, requirePermission('accounts', 'write'), requireUuidParam(),
  validateBody(schemas.accountUpdate), asyncRoute(async (req, res) => {
    if (!Object.keys(req.body).length) throw new HttpError(400, 'Nothing to update');
    // An administrator cannot change their own role or status: that is how
    // an organisation ends up with no administrator at all.
    if (req.params.id === req.auth.userId && ('role' in req.body || 'status' in req.body)) {
      throw new HttpError(400, 'You cannot change your own role or account status. Ask another administrator.');
    }
    const admin = adminClient();
    const before = unwrap(
      await admin.from('profiles').select(PROFILE_FIELDS).eq('id', req.params.id).maybeSingle(),
      'Could not load that account'
    );
    if (!before) throw new HttpError(404, 'Account not found');
    if (req.body.username && req.body.username !== before.username) {
      await assertUsernameFree(req.body.username, req.params.id);
    }

    const nextRole = req.body.role || before.role;
    const nextEmployee = req.body.employee_id !== undefined ? req.body.employee_id : before.employee_id;
    if (nextRole === 'Employee' && !nextEmployee) {
      throw new HttpError(400, 'An employee portal account must be linked to an employee record');
    }
    if (before.role === 'HR Administrator' && nextRole !== 'HR Administrator') {
      const { count } = await admin.from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'HR Administrator').eq('status', 'Active');
      if ((count || 0) <= 1) throw new HttpError(409, 'The last active HR Administrator cannot be demoted');
    }

    const profile = unwrap(
      await req.auth.db.from('profiles').update(req.body).eq('id', req.params.id).select(PROFILE_FIELDS).maybeSingle(),
      'Could not update that account'
    );
    if (!profile) throw new HttpError(404, 'Account not found, or you may not change it');

    // Role and status live in the access token as well, so the token has to go.
    if (req.body.role || req.body.status) {
      await admin.auth.admin.updateUserById(req.params.id, {
        app_metadata: { hris_role: profile.role, account_status: profile.status }
      }).catch(error => console.error('[accounts] could not update token claims:', error.message));
      await revokeAllSessions(req.params.id);
    }
    invalidateProfile(req.params.id);

    if (req.body.status && req.body.status !== before.status) {
      await recordSecurityEvent(req, 'account_status_changed', {
        severity: req.body.status === 'Active' ? 'info' : 'medium',
        detail: { account: profile.email, from: before.status, to: profile.status }
      });
    }
    res.json({ data: profile });
  }));

// --------------------------- password reset ---------------------------

router.post('/:id/password', writeLimiter, requirePermission('accounts', 'write'), requireUuidParam(),
  validateBody(schemas.accountPasswordReset), asyncRoute(async (req, res) => {
    const admin = adminClient();
    const profile = unwrap(
      await admin.from('profiles').select('id, email').eq('id', req.params.id).maybeSingle(),
      'Could not load that account'
    );
    if (!profile) throw new HttpError(404, 'Account not found');

    const { error } = await admin.auth.admin.updateUserById(req.params.id, { password: req.body.password });
    if (error) throw new HttpError(400, `Could not set the password: ${error.message}`);

    await admin.from('profiles').update({
      must_change_password: req.body.must_change_password,
      password_changed_at: new Date().toISOString()
    }).eq('id', req.params.id);
    await revokeAllSessions(req.params.id);

    await recordAudit(req, 'ACCOUNT_PASSWORD_RESET', { module: 'accounts', recordId: profile.id, details: profile.email });
    await recordSecurityEvent(req, 'admin_password_reset', {
      severity: 'medium', detail: { account: profile.email, by: req.auth.email, ip: clientIp(req) }
    });
    res.json({ data: { ok: true, message: `Password set for ${profile.email}. Their other sessions were signed out.` } });
  }));

// ------------------------- disable / re-enable ------------------------

router.post('/:id/disable', writeLimiter, requirePermission('accounts', 'write'), requireUuidParam(),
  asyncRoute(async (req, res) => {
    if (req.params.id === req.auth.userId) throw new HttpError(400, 'You cannot disable your own account');
    const profile = unwrap(
      await req.auth.db.from('profiles').update({ status: 'Disabled' }).eq('id', req.params.id)
        .select(PROFILE_FIELDS).maybeSingle(),
      'Could not disable that account'
    );
    if (!profile) throw new HttpError(404, 'Account not found');
    await adminClient().auth.admin.updateUserById(req.params.id, {
      app_metadata: { hris_role: profile.role, account_status: 'Disabled' }
    }).catch(() => {});
    await revokeAllSessions(req.params.id);
    await recordSecurityEvent(req, 'account_disabled', { severity: 'medium', detail: { account: profile.email } });
    res.json({ data: profile });
  }));

router.post('/:id/revoke-sessions', writeLimiter, requirePermission('accounts', 'write'), requireUuidParam(),
  asyncRoute(async (req, res) => {
    await revokeAllSessions(req.params.id);
    await recordAudit(req, 'ACCOUNT_SESSIONS_REVOKED', { module: 'accounts', recordId: req.params.id });
    res.json({ data: { ok: true } });
  }));

module.exports = router;
