'use strict';
/**
 * Session handling.
 *
 * The browser never holds a Supabase token in JavaScript. Sign-in exchanges
 * the password for a Supabase session, and the tokens are kept in httpOnly,
 * SameSite=Strict cookies. Each request rebuilds a Supabase client from the
 * access token, so Postgres row level security — not this file — is what
 * finally decides who may read or write a row.
 */
const config = require('../config/env');
const { adminClient, authClient, userClient } = require('../lib/supabase');
const { verifyHS256, decode, secondsUntilExpiry } = require('../lib/jwt');
const { HttpError } = require('../lib/errors');
const { clientIp, userAgent } = require('../lib/http');

const SESSION_MS = () => config.session.hours * 60 * 60 * 1000;

function cookieOptions(extra = {}) {
  return {
    httpOnly: true,
    secure: config.session.secureCookies,
    sameSite: config.session.sameSite,
    path: '/',
    ...extra
  };
}

function setSessionCookies(res, session, sessionId) {
  const { accessCookie, refreshCookie, sessionIdCookie } = config.session;
  res.cookie(accessCookie, session.access_token, cookieOptions({
    maxAge: Math.max(60, secondsUntilExpiry(session.access_token)) * 1000
  }));
  res.cookie(refreshCookie, session.refresh_token, cookieOptions({ maxAge: SESSION_MS() }));
  if (sessionId) res.cookie(sessionIdCookie, sessionId, cookieOptions({ maxAge: SESSION_MS() }));
}

function clearSessionCookies(res) {
  for (const name of [config.session.accessCookie, config.session.refreshCookie,
                      config.session.sessionIdCookie, config.session.csrfCookie]) {
    res.clearCookie(name, { path: '/', sameSite: config.session.sameSite, secure: config.session.secureCookies });
  }
}

// --------------------------- small caches -----------------------------
// Keyed caches with short lifetimes: enough to keep a page load from making
// the same lookup a dozen times, short enough that disabling an account or
// revoking a session takes effect almost at once.

function ttlCache(ttlMs, max = 2000) {
  const store = new Map();
  return {
    get(key) {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (hit.expires <= Date.now()) { store.delete(key); return undefined; }
      return hit.value;
    },
    set(key, value) {
      if (store.size >= max) store.clear();
      store.set(key, { value, expires: Date.now() + ttlMs });
    },
    delete(key) { store.delete(key); },
    clear() { store.clear(); }
  };
}

const profileCache = ttlCache(30 * 1000);
const sessionCache = ttlCache(10 * 1000);
const remoteTokenCache = ttlCache(30 * 1000);
let permissionMatrix = { loadedAt: 0, rows: new Map() };

async function loadProfile(userId) {
  const cached = profileCache.get(userId);
  if (cached !== undefined) return cached;
  const { data, error } = await adminClient()
    .from('profiles')
    .select('id, username, email, full_name, role, status, employee_id, must_change_password, password_changed_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new HttpError(500, `Could not load the signed-in profile: ${error.message}`);
  profileCache.set(userId, data || null);
  return data || null;
}
const invalidateProfile = userId => profileCache.delete(userId);

/**
 * Server-side copy of role_permissions. The database enforces the same table;
 * this lets the API refuse an unauthorised call with a clear 403 instead of
 * letting it reach Postgres and come back as an empty result.
 */
async function permissions() {
  if (Date.now() - permissionMatrix.loadedAt < 5 * 60 * 1000 && permissionMatrix.rows.size) {
    return permissionMatrix.rows;
  }
  const { data, error } = await adminClient()
    .from('role_permissions')
    .select('role, module, can_read, can_write, can_delete');
  if (error) throw new HttpError(500, `Could not load the permission matrix: ${error.message}`);
  const rows = new Map();
  for (const row of data || []) {
    rows.set(`${row.role}|${row.module}`, row);
  }
  permissionMatrix = { loadedAt: Date.now(), rows };
  return rows;
}

async function allows(role, module, action = 'read') {
  const row = (await permissions()).get(`${role}|${module}`);
  if (!row) return false;
  if (action === 'write') return row.can_write;
  if (action === 'delete') return row.can_delete;
  return row.can_read;
}

async function sessionIsLive(sessionId) {
  if (!sessionId) return true; // sessions predating the register stay usable
  const cached = sessionCache.get(sessionId);
  if (cached !== undefined) return cached;
  const { data, error } = await adminClient()
    .from('user_sessions')
    .select('id, revoked_at, expires_at')
    .eq('id', sessionId)
    .maybeSingle();
  if (error) return true; // never lock everyone out because of a lookup failure
  const live = Boolean(data) && !data.revoked_at && new Date(data.expires_at).getTime() > Date.now();
  sessionCache.set(sessionId, live);
  return live;
}

async function claimsFor(accessToken) {
  if (config.supabase.jwtSecret) {
    const result = verifyHS256(accessToken, config.supabase.jwtSecret);
    if (result.error) return { error: result.error };
    return { claims: result.claims };
  }
  // No local secret configured: ask the Auth API, and remember the answer
  // briefly so a page load does not make the same call repeatedly.
  const cached = remoteTokenCache.get(accessToken);
  if (cached !== undefined) return cached;
  const { data, error } = await authClient().auth.getUser(accessToken);
  const result = error || !data?.user
    ? { error: /expired/i.test(error?.message || '') ? 'expired' : 'signature' }
    : { claims: { ...decode(accessToken), sub: data.user.id, email: data.user.email } };
  remoteTokenCache.set(accessToken, result);
  return result;
}

async function buildAuthContext(req, accessToken, claims) {
  const userId = claims.sub;
  const profile = await loadProfile(userId);
  if (!profile) throw new HttpError(401, 'This account no longer exists.');
  if (profile.status !== 'Active') {
    throw new HttpError(403, `This account is ${String(profile.status).toLowerCase()}. Contact your HR administrator.`);
  }
  if (!(await sessionIsLive(req.cookies?.[config.session.sessionIdCookie]))) {
    throw new HttpError(401, 'This session has been signed out. Please sign in again.');
  }
  return {
    userId,
    username: profile.username,
    email: profile.email,
    name: profile.full_name,
    role: profile.role,
    status: profile.status,
    employeeId: profile.employee_id,
    mustChangePassword: profile.must_change_password,
    sessionId: req.cookies?.[config.session.sessionIdCookie] || null,
    accessToken,
    // Lazily created, one per request: carries the user's JWT, so RLS applies.
    db: userClient(accessToken),
    can: (module, action) => allows(profile.role, module, action)
  };
}

/** Exchanges the refresh cookie for a new session. Returns null on failure. */
async function refreshSession(req, res) {
  const refreshToken = req.cookies?.[config.session.refreshCookie];
  if (!refreshToken) return null;
  const { data, error } = await authClient().auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data?.session) {
    clearSessionCookies(res);
    return null;
  }
  setSessionCookies(res, data.session, req.cookies?.[config.session.sessionIdCookie]);
  await adminClient()
    .from('user_sessions')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', req.cookies?.[config.session.sessionIdCookie] || '00000000-0000-0000-0000-000000000000');
  return data.session;
}

/**
 * Populates req.auth when a valid session is present, refreshing a stale
 * access token once. Never rejects on its own: requireAuth does that, so
 * public routes stay public.
 */
async function attachSession(req, res, next) {
  try {
    let accessToken = req.cookies?.[config.session.accessCookie];
    let result = accessToken ? await claimsFor(accessToken) : { error: 'missing' };

    if (result.error === 'expired' || result.error === 'missing') {
      const session = await refreshSession(req, res);
      if (session) {
        accessToken = session.access_token;
        result = await claimsFor(accessToken);
      }
    }
    if (result.claims) {
      req.auth = await buildAuthContext(req, accessToken, result.claims);
    } else if (result.error && result.error !== 'missing') {
      clearSessionCookies(res);
    }
    next();
  } catch (error) {
    if (error instanceof HttpError) {
      clearSessionCookies(res);
      return next(error);
    }
    next(error);
  }
}

function requireAuth(req, res, next) {
  if (!req.auth) return next(new HttpError(401, 'Authentication required'));
  next();
}

/**
 * An Employee account may only reach the self-service endpoints. This mirrors
 * the desktop edition's rule that a portal account never touches HR routes,
 * and the database enforces it again through RLS.
 */
function blockEmployeeFromAdminApi(req, res, next) {
  if (!req.auth || req.auth.role !== 'Employee') return next();
  // This runs inside app.use('/api', ...), where req.path has the mount point
  // stripped, so the full path has to be rebuilt before it is compared.
  const fullPath = (req.originalUrl || req.url).split('?')[0];
  const allowed = ['/api/auth/', '/api/portal/', '/api/documents/', '/api/health'];
  if (allowed.some(prefix => fullPath === prefix.replace(/\/$/, '') || fullPath.startsWith(prefix))) return next();
  next(new HttpError(403, 'Employee accounts are limited to the self-service portal.'));
}

const requirePermission = (module, action = 'read') => async (req, res, next) => {
  try {
    if (!req.auth) return next(new HttpError(401, 'Authentication required'));
    if (await req.auth.can(module, action)) return next();
    next(new HttpError(403, `Your role (${req.auth.role}) may not ${action} ${module.replace(/_/g, ' ')}.`));
  } catch (error) { next(error); }
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.auth) return next(new HttpError(401, 'Authentication required'));
  if (roles.includes(req.auth.role)) return next();
  next(new HttpError(403, 'This action is limited to: ' + roles.join(', ')));
};

const requireEmployeeAccount = (req, res, next) => {
  if (!req.auth) return next(new HttpError(401, 'Authentication required'));
  if (req.auth.role !== 'Employee') return next(new HttpError(403, 'Employee account required'));
  if (!req.auth.employeeId) return next(new HttpError(403, 'This account is not linked to an employee record.'));
  next();
};

module.exports = {
  attachSession, requireAuth, requirePermission, requireRole, requireEmployeeAccount,
  blockEmployeeFromAdminApi, setSessionCookies, clearSessionCookies, cookieOptions,
  invalidateProfile, allows, permissions, sessionCache, profileCache
};
