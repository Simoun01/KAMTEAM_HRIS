'use strict';
/**
 * KAM TEAM HRIS - web edition.
 *
 * The desktop build kept its data in JSON files next to the executable and
 * trusted the window it rendered. This serves the same HRIS over HTTP with
 * Supabase Postgres behind it, and moves the security that matters into the
 * database: row level security per role, dated payroll rules applied by a
 * trigger, an append-only audit trail.
 *
 * The browser never receives a Supabase key or token. It talks to this
 * server; this server talks to Supabase with the signed-in user's JWT.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config/env');
const security = require('./middleware/security');
const { attachSession, blockEmployeeFromAdminApi } = require('./middleware/auth');
const { HttpError } = require('./lib/errors');
const { asyncRoute } = require('./lib/http');
const { adminClient } = require('./lib/supabase');

/**
 * Serve the built pages when they exist, and the sources when they do not.
 *
 * `npm run build` writes dist/ with hashed, minified assets — that is what a
 * deployment serves. Without a build (a fresh checkout, the test suite) the
 * same routes serve app/ unbuilt, so nothing has to be built just to run the
 * API. During development Vite serves the pages itself and proxies /api here,
 * so neither of these paths is used.
 */
const BUILT_DIR = path.join(__dirname, '..', 'dist');
const SOURCE_DIR = path.join(__dirname, '..', 'app');
const APP_DIR = fs.existsSync(path.join(BUILT_DIR, 'index.html')) ? BUILT_DIR : SOURCE_DIR;
const app = express();

// Behind a TLS-terminating proxy, req.ip and req.protocol must come from the
// forwarded headers or rate limiting and cookie security both misread them.
app.set('trust proxy', config.security.trustProxy ? 1 : false);
app.set('x-powered-by', false);
app.set('etag', 'strong');

app.use(security.headers());
app.use(...security.extraParsers);
app.use(security.extraHeaders);
app.use(express.json({ limit: config.security.maxJsonBytes }));
app.use(express.urlencoded({ extended: false, limit: config.security.maxJsonBytes }));

// ------------------------------- health -------------------------------
// Public, and deliberately thin: whether the process is up and whether it can
// reach its database. No version detail, no configuration, no counts.

app.get('/api/health', asyncRoute(async (req, res) => {
  const started = Date.now();
  const { error } = await adminClient().from('app_settings').select('key').limit(1);
  res.status(error ? 503 : 200).json({
    status: error ? 'degraded' : 'ok',
    database: error ? 'unreachable' : 'ok',
    latency_ms: Date.now() - started
  });
}));

// ------------------------------- the API ------------------------------

app.use('/api', security.apiLimiter, security.originGuard);
app.use('/api', attachSession);
app.use('/api', security.csrfGuard);

app.use('/api/auth', require('./routes/auth'));

// The host's scheduler, which carries a shared secret rather than a session.
// Mounted before the Employee confinement below because it has no session at
// all, and it authenticates itself.
app.use('/api/scheduled', require('./routes/scheduled'));

// Past this point an Employee account is confined to /api/portal.
app.use('/api', blockEmployeeFromAdminApi);
app.use('/api/portal', require('./routes/portal'));
app.use('/api/documents', require('./routes/documents'));
app.use('/api/accounts', require('./routes/accounts'));
app.use('/api', require('./routes/changes'));
app.use('/api', require('./routes/oversight'));
app.use('/api', require('./routes/modules'));

app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'No such API route' });
});

// ------------------------------ the pages -----------------------------

const page = file => (req, res, next) => {
  const target = path.join(APP_DIR, file);
  // On a host that serves the built pages from a CDN, this process holds the
  // API and nothing else; answer honestly rather than failing on a missing file.
  if (!fs.existsSync(target)) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(target, error => (error ? next(error) : undefined));
};

// The sign-in page is the front door. The HR application lives at /app, so
// an address bar showing / is never a half-loaded shell waiting on a session
// check — vercel.json redirects the same way.
app.get('/', (req, res) => res.redirect('/login'));
app.get('/app', page('app.html'));
app.get('/login', page('login.html'));
app.get('/portal', page('portal.html'));

app.use(express.static(APP_DIR, {
  index: false,
  dotfiles: 'ignore',
  etag: true,
  maxAge: config.isProduction ? '1h' : 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
  }
}));

app.use((req, res) => {
  res.status(404);
  if (req.accepts('html')) return page('app.html')(req, res);
  res.json({ error: 'Not found' });
});

// --------------------------- error handling ---------------------------
// One shape for every failure, and nothing internal in the response body.

app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
  if (error?.type === 'entity.too.large' || error?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'That upload is larger than this server accepts' });
  }
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'The request body is not valid JSON' });
  }
  if (error instanceof HttpError) {
    if (error.status >= 500) console.error(`[${req.method} ${req.path}]`, error.message);
    return res.status(error.status).json({ error: error.message, ...(error.details ? { fields: error.details } : {}) });
  }
  console.error(`[${req.method} ${req.path}] unhandled:`, error);
  res.status(500).json({ error: 'Something went wrong on the server. The incident has been logged.' });
});

// ------------------------------- startup ------------------------------

function start() {
  const server = app.listen(config.port, config.host, () => {
    console.log(`\n${config.appName} - web edition`);
    console.log(`  listening on  http://${config.host}:${config.port}`);
    console.log(`  database      ${config.supabase.url}`);
    console.log(`  environment   ${config.nodeEnv}`);
    console.log(`  token check   ${config.supabase.jwtSecret ? 'local (JWT secret configured)' : 'Supabase Auth API'}`);
    if (!config.session.secureCookies) {
      console.log('  cookies       not marked Secure (development); set SECURE_COOKIES=true behind HTTPS');
    }
    console.log('');
  });

  const shutdown = signal => {
    console.log(`\n${signal} received; finishing in-flight requests.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', reason => console.error('[unhandledRejection]', reason));
  return server;
}

if (require.main === module) start();
module.exports = { app, start };
