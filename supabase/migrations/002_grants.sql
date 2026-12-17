-- Grant table-level privileges required by PostgREST (RLS policies still enforce row-level access).
grant usage on schema public to anon, authenticated, service_role;

grant select on settings, announcements to anon, authenticated;
grant update on settings to authenticated;
grant insert, update, delete on announcements to authenticated;
grant usage, select on sequence announcements_id_seq to authenticated;

grant select on profiles, dares, dare_history, notifications to authenticated;
grant update on notifications to authenticated;
-- Keep profiles column-level update restrictions from 001_schema.sql:
revoke update on profiles from authenticated;
grant update(full_name, phone, institution, department, year_of_study, wishlist) on profiles to authenticated;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
