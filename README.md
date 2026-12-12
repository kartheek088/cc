# Criesma Cristal
1. Create a Supabase project; run `supabase/migrations/001_schema.sql` in the SQL editor.
2. Auth → enable email confirmation; add your Netlify URL under Auth → URL Configuration.
3. Sign up once, then promote yourself: `update profiles set role='super_admin',status='approved' where email='you@example.com';`
4. `cp .env.example .env`, fill values, `npm install && npm run dev`.
5. Netlify: connect the repo, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; build/publish/SPA redirects come from `netlify.toml`.
Security: `assignments` has RLS enabled with no policies, so it is reachable only via SECURITY DEFINER RPCs (`my_buddy`, `my_giver`, `generate_assignments`). Roles/status cannot be edited by clients (column grants).
