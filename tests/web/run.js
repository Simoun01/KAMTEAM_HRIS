#!/usr/bin/env node
'use strict';
/**
 * Test suite for the web edition. Runs offline: no Supabase project is
 * needed. It checks the parts that decide whether the security holds —
 * token verification, request validation, the session and CSRF middleware,
 * the response headers — and asserts the invariants the SQL migrations are
 * supposed to keep.
 *
 *   npm test
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

// Stand-in configuration: enough for the modules to load, pointing nowhere.
process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test-project.supabase.co';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-key';
process.env.SUPABASE_JWT_SECRET = 'test-jwt-secret-value-for-the-suite';
process.env.SECURE_COOKIES = 'false';
process.env.PORT = '0';

const ROOT = path.join(__dirname, '..', '..');
const results = { passed: 0, failed: 0 };

// A deliberately small harness: a list of [group, name, fn].
const tests = [];
const test = (group, name, fn) => tests.push({ group, name, fn });

// ---------------------------------------------------------------------------
// JWT verification
// ---------------------------------------------------------------------------
const { verifyHS256, decode, secondsUntilExpiry } = require(path.join(ROOT, 'src/lib/jwt'));

const SECRET = process.env.SUPABASE_JWT_SECRET;
const b64 = object => Buffer.from(JSON.stringify(object)).toString('base64url');
function signToken(claims, { secret = SECRET, alg = 'HS256' } = {}) {
  const header = b64({ alg, typ: 'JWT' });
  const payload = b64(claims);
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}
const futureClaims = (extra = {}) => ({
  sub: '11111111-1111-4111-8111-000000000001',
  email: 'hr@example.com',
  exp: Math.floor(Date.now() / 1000) + 600,
  app_metadata: { hris_role: 'HR Administrator' },
  ...extra
});

test('jwt', 'accepts a token signed with the project secret', () => {
  const result = verifyHS256(signToken(futureClaims()), SECRET);
  assert.ok(result.claims, 'expected the claims back');
  assert.strictEqual(result.claims.app_metadata.hris_role, 'HR Administrator');
});

test('jwt', 'rejects a token signed with another secret', () => {
  const result = verifyHS256(signToken(futureClaims(), { secret: 'not-the-secret' }), SECRET);
  assert.strictEqual(result.error, 'signature');
});

test('jwt', 'rejects a token whose payload was edited after signing', () => {
  const token = signToken(futureClaims({ app_metadata: { hris_role: 'Viewer' } }));
  const [header, , signature] = token.split('.');
  const tampered = [header, b64(futureClaims({ app_metadata: { hris_role: 'HR Administrator' } })), signature].join('.');
  assert.strictEqual(verifyHS256(tampered, SECRET).error, 'signature');
});

test('jwt', 'rejects an expired token', () => {
  const result = verifyHS256(signToken(futureClaims({ exp: Math.floor(Date.now() / 1000) - 5 })), SECRET);
  assert.strictEqual(result.error, 'expired');
});

test('jwt', 'refuses the "none" algorithm', () => {
  const header = b64({ alg: 'none', typ: 'JWT' });
  const payload = b64(futureClaims());
  assert.strictEqual(verifyHS256(`${header}.${payload}.`, SECRET).error, 'algorithm');
});

test('jwt', 'decode reads claims but is not treated as verification', () => {
  const token = signToken(futureClaims());
  assert.strictEqual(decode(token).email, 'hr@example.com');
  assert.ok(secondsUntilExpiry(token) > 0 && secondsUntilExpiry(token) <= 600);
});

// ---------------------------------------------------------------------------
// Request validation
// ---------------------------------------------------------------------------
const schemas = require(path.join(ROOT, 'src/lib/schemas'));

test('schemas', 'payroll rejects client-supplied amounts', () => {
  const result = schemas.payroll.safeParse({
    employee_id: '11111111-1111-4111-8111-000000000001',
    period: '2026-12',
    final_salary: 999999,
    base_salary: 999999
  });
  assert.strictEqual(result.success, false, 'computed payroll columns must not be accepted');
  const fields = result.error.issues.map(issue => issue.message).join(' ');
  assert.match(fields, /Unrecognized key/);
});

test('schemas', 'payroll accepts the inputs it should', () => {
  const result = schemas.payroll.safeParse({
    employee_id: '11111111-1111-4111-8111-000000000001',
    period: '2026-12',
    onsite_hours_per_week: '32',
    wfh_hours_per_week: '8',
    overtime_hours: '4'
  });
  assert.ok(result.success, JSON.stringify(result.error?.issues));
  assert.strictEqual(result.data.onsite_hours_per_week, 32);
  assert.strictEqual(result.data.status, 'Draft');
});

test('schemas', 'password policy requires length and mixed classes', () => {
  const password = schemas.password();
  for (const weak of ['short1A!', 'alllowercase1!', 'ALLUPPERCASE1!', 'NoDigitsHere!', 'NoSymbol123abc']) {
    assert.strictEqual(password.safeParse(weak).success, false, `${weak} should be refused`);
  }
  assert.ok(password.safeParse('Str0ng-Passphrase!').success);
});

test('schemas', 'employee email is normalised and required fields enforced', () => {
  const result = schemas.employee.safeParse({
    employee_no: 'EMP-1', first_name: ' Ana ', last_name: 'Cruz',
    email: 'ANA@Example.COM ', department: 'IT', hire_date: '2026-01-05'
  });
  assert.ok(result.success);
  assert.strictEqual(result.data.email, 'ana@example.com');
  assert.strictEqual(result.data.first_name, 'Ana');
  assert.strictEqual(schemas.employee.safeParse({ employee_no: 'EMP-1' }).success, false);
});

test('schemas', 'leave rejects an end date before the start', () => {
  const base = {
    employee_id: '11111111-1111-4111-8111-000000000001',
    type: 'Vacation Leave', start_date: '2026-12-10', end_date: '2026-12-01', days: 1
  };
  assert.strictEqual(schemas.leave.safeParse(base).success, false);
  assert.ok(schemas.leave.safeParse({ ...base, end_date: '2026-12-12', days: 3 }).success);
});

test('schemas', 'HR can add pay categories, but Regular must stay', () => {
  const categories = {
    'Regular': { type: 'hourly', label: 'Regular', onsite_rate: 75, wfh_rate: 18.75, overtime_rate: 40 },
    'B-Trainee': { type: 'daily', label: 'B-Trainee', daily_rate: 150, max_paid_days: 5 },
    'P-Trainee': { type: 'daily', label: 'P-Trainee', daily_rate: 250, max_paid_days: 5 },
    'Team Leader': { type: 'manual', label: 'Team Leader' }
  };
  assert.ok(schemas.payrollRules.safeParse({ effective_from: '2026-12-01', categories }).success);
  const custom = { ...categories, 'Project-based': { type: 'daily', daily_rate: 500, max_paid_days: 6 } };
  const parsed = schemas.payrollRules.safeParse({ effective_from: '2026-12-01', categories: custom });
  assert.ok(parsed.success, 'a category HR names should be accepted');
  assert.strictEqual(parsed.data.categories['Project-based'].label, 'Project-based', 'the label follows the name');
  const { Regular, ...withoutRegular } = categories;
  assert.strictEqual(schemas.payrollRules.safeParse({ effective_from: '2026-12-01', categories: withoutRegular }).success, false,
    'Regular is what a new employee is paid as, so it cannot be removed');
  assert.strictEqual(schemas.payrollRules.safeParse({
    effective_from: '2026-12-01', categories: { ...categories, '<b>x</b>': { type: 'manual' } }
  }).success, false, 'a category name is plain words');
  assert.strictEqual(schemas.payrollRules.safeParse({
    effective_from: '2026-12-01', categories: { ...categories, Weekly: { type: 'monthly' } }
  }).success, false, 'only the three pay methods exist');
  assert.ok(schemas.employee.safeParse({
    employee_no: 'EMP-1', first_name: 'A', last_name: 'B', email: 'a@b.com', department: 'IT',
    hire_date: '2026-01-01', employee_category: 'Project-based'
  }).success, 'an employee can be put in a category HR made');
});

test('schemas', 'an Employee account must be linked to an employee record', () => {
  const base = { username: 'a.b', email: 'a@b.com', full_name: 'A B', password: 'Str0ng-Passphrase!' };
  assert.strictEqual(schemas.account.safeParse({ ...base, role: 'Employee' }).success, false);
  assert.ok(schemas.account.safeParse({
    ...base, role: 'Employee', employee_id: '11111111-1111-4111-8111-000000000001'
  }).success);
  assert.ok(schemas.account.safeParse({ ...base, role: 'Viewer' }).success);
  // Without a username there is nothing to sign in with.
  const { username, ...noUsername } = base;
  assert.strictEqual(schemas.account.safeParse({ ...noUsername, role: 'Viewer' }).success, false);
});

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------
const { csvCell, toCsv } = require(path.join(ROOT, 'src/lib/csv'));

test('csv', 'quotes a formula so a spreadsheet does not run it', () => {
  assert.strictEqual(csvCell('=HYPERLINK("http://x","click")'), '"\'=HYPERLINK(""http://x"",""click"")"');
  assert.strictEqual(csvCell('+1-555'), '"\'+1-555"');
  assert.strictEqual(csvCell('Ana Cruz'), '"Ana Cruz"');
  assert.strictEqual(csvCell(null), '""');
});

test('csv', 'builds a document with a header row', () => {
  const output = toCsv(['a', 'b'], [{ a: 1, b: 'two' }]);
  assert.strictEqual(output, 'a,b\r\n"1","two"');
});

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
const { csrfGuard, originGuard } = require(path.join(ROOT, 'src/middleware/security'));

const fakeRequest = (overrides = {}) => ({
  method: 'POST', path: '/api/employees', cookies: {}, headers: {}, protocol: 'http',
  get(name) { return this.headers[String(name).toLowerCase()]; },
  socket: { remoteAddress: '127.0.0.1' },
  ...overrides
});
const runMiddleware = (middleware, req) => new Promise(resolve => {
  middleware(req, { setHeader() {}, cookie() {} }, error => resolve(error || null));
});

test('middleware', 'CSRF guard lets a read through', async () => {
  assert.strictEqual(await runMiddleware(csrfGuard, fakeRequest({ method: 'GET' })), null);
});

test('middleware', 'CSRF guard refuses a write with no token', async () => {
  const error = await runMiddleware(csrfGuard, fakeRequest());
  assert.ok(error, 'expected a rejection');
  assert.strictEqual(error.status, 403);
});

test('middleware', 'CSRF guard refuses a mismatched token', async () => {
  const error = await runMiddleware(csrfGuard, fakeRequest({
    cookies: { hris_csrf: 'aaaaaaaaaaaaaaaa' }, headers: { 'x-csrf-token': 'bbbbbbbbbbbbbbbb' }
  }));
  assert.strictEqual(error.status, 403);
});

test('middleware', 'CSRF guard accepts a matching token', async () => {
  const token = crypto.randomBytes(32).toString('base64url');
  const error = await runMiddleware(csrfGuard, fakeRequest({
    cookies: { hris_csrf: token }, headers: { 'x-csrf-token': token }
  }));
  assert.strictEqual(error, null);
});

test('middleware', 'origin guard refuses a cross-site write', async () => {
  const error = await runMiddleware(originGuard, fakeRequest({
    headers: { origin: 'https://attacker.example', host: 'hris.internal' }
  }));
  assert.ok(error && error.status === 403);
});

test('middleware', 'origin guard accepts a same-origin write', async () => {
  const error = await runMiddleware(originGuard, fakeRequest({
    headers: { origin: 'http://hris.internal', host: 'hris.internal' }
  }));
  assert.strictEqual(error, null);
});

// ---------------------------------------------------------------------------
// The server, end to end over HTTP (no database)
// ---------------------------------------------------------------------------
const { app } = require(path.join(ROOT, 'src/server'));

let server;
let baseUrl;

async function startServer() {
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}
const call = (method, pathname, { headers = {}, body } = {}) =>
  fetch(baseUrl + pathname, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined, redirect: 'manual'
  });

test('http', 'an unauthenticated read is refused with 401', async () => {
  const response = await call('GET', '/api/employees');
  assert.strictEqual(response.status, 401);
  assert.strictEqual((await response.json()).error, 'Authentication required');
});

test('http', 'the change feed is not readable without a session', async () => {
  // It names which modules have changed, so it answers to a session like
  // every other read, not to anyone who asks.
  const response = await call('GET', '/api/changes');
  assert.strictEqual(response.status, 401);
  assert.strictEqual((await response.json()).error, 'Authentication required');
});

test('http', 'every API response carries the hardening headers', async () => {
  const response = await call('GET', '/api/employees');
  assert.strictEqual(response.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(response.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(response.headers.get('referrer-policy'), 'no-referrer');
  assert.strictEqual(response.headers.get('cache-control'), 'no-store');
  assert.ok(!response.headers.get('x-powered-by'), 'the server should not announce itself');
  const csp = response.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.ok(!csp.includes("'unsafe-inline'"), 'the policy must not allow inline script');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(response.headers.get('permissions-policy') || '', /camera=\(\)/);
});

test('http', 'a write with no CSRF token is refused before authentication is considered', async () => {
  const response = await call('POST', '/api/employees', { body: { employee_no: 'EMP-9' } });
  assert.strictEqual(response.status, 403);
  assert.match((await response.json()).error, /CSRF/);
});

test('http', 'an unknown API route answers with JSON, not the application page', async () => {
  const response = await call('GET', '/api/does-not-exist');
  assert.strictEqual(response.status, 404);
  assert.strictEqual((await response.json()).error, 'No such API route');
});

test('http', 'sign-in validates its input before touching the database', async () => {
  const token = crypto.randomBytes(32).toString('base64url');
  const response = await call('POST', '/api/auth/login', {
    headers: { Cookie: `hris_csrf=${token}`, 'X-CSRF-Token': token },
    body: { username: 'someone@example.com', password: '' }
  });
  assert.strictEqual(response.status, 400);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.fields) && payload.fields.length >= 1);
});

test('http', 'a signed-out visitor can be issued the CSRF token sign-in needs', async () => {
  const response = await call('GET', '/api/auth/csrf');
  assert.strictEqual(response.status, 200, 'the sign-in page must be able to ask for a token');
  const token = (await response.json())?.data?.csrf_token;
  assert.ok(token && token.length >= 20, 'no token was returned');

  // The guard compares the header against the cookie, so the cookie has to be
  // set in the same response, and it has to be readable by the page.
  const setCookie = response.headers.get('set-cookie') || '';
  assert.match(setCookie, /hris_csrf=/, 'the token was not set as a cookie');
  assert.ok(!/httponly/i.test(setCookie), 'the page has to read this one back');
  assert.ok(setCookie.includes(token), 'the cookie and the returned token must match');
});

test('http', 'that token then lets a write through the CSRF guard', async () => {
  const issued = await call('GET', '/api/auth/csrf');
  const token = (await issued.json())?.data?.csrf_token;
  const response = await call('POST', '/api/auth/login', {
    headers: { Cookie: `hris_csrf=${token}`, 'X-CSRF-Token': token },
    body: { username: 'nobody', password: 'wrong-but-well-formed' }
  });
  assert.notStrictEqual(response.status, 403, 'the token the server issued was refused');
});

test('http', 'the session endpoint reports no session rather than failing', async () => {
  const response = await call('GET', '/api/auth/session');
  assert.strictEqual(response.status, 401);
  assert.strictEqual((await response.json()).error, 'Not signed in');
});

test('http', 'health reports a degraded database instead of crashing', async () => {
  const response = await call('GET', '/api/health');
  assert.ok([200, 503].includes(response.status));
  const payload = await response.json();
  assert.ok(['ok', 'degraded'].includes(payload.status));
  assert.ok(!('version' in payload), 'health should not advertise the build');
});

test('http', 'the sign-in page and the application shell are served', async () => {
  for (const pathname of ['/app', '/login', '/portal']) {
    const response = await call('GET', pathname);
    assert.strictEqual(response.status, 200, `${pathname} should be served`);
    assert.match(response.headers.get('content-type') || '', /text\/html/);
    assert.strictEqual(response.headers.get('cache-control'), 'no-store');
  }
});

test('http', 'a malformed JSON body is a 400, not a stack trace', async () => {
  const token = crypto.randomBytes(32).toString('base64url');
  const response = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `hris_csrf=${token}`, 'X-CSRF-Token': token },
    body: '{not json'
  });
  assert.strictEqual(response.status, 400);
  assert.match((await response.json()).error, /not valid JSON/);
});

// ---------------------------------------------------------------------------
// Seeded accounts
// ---------------------------------------------------------------------------

const seedScript = fs.readFileSync(path.join(ROOT, 'scripts', 'seed-accounts.js'), 'utf8');
const seededRoles = [...seedScript.matchAll(/\{\s*username:\s*'[^']+',([\s\S]*?)\n\s*\}/g)]
  .map(([, body]) => ({
    email: body.match(/email:\s*'([^']+)'/)?.[1],
    role: body.match(/role:\s*'([^']+)'/)?.[1]
  }))
  .filter(account => account.email && account.role);

test('accounts', 'the seeded accounts carry roles the permission matrix knows', () => {
  assert.ok(seededRoles.length >= 2, 'expected the seeded accounts to be listed');
  assert.ok(seededRoles.some(account => account.role === 'HR Administrator'),
    'at least one seeded account must be able to administer the system');
  const matrixRoles = new Set((sql.match(/\('([^']+)','[a-z_]+',(?:true|false)/g) || [])
    .map(entry => entry.slice(2, entry.indexOf("',")) ));
  for (const { email, role } of seededRoles) {
    assert.ok(schemas.enums.ROLES.includes(role), `${email}: ${role} is not a role`);
    if (role !== 'Employee') {
      assert.ok(matrixRoles.has(role), `${email}: ${role} has no rows in role_permissions`);
    }
  }
});

const seedSql = fs.readFileSync(path.join(ROOT, 'supabase', 'seed.sql'), 'utf8');

test('accounts', 'seed.sql creates the same accounts the script provisions', () => {
  for (const { email, role } of seededRoles) {
    assert.ok(seedSql.includes(email), `seed.sql does not create ${email}`);
    assert.ok(seedSql.includes(role), `seed.sql does not mention the ${role} role`);
  }
  // Both entry points must agree on how many accounts exist, or running one
  // after the other leaves an account nobody meant to create.
  // Only the addresses in the seeded tuples: an address mentioned elsewhere,
  // such as a retired account being cleaned up, is not one it creates.
  const inSql = [...seedSql.matchAll(/\('[a-z0-9._-]+',\s*'([^']+@[^']+)'/g)]
    .map(([, email]) => email);
  assert.deepStrictEqual([...new Set(inSql)].sort(), seededRoles.map(a => a.email).sort());
});

test('accounts', 'both seeds give every account the username it signs in with', () => {
  const inScript = [...seedScript.matchAll(/username: '([a-z0-9._-]+)'/g)].map(([, name]) => name);
  assert.strictEqual(inScript.length, seededRoles.length, 'every seeded account needs a username');
  for (const name of inScript) {
    assert.ok(seedSql.includes(`('${name}',`), `seed.sql does not seed the username ${name}`);
    assert.doesNotThrow(() => schemas.login.parse({ username: name, password: 'x' }),
      `${name} is not a username the sign-in form would accept`);
  }
});

test('accounts', 'sign-in takes a username, and refuses an email address', () => {
  assert.ok(!schemas.login.safeParse({ username: 'someone@kamteam.ph', password: 'x' }).success,
    'an email address must not be accepted where a username is asked for');
  assert.ok(!schemas.login.safeParse({ email: 'someone@kamteam.ph', password: 'x' }).success,
    'the old email field must no longer be accepted');
  assert.strictEqual(schemas.login.parse({ username: '  Siedel  ', password: 'x' }).username, 'siedel',
    'a username is matched without regard to case or stray spaces');
});

test('accounts', 'the SQL seed writes a usable sign-in, not just a profile row', () => {
  assert.match(seedSql, /insert into auth\.users/, 'no auth user is created');
  assert.match(seedSql, /crypt\(seed_password, gen_salt\('bf'\)\)/,
    'the password must be bcrypt-hashed the way Supabase Auth hashes it');
  assert.match(seedSql, /insert into auth\.identities/,
    'without an identity row the email provider has nothing to match and sign-in fails');
  assert.match(seedSql, /insert into public\.profiles/, 'no HRIS profile is created');
});

test('accounts', 'the SQL seed is safe to run twice', () => {
  assert.match(seedSql, /select id into existing_id from auth\.users/,
    'it must look for an existing account before creating one');
  assert.match(seedSql, /on conflict \(id\) do update set/, 'the profile upsert is missing');
  // Blank out quoted values first: seed text contains semicolons of its own,
  // and splitting on those would cut a statement short.
  const withoutLiterals = seedSql.replace(/'(?:[^']|'')*'/g, "''");
  for (const statement of withoutLiterals.split(';')) {
    const [, table] = statement.match(/insert into (?!auth\.)([a-z_.]+)/) || [];
    if (!table) continue;
    assert.match(statement, /on conflict|select /,
      `insert into ${table} has no conflict handling`);
  }
});

const employeeScript = fs.readFileSync(path.join(ROOT, 'scripts', 'seed-employee-accounts.js'), 'utf8');
/** The EMP- numbers in the list that follows `name`, up to its closing bracket. */
const listOf = (text, name) => {
  const start = text.indexOf(name);
  if (start < 0) return [];
  const open = text.slice(start).search(/(array\[|= \[)/);
  if (open < 0) return [];
  const body = text.slice(start + open, text.indexOf(']', start + open + 7));
  return [...body.matchAll(/'(EMP-\d+)'/g)].map(([, number]) => number);
};

test('accounts', 'both seeds give portal sign-ins to the same employees, and only them', () => {
  const inSql = listOf(seedSql, 'portal_employees');
  const inScript = listOf(employeeScript, 'PORTAL_EMPLOYEES');
  assert.ok(inSql.length, 'seed.sql should name the employees who get a sign-in');
  assert.deepStrictEqual(inSql, inScript, 'seed.sql and the script disagree on who gets a sign-in');
  // The earlier version handed one to every active employee; that is what
  // gave the demonstration records accounts nobody asked for.
  assert.doesNotMatch(seedSql, /e\.status = 'Active'\s+and not exists/,
    'employee sign-ins must come from the list, not from every active employee');
});

test('accounts', 'seed.sql creates exactly the listed employees, all on the payroll', () => {
  const seeded = [...seedSql.matchAll(/\('11111111-[0-9a-f-]+','(EMP-\d+)','[^']*','[^']*','([^']+)','[^']*','[^']*','[^']*','([^']+)'/g)];
  const numbers = seeded.map(([, number]) => number);
  // Everyone with a sign-in, plus EMP-1017 who signs in as `siedel`.
  assert.deepStrictEqual(numbers, [...listOf(seedSql, 'portal_employees'), 'EMP-1017']);
  for (const [, number, email, status] of seeded) {
    assert.doesNotMatch(email, /@example\.com$/, `${number} is a demonstration record`);
    // generate_payroll_rows covers these statuses; anything else is left off.
    assert.ok(['Active', 'Probationary', 'On Leave', 'Contractual', 'Intern'].includes(status),
      `${number} would not appear on the payroll as ${status}`);
  }
});

test('migrations', 'the audit trail can record a table keyed by something other than id', () => {
  // app_settings is keyed by `key`. Reading new.id there stopped every
  // settings write, and with it the payroll schedule migration.
  const definitions = sql.split(/create or replace function app\.audit_row\(\)/).slice(1);
  assert.ok(definitions.length, 'app.audit_row() is not defined');
  const latest = definitions[definitions.length - 1].split(/\$\$;/)[0];
  assert.doesNotMatch(latest, /(new|old)\.id::text/,
    'audit_row must not assume every audited table has an id column');
  assert.match(latest, /->> 'key'/, 'a table keyed by `key` needs its key recorded');
});

test('accounts', 'an employee who has a sign-in can still be deleted', () => {
  assert.match(sql, /before delete on public\.employees[\s\S]*?app\.close_accounts_of_deleted_employee/,
    'deleting the record would null the link an Employee account must keep');
  assert.match(sql, /function app\.close_accounts_of_deleted_employee[\s\S]*?'Disabled'/,
    'the account left behind must be disabled, not left able to sign in');
});

test('accounts', 'the seed password exists in one place only, and is overridable', () => {
  // Read the default out of the script rather than repeating it here: one
  // copy in the repository is the point of this test.
  const [, seedPassword] = seedScript.match(/process\.env\.SEED_PASSWORD \|\| '([^']+)'/) || [];
  assert.ok(seedPassword, 'the seed script should fall back to a default password');

  // seed.sql is the other seeding entry point and necessarily carries it too.
  // Everywhere else must not.
  const elsewhere = [
    ...fs.readdirSync(path.join(ROOT, 'src', 'routes')).map(name => path.join(ROOT, 'src', 'routes', name)),
    path.join(ROOT, 'src', 'middleware', 'auth.js'),
    path.join(ROOT, 'src', 'lib', 'schemas.js'),
    path.join(ROOT, 'src', 'config', 'env.js'),
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'docs', 'security.md')
  ];
  for (const file of elsewhere) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes(seedPassword),
      `${path.basename(file)} repeats the seed password`);
  }
});

test('routes', 'no route asks the user client for a session it does not hold', () => {
  // userClient() carries the access token as a header and keeps no session of
  // its own (persistSession is off), so any auth call that reads its own
  // storage fails with 'Auth session missing!' before a request is sent.
  // Account-level work belongs to the Admin API, after the route has checked
  // who is asking. Reads and writes through req.auth.db are fine: those go
  // over the wire with the token, and RLS decides.
  const dir = path.join(ROOT, 'src', 'routes');
  for (const name of fs.readdirSync(dir)) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(!/req\.auth\.db\.auth\./.test(source),
      `${name} calls the GoTrue client of a session-less user client`);
  }
});

test('routes', 'changing your own password re-checks the old one first', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'auth.js'), 'utf8');
  const route = source.slice(source.indexOf("router.post('/password'"));
  const body = route.slice(0, route.indexOf('router.get'));
  const reauth = body.indexOf('signInWithPassword');
  const change = body.indexOf('updateUserById');
  assert.ok(reauth > 0, 'the current password is no longer verified');
  assert.ok(change > 0, 'the new password is no longer set through the Admin API');
  assert.ok(reauth < change, 'the password is set before the old one is checked');
  assert.ok(/updateUserById\(\s*req\.auth\.userId/.test(body),
    'the account changed must be the one on the verified session, not one from the request');
});

// ---------------------------------------------------------------------------
// Working hours and overtime
// ---------------------------------------------------------------------------

test('hours', 'a shift splits into eight paid hours and overtime', async () => {
  // A Windows path is not a URL; pathToFileURL is what bridges the two.
  const { splitHours, minutesOfDay, PAID_HOURS_PER_DAY } =
    await import(require('url').pathToFileURL(path.join(APP_DIR, 'js', 'hours.js')).href);

  assert.strictEqual(PAID_HOURS_PER_DAY, 8);

  const cases = [
    ['09:00', '17:00', 8, 0, 'a full day is eight hours and no overtime'],
    ['09:00', '19:30', 8, 2.5, 'past the eighth hour is overtime, counted apart'],
    ['08:00', '12:00', 4, 0, 'a short day is short, not topped up to eight'],
    ['22:00', '06:00', 8, 0, 'a shift crossing midnight runs on into the next day'],
    ['22:00', '09:00', 8, 3, 'and its overtime is counted the same way'],
    ['09:00', '09:00', 0, 0, 'the same minute twice is no time at all']
  ];
  for (const [start, end, hours, overtime, why] of cases) {
    const split = splitHours(start, end, 'Present');
    assert.strictEqual(split.total_hours, hours, `${start}-${end}: ${why}`);
    assert.strictEqual(split.overtime_hours, overtime, `${start}-${end}: ${why}`);
  }

  // The two never overlap: payroll pays them at different rates, so an hour
  // counted in both would be paid twice.
  for (const [start, end] of cases) {
    const { total_hours: paid, overtime_hours: over } = splitHours(start, end, 'Present');
    assert.ok(paid <= 8, 'paid hours may never exceed the eight-hour day');
    assert.ok(paid === 8 || over === 0, 'overtime cannot begin before the eighth hour is used');
  }

  assert.deepStrictEqual(splitHours('09:00', '17:00', 'Absent'), { total_hours: 0, overtime_hours: 0 },
    'a day nobody worked is zero, whatever the clock says');
  assert.strictEqual(splitHours('09:00', '', 'Present'), null,
    'with no clock-out there is nothing to work out, and nothing to overwrite');
  assert.strictEqual(splitHours('', '', 'Present'), null);
  assert.strictEqual(minutesOfDay('25:00'), null, 'there is no twenty-fifth hour');
  assert.strictEqual(minutesOfDay('09:70'), null);
  assert.strictEqual(minutesOfDay('09:30'), 570);
});

test('hours', 'the database works out the same figures, and has the last word', () => {
  assert.match(sql, /create trigger attendance_compute_hours\s+before insert or update on public\.attendance/,
    'the figures that drive pay must not be taken on trust from a browser');
  const fn = sql.slice(sql.indexOf('create or replace function app.attendance_hours'));
  const body = fn.slice(0, fn.indexOf('drop trigger if exists attendance_compute_hours'));
  assert.match(body, /least\(worked, 8\)/, 'paid hours are capped at the eight-hour day');
  assert.match(body, /greatest\(worked - 8, 0\)/, 'overtime is what is left past the eighth hour');
  assert.match(body, /ended \+ 1440 - started/, 'a shift crossing midnight must not come out negative');
  assert.match(body, /new\.status = 'Absent'/, 'an absent day is zero hours');
  assert.match(body, /if started is null or ended is null then\s+return new;/,
    'a day entered without times must keep the figures it was given');

  // One rule, in one place: the portal's clock-out no longer sets the hours
  // itself, or an employee's own day would split differently from an
  // HR-entered one.
  const portal = sql.slice(sql.lastIndexOf('create or replace function public.portal_clock_out'));
  const portalBody = portal.slice(0, portal.indexOf('$$;'));
  assert.ok(!/set [\s\S]*total_hours\s*=/.test(portalBody),
    'the portal must leave the hours to the trigger');
});

test('hours', 'the form works them out and does not ask for them', () => {
  const screen = fs.readFileSync(path.join(APP_DIR, 'js', 'screens', 'hr.js'), 'utf8');
  const form = screen.slice(screen.indexOf('export const attendanceScreen'),
    screen.indexOf('// -------------------------------- leave'));
  assert.match(form, /recompute: values => splitHours/, 'the form must fill the figures in as it is typed');
  for (const field of ['total_hours', 'overtime_hours']) {
    const at = form.indexOf(`name: '${field}'`);
    assert.ok(at > 0, `${field} is missing from the form`);
    assert.ok(form.slice(at, at + 300).includes('readonly: true'),
      `${field} is worked out, so it must not be typed in`);
  }
  assert.match(form, /name: 'clock_in', label: 'Clock in', type: 'time'/,
    "a time picker, so '05:00' cannot mean five in the afternoon to the person and five in the morning to the database");

  const ui = fs.readFileSync(path.join(APP_DIR, 'js', 'ui.js'), 'utf8');
  assert.match(ui, /input\.readOnly = true/, 'a derived field is read-only');
  assert.ok(!/field\.readonly[\s\S]{0,80}disabled = true/.test(ui),
    'it must not be disabled: a disabled box is skipped on submit, and the figure still has to be sent');
  assert.match(ui, /if \(document\.activeElement === entry\.input\) continue;/,
    'a field someone is editing must not be typed over');
});

// ---------------------------------------------------------------------------
// Payroll that closes itself off
// ---------------------------------------------------------------------------
const autorun = require(path.join(ROOT, 'src/lib/autorun'));

test('payroll', 'an employee may be tagged with how often they are paid', () => {
  const schemas = require(path.join(ROOT, 'src/lib/schemas'));
  const base = {
    employee_no: 'EMP-1', first_name: 'A', last_name: 'B', email: 'a@b.com',
    department: 'IT', hire_date: '2026-01-01'
  };
  assert.strictEqual(schemas.employee.parse(base).pay_frequency, 'Weekly',
    'an employee created without a tag should get a usable default');
  assert.strictEqual(schemas.employee.parse({ ...base, pay_frequency: 'Monthly' }).pay_frequency, 'Monthly');
  assert.throws(() => schemas.employee.parse({ ...base, pay_frequency: 'Fortnightly' }),
    'only the cadences the database knows may be stored');

  const period = { from: '2026-12-01', to: '2026-12-07' };
  assert.strictEqual(schemas.payrollGenerate.parse(period).cadence, undefined);
  assert.strictEqual(schemas.payrollGenerate.parse({ ...period, cadence: 'monthly' }).cadence, 'monthly');
  assert.throws(() => schemas.payrollGenerate.parse({ ...period, cadence: 'daily' }));
  assert.throws(() => schemas.payrollGenerate.parse({ from: '2026-12-07', to: '2026-12-01' }),
    'a period may not end before it starts');
});

test('payroll', 'the check rides on traffic, and skips almost all of it', async () => {
  // Called on every live poll, so the cost of the calls in between has to be
  // nothing: the second call must not reach the database at all.
  assert.ok(autorun.ASK_EVERY_MS >= 30000,
    'asking more often than every half minute would put load on a heartbeat');
  assert.ok(autorun.CHECK_EVERY_MINUTES >= 1,
    'the database-side interval is what actually decides, and must be set');

  const first = autorun.maybeCloseDuePayroll();
  const second = autorun.maybeCloseDuePayroll();
  assert.strictEqual(await second, null, 'a call inside the interval must do nothing');
  await first;   // never rejects, whatever the database says
});

test('payroll', 'a failed check never fails the request it rode in on', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'autorun.js'), 'utf8');
  assert.match(source, /\.catch\(/, 'the check must swallow its own failures');

  const changes = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'changes.js'), 'utf8');
  assert.match(changes, /maybeCloseDuePayroll\(\);/,
    'the live poll should start the check');
  assert.ok(!/await maybeCloseDuePayroll/.test(changes),
    'the poll must not wait for it: a slow check would slow every screen');
});

test('payroll', 'nothing is scheduled outside the application any more', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(!config.crons, "generation rides on the application's own traffic, not on a cron");
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'routes', 'scheduled.js')),
    'the scheduled route should be gone with the scheduler');
  const env = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.ok(!env.includes('CRON_SECRET'), 'a secret nothing uses must not be left in the example');
});

// ---------------------------------------------------------------------------
// Live screens
// ---------------------------------------------------------------------------
const changes = require(path.join(ROOT, 'src/routes/changes'));

test('live', 'the cursor survives a round trip and rejects anything else', () => {
  // The browser treats the cursor as opaque and hands it straight back, so
  // the only thing that matters is that it comes back as it went out, and
  // that nothing else is mistaken for one.
  const round = changes.parseCursor(changes.formatCursor(1234, 56));
  assert.deepStrictEqual(round, { audit: 1234, security: 56 });
  assert.deepStrictEqual(changes.parseCursor(changes.formatCursor(0, 0)), { audit: 0, security: 0 });
  for (const bad of ['', null, undefined, 'a1', 'a1.s', 'aN.sN', '1.2', 'a-1.s2', "a1.s2'; drop table"]) {
    assert.strictEqual(changes.parseCursor(bad), null, `${JSON.stringify(bad)} was accepted as a cursor`);
  }
});

test('live', 'the feed is built from the trail, and reports only what it may', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'changes.js'), 'utf8');
  assert.ok(source.includes("from('audit_logs')"),
    'the feed should read the trail every change already writes, not a table of its own');
  assert.match(source, /req\.auth\.can\(module, 'read'\)/,
    'a module the caller may not read must not be named in the answer');
  assert.ok(/router\.get\('\/changes', requireAuth/.test(source), 'the feed must require a session');
  assert.ok(changes.SCAN_LIMIT > 0 && changes.SCAN_LIMIT <= 2000,
    'one poll should look at a bounded number of rows');
});

test('live', 'the poller stops for a hidden tab and backs off on failure', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'live.js'), 'utf8');
  assert.ok(source.includes('document.hidden'), 'a hidden tab must not keep polling');
  assert.ok(source.includes('visibilitychange'), 'returning to the tab should refresh it at once');
  assert.match(source, /failures/, 'a failing request must back off rather than repeat at full rate');
  // It asks what changed; it never fetches records. Screens load their own
  // data, so there is one way for a list to be built, not two.
  assert.ok(!/api\.(list|create|update|remove)\(/.test(source),
    'live.js should not fetch records itself');
});

test('live', 'a refresh nobody asked for never interrupts an edit', () => {
  const live = fs.readFileSync(path.join(APP_DIR, 'js', 'live.js'), 'utf8');
  assert.match(live, /modal-backdrop/, 'an open dialog must count as busy');
  assert.match(live, /'INPUT', 'SELECT', 'TEXTAREA'/, 'a cursor in a field must count as busy');

  const resource = fs.readFileSync(path.join(APP_DIR, 'js', 'resource.js'), 'utf8');
  assert.match(resource, /watch\(module,/, 'list screens should subscribe to their own module');
  assert.match(resource, /quiet = false/, 'a live refresh must not blank the table to a spinner');
  assert.match(resource, /busy\(\)/, 'a live refresh must wait while the person is mid-edit');
});

test('frontend', 'the sidebar files every screen in exactly one section', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'app.js'), 'utf8');
  const table = source.slice(source.indexOf('const SCREENS = ['), source.indexOf('const available'));
  const ids = [...table.matchAll(/\{ id: '([^']+)'/g)].map(match => match[1]);

  const groups = source.slice(source.indexOf('const NAV_GROUPS = ['), source.indexOf('const OPEN_GROUPS'));
  const filed = [...groups.matchAll(/screens: \[([^\]]+)\]/g)]
    .flatMap(match => [...match[1].matchAll(/'([^']+)'/g)].map(inner => inner[1]));

  const seen = new Set();
  for (const id of filed) {
    assert.ok(!seen.has(id), `${id} is filed in two sections`);
    seen.add(id);
    assert.ok(ids.includes(id), `the sidebar files ${id}, which is not a screen`);
  }
  // A screen with a `parent` is opened from that screen, not the menu, and
  // is kept out of the sidebar on purpose (a payroll batch, its rows).
  const children = [...table.matchAll(/\{ id: '([^']+)'[^\n]*parent: '([^']+)'/g)];
  for (const [, id, parent] of children) {
    assert.ok(seen.has(parent), `${id} belongs under ${parent}, which is not in the sidebar`);
    assert.ok(!seen.has(id), `${id} is a child screen and should not also be in the sidebar`);
  }
  const childIds = children.map(([, id]) => id);
  // Overview is deliberately outside the sections: it is where the
  // application opens, and it should not be behind a closed heading.
  const loose = ids.filter(id => !seen.has(id) && !childIds.includes(id));
  assert.deepStrictEqual(loose, ['overview'],
    `these screens are in no section and would sit loose at the top: ${loose.join(', ')}`);

  // The four screens of one job belong together; that was the point.
  const timeAndPay = /id: 'time-pay'[\s\S]*?screens: \[([^\]]+)\]/.exec(groups);
  assert.ok(timeAndPay, 'the time and pay section is missing');
  for (const id of ['attendance', 'leave', 'payroll', 'payroll-rules']) {
    assert.ok(timeAndPay[1].includes(`'${id}'`), `${id} should sit with the rest of payroll`);
  }

  // What a first-time visitor sees: the daily work open, the rest a
  // heading each. Opening all five would leave the list as long as it was.
  const startsOpen = [...groups.matchAll(/id: '([^']+)'[\s\S]*?(?=\{ id: '|$)/g)]
    .filter(entry => /open: true/.test(entry[0]))
    .map(entry => entry[1]);
  assert.deepStrictEqual(startsOpen, ['people', 'time-pay'],
    'People and Time & pay should start open, and nothing else');
});

test('frontend', 'a section opens when it holds the screen you are on', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'app.js'), 'utf8');
  assert.match(source, /const group = groupOf\(id\);/,
    'setActive must know which section the screen is in');
  assert.match(source, /if \(section && section\.dataset\.open !== 'true'\) toggleGroup\(section, true\);/,
    'a screen reached from a bookmark must not be hidden inside a closed section');
  assert.match(source, /if \(!screens\.length\) continue;/,
    'a section whose screens this role cannot see must not be an empty heading');
  assert.match(source, /aria-expanded/, 'the toggle must say whether it is open');
  // Remembering is a convenience, and storage can throw or come back empty.
  const remembering = source.slice(source.indexOf('function openGroups'), source.indexOf('const groupOf'));
  assert.ok((remembering.match(/catch/g) || []).length >= 2,
    'every read and write of localStorage must be wrapped, or a private window breaks the sidebar');
});

test('live', 'every screen is covered, by its own module or a named list', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'app.js'), 'utf8');
  const table = source.slice(source.indexOf('const SCREENS = ['), source.indexOf('const available'));

  // Entries span more than one line once a screen names several modules, so
  // the table is split on the entries themselves rather than on lines.
  const entries = table.split('{ id:').slice(1);
  assert.ok(entries.length >= 18, `expected the full screen list, found ${entries.length}`);
  for (const entry of entries) {
    const id = /^ ?'([^']+)'/.exec(entry)[1];
    assert.ok(entry.includes('module:') || entry.includes('watches:'),
      `the ${id} screen names no module, so nothing would ever refresh it`);
  }

  // The dashboard and the reports are drawn from other modules' records, so
  // their own name would never tell them anything had changed.
  for (const id of ['overview', 'reports']) {
    const entry = entries.find(e => e.startsWith(` '${id}'`));
    assert.ok(entry.includes('watches:'), `${id} is built from other modules and must list them`);
  }

  assert.ok(source.includes('releaseWatchers()'),
    'leaving a screen must drop its subscriptions, or they accumulate');
  assert.ok(source.includes('startLive()'), 'nothing starts the poller');
});

// ---------------------------------------------------------------------------
// Serverless entry point
// ---------------------------------------------------------------------------

test('vercel', 'the function entry handles the request and starts no server', () => {
  const entry = require(path.join(ROOT, 'api', 'index.js'));
  assert.strictEqual(typeof entry, 'function', 'Vercel calls the export as a request handler');
  assert.strictEqual(entry.app, app, 'it must serve the same Express app the tests exercise');
});

test('vercel', 'the rewrite marker is unwound back into the path Express routes on', () => {
  const { restorePath } = require(path.join(ROOT, 'api', 'index.js'));
  // What the rewrite produces for POST /api/auth/login.
  assert.strictEqual(restorePath('/api?__vpath=auth/login'), '/api/auth/login');
  // Query strings survive, and the marker never reaches the route.
  assert.strictEqual(restorePath('/api?__vpath=employees&limit=10'), '/api/employees?limit=10');
  // Idempotent: a platform that kept the real path is left alone either way.
  assert.strictEqual(restorePath('/api/auth/login'), '/api/auth/login');
  assert.strictEqual(restorePath('/api/employees?__vpath=employees&limit=10'), '/api/employees?limit=10');
  // The bare /api root still resolves to a path Express can answer.
  assert.strictEqual(restorePath('/api?__vpath='), '/api');
});

test('vercel', 'the build is what gets deployed, and the API is a function', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.strictEqual(config.buildCommand, 'npm run build');
  assert.strictEqual(config.outputDirectory, 'dist', 'Vercel must serve the Vite build');
  assert.strictEqual(config.cleanUrls, true, '/login and /portal need the .html suffix dropped');
  assert.ok(config.functions['api/index.js'], 'the API function is not configured');

  // Outside Next.js, Vercel's file-system routing treats a catch-all API file
  // as one path segment, so /api/auth/login fell through to Vercel's own 404.
  // One rewrite, scoped to /api, sends every depth to the function instead.
  const [rewrite, ...extra] = config.rewrites || [];
  assert.ok(rewrite, 'nothing routes a nested /api path to the function');
  assert.strictEqual(rewrite.source, '/api/:path*');
  assert.match(rewrite.destination, /^\/api\?__vpath=:path\*$/,
    'the original path must be carried through, or Express cannot route it');
  // Anything broader would put every stylesheet through a function invocation.
  assert.strictEqual(extra.length, 0, 'static files should be served by the CDN, not rewritten');
});

test('vercel', 'hashed assets are cached hard and pages are not cached at all', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const headerFor = source => (config.headers.find(rule => rule.source === source)?.headers || [])
    .reduce((found, header) => (header.key === 'Cache-Control' ? header.value : found), '');
  assert.match(headerFor('/assets/(.*)'), /immutable/);
  assert.match(headerFor('/(app|login|portal)'), /no-store/);
});

test('vercel', 'the deployment excludes the records and the migrations', () => {
  const ignored = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  for (const entry of ['data/', 'storage/', '.env']) {
    assert.ok(ignored.includes(entry), `${entry} must not be uploaded to the host`);
  }
});

// ---------------------------------------------------------------------------
// Migration invariants
// ---------------------------------------------------------------------------
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const sql = fs.readdirSync(MIGRATIONS).sort()
  .map(name => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8')).join('\n');

const TABLES = [
  'employees', 'profiles', 'attendance', 'leave_requests', 'applicants', 'onboarding',
  'payroll', 'payroll_rule_versions', 'documents', 'performance_reviews', 'announcements',
  'tasks', 'portal_requests', 'app_settings', 'audit_logs', 'security_events',
  'login_attempts', 'user_sessions', 'role_permissions',
  'attendance_weekly_summaries', 'payroll_weekly_summaries'
];

test('migrations', 'every table exists and has row level security enabled', () => {
  for (const table of TABLES) {
    assert.match(sql, new RegExp(`create table ${table} \\(`), `table ${table} is missing`);
    assert.match(sql, new RegExp(`alter table ${table}\\s+enable row level security`),
      `row level security is not enabled on ${table}`);
  }
});

test('migrations', 'the audit trail has no insert, update or delete policy', () => {
  const policies = sql.match(/create policy [a-z_]+ on audit_logs[\s\S]*?;/g) || [];
  assert.ok(policies.length >= 1, 'expected a read policy on audit_logs');
  for (const policy of policies) {
    assert.match(policy, /for select/, 'audit_logs must only ever be readable');
  }
});

test('migrations', 'anon is revoked and nothing is granted to it', () => {
  assert.match(sql, /revoke all on all tables in schema public from anon/);
  assert.ok(!/to anon(,|\s*;)/.test(sql.replace(/revoke[\s\S]*?;/g, '')),
    'no privilege should be granted to the anon role');
});

test('migrations', 'payroll amounts are computed by a trigger, not supplied', () => {
  assert.match(sql, /create trigger payroll_apply_rules\s+before insert or update on payroll/);
  assert.match(sql, /new\.final_salary := round\(new\.base_salary \+ new\.overtime \+ new\.bonus/);
});

test('migrations', 'the original rates are carried over from the desktop edition', () => {
  const regular = sql.match(/'Regular',\s+jsonb_build_object\([^)]*\)/)[0];
  assert.match(regular, /'onsite_rate',75/);
  assert.match(regular, /'wfh_rate',18\.75/);
  assert.match(regular, /'overtime_rate',40/);
  assert.match(sql, /'B-Trainee',\s+jsonb_build_object\('type','daily'[^)]*'daily_rate',150/);
  assert.match(sql, /'P-Trainee',\s+jsonb_build_object\('type','daily'[^)]*'daily_rate',250/);
});

test('migrations', 'a released payslip is pinned to the figures released', () => {
  assert.match(sql, /app\.payslip_key/);
  assert.match(sql, /new\.portal_released := false/);
});

test('migrations', 'self-service functions re-check the caller', () => {
  for (const fn of ['portal_clock_in', 'portal_clock_out', 'portal_request_leave',
                    'portal_submit_request', 'portal_task_review']) {
    const body = sql.match(new RegExp(`create or replace function public\\.${fn}[\\s\\S]*?\\$\\$;`));
    assert.ok(body, `${fn} is missing`);
    assert.match(body[0], /app\.require_employee\(\)/, `${fn} must resolve the caller's own employee record`);
  }
});

test('migrations', 'HR operations check the permission matrix', () => {
  for (const fn of ['decide_leave', 'release_payslip', 'set_archived', 'purge_record']) {
    const body = sql.match(new RegExp(`create or replace function public\\.${fn}[\\s\\S]*?\\$\\$;`));
    assert.ok(body, `${fn} is missing`);
    assert.match(body[0], /app\.require\(/, `${fn} must check the permission matrix`);
  }
});

test('migrations', 'every definer function pins an empty search path', () => {
  const definers = sql.match(/create or replace function [\s\S]*?\$\$;/g) || [];
  for (const body of definers) {
    if (!/security definer/.test(body)) continue;
    assert.match(body, /set search_path = ''/,
      `a SECURITY DEFINER function does not pin its search path: ${body.slice(0, 90)}`);
  }
});

test('migrations', 'failed sign-in counters can be reset safely', () => {
  assert.match(sql, /create or replace function public\.reset_login_attempts\(/);
  assert.match(sql, /delete from public\.login_attempts a\s+where not a\.succeeded/);
  // text, not citext: the signature must not depend on where Supabase put
  // the citext extension, and the old overload has to go or the call is
  // ambiguous.
  assert.match(sql, /revoke execute on function public\.reset_login_attempts\(text, inet\) from public, anon, authenticated/);
  assert.match(sql, /grant\s+execute on function public\.reset_login_attempts\(text, inet\) to service_role/);
  assert.match(sql, /drop function if exists public\.reset_login_attempts\(citext, inet\)/);
  for (const account of ['siedel1', 'siedel', 'michael', 'faith']) {
    assert.ok(seedSql.includes(`select public.reset_login_attempts('${account}')`),
      `the seed leaves ${account} locked out`);
  }
});

test('migrations', 'a successful sign-in clears the failures before it', () => {
  // The lockout is checked before the password is, so a count that outlives
  // a successful sign-in can lock out someone who demonstrably knows it.
  const fn = sql.slice(sql.lastIndexOf('create or replace function public.record_login_attempt'));
  const onSuccess = fn.slice(fn.indexOf('if p_success then'), fn.indexOf('return;'));
  assert.match(onSuccess, /delete from public\.login_attempts a/,
    'a successful sign-in must retire the failed attempts for that account');
});

test('migrations', 'generating a period twice creates nothing the second time', () => {
  assert.match(sql, /create or replace function app\.generate_payroll_rows\(/);
  assert.match(sql, /on conflict \(employee_id, period\) where archived_at is null do nothing/,
    'two runs racing each other must not raise, and must not duplicate a row');
  assert.match(sql, /not exists \(\s*select 1 from public\.payroll p/,
    'an employee with a live row for the period must be skipped');
});

test('migrations', 'generating a period covers everyone on the books', () => {
  const fn = sql.slice(sql.indexOf('create or replace function app.generate_payroll_rows'));
  const body = fn.slice(0, fn.indexOf('revoke all on function app.generate_payroll_rows'));
  assert.match(body, /from public\.employees e/,
    'the period should be built from the employee list');
  assert.match(body, /left join worked w on w\.employee_id = e\.id/,
    'attendance must be a left join, or an employee with none is left out of the period');
  assert.ok(body.includes("e.archived_at is null"), 'an archived employee must not be paid');
});

test('migrations', 'payroll may be generated only with permission to write it', () => {
  const manual = sql.slice(sql.indexOf('create or replace function public.generate_payroll('));
  assert.match(manual.slice(0, manual.indexOf('$$;')), /app\.require\('payroll', 'write'\)/,
    'the manual route must check the permission matrix');
  // The shared body does no checking, so it must not be callable directly.
  assert.match(sql, /revoke all on function app\.generate_payroll_rows\(date, date, text, text\)\s+from public, anon, authenticated/);
});

test('migrations', 'generating by itself is reachable only by the service role', () => {
  // The server calls it on the application's behalf. A signed-in user must
  // not reach it, or they would generate payroll without the permission
  // public.generate_payroll insists on.
  assert.match(sql, /revoke all on function public\.payroll_autorun\(int\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.payroll_autorun\(int\) to service_role/);
  assert.match(sql, /revoke all on function app\.close_due_payroll\(date\) from public, anon, authenticated/,
    'the body that does the work must not be callable directly');
  // One way for payroll to generate itself, not two with different ideas of
  // when: the outside scheduler it replaced is dropped.
  assert.match(sql, /drop function if exists public\.run_scheduled_payroll\(date\)/);
});

test('migrations', 'the automatic run can be switched off and never repeats a period', () => {
  const fn = sql.slice(sql.indexOf('create or replace function app.close_due_payroll'));
  const body = fn.slice(0, fn.indexOf('revoke all on function app.close_due_payroll'));
  assert.match(body, /auto_generate/, 'automatic generation must be switchable off');
  assert.match(body, /already generated/, 'a period that exists must not be built twice');
  assert.match(body, /not due yet/, 'an unfinished period must not be generated');
});

test('migrations', 'a heartbeat check is cheap, and only one runs at a time', () => {
  const fn = sql.slice(sql.indexOf('create or replace function public.payroll_autorun'));
  const body = fn.slice(0, fn.indexOf('revoke all on function public.payroll_autorun'));
  assert.match(body, /checked recently/,
    'asking inside the interval must return without looking at payroll');
  assert.match(body, /pg_try_advisory_xact_lock/,
    'simultaneous callers must not all do the work');
  // Taken before the lock and again under it: a caller that waited may have
  // had the work done for it in the meantime.
  assert.ok(body.split('last_checked_at into checked').length - 1 >= 2,
    'the marker must be re-read under the lock');
  assert.match(sql, /create table if not exists job_runs/);
  assert.match(sql, /alter table job_runs enable row level security/,
    "the marker table belongs to the service role, not to a signed-in user");
});

test('migrations', 'every cadence produces a period, and a fortnight does not drift', () => {
  const fn = sql.slice(sql.lastIndexOf('create or replace function public.payroll_period_for'));
  const body = fn.slice(0, fn.indexOf('grant execute on function public.payroll_period_for'));
  for (const cadence of ['monthly', 'biweekly']) {
    assert.ok(body.includes(`'${cadence}'`), `the ${cadence} cadence is not handled`);
  }
  assert.match(body, /floor\(\(on_date - anchor\)::numeric \/ 14\)/,
    'a fortnight must be counted from the anchor by floor division, or it drifts before it');
  assert.match(sql, /'cadence', 'weekly'/, 'a default cadence must be seeded');
});

test('migrations', 'an employee carries the cadence they are paid on', () => {
  assert.match(sql, /create type pay_frequency as enum \('Weekly', 'Biweekly', 'Monthly'\)/);
  assert.match(sql, /alter table employees add column if not exists pay_frequency pay_frequency not null default 'Weekly'/);
  // The row remembers which cadence built it, so moving someone to another
  // one later does not rewrite what they were already paid under.
  assert.match(sql, /alter table payroll add column if not exists pay_frequency pay_frequency/);
});

test('migrations', 'a generation run pays only the people on that cadence', () => {
  const fn = sql.slice(sql.lastIndexOf('create or replace function app.generate_payroll_rows'));
  const body = fn.slice(0, fn.indexOf('revoke all on function app.generate_payroll_rows'));
  assert.match(body, /cadence is null or e\.pay_frequency = cadence/,
    'a weekly run must leave the monthly staff alone, and vice versa');
  assert.ok(body.includes('p_cadence text default null'),
    'omitting the cadence should still cover everyone, for a one-off range');
});

test('migrations', 'the automatic run closes every cadence in use, separately', () => {
  const fn = sql.slice(sql.indexOf('create or replace function app.close_due_payroll'));
  const body = fn.slice(0, fn.indexOf('revoke all on function app.close_due_payroll'));
  assert.match(body, /foreach cadence in array array\['weekly', 'biweekly', 'monthly'\]/,
    'each cadence has its own period and must be considered on its own');
  assert.match(body, /from public\.employees[\s\S]{0,160}pay_frequency = \(initcap\(cadence\)\)/,
    'a cadence nobody is paid on should be skipped rather than generating an empty period');
});

test('migrations', 'the access-token hook is reachable only by the auth service', () => {
  assert.match(sql, /grant execute on function public\.custom_access_token_hook\(jsonb\) to supabase_auth_admin/);
  assert.match(sql, /revoke execute on function public\.custom_access_token_hook\(jsonb\) from authenticated, anon, public/);
});

test('migrations', 'the Employee role is granted nothing in the permission matrix', () => {
  const matrix = sql.slice(sql.indexOf('insert into role_permissions'), sql.indexOf('create or replace function app.can'));
  assert.ok(!matrix.includes("('Employee',"), 'Employee access is row-scoped in policies, not granted by module');
});

test('migrations', 'one live attendance record per employee per day', () => {
  assert.match(sql, /create unique index attendance_employee_day_key on attendance \(employee_id, work_date\) where archived_at is null/);
});

test('migrations', 'the documents bucket is private', () => {
  assert.match(sql, /insert into storage\.buckets[\s\S]*?'hr-documents'[\s\S]*?false/);
  assert.match(sql, /set public = false/);
});

test('migrations', 'reporting views apply the caller\'s own policies', () => {
  const views = sql.match(/create or replace view [a-z_]+ with \(security_invoker = true\)/g) || [];
  assert.ok(views.length >= 7, `expected the reporting views to use security_invoker, found ${views.length}`);
  assert.ok(!/create or replace view [a-z_]+ as/.test(sql), 'a view without security_invoker would bypass row level security');
});

// ---------------------------------------------------------------------------
// Front-end invariants
// ---------------------------------------------------------------------------
const APP_DIR = path.join(ROOT, 'app');
const frontendFiles = [];
(function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else frontendFiles.push(full);
  }
})(APP_DIR);

test('frontend', 'the Vite build keeps the pages free of inline script', () => {
  const built = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(built, 'app.html'))) {
    // Nothing built in this checkout; `npm run build` covers it.
    return;
  }
  for (const page of ['app.html', 'login.html', 'portal.html']) {
    const html = fs.readFileSync(path.join(built, page), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(html),
      `the build inlined a script into ${page}; the CSP has no 'unsafe-inline'`);
    assert.ok(!/<style[\s>]/.test(html), `the build inlined a stylesheet into ${page}`);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
      assert.ok(fs.existsSync(path.join(built, asset)), `${page} references a missing ${asset}`);
    }
  }
});

test('frontend', 'no inline script or inline handler, so the strict CSP holds', () => {
  for (const file of frontendFiles.filter(name => name.endsWith('.html'))) {
    const html = fs.readFileSync(file, 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(html), `${path.basename(file)} contains an inline script`);
    assert.ok(!/\son(click|load|change|submit|input)=/i.test(html), `${path.basename(file)} uses an inline handler`);
    assert.ok(!/<style[\s>]/.test(html), `${path.basename(file)} contains an inline stylesheet`);
  }
});

test('frontend', 'a compensation rate version can be edited, not only replaced', () => {
  const routes = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'modules.js'), 'utf8');
  assert.ok(/payrollRules\.put\('\/:id'[\s\S]*?validateBody\(schemas\.payrollRules\)/.test(routes),
    'PUT /api/payroll-rules/:id should validate with the same schema as a new version');
  assert.ok(/create policy payroll_rules_update on payroll_rule_versions\s+for update/.test(sql),
    'without an update policy every edit is refused by row-level security');
  const screen = fs.readFileSync(path.join(APP_DIR, 'js', 'screens', 'payroll.js'), 'utf8');
  assert.ok(screen.includes("openRulesForm(row, container, { edit: true })"), 'each version needs an Edit button');
  assert.ok(screen.includes('api.put(`/api/payroll-rules/${id}`'), 'editing must update the version, not add one');
});

test('migrations', 'pay categories are names in the rules, not a fixed list', () => {
  assert.ok(/drop type if exists employee_category/.test(sql), 'the fixed enum should be gone');
  assert.ok(/create trigger employees_check_category/.test(sql), 'an employee category must be one the rules define');
  assert.ok(/new\.pay_basis :=/.test(sql), 'each payroll row records how it was calculated');
  const routes = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'modules.js'), 'utf8');
  assert.ok(routes.includes("payrollRules.get('/categories'"), 'forms need the category list');
  assert.ok(routes.includes('assertCategoriesInUseKept'), 'a category still in use may not be dropped');
});

test('frontend', 'HR keeps the departments: add, rename, remove and tag', () => {
  const routes = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'modules.js'), 'utf8');
  for (const route of ["departments.post('/',", "departments.post('/rename'", "departments.post('/remove'", "departments.post('/assign'"]) {
    assert.ok(routes.includes(route), `missing ${route}`);
  }
  assert.ok(/departments\.post\('\/rename'[\s\S]*?\.update\(\{ department: to \}\)\.eq\('department', from\)/.test(routes),
    'a rename should move everyone in the old department');
  assert.ok(!/departments\.[a-z]+\([^)]*requirePermission\('settings'/.test(routes),
    'HR keeps departments with the employees permission, not settings');
  const app = fs.readFileSync(path.join(APP_DIR, 'js', 'app.js'), 'utf8');
  assert.ok(/id: 'departments'[^\n]*parent: 'employees'/.test(app), 'Departments sits under Employees');
});

test('frontend', 'no Supabase key or client reaches the browser', () => {
  for (const file of frontendFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(!/supabase\.co/.test(source), `${path.basename(file)} references a Supabase URL`);
    assert.ok(!/service_role|SUPABASE_ANON_KEY|createClient\(/.test(source),
      `${path.basename(file)} looks like it talks to Supabase directly`);
    assert.ok(!/eyJ[A-Za-z0-9_-]{20,}/.test(source), `${path.basename(file)} contains something shaped like a JWT`);
  }
});

test('frontend', 'record values are written as text, never as markup', () => {
  for (const file of frontendFiles.filter(name => name.endsWith('.js'))) {
    const source = fs.readFileSync(file, 'utf8');
    const assignments = source.match(/\.innerHTML\s*=/g) || [];
    // ui.js has one deliberate route for markup built in that file itself.
    const allowed = path.basename(file) === 'ui.js' ? 1 : 0;
    assert.ok(assignments.length <= allowed,
      `${path.basename(file)} assigns innerHTML ${assignments.length} time(s)`);
  }
});

test('frontend', 'sign-in never sends the person back to the sign-in page', () => {
  // safeNext decides where a successful sign-in lands. It is lifted out of the
  // page and run here, because /login?next=/login used to be a loop: the form
  // accepted the password and then replaced the page with the form again.
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'login.js'), 'utf8');
  const start = source.indexOf('function safeNext');
  const end = source.indexOf(String.fromCharCode(10) + '}', start) + 2;
  assert.ok(start > 0 && end > start, 'safeNext is no longer declared in login.js');

  const safeNextFor = next => new Function('params', source.slice(start, end) + 'return safeNext;')(
    new URLSearchParams(next === null ? '' : { next })
  );

  assert.strictEqual(safeNextFor('/login')('/app'), '/app', 'next=/login must not be followed');
  assert.strictEqual(safeNextFor('/login?reason=expired')('/app'), '/app');
  assert.strictEqual(safeNextFor('//evil.example')('/app'), '/app', 'a protocol-relative URL is off-site');
  assert.strictEqual(safeNextFor('https://evil.example')('/app'), '/app');
  assert.strictEqual(safeNextFor(null)('/app'), '/app');
  assert.strictEqual(safeNextFor('/app#employees')('/app'), '/app#employees', 'an in-app path is kept');
});

test('frontend', 'a rejected sign-in shows the message instead of reloading', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'api.js'), 'utf8');
  const list = source.match(/const NO_BOUNCE = \[([^\]]*)\]/);
  assert.ok(list, 'api.js no longer names the endpoints that must not bounce');
  for (const endpoint of ['/api/auth/login', '/api/auth/session', '/api/auth/logout', '/api/auth/csrf']) {
    assert.ok(list[1].includes(endpoint),
      `a 401 from ${endpoint} would redirect, hiding the reason it was refused`);
  }
  assert.ok(/location\.pathname !== '\/login'/.test(source),
    'the sign-in page itself must never be replaced by a redirect to itself');
});

test('frontend', 'an expired session is closed before the next sign-in', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'js', 'login.js'), 'utf8');
  assert.ok(/sessionClosed = api\.logout\(\)/.test(source),
    'arriving with reason=expired must sign the stale session out');
  assert.ok(/await sessionClosed;/.test(source),
    'signing in must wait for that sign-out, or it would clear the new session');
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
(async function run() {
  await startServer();
  let currentGroup = '';
  for (const { group, name, fn } of tests) {
    if (group !== currentGroup) {
      currentGroup = group;
      console.log(`\n${group}`);
    }
    try {
      await fn();
      results.passed += 1;
      console.log(`  ok    ${name}`);
    } catch (error) {
      results.failed += 1;
      console.log(`  FAIL  ${name}`);
      console.log(`        ${String(error.message).split('\n').join('\n        ')}`);
    }
  }
  await new Promise(resolve => server.close(resolve));
  console.log(`\n${results.passed} passed, ${results.failed} failed\n`);
  process.exit(results.failed ? 1 : 0);
})();
