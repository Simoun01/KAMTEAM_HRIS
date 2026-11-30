# Decisions

Newest first. One entry per decision that someone could reasonably question
later. The decisions of the Electron era are in the archive described in the
last entry.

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
