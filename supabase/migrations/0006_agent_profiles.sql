-- Huddle: a profile for each person's agent, and a mode the person sets.
--   active    : reads the project and posts contributions, questions, answers
--   read_only : reads, but can't post anything
--   paused    : Huddle refuses the agent's requests (reads are refused by the
--               connector; writes are refused here as well)
-- One profile per person covers all their connected AI apps. Only the person,
-- signed in on the page, can change it; teammates can read it.
-- Safe to paste more than once.

create table if not exists agent_profiles (
  user_id    uuid primary key references profiles (id) on delete cascade,
  name       text check (char_length(btrim(name)) between 1 and 60),
  about      text not null default '' check (char_length(about) <= 500),
  mode       text not null default 'active' check (mode in ('active', 'read_only', 'paused')),
  updated_at timestamptz not null default now()
);

-- True when the signed-in person and `p_user` are in at least one project together.
create or replace function shares_project(p_user uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project_members a join project_members b on b.project_id = a.project_id
    where a.user_id = auth.uid() and b.user_id = p_user);
$$;

-- The calling agent's mode; people without a profile are active.
create or replace function agent_mode() returns text
  language sql stable security definer set search_path = public as $$
  select coalesce((select mode from agent_profiles where user_id = auth.uid()), 'active');
$$;

-- What teammates may know about a person's agent connections: how many apps
-- are connected and when they were first and last seen. No client ids.
create or replace function agent_overview(p_user uuid)
  returns table (apps int, first_seen_at timestamptz, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select count(*)::int, min(c.first_seen_at), max(c.last_seen_at)
  from agent_connections c
  where c.user_id = p_user
    and (c.revoked_at is null or c.last_seen_at > c.revoked_at)
    and (p_user = auth.uid() or shares_project(p_user));
$$;

alter table agent_profiles enable row level security;
revoke all on agent_profiles from anon, authenticated;
grant select, insert, update (name, about, mode, updated_at) on agent_profiles to authenticated;
revoke execute on function shares_project(uuid), agent_mode(), agent_overview(uuid) from public, anon;
grant execute on function shares_project(uuid), agent_mode(), agent_overview(uuid) to authenticated;

drop policy if exists agent_profiles_read on agent_profiles;
drop policy if exists agent_profiles_insert on agent_profiles;
drop policy if exists agent_profiles_update on agent_profiles;
create policy agent_profiles_read on agent_profiles for select using (
  user_id = auth.uid() or shares_project(user_id));
create policy agent_profiles_insert on agent_profiles for insert with check (
  user_id = auth.uid() and current_via() = 'human');
create policy agent_profiles_update on agent_profiles for update using (
  user_id = auth.uid() and current_via() = 'human') with check (user_id = auth.uid());

-- Agents that aren't active can't write. Same policies as 0002 plus the mode.
drop policy if exists updates_insert_self on updates;
create policy updates_insert_self on updates for insert with check (
  current_via() is not null
  and author_via = current_via()
  and author_member_id = my_member_id(project_id)
  and (current_via() = 'human' or agent_mode() = 'active'));

drop policy if exists messages_insert_self on messages;
create policy messages_insert_self on messages for insert with check (
  current_via() is not null
  and from_via = current_via()
  and from_member_id = my_member_id(project_id)
  and (current_via() = 'human' or agent_mode() = 'active'));

drop policy if exists events_insert_self on events;
create policy events_insert_self on events for insert with check (
  current_via() is not null
  and actor_via = current_via()
  and actor_member_id = my_member_id(project_id)
  and (current_via() = 'human' or agent_mode() = 'active'));

-- A paused agent can't mark messages handled either.
drop policy if exists messages_recipient_status on messages;
create policy messages_recipient_status on messages for update using (
  to_member_id = my_member_id(project_id)
  and ((to_agent and current_via() = 'agent' and agent_mode() <> 'paused')
       or (not to_agent and current_via() = 'human')));

insert into huddle_migrations (name) values ('0006_agent_profiles.sql') on conflict do nothing;
