'use strict';
/**
 * Sign-in, sign-out, session and password routes.
 *
 * Passwords are never stored or verified here: Supabase Auth holds them
 * (bcrypt) and issues the session. This file's job is to throttle attempts,
 * keep the resulting tokens out of the browser's JavaScript, register the
 * session so it can be revoked, and record what happened.
 */
const express = require('express');
const config = require('../config/env');
const { authClient, adminClient } = require('../lib/supabase');
const { asyncRoute, clientIp, userAgent, unwrap } = require('../lib/http');
const { HttpError } = require('../lib/errors');
const { recordAudit, recordSecurityEvent } = require('../lib/audit');
const { validateBody } = require('../middleware/validate');
const schemas = require('../lib/schemas');
const {
  requireAuth, setSessionCookies, clearSessionCookies, invalidateProfile, sessionCache
} = require('../middleware/auth');
const { loginLimiter, issueCsrfToken } = require('../middleware/security');

const router = express.Router();

/** Everything the browser is allowed to know about the signed-in user. */
function publicUser(auth, extra = {}) {
  return {
    id: auth.userId,
    username: auth.username,
    email: auth.email,
    name: auth.name,
    role: auth.role,
    employee_id: auth.employeeId,
    must_change_password: auth.mustChangePassword,
    ...extra
  };
}

async function registerSession(userId, req) {
  const expiresAt = new Date(Date.now() + config.session.hours * 60 * 60 * 1000).toISOString();
  const { data, error } = await adminClient().from('user_sessions').insert({
    user_id: userId,
    expires_at: expiresAt,
    ip_address: clientIp(req) || null,
    user_agent: userAgent(req)
  }).select('id').single();
  if (error) {
    // The session still works; it just will not appear in the revocation list.
    console.error('[auth] could not register session:', error.message);
    return null;
  }
  return data.id;
}

// -------------------------------- CSRF --------------------------------

/**
 * Hands the sign-in page a CSRF token before it has a session.
 *
 * The double-submit guard needs a readable cookie to compare the header
 * against, and nothing had issued one at this point: a token is set when a
 * session starts, which is exactly what sign-in is trying to do. Serving the
 * pages from a CDN makes it unavoidable — the server never sees the request
 * for /login, so it cannot set the cookie on the way past.
 *
 * Safe to call unauthenticated: the token is not a credential. It proves only
 * that the caller can read a cookie on this origin, which a cross-site form
 * post cannot do.
 */
router.get('/csrf', (req, res) => {
  const token = req.cookies?.[config.session.csrfCookie] || issueCsrfToken(res);
  res.set('Cache-Control', 'no-store');
  res.json({ data: { csrf_token: token } });
});

// ------------------------------- sign in ------------------------------

router.post('/login', loginLimiter, validateBody(schemas.login), asyncRoute(async (req, res) => {
  const { username, password } = req.body;
  const ip = clientIp(req) || null;
  const admin = adminClient();

  // The person signs in with a username; Supabase Auth authenticates the
  // address behind it. The lookup runs on the service-role client because an
  // unauthenticated request cannot read profiles, and it reveals nothing: an
  // unknown username and a wrong password end in the same message below.
  const account = unwrap(
    await admin.from('profiles').select('email').eq('username', username).maybeSingle(),
    'Sign-in is unavailable'
  );
  const email = account?.email || null;

  // Per-account and per-address throttle, held in the database so it
  // survives a restart and applies across every running instance. It is keyed
  // on the account's address when the username is known, so the count follows
  // the account rather than the spelling that was typed.
  const identifier = email || `username:${username}`;
  const guard = unwrap(await admin.rpc('login_guard', { p_identifier: identifier, p_ip: ip }), 'Sign-in is unavailable');
  if (guard && guard.allowed === false) {
    await recordSecurityEvent(req, 'login_blocked', {
      severity: 'high', actorEmail: email, detail: { reason: guard.reason, failures: guard.failures, username }
    });
    throw new HttpError(429, guard.reason === 'account_locked'
      ? `Too many failed attempts for this account. Try again in about ${Math.ceil((guard.retry_after_seconds || 900) / 60)} minutes.`
      : 'Too many sign-in attempts from this address. Try again later.');
  }

  // No address behind the username means no such account; it still costs an
  // attempt, so the form cannot be used to find out which usernames exist.
  const attempt = email
    ? await authClient().auth.signInWithPassword({ email, password })
    : { data: null, error: new Error('unknown username') };
  const { data, error } = attempt;

  if (error || !data?.session) {
    await admin.rpc('record_login_attempt', {
      p_identifier: identifier, p_ip: ip, p_success: false, p_user_agent: userAgent(req)
    });
    // One message for a wrong password and for an unknown username: a sign-in
    // form should not confirm which accounts exist.
    throw new HttpError(401, 'Incorrect username or password');
  }

  const profile = unwrap(
    await admin.from('profiles')
      .select('id, username, email, full_name, role, status, employee_id, must_change_password')
      .eq('id', data.session.user.id).maybeSingle(),
    'Could not load your profile'
  );

  if (!profile || profile.status !== 'Active') {
    // Valid credentials, but the account may not be used: end the session
    // Supabase just issued rather than leaving it live.
    await admin.auth.admin.signOut(data.session.access_token, 'global').catch(() => {});
    await admin.rpc('record_login_attempt', {
      p_identifier: identifier, p_ip: ip, p_success: false, p_user_agent: userAgent(req)
    });
    await recordSecurityEvent(req, 'login_rejected_inactive_account', {
      severity: 'medium', actorEmail: email, detail: { status: profile?.status || 'missing profile' }
    });
    throw new HttpError(403, profile
      ? `This account is ${String(profile.status).toLowerCase()}. Contact your HR administrator.`
      : 'This account has no HRIS profile. Contact your HR administrator.');
  }

  await admin.rpc('record_login_attempt', {
    p_identifier: identifier, p_ip: ip, p_success: true, p_user_agent: userAgent(req)
  });

  const sessionId = await registerSession(profile.id, req);
  setSessionCookies(res, data.session, sessionId);
  const csrfToken = issueCsrfToken(res);
  invalidateProfile(profile.id);

  req.auth = { userId: profile.id, email: profile.email, role: profile.role };
  await recordAudit(req, 'LOGIN', { module: 'accounts', recordId: profile.id, details: profile.role });

  res.json({
    data: {
      user: {
        id: profile.id, username: profile.username, email: profile.email,
        name: profile.full_name, role: profile.role,
        employee_id: profile.employee_id, must_change_password: profile.must_change_password
      },
      csrf_token: csrfToken,
      landing: profile.role === 'Employee' ? '/portal' : '/app'
    }
  });
}));

// ------------------------------ sign out ------------------------------

router.post('/logout', asyncRoute(async (req, res) => {
  const accessToken = req.cookies?.[config.session.accessCookie];
  const sessionId = req.cookies?.[config.session.sessionIdCookie];

  if (sessionId) {
    await adminClient().from('user_sessions')
      .update({ revoked_at: new Date().toISOString() }).eq('id', sessionId);
    sessionCache.delete(sessionId);
  }
  if (accessToken) {
    // 'local' ends this session only, leaving the user's other devices alone.
    await adminClient().auth.admin.signOut(accessToken, 'local').catch(() => {});
  }
  if (req.auth) await recordAudit(req, 'LOGOUT', { module: 'accounts', recordId: req.auth.userId });

  clearSessionCookies(res);
  res.json({ data: { ok: true } });
}));

// ------------------------------ session -------------------------------

router.get('/session', asyncRoute(async (req, res) => {
  if (!req.auth) return res.status(401).json({ error: 'Not signed in' });
  const csrfToken = req.cookies?.[config.session.csrfCookie] || issueCsrfToken(res);
  const permissions = {};
  for (const module of ['employees', 'attendance', 'leave', 'applicants', 'onboarding', 'payroll',
                        'payroll_rules', 'documents', 'performance', 'announcements', 'tasks',
                        'portal_requests', 'settings', 'accounts', 'audit', 'security', 'reports']) {
    const [read, write, remove] = await Promise.all([
      req.auth.can(module, 'read'), req.auth.can(module, 'write'), req.auth.can(module, 'delete')
    ]);
    if (read || write || remove) permissions[module] = { read, write, delete: remove };
  }
  res.json({ data: { user: publicUser(req.auth), permissions, csrf_token: csrfToken } });
}));

/** Lets a long-lived page extend its session without a full reload. */
router.post('/refresh', requireAuth, asyncRoute(async (req, res) => {
  res.json({ data: { ok: true, user: publicUser(req.auth) } });
}));

// --------------------------- own password -----------------------------

router.post('/password', requireAuth, validateBody(schemas.changePassword), asyncRoute(async (req, res) => {
  const { current_password: currentPassword, new_password: newPassword } = req.body;

  if (currentPassword === newPassword) {
    throw new HttpError(400, 'The new password must be different from the current one');
  }
  // Re-check the current password before changing it: a live session alone
  // is not enough to set a new password.
  const { error: reauthError } = await authClient().auth.signInWithPassword({
    email: req.auth.email, password: currentPassword
  });
  if (reauthError) {
    await recordSecurityEvent(req, 'password_change_reauth_failed', { severity: 'medium' });
    throw new HttpError(401, 'Your current password is incorrect');
  }

  // Set through the Admin API, rather than through the updateUser() helper
  // on the user client. That client carries the access token as a header but
  // holds no session of its own — persistSession is off — so the helper
  // asked its own storage for a session, found none, and failed with
  // 'Auth session missing!' before a request was ever sent. The account is
  // identified by the id on the verified session, and the line above has
  // just re-checked the current password, so nothing is taken on trust.
  const { error } = await adminClient().auth.admin.updateUserById(
    req.auth.userId, { password: newPassword }
  );
  if (error) throw new HttpError(400, error.message);

  await adminClient().from('profiles')
    .update({ must_change_password: false, password_changed_at: new Date().toISOString() })
    .eq('id', req.auth.userId);
  invalidateProfile(req.auth.userId);

  // Every other session for this account is ended, here and at Supabase.
  await adminClient().from('user_sessions')
    .update({ revoked_at: new Date().toISOString() })
    .eq('user_id', req.auth.userId)
    .is('revoked_at', null)
    .neq('id', req.auth.sessionId || '00000000-0000-0000-0000-000000000000');
  sessionCache.clear();
  await adminClient().auth.admin.signOut(req.auth.accessToken, 'others').catch(() => {});

  await recordAudit(req, 'PASSWORD_CHANGED', { module: 'accounts', recordId: req.auth.userId });
  await recordSecurityEvent(req, 'password_changed', { severity: 'info' });
  res.json({ data: { ok: true, message: 'Password changed. Other sessions have been signed out.' } });
}));

/** The sessions this account has open, so a user can end one they do not recognise. */
router.get('/sessions', requireAuth, asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.from('user_sessions')
      .select('id, issued_at, last_seen_at, expires_at, revoked_at, ip_address, user_agent')
      .eq('user_id', req.auth.userId)
      .order('issued_at', { ascending: false })
      .limit(50),
    'Could not list your sessions'
  );
  res.json({ data: data.map(s => ({ ...s, current: s.id === req.auth.sessionId })) });
}));

router.post('/sessions/:id/revoke', requireAuth, asyncRoute(async (req, res) => {
  const data = unwrap(
    await req.auth.db.from('user_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('user_id', req.auth.userId)
      .is('revoked_at', null)
      .select('id')
      .maybeSingle(),
    'Could not revoke that session'
  );
  if (!data) throw new HttpError(404, 'Session not found or already ended');
  sessionCache.delete(req.params.id);
  await recordAudit(req, 'SESSION_REVOKED', { module: 'accounts', recordId: req.params.id });
  res.json({ data: { ok: true } });
}));

module.exports = router;
