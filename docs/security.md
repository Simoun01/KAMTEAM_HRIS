# Security model — KAM TEAM HRIS web edition

Written for: whoever has to review, operate or extend this system.

The desktop edition had a sound idea of what it wanted — sessions, hashed
passwords, lockouts, an audit log, an owner-admin role — but it all lived in
one Node process that also owned the data file. Anything that could reach the
file, or run in the renderer, was past it. This edition keeps the same feature
set and moves the decisions into Postgres, where the data is.

---

## 1. Trust boundaries

```
browser ──HTTPS──► Node server ──user's JWT──► Supabase Postgres (RLS applies)
                        │
                        └──service-role key──► Supabase (RLS bypassed)
                             only: create account · login throttle ·
                             sign document URL · write audit entry · health
```

The browser is untrusted. It holds no Supabase URL, no key and no token; a
test asserts this (`tests/web/run.js`, "no Supabase key or client reaches the
browser"). It talks only to this server, over same-origin fetch.

The Node server is trusted with the service-role key and must therefore never
become a proxy that forwards arbitrary queries. It does not: every route is a
fixed statement against a fixed table, built from a validated body.

Postgres is the authority. If the server had a bug that let a Payroll
Coordinator call the employees endpoint, the policies would still refuse the
write.

---

## 2. Identity and sessions

**Passwords** are held by Supabase Auth, hashed with bcrypt. This application
never reads, stores or compares a password hash. The policy — at least ten
characters with upper case, lower case, a digit and a symbol, matching the
desktop edition — is enforced by `src/lib/schemas.js` and again by Auth's own
rules.

**Sign-in** (`POST /api/auth/login`):

1. `public.login_guard` is consulted first: failures for this account and this
   address inside the policy window, read from `login_attempts`. Over the
   threshold, the request is refused before any password is checked.
2. `signInWithPassword` with the anon key.
3. The profile is loaded. A missing or non-Active profile means the session
   Supabase just issued is signed out again, globally.
4. `record_login_attempt` writes the outcome. Crossing the threshold raises a
   `login_lockout` finding in `security_events`.
5. Tokens go into cookies; a row goes into `user_sessions`; `LOGIN` goes into
   the audit trail.

A wrong password and an unknown address give the same message. A sign-in form
that distinguishes them is an account-enumeration oracle.

**Cookies**: `hris_at` (access token), `hris_rt` (refresh token) and
`hris_sid` (session id) are `httpOnly`, `SameSite=Strict`, `Secure` when
`SECURE_COOKIES=true`, and `Path=/`. `hris_csrf` is deliberately readable —
that is the whole point of it — and carries no authority on its own.

**Each request** rebuilds the identity from the access token:

- With `SUPABASE_JWT_SECRET` set, the signature is verified in-process with a
  constant-time comparison (`src/lib/jwt.js`). `alg: none` and a swapped
  payload are both refused; there are tests for each.
- Without it, the Auth API is asked, and the answer cached for 30 seconds.
- An expired access token is refreshed once, transparently, from `hris_rt`.
- The profile is re-read (cached 30 s) so disabling an account takes effect
  almost at once rather than at token expiry.
- `user_sessions` is checked (cached 10 s) so a revoked session stops working.

**Ending a session**: signing out revokes the row and the Supabase session.
Changing a password revokes every *other* session, locally and at Supabase. An
administrator can revoke any account's sessions, and changing a role or status
does so automatically — because the role is in the token, and a stale token
would otherwise keep the old role until it expired.

---

## 3. Authorisation

`role_permissions` is a table of `(role, module, can_read, can_write,
can_delete)`. It is readable in the application and by an auditor. Both sides
use it:

- the API, through `requirePermission(module, action)`, to return a clear 403;
- the database, through `app.can(module, action)` inside every policy.

`app.hris_role()` reads the role from the JWT when the access-token hook has
stamped it, and falls back to `profiles` otherwise. It is `SECURITY DEFINER`
with `search_path = ''` so a policy on `profiles` cannot recurse into itself.
(Named `hris_role` rather than `current_role` because `CURRENT_ROLE` is a
reserved word in SQL.)

The **Employee** role is granted nothing in the matrix, on purpose. Each row an
employee may see is granted by a single policy — their own attendance, their
own leave, a payslip only once released, a document that is not a draft, a
completed review, a published announcement for their department. Their writes
do not go through the tables at all: they call the `portal_*` functions, which
re-resolve the caller's own employee record and refuse if the account is not
an active, linked Employee.

Every `SECURITY DEFINER` function pins `search_path = ''` and qualifies every
reference. A test fails the build if one does not: without it, a definer
function is a way to run attacker-chosen code as the function's owner.

---

## 4. Integrity of the numbers

Three things in an HRIS must not be client-decided, and none of them are.

**Payroll amounts.** `app.payroll_apply_rules()` runs before every insert and
update on `payroll`. It finds the rate version in force for the row's period,
applies the formula for the employee's category — Regular hourly, trainees
daily and capped, Team Leader a fixed amount — and writes the rates, base pay,
overtime, benefits total and net pay itself. The API schema does not even have
fields for those columns, so posting them is a 400. An archived payroll row is
left alone: history keeps the amounts it was paid with.

**Leave balances.** `public.decide_leave()` takes `for update` on the request
and the employee, checks the balance, charges it and records the decision in
one statement. Two approvers clicking at the same moment cannot both spend the
same days.

**Released payslips.** A release pins the row to a fingerprint of the amounts
shown (`app.payslip_key`). If any of them later changes, the trigger clears
`portal_released` on its own, so an employee never keeps seeing a figure that
no longer exists. This was a JavaScript check in the desktop edition; it is now
a database invariant.

---

## 5. The audit trail

`audit_logs` has a read policy for the roles entitled to it and **no insert,
update or delete policy for anybody**. Entries are written by the
`app.audit_row()` triggers on every HR table, recording the actor from
`auth.uid()`, the action, the module, the record, and — on an update — only the
fields that actually changed. Web-tier events the database cannot see
(sign-ins, sign-outs, exports, uploads, document downloads, rejected requests)
are added by the server through the service role.

So: an HR Administrator can read the trail and cannot edit it. Removing an
entry means direct database access with the service-role key or higher, which
is a different and much louder act.

---

## 6. The web tier

- **Headers** (helmet, `src/middleware/security.js`): a Content Security
  Policy with `default-src 'self'`, `frame-ancestors 'none'`, `object-src
  'none'` and **no** `unsafe-inline`; `nosniff`; `X-Frame-Options: DENY`;
  `Referrer-Policy: no-referrer`; HSTS when cookies are Secure; a
  `Permissions-Policy` that turns off camera, microphone, geolocation,
  payment and USB. `Cache-Control: no-store` on every API response.
- **CSRF**: a 32-byte double-submit token, compared in constant time, required
  on every method other than GET, HEAD and OPTIONS. A cross-origin write is
  refused before that comparison.
- **Rate limits**: per address on the API, stricter on sign-in, and per user on
  writes. These counters live in one instance's memory — on Vercel, one
  function instance — so they smooth bursts rather than enforce a ceiling. The
  database throttle behind them is what actually holds a lockout, because
  every instance reads and writes it.
- **Validation**: every body is parsed against a strict zod schema, so an
  unexpected field is a 400 rather than something that quietly reaches a
  column. Path ids must be UUIDs before they reach Postgres.
- **Uploads**: 10 MB by default, one file, an allow-list of ten content types,
  and the stored name is a generated UUID — the client's filename is kept only
  as a label. The object is removed again if the row cannot be written.
- **CSV export** prefixes a leading `=`, `+`, `-` or `@` with an apostrophe, so
  an exported HR report cannot run as a formula on someone else's machine.
- **Errors** are mapped from SQLSTATE to a status and a sentence. No stack
  trace, no driver text, and nothing that distinguishes "no such row" from
  "not yours" — both are a 404.

---

## 7. Operational notes

- The service-role key belongs in the server's environment and nowhere else.
  Treat it as a database superuser: it bypasses every policy in this document.
- Run behind TLS with `SECURE_COOKIES=true` and `TRUST_PROXY=true`. Without
  the second, every request appears to come from the proxy and per-address
  limits become meaningless. On Vercel both are turned on automatically,
  preview deployments included.
- Set `APP_URL` so the origin check has something to compare against.
- Consider turning on MFA for administrator accounts in Supabase Auth. The
  `security.require_mfa_for_admins` setting is a placeholder: the flag exists
  in `app_settings`, and nothing in this codebase enforces it yet.
- Rotating the JWT secret invalidates every session at once, which is the
  blunt instrument to reach for if a token is known to have leaked.
- Backups are Supabase's: point-in-time recovery on a paid plan. The desktop
  edition's snapshot files have no equivalent here, and need none.

---

## 8. What this does not do

Stated plainly, so nobody assumes otherwise:

- **No MFA enforcement.** Supabase Auth supports it; this application does not
  require or verify it.
- **No field-level encryption.** Salaries and addresses are ordinary columns,
  protected by access control and by Supabase's encryption at rest, not by
  application-level encryption.
- **No password-reset email flow.** An administrator sets a password from the
  Accounts screen. Configure SMTP in Supabase first if you want self-service
  resets.
- **No approval chain beyond one decision.** The settings carry the text
  "Employee → Manager → HR Admin", and leave is decided by one person with the
  `leave` write permission. A real multi-step chain is not implemented.
- **No virus scanning of uploads.** Type and size are checked; content is not.
- **The migrations have not been run against a live Postgres in this
  workspace** — none was available. They are written to apply in order with
  `supabase db push`; apply them to a scratch project before production.
