'use strict';
/**
 * Configuration. Nothing secret is ever hard-coded or shipped to the browser:
 * the service-role key stays in this process, and the anon key is only used
 * for the sign-in call.
 */
require('dotenv').config();

function required(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) {
    throw new Error(
      `Missing ${name}. Copy .env.example to .env and fill in your Supabase project settings.`
    );
  }
  return value;
}
function optional(name, fallback = '') {
  const value = String(process.env[name] ?? '').trim();
  return value || fallback;
}
function number(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}
function bool(name, fallback = false) {
  const value = optional(name).toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

const NODE_ENV = optional('NODE_ENV', 'development');
const isProduction = NODE_ENV === 'production';
// Vercel sets this on every deployment, preview ones included. Those are
// served over HTTPS behind Vercel's proxy, so both settings below must hold
// even when NODE_ENV is not production.
const onVercel = Boolean(process.env.VERCEL);

const config = {
  nodeEnv: NODE_ENV,
  isProduction,
  onVercel,
  port: number('PORT', 8080),
  host: optional('HOST', '0.0.0.0'),
  appName: optional('APP_NAME', 'KAM TEAM HRIS'),
  appUrl: optional('APP_URL', '') ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : ''),
  timezone: optional('TIMEZONE', 'Asia/Manila'),

  supabase: {
    url: required('SUPABASE_URL'),
    anonKey: required('SUPABASE_ANON_KEY'),
    serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
    // Optional: lets the server verify access tokens locally instead of
    // calling the Auth API on every request.
    jwtSecret: optional('SUPABASE_JWT_SECRET'),
    documentsBucket: optional('SUPABASE_DOCUMENTS_BUCKET', 'hr-documents')
  },

  session: {
    accessCookie: 'hris_at',
    refreshCookie: 'hris_rt',
    csrfCookie: 'hris_csrf',
    sessionIdCookie: 'hris_sid',
    hours: number('SESSION_HOURS', 8),
    // Behind a proxy that terminates TLS (Vercel, Nginx) this stays true and
    // the cookies are still marked Secure.
    secureCookies: bool('SECURE_COOKIES', isProduction || onVercel),
    sameSite: optional('COOKIE_SAMESITE', 'strict')
  },

  // The scheduler's shared secret. Vercel sends it as a bearer token on the
  // cron request; with nothing configured the scheduled route refuses
  // everyone, which is the right default for a job that writes payroll.
  cronSecret: optional('CRON_SECRET', ''),

  security: {
    trustProxy: bool('TRUST_PROXY', isProduction || onVercel),
    maxUploadBytes: number('MAX_UPLOAD_BYTES', 10 * 1024 * 1024),
    maxJsonBytes: number('MAX_JSON_BYTES', 512 * 1024),
    loginWindowMinutes: number('LOGIN_WINDOW_MINUTES', 15),
    maxFailedLogins: number('MAX_FAILED_LOGINS', 5),
    apiRateLimit: number('API_RATE_LIMIT', 300),
    signedUrlSeconds: number('SIGNED_URL_SECONDS', 120),
    hstsSeconds: number('HSTS_SECONDS', 15552000)
  },

  bootstrap: {
    adminEmail: optional('BOOTSTRAP_ADMIN_EMAIL'),
    adminPassword: optional('BOOTSTRAP_ADMIN_PASSWORD'),
    adminName: optional('BOOTSTRAP_ADMIN_NAME', 'HR Administrator')
  }
};

if (config.isProduction && !config.session.secureCookies) {
  console.warn('[config] SECURE_COOKIES is off in production: session cookies will be sent over plain HTTP.');
}

module.exports = config;
