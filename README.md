# KAM TEAM HRIS — web edition

A web-based human resource information system. Supabase Postgres is the
database; the Node server in `src/` serves the pages and the API; the browser
code in `app/` has no database credentials of any kind.

This replaces the offline Electron build, which kept everything in
`data/hr-system.json` and `storage/employees.json` and trusted the window it
rendered. Every module came across: employees, attendance, leave, recruitment,
onboarding, payroll with its dated compensation rules, documents, performance,
announcements, tasks, reports, settings, the audit trail, the security centre
and the employee self-service portal.

---

## What runs where

| Layer | Holds | Enforces |
|---|---|---|
| Browser (`app/`) | Nothing. No key, no token, no business rule. | Nothing. It is a view. |
| Node server (`src/`) | Service-role key, in-process only. | Sessions, CSRF, rate limits, input validation, headers. |
| Supabase Postgres (`supabase/`) | Every record. | Row level security per role and per row, payroll amounts, leave balances, the audit trail. |

The important consequence: the server's permission checks are there to give a
clear error. **The database is what actually refuses.** Every read and write
made on a user's behalf goes through a Supabase client carrying that user's
JWT, so the policies in
[`supabase/migrations/20261201000200_security.sql`](supabase/migrations/20261201000200_security.sql)
apply to it. The service-role key, which bypasses those policies, is used for
exactly five things: creating accounts, the sign-in throttle, signing document
URLs, writing web-tier audit entries, and the health check.

---

## Setting it up

### 1. Create the Supabase project

Either the hosted dashboard or the CLI.

**With the CLI** (recommended — it applies the migrations in order):

```bash
npm i -g supabase            # if you do not have it
supabase login
supabase link --project-ref <your-project-ref>
supabase db push             # applies supabase/migrations/*.sql
```

**Without the CLI**: open the SQL editor in the dashboard and run the files in
`supabase/migrations/` in filename order, one after another. Then run
`supabase/seed.sql` if you want the demo records.

For a local stack instead of the hosted one: `supabase start` then
`supabase db reset` (which also applies `seed.sql`).

### 2. Turn on the access-token hook

The HRIS role is copied into each access token by
`public.custom_access_token_hook`. In the dashboard: **Authentication → Hooks →
Custom Access Token → Postgres function → `public.custom_access_token_hook`**.
Locally the CLI reads it from `supabase/config.toml`.

Without the hook the system still works — the role is then read from
`profiles` on each request instead of from the token — but the hook is a
round trip saved on every policy evaluation.

Also switch **Authentication → Providers → Email → Allow new users to sign up**
off. HR provisions accounts; nobody signs themselves up.

### 3. Configure the server

```bash
cp .env.example .env
```

Fill in `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`
from **Project Settings → API**. `SUPABASE_JWT_SECRET` from the same page is
optional and worth setting: with it the server verifies access tokens
in-process instead of calling the Auth API on every request.

```bash
npm install
npm run dev                # http://localhost:5173
```

`npm run dev` starts both halves: the API on 8080, and Vite on 5173 serving
the pages with hot reloading and proxying `/api` straight through. One origin,
so the SameSite=Strict session cookies behave exactly as they do in
production. For a production-shaped run instead:

```bash
npm run build              # writes dist/
npm start                  # http://localhost:8080, serving dist/
```

### Accounts

`supabase/seed.sql` creates them, so applying the migrations and running the
seed is all it takes — in the dashboard's SQL editor, or `supabase db reset`
locally. Three accounts: two administrators and one HR manager.

| Username | Email on file | Name | Usertype | Role the database enforces |
|---|---|---|---|---|
| `siedel` | siedel@kamteam.ph | Siedel Cabrales | systemadmin | HR Administrator |
| `michael` | michael@kamteam.ph | Michael | systemadmin | HR Administrator |
| `faith` | faith@kamteam.ph | Faith | HRIS | HR Administrator |

Sign-in asks for the **username**, not the email address. The address stays on
the profile — it is how HR reaches the person, and Supabase Auth still holds
the password against it — but the form never asks for it: the server looks the
username up and signs in with the address behind it.

All three share one starting password, set at the top of the accounts block in
`seed.sql`. Re-running the seed is safe: an existing account has its password,
name and role corrected rather than duplicated, and its open sessions are
ended.

**Change that password before this holds real records.** It meets this
system's own ten-character mixed-class policy, so it can be re-set from the
Change password dialog — but it is in the repository, so anyone who can read
the repository knows it. Edit `seed_password` in `seed.sql` before running it,
or afterwards set each password from the Accounts screen.

Two other ways in, for when the SQL route is not what you want:

| Command | Does |
|---|---|
| `npm run seed:accounts` | The same three accounts, through the Auth Admin API instead of SQL. Takes `SEED_PASSWORD='…'` and `-- --force-change`. Prefer it if the SQL block ever fails after a Supabase upgrade — it does not depend on how Auth stores its rows. |
| `npm run bootstrap` | One HR Administrator from `BOOTSTRAP_ADMIN_EMAIL`, with a strong password generated and printed once. |
| `npm run seed:employees` | An Employee sign-in for each person listed in the script (the same list `seed.sql` uses), under the address on their own record: `james.lagatic@kamteam.ph` signs in as `james.lagatic`. Takes employee numbers as arguments to cover others, and the same `SEED_PASSWORD`, `--force-change` and `--dry-run`. Already-provisioned people are left untouched. |

### 4. Bring the old data across (optional)

```bash
node scripts/import-legacy-data.js --dry-run   # see what would happen
node scripts/import-legacy-data.js
```

It reads `data/hr-system.json` and `storage/employees.json`, rewrites the
record ids as UUIDs, keeps the references between records, and is safe to run
twice. Two things it deliberately does not do:

- **Passwords are not imported.** The legacy file holds scrypt hashes that
  Supabase Auth cannot verify. Create accounts from the Accounts screen.
- **Payroll amounts are not copied.** The dated compensation rules are
  imported first and the database recalculates each row, so an imported
  payslip matches what the rules for that period say it should be. Any row
  that comes out differently is listed at the end of the run — worth reading,
  because it means the legacy file and its own rules disagreed.

Uploaded files stay where they are; re-upload them from the Documents screen
to put them in the private bucket.

---

## Day-to-day commands

| Command | Does |
|---|---|
| `npm run dev` | API on 8080 + Vite on 5173 with hot reloading. The one to use. |
| `npm run build` | Builds the pages into `dist/` with Vite. |
| `npm start` | Runs the API, serving `dist/` if built and `app/` if not. |
| `npm run dev:api` | The API alone, restarting on change. |
| `npm run preview` | Serves the built `dist/` on 4173, proxying `/api`. |
| `npm run seed:accounts` | Creates or repairs the two named accounts above. |
| `npm run bootstrap` | Creates or repairs a single HR Administrator from `.env`. |
| `npm run seed:employees` | Gives the listed employees their own Employee sign-in. |
| `npm run import:legacy` | Imports the desktop edition's JSON store. |
| `npm run db:push` | Applies pending migrations to the linked project. |
| `npm run db:reset` | Rebuilds a local database from the migrations and seed. |
| `npm test` | The test suite. Runs offline; no project needed. |
| `npm run check` | Parses every file, checks the migrations, runs the tests. |

---

## Roles

Access is a table, `role_permissions`, that both the API and the database
read. It is visible in the application under **Accounts → Role permissions**.

| Role | Can |
|---|---|
| HR Administrator | Everything, including accounts, compensation rules and module resets. |
| HR Manager | Day-to-day HR operations. Reads payroll but cannot change it. No account administration. |
| Recruitment Officer | The hiring pipeline, onboarding, related documents and tasks. |
| Payroll Coordinator | Attendance input and payroll output. Reads the rules, cannot change them. |
| Compliance Officer | Reads everything, including the audit trail; resolves security findings. |
| Viewer | Read-only HR data. No payroll, no audit trail. |
| Employee | Their own records only, through `/portal`. Granted nothing by module: every row they can see is granted one policy at a time. |

An Employee account is confined to `/api/portal/*` by the server and to its own
rows by the database. It must be linked to an employee record to exist at all.

---

## How the security works

Written up in full in [`docs/security.md`](docs/security.md). In short:

- **Passwords** live in Supabase Auth (bcrypt). This application never sees a
  stored password. The policy — ten characters, mixed classes — is checked by
  the server and by Auth.
- **Sessions** are httpOnly, SameSite=Strict cookies. No page script can read
  a token. Sessions are registered in `user_sessions`, so an administrator can
  end one, and a password change ends all the others.
- **Sign-in throttling** is per account and per address, recorded in the
  database, so a lockout survives a restart and holds across every instance.
  Crossing the threshold raises a security finding.
- **CSRF**: a double-submit token is required on every state-changing request,
  and a cross-origin write is refused before that.
- **Content Security Policy** has no `unsafe-inline`: the browser code is
  files, with no inline script, no inline handlers and no inline styles. A test
  enforces this, because it is the kind of thing that erodes quietly.
- **Row level security** is on for every table, denying by default.
- **Payroll amounts** are computed by a database trigger from the rules in
  force for the period. The API schema refuses to accept `base_salary`,
  `overtime` or `final_salary` from a client at all.
- **Leave approval** charges the balance in the same statement that records the
  decision, under `select … for update`, so two approvers cannot both spend it.
- **A released payslip** is pinned to the figures that were released. Change an
  amount and the database withdraws it from the portal by itself.
- **The audit trail** is append-only: written by triggers, with no insert,
  update or delete policy for any role.
- **Documents** are private objects; a download is a signed URL valid for two
  minutes, issued only after the database has confirmed the caller may see
  that row.

---

## Layout

```
app/                      browser source — no credentials, ES modules, strict CSP
  public/brand/           copied to the build verbatim, so /brand/* stays stable
dist/                     the Vite build; what a deployment serves (not committed)
vite.config.mjs           three pages, dev proxy to the API
  index.html              HR application shell
  login.html  portal.html sign-in, employee self-service
  js/screens/             one file per group of modules
  brand/                  KAM TEAM mark, used as the app icon
src/
  server.js               routes, static files, error handling
  config/env.js           configuration, with no secret defaults
  lib/                    Supabase clients, JWT verification, schemas, audit
  middleware/             security headers, sessions, validation
  routes/                 auth, modules, documents, accounts, oversight, portal
supabase/
  migrations/             0001 schema · 0002 security · 0003 logic · 0004 RPC · 0005 views and storage
  seed.sql                demo records, safe to re-run
scripts/                  account seeding, legacy import, pre-flight check
tests/web/run.js          the suite
docs/                     architecture, security, data model
api/index.js              Vercel entry: exports the same Express app
vercel.json               routes every path to that function
```

The desktop build — `main.js`, `preload.js`, the root `server.js`, `backend/`,
`public/`, the Windows installer scripts and the documentation describing them
— has been deleted. Every one of those files is in
`HRIS-legacy-desktop-backup-20261201.zip`, one directory above this project,
if something needs to be looked up.

Two directories are kept only until the one-time import has been run:

- `data/hr-system.json` and `storage/` — the desktop edition's records, which
  `npm run import:legacy` reads. Delete both once the import is done and you
  have checked the results.

---

## The built-in guide

Every screen is explained inside the application: press the **?** beside your
name at the top right and the guide opens on the screen you are looking at,
with a step-by-step for that screen and a line for every button on it. It
shows only the screens your role can open.

The same text is also a printable manual,
[docs/How-to-use-KAM-TEAM-HRIS.pdf](docs/How-to-use-KAM-TEAM-HRIS.pdf). Both
are generated from one source, `app/js/help-content.js`, so they cannot drift
apart — edit the guide and run `npm run docs:manual` to reprint the PDF.
(Needs `pip install reportlab`.)

## Addresses

| Path | What is there |
|---|---|
| `/` | Redirects to the sign-in page |
| `/login` | Sign in with your username |
| `/app` | The HR application, after signing in |
| `/portal` | Employee self-service, where an Employee account lands |

## Deploying to Vercel through GitHub

The app runs on Vercel as a single serverless function: `api/index.js` hands
the request to the same Express app that `npm start` runs locally. One rewrite
in `vercel.json` sends every `/api/...` path to it, carrying the original path
in a `__vpath` marker that the entry unwinds before Express routes on it.

A catch-all file (`api/[...path].js`) was tried first and does not work here:
outside Next.js, Vercel's file-system routing treats it as a single path
segment, so `/api/health` reached it but `/api/auth/login` fell through to
Vercel's own 404 page.

The pages are not served by that function. Vercel runs `npm run build` and
serves `dist/` from its CDN, so a stylesheet never costs a function
invocation, and the hashed asset names let them be cached for a year.

### 1. Push to GitHub

The repository is ready to push; make it **private** — it is an HR system.

```bash
git remote add origin https://github.com/<you>/<repo>.git
git branch -M main
git push -u origin main
```

Nothing sensitive is committed: `.gitignore` excludes `.env`, and
`.vercelignore` additionally keeps `data/` and `storage/` — the desktop
edition's records — off the host entirely.

### 2. Import the repository

In Vercel: **Add New → Project → Import** the repository. Set Framework Preset
to **Vite** (or leave it on Other — `vercel.json` already declares the build
command and the output directory, so either works). Leave the build and output
fields alone. Node.js Version: **22.x** (Project Settings → Node.js Version).

### 3. Set the environment variables

Project Settings → Environment Variables, for Production *and* Preview:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | from Supabase → Project Settings → API |
| `SUPABASE_ANON_KEY` | same page |
| `SUPABASE_SERVICE_ROLE_KEY` | same page. **Secret** — it bypasses every policy |
| `SUPABASE_JWT_SECRET` | same page. Optional, and worth setting |
| `APP_URL` | your production URL, e.g. `https://hris.yourcompany.com` |

`SECURE_COOKIES` and `TRUST_PROXY` do not need setting: the app detects
Vercel and turns both on by itself, preview deployments included.

### 4. Point Supabase at the deployment

In Supabase → Authentication → URL Configuration, set the **Site URL** to your
production URL. Then run `npm run seed:accounts` **locally**, with your `.env`
pointing at the same Supabase project — accounts live in the database, which
every deployment shares, so this is done once rather than per environment.

### 5. Check it

Open `https://<your-deployment>/api/health`. It reports whether the function is
up and whether it can reach Supabase, and nothing else.

### Notes for the serverless model

- **Nothing is written to disk.** Uploads are streamed through memory straight
  into Supabase Storage, which is what a read-only filesystem requires anyway.
- **The in-memory rate limiter counts per function instance**, so it smooths
  bursts rather than enforcing a hard ceiling. The limit that actually holds
  is the per-account throttle in the database, which every instance shares.
- **Session and profile caches are per instance** and live 10–30 seconds, so
  disabling an account takes effect quickly regardless of which instance
  serves the next request.
- **`regions` is set to `sin1`** (Singapore) in `vercel.json`, the closest
  region to Manila. Change it to match wherever your Supabase project lives —
  every request makes at least one round trip to the database.
