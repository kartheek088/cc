-- CRIESMA CRISTAL schema. Run in Supabase SQL editor.
create table settings(id int primary key default 1 check(id=1), event_title text default 'Criesma Cristal', event_date timestamptz default '2026-12-25 18:00+00',
 reveal_enabled boolean default false, max_dares_total int default 10, max_dares_per_day int default 3, max_pending int default 5, dare_days int default 3);
insert into settings default values;

create table profiles(id uuid primary key references auth.users on delete cascade, pid text unique default 'CC-'||upper(substr(md5(random()::text),1,6)),
 full_name text not null, email text, phone text, institution text, department text, year_of_study text,
 wishlist jsonb default '{}', role text not null default 'participant' check(role in('participant','dare_moderator','event_admin','super_admin')),
 status text not null default 'pending' check(status in('pending','approved','rejected','suspended')), created_at timestamptz default now());
create unique index on profiles(lower(email));

create table assignments(id uuid primary key default gen_random_uuid(), giver_id uuid unique not null references profiles on delete cascade,
 receiver_id uuid unique not null references profiles on delete cascade, check(giver_id<>receiver_id));

create table dares(id uuid primary key default gen_random_uuid(), giver_id uuid not null references profiles, receiver_id uuid not null references profiles,
 title text not null check(char_length(title) between 3 and 120), description text not null check(char_length(description) between 5 and 1000),
 category text default 'General', difficulty text default 'Easy', deadline timestamptz,
 status text not null default 'pending_approval' check(status in('pending_approval','rejected','changes_requested','delivered','accepted','declined','submitted','completed','withdrawn','expired')),
 response text, created_at timestamptz default now());
create index on dares(giver_id,created_at); create index on dares(receiver_id,status); create index on dares(status);

create table dare_history(id bigserial primary key, dare_id uuid references dares on delete cascade, actor uuid, action text, note text, created_at timestamptz default now());
create table notifications(id bigserial primary key, user_id uuid references profiles on delete cascade, body text, read boolean default false, created_at timestamptz default now());
create index on notifications(user_id,read);
create table announcements(id bigserial primary key, title text, body text, created_at timestamptz default now());

create function is_admin() returns boolean language sql security definer stable set search_path=public as
$$ select exists(select 1 from profiles where id=auth.uid() and role in('super_admin','event_admin') and status='approved') $$;
create function is_staff() returns boolean language sql security definer stable set search_path=public as
$$ select exists(select 1 from profiles where id=auth.uid() and role<>'participant' and status='approved') $$;

create function handle_new_user() returns trigger language plpgsql security definer set search_path=public as $$
begin insert into profiles(id,full_name,email,phone,institution,department,year_of_study)
 values(new.id,coalesce(new.raw_user_meta_data->>'full_name',''),new.email,new.raw_user_meta_data->>'phone',new.raw_user_meta_data->>'institution',new.raw_user_meta_data->>'department',new.raw_user_meta_data->>'year_of_study'); return new; end $$;
create trigger on_signup after insert on auth.users for each row execute function handle_new_user();

-- RLS
alter table settings enable row level security; alter table profiles enable row level security; alter table assignments enable row level security;
alter table dares enable row level security; alter table dare_history enable row level security; alter table notifications enable row level security; alter table announcements enable row level security;
create policy s_read on settings for select using(true);
create policy s_admin on settings for update using(is_admin());
create policy p_self on profiles for select using(id=auth.uid() or is_staff());
create policy p_upd on profiles for update using(id=auth.uid() or is_admin());
revoke update on profiles from authenticated;
grant update(full_name,phone,institution,department,year_of_study,wishlist) on profiles to authenticated;
grant update(status,role) on profiles to service_role;
-- admin changes status via RPC set_status (below). assignments: NO policies => inaccessible to clients.
create policy d_own on dares for select using(giver_id=auth.uid() or is_staff());
create policy h_staff on dare_history for select using(is_staff());
create policy n_own on notifications for select using(user_id=auth.uid());
create policy n_upd on notifications for update using(user_id=auth.uid());
create policy a_read on announcements for select using(true);
create policy a_admin on announcements for all using(is_admin()) with check(is_admin());

create function set_status(p_id uuid,p_status text) returns void language plpgsql security definer set search_path=public as $$
begin if not is_admin() then raise exception 'forbidden'; end if;
 if p_status not in('pending','approved','rejected','suspended') then raise exception 'bad status'; end if;
 update profiles set status=p_status where id=p_id and role='participant';
 if not found then raise exception 'Participant not found'; end if;
 insert into notifications(user_id,body) values(p_id,'Your account is now '||p_status); end $$;

create function generate_assignments() returns int language plpgsql security definer set search_path=public as $$
declare ids uuid[]; n int; i int; begin
 if not is_admin() then raise exception 'forbidden'; end if;
 if exists(select 1 from assignments) then raise exception 'Assignments already generated'; end if;
 select array_agg(id order by random()) into ids from profiles where status='approved' and role='participant';
 n:=coalesce(array_length(ids,1),0); if n<2 then raise exception 'Need at least 2 approved participants'; end if;
 for i in 1..n loop insert into assignments(giver_id,receiver_id) values(ids[i],ids[i % n+1]); end loop;
 insert into notifications(user_id,body) select unnest(ids),'Your Secret Buddy is ready!'; return n; end $$;

create function my_buddy() returns table(full_name text,institution text,wishlist jsonb) language sql security definer set search_path=public as
$$ select p.full_name,p.institution,p.wishlist from assignments a join profiles p on p.id=a.receiver_id
 where a.giver_id=auth.uid() and exists(select 1 from profiles me where me.id=auth.uid() and me.status='approved') $$;

create function my_giver() returns text language plpgsql security definer set search_path=public as $$
declare r text; begin
 if not exists(select 1 from profiles where id=auth.uid() and status='approved') then raise exception 'Not approved'; end if;
 if not (select reveal_enabled from settings) then raise exception 'Reveal not open yet'; end if;
 select p.full_name into r from assignments a join profiles p on p.id=a.giver_id where a.receiver_id=auth.uid();
 if r is null then raise exception 'No Secret Santa assigned yet'; end if;
 return r; end $$;

create function send_dare(p_title text,p_desc text,p_cat text,p_diff text) returns uuid language plpgsql security definer set search_path=public as $$
declare s settings; rcv uuid; new_id uuid; begin
 select * into s from settings;
 if not exists(select 1 from profiles where id=auth.uid() and status='approved') then raise exception 'Not approved'; end if;
 select receiver_id into rcv from assignments where giver_id=auth.uid(); if rcv is null then raise exception 'No Secret Buddy assigned yet'; end if;
 if (select count(*) from dares where giver_id=auth.uid() and status not in('withdrawn','rejected'))>=s.max_dares_total then raise exception 'Total dare limit reached'; end if;
 if (select count(*) from dares where giver_id=auth.uid() and created_at>now()-interval '1 day')>=s.max_dares_per_day then raise exception 'Daily dare limit reached'; end if;
 if (select count(*) from dares where giver_id=auth.uid() and status in('pending_approval','delivered','accepted','submitted'))>=s.max_pending then raise exception 'Too many pending dares'; end if;
 insert into dares(giver_id,receiver_id,title,description,category,difficulty,deadline) values(auth.uid(),rcv,p_title,p_desc,p_cat,p_diff,now()+make_interval(days=>s.dare_days)) returning id into new_id;
 insert into dare_history(dare_id,actor,action) values(new_id,auth.uid(),'submitted'); return new_id; end $$;

create function withdraw_dare(p_id uuid) returns void language sql security definer set search_path=public as
$$ update dares set status='withdrawn' where id=p_id and giver_id=auth.uid() and status in('pending_approval','changes_requested') $$;

create function my_received_dares() returns table(id uuid,title text,description text,category text,difficulty text,deadline timestamptz,status text,response text)
language sql security definer set search_path=public as
$$ select id,title,description,category,difficulty,deadline,status,response from dares
 where receiver_id=auth.uid() and status in('delivered','accepted','declined','submitted','completed','changes_requested','expired')
  and exists(select 1 from profiles me where me.id=auth.uid() and me.status='approved')
 order by created_at desc $$;

create function respond_dare(p_id uuid,p_action text,p_text text) returns void language plpgsql security definer set search_path=public as $$
declare ns text; begin
 if not exists(select 1 from profiles where id=auth.uid() and status='approved') then raise exception 'Not approved'; end if;
 ns:=case p_action when 'accept' then 'accepted' when 'decline' then 'declined' when 'submit' then 'submitted' end;
 if ns is null then raise exception 'bad action'; end if;
 update dares set status=ns,response=left(p_text,1000) where id=p_id and receiver_id=auth.uid()
  and ((ns in('accepted','declined') and status='delivered') or (ns='submitted' and status in('accepted','changes_requested')));
 if not found then raise exception 'Action not allowed'; end if;
 insert into dare_history(dare_id,actor,action,note) values(p_id,auth.uid(),ns,p_text);
 insert into notifications(user_id,body) select giver_id,'Your dare was '||ns from dares where id=p_id; end $$;

create function moderate_dare(p_id uuid,p_status text,p_note text) returns void language plpgsql security definer set search_path=public as $$
declare d dares; begin
 if not is_staff() then raise exception 'forbidden'; end if;
 if p_status not in('delivered','rejected','changes_requested','completed') then raise exception 'bad status'; end if;
 update dares set status=p_status where id=p_id
  and ((p_status in('delivered','rejected') and status='pending_approval')
   or (p_status in('completed','changes_requested') and status='submitted'))
  returning * into d;
 if not found then raise exception 'Invalid dare or status transition'; end if;
 insert into dare_history(dare_id,actor,action,note) values(p_id,auth.uid(),p_status,p_note);
 if p_status='delivered' then insert into notifications(user_id,body) values(d.receiver_id,'You have a new dare!'); end if;
 insert into notifications(user_id,body) values(d.giver_id,'Your dare was marked '||p_status); end $$;

create function set_reveal(p_on boolean) returns void language sql security definer set search_path=public as
$$ update settings set reveal_enabled=p_on where is_admin() $$;
-- grant first super admin manually: update profiles set role='super_admin',status='approved' where email='you@x.com';
