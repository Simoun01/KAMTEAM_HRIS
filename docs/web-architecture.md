# Architecture and data model — KAM TEAM HRIS web edition

Written for: engineers working on this codebase.

## 1. From the desktop build to this one

The desktop build has been deleted; this table is the record of what each of
its parts became. The files themselves are in
`HRIS-legacy-desktop-backup-20261201.zip`, one directory above the project.

| Desktop edition | Web edition |
|---|---|
| `data/hr-system.json`, one object per module | Postgres tables, one per module, with constraints |
| `storage/employees.json` as a second source of truth | `employees`, single table |
| String ids (`e_1a2b`, `ap1`) | UUID primary keys with real foreign keys |
| `sessions` in a `Map` in one process | Supabase Auth tokens in httpOnly cookies, sessions in `user_sessions` |
| scrypt hashes in the JSON file | Supabase Auth (bcrypt) |
| `isOwnerAdmin(user)` — two levels of access | `role_permissions` table, seven roles, enforced by RLS |
| Payroll recalculated in JS on every save | `app.payroll_apply_rules()` trigger |
| `db.audit_logs.unshift(...)`, capped at 500 | `audit_logs`, append-only, written by triggers |
| Snapshot files every five minutes | Supabase backups and point-in-time recovery |
| Uploads next to the executable | Private Storage bucket, signed URLs |
| Intelligence and self-healing services over the JSON file | Constraints, triggers and the security centre |

The modules themselves did not change: `employees`, `attendance`, `leave`,
`applicants`, `onboarding`, `payroll`, `documents`, `performance`,
`announcements`, `tasks`, plus settings, the audit trail, the security centre
and the employee portal. The API module names match the desktop edition's, so
the mapping is easy to follow; two tables are named differently because
`leave` and `performance` are awkward in SQL:

| API module | Table |
|---|---|
| `leave` | `leave_requests` |
| `performance` | `performance_reviews` |
| everything else | same name |

### The self-healing and intelligence layer

The desktop build carried a large set of services — `autoDebugger`,
`selfHealingRuleEngine`, `systemAutoFix`, `predictiveIntelligenceEngine`,
`moduleIntelligenceController` and others — whose job was to repair a JSON file
that could drift: missing ids, duplicate rows, arrays that had become objects,
payroll amounts that no longer matched the rates.

None of that is carried over, because none of it can happen any more. A
missing id is a `default gen_random_uuid()`. A duplicate attendance row is a
unique index. A payroll amount that disagrees with the rates is impossible:
the trigger writes it. What those services were watching for is now prevented
by the schema, and what they reported is now in the audit trail and the
security centre. This is a deliberate removal, not an oversight.

---

## 2. Request path

```
GET /api/employees
  helmet headers · cookie parse · JSON body limit
  rate limit (per address)
  origin guard (writes only)
  attachSession   → verify or refresh token, load profile, check session row
  CSRF guard      (writes only)
  employee guard  (an Employee account may only reach /api/portal/*)
  requirePermission('employees','read')  → clear 403 if the matrix says no
  req.auth.db.from('employees').select(…)  → RLS decides the rows
```

`req.auth` carries `userId`, `email`, `role`, `employeeId`, the access token, a
`can(module, action)` helper and `db`, a Supabase client built with the user's
JWT. Routes use `req.auth.db` and nothing else; a route that reached for the
service-role client would be bypassing the policies and should not pass
review.

## 3. Modules on the server

| File | Holds |
|---|---|
| `api/index.js` | The only Vercel entry. Every `/api/...` path is rewritten to it; it restores the original path and hands the request to the app below, without starting a server |
| `src/server.js` | Middleware order, route mounting, static files, the single error handler. Serves `dist/` when it exists, `app/` when it does not |
| `src/config/env.js` | Configuration. Required values throw at startup rather than defaulting to something insecure |
| `src/lib/supabase.js` | `authClient()` anon · `userClient(token)` per request · `adminClient()` service role |
| `src/lib/jwt.js` | Local HS256 verification |
| `src/lib/schemas.js` | Every request shape, strict |
| `src/lib/errors.js` | SQLSTATE → HTTP mapping |
| `src/lib/audit.js` | Web-tier audit and security events |
| `src/lib/csv.js` | Export, with formula injection handled |
| `src/middleware/security.js` | Headers, CSP, rate limits, CSRF, origin |
| `src/middleware/auth.js` | Sessions, caches, permission matrix, guards |
| `src/routes/_crud.js` | The one REST shape every module gets |
| `src/routes/modules.js` | The HR modules and their extras (hire, leave decision, release, rules) |
| `src/routes/documents.js` | Upload and signed download |
| `src/routes/accounts.js` | Account provisioning and lifecycle |
| `src/routes/oversight.js` | Audit, security centre, reports |
| `src/routes/portal.js` | Employee self-service |

`_crud.js` gives each module `GET /`, `GET /:id`, `POST /`, `PUT /:id`,
`POST /:id/archive` and `DELETE /:id`, with search, filters, paging and the
archived toggle. A module only describes its table, its permission name, its
schema and its searchable columns. Archiving is the normal delete in the user
interface; permanent deletion needs the `delete` privilege.

## 4. Browser code

No framework. Vite builds it: three HTML entries, ES modules, and hashed
assets in `dist/`. Nothing is inlined — `assetsInlineLimit` is 0 and a test
checks the built pages — because the Content Security Policy has no
`unsafe-inline`, so a stylesheet smuggled into a `<style>` tag would be
blocked at runtime rather than at build time.

In development Vite serves the pages on 5173 and proxies `/api` to Express on
8080, which keeps the browser on one origin so the SameSite=Strict session
cookies behave as they do in production. `app/public/` is copied verbatim, so
`/brand/icon.png` is the same URL in both.

- `app/js/api.js` — the only place `fetch` is called. Reads the CSRF cookie,
  sends credentials, and redirects to `/login` on a 401.
- `app/js/ui.js` — `el()`, tables, modals, toasts, badges. Everything goes in
  through `textContent`, so a record value can never be read as markup. One
  deliberate `innerHTML` exists, for markup built in that file; a test caps it.
- `app/js/state.js` — session, permissions, settings, the employee list used by
  every form.
- `app/js/resource.js` — the screen generator matching `_crud.js`.
- `app/js/screens/*.js` — module screens. `hr.js` is mostly declarative:
  columns and form fields.
- `app/js/app.js` — builds the sidebar from the permissions the server
  reported, so a role never sees a screen it cannot use.
- `app/js/portal.js` — the employee portal, one page, seven sections.

## 5. Data model

Every table has `created_at`, `updated_at` (kept by a trigger) and, where
records are user-created, `created_by` / `updated_by` stamped from `auth.uid()`
rather than trusted from the client. Deletion is normally an `archived_at`
timestamp; the partial unique indexes apply to live rows only, so an archived
record keeps its number and an active one stays unique.

```
auth.users ─1:1─ profiles ─0:1─ employees ─┬── attendance        (unique per employee per day, live rows)
                                           ├── leave_requests
                                           ├── payroll           (unique per employee per period, live rows)
                                           ├── onboarding
                                           ├── documents         ──► storage: hr-documents (private)
                                           ├── performance_reviews
                                           ├── tasks
                                           ├── portal_requests
                                           └── *_weekly_summaries

payroll ──► payroll_rule_versions (effective_from, categories jsonb)
applicants ──► employees (hired_employee_id)
employees ──► employees (manager_id)

audit_logs · security_events · login_attempts · user_sessions · app_settings · role_permissions
```

### Compensation rules

`payroll_rule_versions` is one row per effective date, with a `categories`
JSONB object holding the four categories. The formula types are fixed because
the rest of the system depends on them; the numbers and switches are editable:

| Category | Type | Settings |
|---|---|---|
| Regular | hourly | `onsite_rate`, `wfh_rate`, `overtime_rate`, `wfh_weekdays_only`, `overtime_enabled` |
| B-Trainee | daily | `daily_rate`, `max_paid_days`, `weekdays_only`, `onsite_only` |
| P-Trainee | daily | same |
| Team Leader | manual | amount entered on each payroll row |

The defaults are the desktop edition's: ₱75/hour on site, ₱18.75/hour from
home, ₱40/hour overtime, ₱150/day and ₱250/day for the two trainee grades, five
paid days. The first version is dated 2000-01-01 so every historical row has a
version in force.

Net pay is `base + overtime + bonus − deductions − statutory contributions`,
where the contributions are the ticked SSS, PAG-IBIG and PhilHealth lines,
falling back to any amounts entered, and then to the plain `benefits` figure —
the same precedence the desktop UI used.

### Reporting views

`v_employee_directory`, `v_headcount_by_department`, `v_attendance_daily`,
`v_payroll_period_totals`, `v_leave_utilisation`, `v_recruitment_funnel`,
`v_document_expiry`. All are `security_invoker = true`, so a view returns only
the rows the caller's own policies allow. A view without that setting would
run as its owner and become a way around row level security; a test fails the
build if one appears.

## 6. Migrations

| File | Contains |
|---|---|
| `…000100_schema.sql` | Enums, tables, indexes, `updated_at` triggers |
| `…000200_security.sql` | Role claims, the access-token hook, `role_permissions`, every policy |
| `…000300_logic.sql` | The payroll engine, category sync, the audit triggers, actor stamping |
| `…000400_rpc.sql` | Self-service and HR operations, archive/purge/reset, the login throttle |
| `…000500_views_storage.sql` | Reporting views, the private bucket and its policies, default settings, the first rate version |

They are additive and ordered by filename. A change to the schema is a new
file, not an edit to an existing one — the existing ones have already been
applied wherever this is running.

## 7. Testing

`npm test` runs offline against a stand-in configuration. It covers token
verification (including a tampered payload and `alg: none`), request
validation, the CSRF and origin middleware, the live HTTP surface (headers,
401s, 403s, error shapes), and a set of invariants read straight out of the SQL
and the browser files: RLS on every table, no write policy on the audit trail,
every definer function pinning its search path, no inline script, no Supabase
key in the browser.

`npm run check` additionally parses every server and browser file and checks
that the migrations sort in apply order.

What the suite cannot do is execute the SQL: that needs a Postgres, and the
policies and triggers are the part most worth exercising. Run
`supabase db reset` against a scratch project, then work through the manual
list below.

### Manual pass worth doing once

1. Sign in as the administrator; change the temporary password; confirm other
   sessions end.
2. Create a Payroll Coordinator. Confirm the sidebar has no Accounts or
   Recruitment, and that `POST /api/employees` returns 403 for them.
3. Create an employee, then an Employee portal account linked to them. Confirm
   `/api/employees` is refused for that account and `/portal` works.
4. As the employee: clock in, clock out, try to clock in twice (should be
   refused), request leave overlapping an existing request (refused), request
   more days than the balance (refused).
5. As HR: approve the leave and confirm the balance drops by exactly the days
   approved. Approve it twice from two tabs; the second should fail.
6. Create a payroll row with hours only. Confirm the amounts appear and match
   the rates. Try posting `final_salary` directly; expect a 400.
7. Mark it Ready, release it, confirm it appears in the portal, then change the
   bonus and confirm it disappears from the portal again.
8. Save a new rate version dated today; confirm past periods keep their
   amounts and current ones are recalculated.
9. Upload a document against the employee; confirm they can download it and
   another employee cannot.
10. Fail a sign-in five times; confirm the lockout, the message, and the
    finding in the security centre.
11. Read the audit trail and confirm each of the above is there; try to delete
    an entry through the API and confirm there is no route for it.
