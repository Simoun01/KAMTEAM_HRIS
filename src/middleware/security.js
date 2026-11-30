'use strict';
/**
 * Transport and request hardening. Everything here applies to every request,
 * before a route sees it.
 */
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const { rateLimit } = require('express-rate-limit');
const config = require('../config/env');
const { HttpError } = require('../lib/errors');
const { clientIp } = require('../lib/http');
const { recordSecurityEvent } = require('../lib/audit');

/**
 * Content Security Policy with no 'unsafe-inline'. The browser code is served
 * as files, never as inline script or inline handlers, so this holds.
 * connect-src stays 'self': the browser talks to this server only, never
 * straight to Supabase, so no key is ever exposed to a page.
 */
function headers() {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:'],
        'font-src': ["'self'"],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'worker-src': ["'self'", 'blob:'],
        ...(config.session.secureCookies ? { 'upgrade-insecure-requests': [] } : {})
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: config.session.secureCookies
      ? { maxAge: config.security.hstsSeconds, includeSubDomains: true, preload: false }
      : false,
    frameguard: { action: 'deny' },
    noSniff: true,
    xssFilter: false,
    hidePoweredBy: true
  });
}

/** Permissions-Policy is not covered by helmet's defaults. */
function extraHeaders(req, res, next) {
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), payment=(), usb=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
}

const keyByIp = req => clientIp(req) || 'unknown';

// These counters live in the memory of one instance. On a serverless host
// that means one function instance, so they smooth out bursts rather than
// enforce a hard ceiling. The limit that actually holds is the per-account
// and per-address throttle in the database (public.login_guard), which every
// instance reads and writes.

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.security.apiRateLimit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: keyByIp,
  handler: (req, res, next) => next(new HttpError(429, 'Too many requests; slow down and try again shortly.'))
});

/**
 * Sign-in is rate limited here as a first line, and independently throttled
 * per account in the database (public.login_guard) so a lockout cannot be
 * sidestepped by changing IP or by restarting the server.
 */
const loginLimiter = rateLimit({
  windowMs: config.security.loginWindowMinutes * 60 * 1000,
  limit: Math.max(10, config.security.maxFailedLogins * 4),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: keyByIp,
  handler: async (req, res, next) => {
    await recordSecurityEvent(req, 'login_rate_limited', {
      severity: 'medium',
      actorEmail: String(req.body?.email || '').slice(0, 160) || null,
      detail: { path: req.path }
    });
    next(new HttpError(429, 'Too many sign-in attempts from this address. Try again later.'));
  }
});

const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Math.max(60, Math.floor(config.security.apiRateLimit / 2)),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: req => req.auth?.userId || keyByIp(req),
  handler: (req, res, next) => next(new HttpError(429, 'Too many changes in a short time; please slow down.'))
});

// ------------------------------- CSRF ---------------------------------
// Double-submit: a random token is set in a readable cookie and must be
// echoed in a header the browser cannot add cross-site. SameSite=Strict on
// the session cookies is the first defence; this is the second.
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function issueCsrfToken(res) {
  const token = crypto.randomBytes(32).toString('base64url');
  res.cookie(config.session.csrfCookie, token, {
    httpOnly: false,
    secure: config.session.secureCookies,
    sameSite: config.session.sameSite,
    path: '/',
    maxAge: config.session.hours * 60 * 60 * 1000
  });
  return token;
}

function csrfGuard(req, res, next) {
  if (CSRF_SAFE_METHODS.has(req.method)) return next();
  const cookieToken = req.cookies?.[config.session.csrfCookie];
  const headerToken = req.get('x-csrf-token') || '';
  const a = Buffer.from(String(cookieToken || ''));
  const b = Buffer.from(String(headerToken));
  if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    recordSecurityEvent(req, 'csrf_rejected', { severity: 'medium', detail: { path: req.path, method: req.method } });
    return next(new HttpError(403, 'Request blocked: missing or invalid CSRF token. Reload the page and try again.'));
  }
  next();
}

/** Rejects a cross-origin form post outright, before CSRF comparison. */
function originGuard(req, res, next) {
  if (CSRF_SAFE_METHODS.has(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next(); // same-origin fetch may omit Origin
  const allowed = new Set([config.appUrl, `${req.protocol}://${req.get('host')}`].filter(Boolean));
  if (!allowed.has(origin)) {
    recordSecurityEvent(req, 'cross_origin_rejected', { severity: 'medium', detail: { origin, path: req.path } });
    return next(new HttpError(403, 'Cross-origin request rejected'));
  }
  next();
}

module.exports = {
  headers, extraHeaders, extraParsers: [cookieParser(), compression()],
  apiLimiter, loginLimiter, writeLimiter,
  csrfGuard, originGuard, issueCsrfToken
};
