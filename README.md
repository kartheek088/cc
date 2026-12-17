# Criesma Cristal

Rotaract Christmas Secret Buddy & Dares platform built with React, Vite, Tailwind CSS, and Supabase (PostgreSQL + Auth).

## Environment Variables

Copy `.env.example` to `.env` and configure:

- `VITE_SUPABASE_URL` — Your Supabase project HTTPS URL (`https://<project-ref>.supabase.co`)
- `VITE_SUPABASE_ANON_KEY` — Your Supabase project public `anon` key

Never expose `service_role` keys or database passwords in frontend code or `.env` files committed to Git.

## Database Migration Order

Run the SQL migrations in order in the Supabase SQL Editor (do **not** reset or drop existing production tables):

1. `supabase/migrations/001_schema.sql` — Base tables, triggers, RLS policies, and RPCs
2. `supabase/migrations/002_grants.sql` — PostgREST schema, table, and sequence grants
3. `supabase/migrations/003_security_and_hardening.sql` — Scalability indexes, `NOT VALID` integrity constraints, tightened RLS/column grants, advisory/row locks, deadline enforcement, and `moderation_dares` RPC

Promote your initial super admin via the Supabase SQL Editor after signing up:

```sql
update public.profiles
set role = 'super_admin', status = 'approved'
where email = 'you@example.com';
```

## Supabase Auth & Email Configuration

In the Supabase Dashboard under **Authentication**:

1. **Email Provider:** Enable email confirmation.
2. **URL Configuration:**
   - **Site URL:** `https://<your-vercel-domain>`
   - **Redirect URLs:**
     - `https://<your-vercel-domain>/login`
     - `https://<your-vercel-domain>/reset-password`
     - `http://localhost:5173/**` (for local development)
3. **Custom SMTP & Rate Limits:** Configure a custom SMTP provider (e.g., Resend, Postmark, SES) and verify Auth rate limits before opening registration to 600–700 participants (Supabase's built-in emailer is strictly rate-limited).

## Local Development & Verification

```bash
npm install
npm run dev      # Start Vite dev server
npm run lint     # Run ESLint
npm test         # Run Vitest frontend tests
npm run build    # Production build to dist/
```

Database security, upgrade-path, concurrency, and HTTP PostgREST integration tests (`tests/db-security-and-scale.mjs`, `tests/supabase-http-integration.mjs`) are guarded to run **only** against empty local/ephemeral PostgreSQL databases and refuse cloud/production hosts.

## Vercel Deployment

`vercel.json` is preconfigured for Vite SPA routing and security headers (`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`).

1. Import the repository in Vercel (`Framework Preset: Vite`, `Build Command: npm run build`, `Output Directory: dist`).
2. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel Environment Variables.
3. Deploy. Direct navigation and refreshes on `/login`, `/register`, `/reset-password`, `/dashboard/*`, and `/admin/*` are handled via `vercel.json` rewrites. (`netlify.toml` is also retained for Netlify compatibility.)

## Rollback Procedure

- **Frontend (Vercel):** In Vercel → **Deployments**, select the previous working deployment and click **Promote to Production**.
- **Database (Supabase):** Restore from the pre-migration snapshot/PITR backup taken before applying `003_security_and_hardening.sql`.
