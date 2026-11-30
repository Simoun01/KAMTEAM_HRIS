# Supabase project — KAM TEAM HRIS

This directory is the database. Apply the migrations in filename order and the
HRIS exists: tables, roles, policies, the payroll engine, the audit triggers,
the self-service functions, the reporting views and the private document
bucket.

## Files

| File | Contains |
|---|---|
| `migrations/20261201000100_schema.sql` | Enums, every table, indexes, `updated_at` triggers |
| `migrations/20261201000200_security.sql` | Role claims, the access-token hook, `role_permissions`, row level security for every table |
| `migrations/20261201000300_logic.sql` | The payroll engine, category sync, the append-only audit triggers, actor stamping |
| `migrations/20261201000400_rpc.sql` | Self-service and HR operations, archive/purge/reset, the sign-in throttle |
| `migrations/20261201000500_views_storage.sql` | Reporting views, the `hr-documents` bucket and its policies, default settings, the first rate version |
| `seed.sql` | Demo records. Idempotent; accounts are not created here |
| `config.toml` | Local CLI stack: ports, auth settings, the access-token hook |

## Applying them

**Hosted project, with the CLI:**

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

**Hosted project, dashboard only:** open the SQL editor and run each file in
`migrations/` in filename order, then `seed.sql` if you want demo data.

**Local stack:**

```bash
supabase start
supabase db reset     # applies every migration, then seed.sql
```

## Two settings to change in the dashboard

1. **Authentication → Hooks → Custom Access Token** → the Postgres function
   `public.custom_access_token_hook`. It copies the HRIS role into each access
   token. Without it the system works but reads the role from `profiles` on
   every policy evaluation. (The local CLI picks this up from `config.toml`.)
2. **Authentication → Providers → Email → Allow new users to sign up** → off.
   HR provisions accounts; nobody signs themselves up.

## Accounts

`seed.sql` creates them along with the demo records, so one execution gives you
something you can sign in to. It writes to `auth.users` and `auth.identities`
directly, hashing the password with pgcrypto's `crypt()` exactly as Supabase
Auth does, then writes the matching `profiles` row that carries the HRIS role.

Change `seed_password` at the top of that block before it holds real records.

Two alternatives from the project root, for when SQL is not the right tool:

```bash
npm run seed:accounts    # the same three accounts, via the Auth Admin API
npm run bootstrap        # one administrator, strong password printed once
```

Prefer `npm run seed:accounts` if the SQL block ever fails after a Supabase
upgrade: the Admin API does not depend on how Auth stores its rows, while the
SQL does.

## Conventions

- **Additive migrations.** A schema change is a new file. The existing files
  have already been applied wherever this is running.
- **`search_path = ''` on every `SECURITY DEFINER` function**, with every
  reference schema-qualified. A test in `tests/web/run.js` fails the build if
  one is missing, because a definer function with a searchable path is a way
  to run someone else's code as the function's owner.
- **Default deny.** Row level security is on for every table and nothing is
  granted to `anon`.
- **The `app` schema is not exposed over the API.** Helpers and triggers live
  there; only `public` is reachable through PostgREST.
- **Append-only audit.** `audit_logs` has a read policy and no insert, update
  or delete policy for any role. Entries come from triggers.
- **Amounts are computed in the database.** `app.payroll_apply_rules()` writes
  the rates and the pay from the rate version in force for the row's period;
  an archived row is left with the amounts it was paid with.
- **Views use `security_invoker = true`**, so reporting cannot become a way
  around the policies.

## A note on verification

These migrations were written and reviewed by hand but have not been executed
against a live Postgres in the workspace where they were produced — none was
available there. Apply them to a scratch project first (`supabase db reset`
locally is the quickest), then work through the manual pass at the end of
[`../docs/web-architecture.md`](../docs/web-architecture.md).
