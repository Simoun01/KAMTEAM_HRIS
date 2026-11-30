# Engineering rules — KAM TEAM HRIS (web edition)

Read this before making any non-trivial change. It replaces the rules written
for the Electron build, which no longer exists; the rules that were about the
code rather than the packaging are carried over unchanged.

## Core rules

- **Do not duplicate business logic.** Check `docs/web-architecture.md` for
  which layer already owns a responsibility before writing new code.
- **Do not create a new top-level "fix" file for every change.** Record what
  changed and why in `docs/decisions.md`.
- **Prefer changing the owning module** over adding a parallel one.
- **One responsibility per function and module.** Keep the browser code, HTTP
  routing, validation, and database access separate.
- **Validate all external input.** Every request body is parsed against a
  strict schema in `src/lib/schemas.js`. A route that reads `req.body`
  directly is a bug.
- **Handle errors explicitly.** Never swallow an exception. Map it through
  `src/lib/errors.js` so the browser gets a sentence and the log gets the
  detail.
- **Never hardcode secrets or environment-specific values.** Everything goes
  through `src/config/env.js`, which throws at startup if a required value is
  missing rather than defaulting to something insecure.
- **Comments explain WHY, not WHAT.**
- **Preserve backward compatibility** unless a change is explicitly meant to
  break it — and say so in `docs/decisions.md`.
- **Every new feature needs a test** in `tests/web/run.js`, or a note in the
  manual pass at the end of `docs/web-architecture.md` if it genuinely cannot
  be tested offline.
- **Every architectural change updates `docs/web-architecture.md`**, and
  anything touching access control updates `docs/security.md`.

## The rule that matters most

**The database is the boundary, not the server.**

Every read and write made on a user's behalf goes through `req.auth.db`, the
Supabase client carrying that user's JWT, so row level security applies to it.
The permission checks in the API exist to return a clear 403 — not to keep
data safe.

A route that reaches for `adminClient()` is bypassing every policy in
`supabase/migrations/20261201000200_security.sql`. The service role is for
five things only: creating accounts, the sign-in throttle, signing document
URLs, writing web-tier audit entries, and the health check. Adding a sixth is
a decision to record in `docs/decisions.md`, not a convenience.

## Before adding a route

Ask, in order:

1. Does `src/routes/_crud.js` already give this module the shape? Most do:
   list, read, create, update, archive, delete, with search and paging.
2. If the operation has to be atomic — it changes two rows that must agree, or
   two users could race — it belongs in a database function in
   `supabase/migrations/…_rpc.sql`, not in a sequence of API calls. Leave
   approval and payslip release are the worked examples.
3. If a client could get the number wrong or lie about it, compute it in the
   database. Payroll is the worked example: the API schema has no field for
   `final_salary` at all.
4. Only then add a route.

## Before adding a migration

- **Migrations are additive.** A schema change is a new file with a later
  timestamp. The existing files have already been applied wherever this is
  running; editing one is editing a database that does not exist any more.
- **A new table starts with `enable row level security`** and gets its
  policies in the same migration. A table with RLS and no policy denies
  everything, which is the correct place to start from.
- **Every `SECURITY DEFINER` function pins `set search_path = ''`** and
  qualifies every reference. A test fails the build if one does not.
- **A new module gets a row in `role_permissions`** for each role that should
  reach it, and the Employee role gets row-scoped policies instead.
- **Reporting views use `security_invoker = true`.** A view without it runs as
  its owner and becomes a way around row level security.

## Browser code

- No framework. Vite is the build, and it stays a build: ES modules in, hashed
  assets out. If a change needs a plugin that inlines script or style, it is
  the wrong change — see the next rule.
- **No inline script, no inline event handlers, no inline styles.** The
  Content Security Policy forbids them, and tests enforce it on both the
  source and the built output, because this is the kind of thing that erodes
  one "quick fix" at a time.
- **Run `npm run build` before claiming a frontend change works.** The dev
  server and the build do not fail in the same ways.
- **Never assign `innerHTML` with record data.** Build nodes with `el()` from
  `app/js/ui.js`, which sets text through `textContent`.
- **No Supabase client, URL or key in the browser, ever.** `app/js/api.js` is
  the only place `fetch` is called.
- The sidebar is built from the permissions the server reports, so a role
  never sees a screen it cannot use. Hiding a screen is a courtesy; the API
  and the database are what refuse.

## Running the checks

```bash
npm run check     # parses every file, checks migration order, runs the tests
npm test          # the suite alone
```

Both run offline against a stand-in configuration. Neither can execute the
SQL: apply migrations to a scratch Supabase project and work through the
manual pass in `docs/web-architecture.md` before anything reaches production.
