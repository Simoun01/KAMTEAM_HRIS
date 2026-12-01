# Decisions

Newest first. One entry per decision that someone could reasonably question
later. The decisions of the Electron era are in the archive described in the
last entry.

## 2026-12-02 — Add a database function for resetting failed sign-in counters

**Reason:** Sign-in lockouts are stored in `public.login_attempts`, so waiting
for the configured window is not the only recovery path for an administrator.
The reset is exposed as a pinned `SECURITY DEFINER` SQL function instead of a
browser route, because only database/owner tooling should clear security state.

**Impact:** Run `select public.reset_login_attempts('username');` or
`select public.reset_login_attempts('email@example.com');` in the Supabase SQL
editor to clear failed attempts for one account. Use
`select public.reset_login_attempts(null, '203.0.113.10');` for one IP, or
`select public.reset_login_attempts();` for every failed sign-in attempt.
Successful login history remains.

## 2026-12-02 — Add the requested roster and split Siedel's administrator and employee access

**Reason:** The requested roster is seeded as live employee records, with EMP-1006
through EMP-1017 and generated `firstname.lastname@kamteam.ph` addresses. Names
with a middle name or compound surname keep the supplied middle/compound portion
in the employee name and use it in the generated address.

Siedel Cabrales has two separate identities: `siedel1` is the
`HR Administrator` account for management work, and `siedel` is the `Employee`
account linked to the Siedel Cabrales employee record. This prevents the
employee self-service account from receiving administrator privileges.

**Impact:** Both seed entry points provision the two accounts with the supplied
starting password override. The old `siedel@kamteam.ph` administrator sign-in
is retired in favor of `siedeljeremy.cabrales@gmail.com` for Employee access and
`siedel.cabrales@proton.me` for `siedel1`.

## 2026-12-01 — Map the two usertypes onto existing roles, and seed from a script

**Reason:** The working accounts were specified as "systemadmin" and "HRIS".
Neither is a role the database knows, and adding two enum values meaning the
same as roles already in `role_permissions` would give two names for one set of
privileges. `systemadmin` is therefore `HR Administrator` — Siedel Cabrales and
Michael, two people, both with full control — and `HRIS` is `HR Manager` —
Faith (seeded as Darlene Buates at the time): day-to-day HR work, payroll
readable but not writable, no
account administration. The original job title is kept in the account's
`app_metadata.usertype`, so the wording is not lost.

Two administrators is deliberate and worth noting: either can disable the
other, and `src/routes/accounts.js` refuses to demote the last active one, so
the pair cannot lock the organisation out of its own system.

`seed.sql` creates them, so applying the migrations and running the seed gives
something you can sign in to in one execution. It writes to `auth.users` and
`auth.identities` directly, hashing with pgcrypto's `crypt()` — the same bcrypt
hash Supabase Auth produces — and includes the identity row, without which the
email provider has nothing to match on and a correct password still fails.

`scripts/seed-accounts.js` does the same work through the Auth Admin API and
stays as the fallback: it does not depend on GoTrue's internal table shape, so
it survives a Supabase upgrade that the SQL would not. A test keeps the two
lists of accounts identical, because running one after the other with different
lists would leave an account nobody meant to create.

**Impact:** Changing a level later is a role change on the Accounts screen, not
a migration. Giving the `HRIS` label privileges of its own would mean a new
enum value and its own rows in `role_permissions`.

## 2026-12-01 — Seed the password that was asked for, and say what is wrong with it

**Reason:** The starting password was specified directly. It has no symbol, so
it fails the ten-character mixed-class policy in `src/lib/schemas.js`. The
seeding script holds the service-role key and is run by the owner, so it
provisions what was asked rather than quietly substituting something else — and
prints exactly which rule the password misses.

**Alternatives considered:** Dropping the symbol requirement so it passes.
Rejected — weakening the policy for every future account is a larger decision
than one starting password, and it would be made silently.

**Impact:** Neither holder can re-set that same password from the Change
password dialog, which enforces the policy. The value is the default in
`scripts/seed-accounts.js`, which is in the repository and therefore known to
anyone who can read it: `SEED_PASSWORD` overrides it, and `--force-change`
requires a compliant password at first sign-in. It is not repeated in the
documentation, to keep the number of copies down.

## 2026-12-01 — Build the pages with Vite, and serve them from the CDN

**Reason:** The browser code was ES modules served as files, which needed no
tooling but shipped every module unbundled and uncached. Vite gives hashed,
minified assets that can be cached for a year, a dev server with hot reloading,
and — on Vercel — static files served from the CDN instead of through the
serverless function, so a stylesheet no longer costs an invocation.

The Content Security Policy is the constraint that shaped the configuration:
`assetsInlineLimit` is 0 and no plugin may inline script or style, because the
policy has no `unsafe-inline` and an inlined asset would be blocked at runtime
rather than caught at build time. A test reads the built pages and fails if
anything was inlined.

**Alternatives considered:** Keeping the no-build setup. It was simpler to
reason about, and the trade is real — there is now a build that can fail, and a
`dist/` that can be stale. The caching and the dev server were judged worth it.

**Impact:** `npm run dev` is now the way to work: Vite on 5173 proxying `/api`
to Express on 8080, one origin so the SameSite=Strict cookies behave as they do
in production. `npm start` serves `dist/` when it exists and `app/` when it does
not, so the API still runs in a fresh checkout without building first. On
Vercel the API moved to the catch-all route `api/[...path].js`, which receives
the original URL, so the rewrite that used to send every path to the function
is gone. (Superseded below on 2026-12-01: that catch-all only ever matched one
path segment.)

## 2026-12-01 — Host on Vercel as one serverless function, not a container

**Reason:** Deployment is a GitHub import with no infrastructure to run, which
suits an HRIS that a small team maintains. `api/index.js` exports the same
Express app `npm start` runs, and `vercel.json` rewrites every path to it, so
the pages, the static files and the API all come from one codebase with one
routing table. The Dockerfile, the Render blueprint and the Procfile were
deleted rather than kept as a second, untested path.

**Alternatives considered:** Serving `app/` from Vercel's CDN and routing only
`/api/*` to the function. It would save a function invocation per asset, but it
splits routing between `vercel.json` and Express, where the two can disagree
about a path. Worth revisiting if asset traffic ever justifies it.

**Impact:** The in-memory rate limiter now counts per function instance rather
than per server, which is why the authoritative sign-in throttle lives in the
database. Nothing may be written to disk — already true, since uploads stream
through memory into Supabase Storage. `regions` is pinned to `sin1`; it should
match the Supabase project's region, because every request makes at least one
round trip to it.

## 2026-12-01 — Delete the desktop build rather than keep it alongside

**Reason:** Two editions of the same HRIS, one trusting a JSON file and one
trusting Postgres, is two sets of rules that drift apart. The desktop build's
`server.js`, `backend/` services and `public/` frontend had no path to the
Supabase schema, and keeping them invited a change to be made in the wrong
one. The brand assets from `public/brand/` were the only part worth keeping;
they moved to `app/brand/`.

**Alternatives considered:** Keeping the Electron shell for offline use.
Rejected — an offline edition would need its own store, its own auth and its
own copy of the payroll rules, which is the duplication this conversion set
out to remove.

**Impact:** The desktop installer, its build scripts, the self-healing and
intelligence services, and the documentation describing them are gone. Every
deleted file is in `HRIS-legacy-desktop-backup-20261201.zip`, one directory
above the project. `data/hr-system.json` and `storage/` were kept in place
until the one-time import has been run.

## 2026-12-01 — Adopt the brand palette with dark text on the orange

**Reason:** The KAM TEAM mark is an orange chevron on near-black. White text
on that orange reaches only about 3.1:1 contrast, which fails WCAG AA for
normal text, so the interface uses near-black on orange (about 5.9:1) for
primary buttons and the active navigation item instead.

**Impact:** `--brand-ink` is a dark value, not white. Anything new that sits
on `--brand` must use `--brand-ink`, not a hardcoded colour.

## 2026-12-01 — Drop the self-healing and intelligence layer

**Reason:** `autoDebugger`, `selfHealingRuleEngine`, `systemAutoFix`,
`predictiveIntelligenceEngine` and the rest existed to repair a JSON file that
could drift: missing ids, duplicate rows, arrays that had become objects,
payroll amounts that no longer matched the rates. Every one of those failures
is now impossible by construction — a default, a unique index, a column type,
a trigger. Code that watches for a condition the schema prevents is code that
will mislead whoever reads it next.

**Alternatives considered:** Porting them as scheduled Postgres jobs.
Rejected — there is nothing left for them to repair, and what they reported is
now in the audit trail and the security centre.

**Impact:** No automatic repair runs. A genuine data problem now surfaces as a
constraint violation at the moment it is attempted, which is where it should
surface.

## 2026-12-01 — Payroll amounts are computed by a database trigger

**Reason:** The desktop build recalculated payroll in JavaScript on every save,
which meant the amounts were only as correct as the last client to touch them,
and a crafted request could set any figure it liked.
`app.payroll_apply_rules()` now applies the rate version in force for the row's
period, and the request schema has no fields for the computed columns at all.

**Impact:** A client cannot post `base_salary`, `overtime` or `final_salary` —
those are 400s. Changing the compensation rules recalculates live rows;
archived rows keep the amounts they were paid with. The legacy import reports
any row whose recalculated figure disagrees with what the old file recorded.

## 2026-12-01 — Sessions in httpOnly cookies, not tokens in the page

**Reason:** The usual Supabase browser pattern keeps the session in
`localStorage`, where any script on the page can read it. The tokens are kept
in `httpOnly`, `SameSite=Strict` cookies instead, and the browser talks only to
this server. That also keeps the Supabase URL and anon key out of the page
entirely.

**Alternatives considered:** `supabase-js` in the browser against RLS, with no
server. Rejected — it would put a readable token in every tab, and there would
be nowhere to enforce the sign-in throttle, the CSRF check or the audit entries
that the database cannot see.

**Impact:** Every request costs one hop through this server. Access tokens are
verified in-process when `SUPABASE_JWT_SECRET` is set, so that hop does not
also cost a call to the Auth API.

## 2026-12-01 — Seven roles in a table, not an owner-admin flag

**Reason:** `isOwnerAdmin(user)` gave two levels of access: everything, or
nearly nothing. `role_permissions` is a table of `(role, module, read, write,
delete)` that the API and every policy both read, and that an auditor can read
too.

**Impact:** Adding a module means adding its rows. The Employee role is
deliberately absent from the table: each row an employee may see is granted by
a single policy instead.

## 2026-12-01 — One API function and one rewrite, not a catch-all file

**Reason:** `/api/auth/login` answered with Vercel's own 404 page, "The page
could not be found", while the deployed pages loaded normally. Outside
Next.js, Vercel's file-system routing treats `api/[...path].js` as a single
path segment, so a one-segment path such as `/api/health` reached the function
and a nested one such as `/api/auth/login` never did — it fell through to the
platform 404 before any of this code ran. Nothing in the application could
have fixed it: sign-in was never reaching the server at all.

**Decision:** Delete the catch-all file. `api/index.js` is the only entry, and
`vercel.json` rewrites `/api/:path*` to `/api?__vpath=:path*`. The entry puts
the path back from `__vpath` before handing the request to Express, which has
to match the real path. Rebuilding the path is idempotent, so a host that
preserves the URL itself is unaffected.

**Impact:** The rewrite is scoped to `/api`, so the pages and their assets are
still served from the CDN and never cost a function invocation. Routing no
longer depends on how a platform reads a bracketed filename.

## 2026-12-02 — Live screens from the audit trail, polled, not pushed

**Reason:** Two people working the same morning saw different data, and the
only cure was pressing refresh. The obvious answer — a websocket — is not
available here twice over. The API runs as a Vercel function with a
fifteen-second ceiling, so it cannot hold a connection open; and the browser
deliberately holds no Supabase credentials, so it cannot open Supabase's own
realtime socket either. Keeping a socket would have meant either a second
long-running service to deploy and watch, or putting a Supabase token in the
browser and giving up the property that the whole front end is built on.

**Decision:** A change feed, polled. Every row change in every module already
lands in `audit_logs` tagged with the module name the API and the permission
matrix use, so nothing new is written: `GET /api/changes?cursor=…` reports
which modules have moved since the caller last asked. The cursor is the
identity column of `audit_logs` and `security_events`, not a timestamp, so
nothing is missed or repeated when two changes share a clock tick. One poller
serves the whole page; screens subscribe to the modules they show and reload
their own data, so there remains one way for a list to be built.

A module the caller may not read is left out of the answer entirely, so the
feed tells nobody anything the next request would not have told them anyway.

**Impact:** The page cannot tell this from a socket: six seconds while
someone is working, thirty once they have stopped, nothing at all while the
tab is hidden, and an immediate ask on returning to it. A refresh waits while
a dialog is open or a cursor is in a field, so it never moves the ground
under an edit. An Employee account is refused the feed — which modules the
company has touched is not their business — so the portal re-reads its own
dashboard on focus instead.

## 2026-12-02 — Payroll generated in the database, on a per-employee cadence

**Reason:** A payroll period existed only when somebody pressed "Generate from
attendance", and that button did its work in the browser: it read attendance,
grouped it in JavaScript and posted one row per employee, one request at a
time. Close the tab halfway and the period was half finished; past a thousand
attendance rows it quietly worked from a partial set; and an employee with no
attendance — anyone on fixed pay — was left out of the period altogether. A
missing row is far easier to overlook than a wrong one.

**Decision:** The job moved into the database as one statement in one
transaction. `app.generate_payroll_rows()` builds the period for every
employee on the books, not only those with attendance, carries the last fixed
amount forward for the categories paid that way, and skips anyone who already
has a live row for the period — which is what makes it safe to run twice, and
safe for a scheduler that may retry. The partial unique index on
`(employee_id, period)` backs that up, so two runs racing produce no
duplicates and no error.

The cadence belongs to the employee, not the company: `employees.pay_frequency`
is Weekly, Biweekly or Monthly, and a run pays only the people on the cadence
it names. The setting in Settings is the default a new employee is given.
`public.run_scheduled_payroll()` considers each cadence separately, so a
Saturday closes the week for weekly staff while the monthly people are still
mid-period, and skips a cadence nobody is tagged with.

Two ways in, each deciding for itself who may ask: `public.generate_payroll()`
checks the permission matrix, and `public.run_scheduled_payroll()` is granted
to the service role alone — a signed-in user cannot reach it and so cannot
generate payroll without the permission the manual route checks. The shared
body in the `app` schema is granted to nobody.

**Impact:** Automatic generation is off until someone turns it on, and it
only ever creates Draft rows — releasing and paying stay manual. How it is
triggered is the subject of the next entry.

## 2026-12-02 — Payroll triggers on the application's own traffic

**Reason:** The first cut of automatic generation waited on a Vercel cron
carrying a shared secret. That is a second system to configure, a secret to
keep, and a job that stops silently if either drifts — and it produces the
rows at two in the morning, when nobody is there to look at them.

**Decision:** Drop the scheduler. Every HR tab already asks `/api/changes`
what has moved every few seconds to keep the screens live, and that heartbeat
is the trigger: `maybeCloseDuePayroll()` rides on the poll, and a period that
has finished is closed off by the next poll from anybody. The rows appear on
the screen of whoever is looking.

Three guards keep it free. The process will not ask more than once a minute,
so almost every poll skips it without a query. The database keeps a marker
row in `job_runs` and returns at once if the question was asked inside the
interval — which is what actually decides, because a serverless deployment
has many processes and none can see the others' timers. And a
transaction-level advisory lock means that of a hundred simultaneous polls,
one does the work and the rest step over it.

The poll does not await the check and the check never throws, so a slow or
failing database cannot slow a screen or fail a request.

**Impact:** Nothing to schedule, no secret, and no cron entry. If nobody
opens the system for a week then nothing is generated for a week, and the
whole backlog is closed off the moment somebody signs in: what decides is
whether the rows exist, not whether a particular minute was observed, so a
period cannot be skipped. Because there is no scheduler to inspect, Settings
shows when the check last ran and when it last produced a period — that is
how a quiet automation is told from a broken one.

## 2026-12-02 — Hours and overtime are worked out, not typed

**Reason:** The attendance form asked for the clock times and then asked for
the working hours and the overtime as well, and nothing checked that the
three agreed. The figures that drive pay were whatever somebody keyed beside
the times — and the two hour figures are paid at different rates, so an hour
counted in both would be paid twice with nothing to catch it.

**Decision:** One rule: a day is eight paid hours, and everything past the
eighth hour is overtime. `app.attendance_hours()` runs before every insert
and update on `attendance`, so the figures are the same whether a row comes
from the HR screen, from an employee clocking out in the portal, from an
import or from psql. The portal's clock-out stopped setting `total_hours`
itself, because two places computing the same thing is how they come to
disagree.

The screen keeps a copy of the rule in `app/js/hours.js` purely so the boxes
fill in as the times are entered; they are read-only, and the database has
the last word.

A clock-out earlier than the clock-in is a shift that crossed midnight, not
an error. An Absent day is zero whatever the clock says. A day recorded with
no times at all keeps the figures it was given — someone entered them on
purpose, and zeroes would be a worse answer than theirs.

**Impact:** The clock fields became time pickers. They had been free text,
where `05:00` is five in the afternoon to the person typing it and five in
the morning to the database — which turned an eight-hour day into a
twenty-hour one. Existing rows are left as they are: they are what people
were paid on, and rewriting them to match a rule introduced today would
change past payslips.
