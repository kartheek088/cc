-- 003_security_and_hardening.sql
-- Hardens RLS, table/column grants, SECURITY DEFINER RPCs, concurrency locks,
-- deadline enforcement, and adds scalability indexes for 600-700+ participants.
-- Safe for existing production data (no drops/resets of user tables).

-- 1. Scalability indexes
create index if not exists idx_profiles_role_status_created
  on public.profiles (role, status, created_at desc);

create index if not exists idx_dares_status_created
  on public.dares (status, created_at asc);

create index if not exists idx_dare_history_dare_created
  on public.dare_history (dare_id, created_at desc);

-- 2. Data integrity constraints (NOT VALID avoids failing on legacy rows while enforcing new writes)
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'settings_positive_limits_chk'
  ) then
    alter table public.settings
      add constraint settings_positive_limits_chk
      check (
        max_dares_total > 0
        and max_dares_per_day > 0
        and max_pending > 0
        and dare_days > 0
      ) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'dares_category_chk'
  ) then
    alter table public.dares
      add constraint dares_category_chk
      check (
        category in (
          'Funny', 'Creative', 'Social', 'Talent', 'Mystery',
          'Christmas', 'Photography', 'Friendship', 'General'
        )
      ) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'dares_difficulty_chk'
  ) then
    alter table public.dares
      add constraint dares_difficulty_chk
      check (difficulty in ('Easy', 'Medium', 'Hard')) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'profiles_wishlist_chk'
  ) then
    alter table public.profiles
      add constraint profiles_wishlist_chk
      check (
        wishlist is null
        or (jsonb_typeof(wishlist) = 'object' and pg_column_size(wishlist) <= 8192)
      ) not valid;
  end if;
end $$;

-- 3. Restrict direct table privileges
revoke all on public.assignments from public, anon, authenticated;
revoke all on public.dare_history from public, anon;

-- Notifications: allow authenticated users to update ONLY the `read` column
revoke update on public.notifications from authenticated;
grant update (read) on public.notifications to authenticated;

-- Profiles: keep column-level update restriction
revoke update on public.profiles from authenticated;
grant update (full_name, phone, institution, department, year_of_study, wishlist) on public.profiles to authenticated;

-- 4. Harden RLS policies
drop policy if exists s_admin on public.settings;
create policy s_admin on public.settings
  for update
  using (public.is_admin())
  with check (public.is_admin());

-- Only self or event_admin/super_admin can read full profile PII; dare_moderator uses moderation_dares() RPC
drop policy if exists p_self on public.profiles;
create policy p_self on public.profiles
  for select
  using (id = auth.uid() or public.is_admin());

-- Rejected/suspended users cannot update their own profile
drop policy if exists p_upd on public.profiles;
create policy p_upd on public.profiles
  for update
  using ((id = auth.uid() and status in ('pending', 'approved')) or public.is_admin())
  with check ((id = auth.uid() and status in ('pending', 'approved')) or public.is_admin());

-- Only approved participants (or staff) can read sent dares
drop policy if exists d_own on public.dares;
create policy d_own on public.dares
  for select
  using (
    (
      giver_id = auth.uid()
      and exists (
        select 1 from public.profiles me
        where me.id = auth.uid() and me.status = 'approved'
      )
    )
    or public.is_staff()
  );

-- Notifications update policy with explicit WITH CHECK
drop policy if exists n_upd on public.notifications;
create policy n_upd on public.notifications
  for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 5. Harden helper & trigger functions
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select exists(
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('super_admin', 'event_admin')
      and status = 'approved'
  );
$$;

create or replace function public.is_staff()
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select exists(
    select 1 from public.profiles
    where id = auth.uid()
      and role in ('super_admin', 'event_admin', 'dare_moderator')
      and status = 'approved'
  );
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (
    id, full_name, email, phone, institution, department, year_of_study, role, status
  )
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 'Participant'),
    new.email,
    nullif(trim(new.raw_user_meta_data->>'phone'), ''),
    nullif(trim(new.raw_user_meta_data->>'institution'), ''),
    nullif(trim(new.raw_user_meta_data->>'department'), ''),
    nullif(trim(new.raw_user_meta_data->>'year_of_study'), ''),
    'participant',
    'pending'
  );
  return new;
end;
$$;

-- 6. Harden RPC functions

create or replace function public.set_status(p_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
  if p_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'Invalid status';
  end if;

  update public.profiles
  set status = p_status
  where id = p_id and role = 'participant';

  if not found then
    raise exception 'Participant not found';
  end if;

  insert into public.notifications (user_id, body)
  values (p_id, 'Your account status is now ' || p_status);
end;
$$;

create or replace function public.generate_assignments()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ids uuid[];
  n int;
  i int;
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;

  -- Serialize concurrent admin invocations
  perform pg_advisory_xact_lock(hashtext('criesma_generate_assignments'));

  if exists (select 1 from public.assignments) then
    raise exception 'Assignments already generated';
  end if;

  select array_agg(id order by random())
  into ids
  from public.profiles
  where status = 'approved' and role = 'participant';

  n := coalesce(array_length(ids, 1), 0);
  if n < 2 then
    raise exception 'Need at least 2 approved participants';
  end if;

  for i in 1..n loop
    insert into public.assignments (giver_id, receiver_id)
    values (ids[i], ids[(i % n) + 1]);
  end loop;

  insert into public.notifications (user_id, body)
  select unnest(ids), 'Your Secret Buddy is ready!';

  return n;
end;
$$;

create or replace function public.my_buddy()
returns table (full_name text, institution text, wishlist jsonb)
language sql
security definer
set search_path = public, pg_temp
as $$
  select p.full_name, p.institution, p.wishlist
  from public.assignments a
  join public.profiles p on p.id = a.receiver_id
  where a.giver_id = auth.uid()
    and exists (
      select 1 from public.profiles me
      where me.id = auth.uid() and me.status = 'approved'
    );
$$;

create or replace function public.my_giver()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r text;
begin
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  ) then
    raise exception 'Not approved';
  end if;

  if not coalesce((select reveal_enabled from public.settings where id = 1), false) then
    raise exception 'Reveal not open yet';
  end if;

  select p.full_name
  into r
  from public.assignments a
  join public.profiles p on p.id = a.giver_id
  where a.receiver_id = auth.uid();

  if r is null then
    raise exception 'No Secret Santa assigned yet';
  end if;

  return r;
end;
$$;

create or replace function public.send_dare(
  p_title text,
  p_desc text,
  p_cat text,
  p_diff text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.settings;
  rcv uuid;
  new_id uuid;
  v_title text := trim(coalesce(p_title, ''));
  v_desc text := trim(coalesce(p_desc, ''));
begin
  select * into s from public.settings where id = 1;

  -- Lock giver profile row to serialize concurrent dare submissions and enforce limits atomically
  perform 1
  from public.profiles
  where id = auth.uid() and status = 'approved'
  for update;

  if not found then
    raise exception 'Not approved';
  end if;

  if char_length(v_title) < 3 or char_length(v_title) > 120 then
    raise exception 'Title must be between 3 and 120 characters';
  end if;
  if char_length(v_desc) < 5 or char_length(v_desc) > 1000 then
    raise exception 'Description must be between 5 and 1000 characters';
  end if;
  if p_cat not in ('Funny','Creative','Social','Talent','Mystery','Christmas','Photography','Friendship','General') then
    raise exception 'Invalid dare category';
  end if;
  if p_diff not in ('Easy','Medium','Hard') then
    raise exception 'Invalid dare difficulty';
  end if;

  select a.receiver_id
  into rcv
  from public.assignments a
  join public.profiles rp on rp.id = a.receiver_id
  where a.giver_id = auth.uid()
    and rp.status = 'approved';

  if rcv is null then
    raise exception 'No active Secret Buddy assigned';
  end if;

  if (
    select count(*) from public.dares
    where giver_id = auth.uid() and status not in ('withdrawn', 'rejected')
  ) >= s.max_dares_total then
    raise exception 'Total dare limit reached';
  end if;

  if (
    select count(*) from public.dares
    where giver_id = auth.uid() and created_at > now() - interval '1 day'
  ) >= s.max_dares_per_day then
    raise exception 'Daily dare limit reached';
  end if;

  if (
    select count(*) from public.dares
    where giver_id = auth.uid()
      and status in ('pending_approval', 'delivered', 'accepted', 'submitted', 'changes_requested')
      and (deadline is null or deadline >= now() or status in ('pending_approval', 'submitted'))
  ) >= s.max_pending then
    raise exception 'Too many pending dares';
  end if;

  insert into public.dares (giver_id, receiver_id, title, description, category, difficulty, deadline)
  values (auth.uid(), rcv, v_title, v_desc, p_cat, p_diff, now() + make_interval(days => s.dare_days))
  returning id into new_id;

  insert into public.dare_history (dare_id, actor, action)
  values (new_id, auth.uid(), 'submitted_for_approval');

  return new_id;
end;
$$;

create or replace function public.withdraw_dare(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  ) then
    raise exception 'Not approved';
  end if;

  update public.dares
  set status = 'withdrawn'
  where id = p_id
    and giver_id = auth.uid()
    and status in ('pending_approval', 'changes_requested');

  if not found then
    raise exception 'Dare not found or cannot be withdrawn';
  end if;

  insert into public.dare_history (dare_id, actor, action)
  values (p_id, auth.uid(), 'withdrawn');
end;
$$;

create or replace function public.my_received_dares()
returns table (
  id uuid,
  title text,
  description text,
  category text,
  difficulty text,
  deadline timestamptz,
  status text,
  response text
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select
    d.id,
    d.title,
    d.description,
    d.category,
    d.difficulty,
    d.deadline,
    case
      when d.deadline is not null
        and d.deadline < now()
        and d.status in ('delivered', 'accepted', 'changes_requested')
      then 'expired'
      else d.status
    end as status,
    d.response
  from public.dares d
  where d.receiver_id = auth.uid()
    and d.status in ('delivered', 'accepted', 'declined', 'submitted', 'completed', 'changes_requested', 'expired')
    and exists (
      select 1 from public.profiles me
      where me.id = auth.uid() and me.status = 'approved'
    )
  order by d.created_at desc;
$$;

drop function if exists public.respond_dare(uuid, text, text);
create or replace function public.respond_dare(p_id uuid, p_action text, p_text text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ns text;
  d public.dares;
  v_note text := trim(coalesce(p_text, ''));
begin
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  ) then
    raise exception 'Not approved';
  end if;

  ns := case p_action
    when 'accept' then 'accepted'
    when 'decline' then 'declined'
    when 'submit' then 'submitted'
    else null
  end;

  if ns is null then
    raise exception 'Invalid action';
  end if;

  select * into d
  from public.dares
  where id = p_id and receiver_id = auth.uid()
  for update;

  if not found then
    raise exception 'Dare not found';
  end if;

  if d.deadline is not null
     and d.deadline < now()
     and d.status in ('delivered', 'accepted', 'changes_requested') then
    update public.dares set status = 'expired' where id = p_id;
    insert into public.dare_history (dare_id, actor, action, note)
    values (p_id, auth.uid(), 'expired', 'Deadline elapsed');
    return 'expired';
  end if;

  if ns = 'submitted' and char_length(v_note) < 3 then
    raise exception 'Please provide at least 3 characters of completion proof';
  end if;

  if not (
    (ns in ('accepted', 'declined') and d.status = 'delivered')
    or (ns = 'submitted' and d.status in ('accepted', 'changes_requested'))
  ) then
    raise exception 'Action not allowed for current dare status';
  end if;

  update public.dares
  set status = ns, response = left(v_note, 1000)
  where id = p_id;

  insert into public.dare_history (dare_id, actor, action, note)
  values (p_id, auth.uid(), ns, left(v_note, 1000));

  insert into public.notifications (user_id, body)
  values (d.giver_id, 'Your dare was ' || ns);

  return ns;
end;
$$;

create or replace function public.moderate_dare(p_id uuid, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  d public.dares;
  v_days int;
begin
  if not public.is_staff() then
    raise exception 'forbidden';
  end if;

  if p_status not in ('delivered', 'rejected', 'changes_requested', 'completed') then
    raise exception 'Invalid moderation status';
  end if;

  select dare_days into v_days from public.settings where id = 1;

  update public.dares
  set
    status = p_status,
    deadline = case
      when p_status = 'delivered' then now() + make_interval(days => coalesce(v_days, 3))
      else deadline
    end
  where id = p_id
    and (
      (p_status in ('delivered', 'rejected') and status = 'pending_approval')
      or (p_status in ('completed', 'changes_requested') and status = 'submitted')
    )
  returning * into d;

  if not found then
    raise exception 'Invalid dare or status transition';
  end if;

  insert into public.dare_history (dare_id, actor, action, note)
  values (p_id, auth.uid(), p_status, left(coalesce(p_note, ''), 1000));

  if p_status = 'delivered' then
    insert into public.notifications (user_id, body)
    values (d.receiver_id, 'You have a new dare!');
  end if;

  insert into public.notifications (user_id, body)
  values (d.giver_id, 'Your dare was marked ' || p_status);
end;
$$;

create or replace function public.set_reveal(p_on boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
  update public.settings
  set reveal_enabled = coalesce(p_on, false)
  where id = 1;
end;
$$;

-- Staff-safe dare moderation queue (exposes only names, not participant email/phone PII)
create or replace function public.moderation_dares(
  p_status text default 'pending_approval',
  p_limit int default 50,
  p_offset int default 0
)
returns table (
  id uuid,
  title text,
  description text,
  category text,
  difficulty text,
  deadline timestamptz,
  status text,
  response text,
  created_at timestamptz,
  giver_name text,
  receiver_name text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_staff() then
    raise exception 'forbidden';
  end if;

  return query
  select
    d.id,
    d.title,
    d.description,
    d.category,
    d.difficulty,
    d.deadline,
    d.status,
    d.response,
    d.created_at,
    gp.full_name as giver_name,
    rp.full_name as receiver_name
  from public.dares d
  join public.profiles gp on gp.id = d.giver_id
  join public.profiles rp on rp.id = d.receiver_id
  where d.status = p_status
  order by d.created_at asc
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

-- 7. Explicit function execution permissions (remove PUBLIC and anon)
revoke all on function public.handle_new_user() from public, anon, authenticated;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.set_status(uuid, text) from public, anon;
revoke all on function public.generate_assignments() from public, anon;
revoke all on function public.my_buddy() from public, anon;
revoke all on function public.my_giver() from public, anon;
revoke all on function public.send_dare(text, text, text, text) from public, anon;
revoke all on function public.withdraw_dare(uuid) from public, anon;
revoke all on function public.my_received_dares() from public, anon;
revoke all on function public.respond_dare(uuid, text, text) from public, anon;
revoke all on function public.moderate_dare(uuid, text, text) from public, anon;
revoke all on function public.set_reveal(boolean) from public, anon;
revoke all on function public.moderation_dares(text, int, int) from public, anon;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.set_status(uuid, text) to authenticated;
grant execute on function public.generate_assignments() to authenticated;
grant execute on function public.my_buddy() to authenticated;
grant execute on function public.my_giver() to authenticated;
grant execute on function public.send_dare(text, text, text, text) to authenticated;
grant execute on function public.withdraw_dare(uuid) to authenticated;
grant execute on function public.my_received_dares() to authenticated;
grant execute on function public.respond_dare(uuid, text, text) to authenticated;
grant execute on function public.moderate_dare(uuid, text, text) to authenticated;
grant execute on function public.set_reveal(boolean) to authenticated;
grant execute on function public.moderation_dares(text, int, int) to authenticated;
